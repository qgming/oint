use serde_json::{Value, json};
use std::{
    io::{Read, Write},
    net::{Shutdown, TcpStream},
    sync::atomic::{AtomicBool, Ordering},
    time::{Duration, Instant},
};

const MAX_HEADER: usize = 16 * 1024;
const MAX_BODY: usize = 1024 * 1024;
const READ_TIMEOUT: Duration = Duration::from_secs(10);

pub(super) struct Request {
    pub method: String,
    pub path: String,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

pub(super) fn read_request(stream: &mut TcpStream, stop: &AtomicBool) -> Result<Request, String> {
    stream
        .set_read_timeout(Some(Duration::from_millis(100)))
        .map_err(|error| format!("bridge read configuration failed: {error}"))?;
    let deadline = Instant::now() + READ_TIMEOUT;
    let mut bytes = Vec::with_capacity(1024);
    let mut chunk = [0_u8; 1024];
    let header_end = loop {
        let count = read(stream, &mut chunk, stop, deadline)?;
        bytes.extend_from_slice(&chunk[..count]);
        if let Some(index) = bytes.windows(4).position(|window| window == b"\r\n\r\n") {
            if index + 4 > MAX_HEADER {
                return Err("bridge headers too large".into());
            }
            break index + 4;
        }
        if bytes.len() > MAX_HEADER {
            return Err("bridge headers too large".into());
        }
    };
    let header = std::str::from_utf8(&bytes[..header_end])
        .map_err(|_| "bridge headers invalid".to_owned())?;
    let mut lines = header.split("\r\n");
    let request_line = lines.next().ok_or("bridge request line missing")?;
    let mut parts = request_line.split_whitespace();
    let method = parts.next().unwrap_or_default().to_owned();
    let path = parts.next().unwrap_or_default().to_owned();
    if parts.next() != Some("HTTP/1.1") || parts.next().is_some() || !path.starts_with('/') {
        return Err("bridge request line invalid".into());
    }
    let mut headers: Vec<(String, String)> = Vec::new();
    let mut length = None;
    for line in lines.filter(|line| !line.is_empty()) {
        let (name, value) = line.split_once(':').ok_or("bridge header invalid")?;
        if name.is_empty()
            || name
                .chars()
                .any(|character| character.is_whitespace() || character.is_control())
        {
            return Err("bridge header name invalid".into());
        }
        if name.eq_ignore_ascii_case("transfer-encoding") {
            return Err("bridge transfer encoding unsupported".into());
        }
        let value = value.trim();
        if name.eq_ignore_ascii_case("content-length") {
            if length.is_some() {
                return Err("bridge content length repeated".into());
            }
            length = Some(
                value
                    .parse::<usize>()
                    .map_err(|_| "bridge content length invalid")?,
            );
        }
        if name.eq_ignore_ascii_case("authorization")
            && headers
                .iter()
                .any(|(existing, _)| existing.eq_ignore_ascii_case(name))
        {
            return Err("bridge authorization repeated".into());
        }
        headers.push((name.to_owned(), value.to_owned()));
    }
    let length = match method.as_str() {
        "GET" | "DELETE" => length.unwrap_or(0),
        _ => length.ok_or("bridge content length missing")?,
    };
    if length > MAX_BODY {
        return Err("bridge body too large".into());
    }
    let mut body = bytes[header_end..].to_vec();
    if body.len() > length {
        return Err("bridge body exceeds content length".into());
    }
    while body.len() < length {
        let remaining = (length - body.len()).min(chunk.len());
        let count = read(stream, &mut chunk[..remaining], stop, deadline)?;
        body.extend_from_slice(&chunk[..count]);
    }
    Ok(Request {
        method,
        path,
        headers,
        body,
    })
}

fn read(
    stream: &mut TcpStream,
    chunk: &mut [u8],
    stop: &AtomicBool,
    deadline: Instant,
) -> Result<usize, String> {
    loop {
        if stop.load(Ordering::Acquire) {
            return Err("bridge is closed".into());
        }
        if Instant::now() >= deadline {
            return Err("bridge request read timed out".into());
        }
        match stream.read(chunk) {
            Ok(0) => return Err("bridge request closed".into()),
            Ok(count) => return Ok(count),
            Err(error)
                if matches!(
                    error.kind(),
                    std::io::ErrorKind::WouldBlock
                        | std::io::ErrorKind::TimedOut
                        | std::io::ErrorKind::Interrupted
                ) => {}
            Err(error) => return Err(format!("bridge read failed: {error}")),
        }
    }
}

pub(super) fn respond(stream: &mut TcpStream, result: Result<Value, String>) {
    let status = if result.is_ok() {
        "200 OK"
    } else {
        "400 Bad Request"
    };
    let body = match result {
        Ok(value) => value,
        Err(error) => json!({"error": error}),
    };
    respond_with_status(stream, status, "", Some(body));
}

pub(super) fn respond_with_status(
    stream: &mut TcpStream,
    status: &str,
    headers: &str,
    body: Option<Value>,
) {
    let _ = stream.set_write_timeout(Some(Duration::from_secs(2)));
    let content_type = if body.is_some() {
        "Content-Type: application/json\r\n"
    } else {
        ""
    };
    let body = body.map(|value| value.to_string()).unwrap_or_default();
    let header = format!(
        "HTTP/1.1 {status}\r\n{headers}{content_type}Content-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    let _ = stream.write_all(header.as_bytes());
    let _ = stream.write_all(body.as_bytes());
    let _ = stream.shutdown(Shutdown::Both);
}
