use serde_json::Value;
use std::fmt;

/// Fatal framing errors. A decoder is poisoned after its first error.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DecodeError {
    FrameTooLarge { limit: usize },
    InvalidUtf8,
    InvalidJson { line: usize, column: usize },
    UnexpectedEof { pending_bytes: usize },
    Poisoned,
}

impl fmt::Display for DecodeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{self:?}")
    }
}
impl std::error::Error for DecodeError {}

/// LF-delimited JSON, with an optional CR before LF. The limit counts bytes on
/// the wire before LF (including CR), not decoded characters. Empty lines are
/// invalid JSON; a nonempty final frame without LF is always an EOF error.
#[derive(Debug)]
pub struct JsonlDecoder {
    pending: Vec<u8>,
    max_frame_bytes: usize,
    poisoned: bool,
}

impl JsonlDecoder {
    pub fn new(max_frame_bytes: usize) -> Self {
        Self {
            pending: Vec::new(),
            max_frame_bytes,
            poisoned: false,
        }
    }

    pub fn pending_bytes(&self) -> usize {
        self.pending.len()
    }

    pub fn push(&mut self, bytes: &[u8]) -> Result<Vec<Value>, DecodeError> {
        if self.poisoned {
            return Err(DecodeError::Poisoned);
        }
        let result = self.push_inner(bytes);
        if result.is_err() {
            self.poisoned = true;
            self.pending.clear();
        }
        result
    }

    fn push_inner(&mut self, mut bytes: &[u8]) -> Result<Vec<Value>, DecodeError> {
        let mut frames = Vec::new();
        while !bytes.is_empty() {
            let end = bytes.iter().position(|b| *b == b'\n');
            let segment = &bytes[..end.unwrap_or(bytes.len())];
            if segment.len() > self.max_frame_bytes.saturating_sub(self.pending.len()) {
                return Err(DecodeError::FrameTooLarge {
                    limit: self.max_frame_bytes,
                });
            }
            self.pending.extend_from_slice(segment);
            let Some(end) = end else { break };
            let line = self.pending.strip_suffix(b"\r").unwrap_or(&self.pending);
            std::str::from_utf8(line).map_err(|_| DecodeError::InvalidUtf8)?;
            let frame = serde_json::from_slice(line).map_err(|e| DecodeError::InvalidJson {
                line: e.line(),
                column: e.column(),
            })?;
            frames.push(frame);
            self.pending.clear();
            bytes = &bytes[end + 1..];
        }
        Ok(frames)
    }

    pub fn finish(&mut self) -> Result<(), DecodeError> {
        if self.poisoned {
            return Err(DecodeError::Poisoned);
        }
        if self.pending.is_empty() {
            return Ok(());
        }
        self.poisoned = true;
        let pending_bytes = self.pending.len();
        self.pending.clear();
        Err(DecodeError::UnexpectedEof { pending_bytes })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn every_fragmentation_boundary_unicode_crlf_and_multiple_frames() {
        let wire = "{\"text\":\"中文😀\u{2028}\u{2029}\"}\r\n{\"id\":2}\n".as_bytes();
        for split in 0..=wire.len() {
            let mut d = JsonlDecoder::new(256);
            let mut out = d.push(&wire[..split]).unwrap();
            out.extend(d.push(&wire[split..]).unwrap());
            assert_eq!(
                out,
                vec![json!({"text":"中文😀\u{2028}\u{2029}"}), json!({"id":2})]
            );
            d.finish().unwrap();
        }
        let mut d = JsonlDecoder::new(256);
        let out: Vec<_> = wire.iter().flat_map(|b| d.push(&[*b]).unwrap()).collect();
        assert_eq!(out.len(), 2);
    }

    #[test]
    fn checks_byte_limit_before_decoding_and_bounds_pending() {
        let mut d = JsonlDecoder::new(5);
        assert!(d.push(b"12345").unwrap().is_empty());
        assert_eq!(d.pending_bytes(), 5);
        assert_eq!(d.push(b"6"), Err(DecodeError::FrameTooLarge { limit: 5 }));
        assert_eq!(d.pending_bytes(), 0);
        assert_eq!(d.push(b"\n"), Err(DecodeError::Poisoned));
        let mut d = JsonlDecoder::new(5);
        assert_eq!(d.push(b"12345\n").unwrap(), vec![json!(12345)]);
        let mut d = JsonlDecoder::new(2);
        assert_eq!(
            d.push("\"中\"\n".as_bytes()),
            Err(DecodeError::FrameTooLarge { limit: 2 })
        );
    }

    #[test]
    fn rejects_utf8_json_empty_lines_and_eof_remainders() {
        assert_eq!(
            JsonlDecoder::new(20).push(b"\"\xff\"\n"),
            Err(DecodeError::InvalidUtf8)
        );
        assert!(matches!(
            JsonlDecoder::new(20).push(b"notice\n"),
            Err(DecodeError::InvalidJson { .. })
        ));
        assert!(matches!(
            JsonlDecoder::new(20).push(b"\n"),
            Err(DecodeError::InvalidJson { .. })
        ));
        for frame in [b"{}".as_slice(), b"\xc3", b"\r"] {
            let mut d = JsonlDecoder::new(20);
            d.push(frame).unwrap();
            assert_eq!(
                d.finish(),
                Err(DecodeError::UnexpectedEof {
                    pending_bytes: frame.len()
                })
            );
        }
    }
}
