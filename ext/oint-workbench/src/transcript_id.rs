const NATIVE_MESSAGE_PREFIX: &str = "nsh-native:";
const INVALID_MESSAGE_ID: &str = "原生消息标识无效";

#[derive(Debug)]
pub(crate) struct NativeMessageId {
    pub owner: String,
    pub backend: String,
    pub agent: String,
    pub message: String,
}

/// Decodes `"nsh-native:" + encodeURIComponent(JSON.stringify([owner, backend, agent, messageId]))`.
pub(crate) fn parse(id: &str) -> Result<Option<NativeMessageId>, String> {
    let Some(encoded) = id.strip_prefix(NATIVE_MESSAGE_PREFIX) else {
        return Ok(None);
    };
    let bytes = percent_decode(encoded).ok_or_else(|| INVALID_MESSAGE_ID.to_owned())?;
    let parts: Vec<String> =
        serde_json::from_slice(&bytes).map_err(|_| INVALID_MESSAGE_ID.to_owned())?;
    let parts: [String; 4] = parts
        .try_into()
        .map_err(|_| INVALID_MESSAGE_ID.to_owned())?;
    let [owner, backend, agent, message] = parts;
    Ok(Some(NativeMessageId {
        owner,
        backend,
        agent,
        message,
    }))
}

/// Matches JS `decodeURIComponent`: `%XX` bytes plus literal UTF-8, rejecting malformed escapes.
fn percent_decode(input: &str) -> Option<Vec<u8>> {
    fn hex(byte: u8) -> Option<u8> {
        match byte {
            b'0'..=b'9' => Some(byte - b'0'),
            b'a'..=b'f' => Some(byte - b'a' + 10),
            b'A'..=b'F' => Some(byte - b'A' + 10),
            _ => None,
        }
    }

    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' {
            let hi = hex(*bytes.get(index + 1)?)?;
            let lo = hex(*bytes.get(index + 2)?)?;
            out.push((hi << 4) | lo);
            index += 3;
        } else {
            out.push(bytes[index]);
            index += 1;
        }
    }
    std::str::from_utf8(&out).ok()?;
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_uri_encoded_json_identity_and_leaves_plain_ids_alone() {
        assert!(parse("message-1").unwrap().is_none());
        let json = serde_json::to_string(&serde_json::json!([
            "owner-1",
            "claude",
            "子代理🐱",
            "msg\"\\+%/🐱"
        ]))
        .unwrap();
        // Simulate encodeURIComponent: encode everything except unreserved characters.
        let mut encoded = String::new();
        for byte in json.as_bytes() {
            if byte.is_ascii_alphanumeric()
                || matches!(
                    *byte,
                    b'-' | b'_' | b'.' | b'!' | b'~' | b'*' | b'\'' | b'(' | b')'
                )
            {
                encoded.push(*byte as char);
            } else {
                encoded.push_str(&format!("%{byte:02X}"));
            }
        }
        let parts = parse(&format!("{NATIVE_MESSAGE_PREFIX}{encoded}"))
            .unwrap()
            .expect("native prefix");
        assert_eq!(parts.owner, "owner-1");
        assert_eq!(parts.backend, "claude");
        assert_eq!(parts.agent, "子代理🐱");
        assert_eq!(parts.message, "msg\"\\+%/🐱");
        // Raw `+` must stay `+` (not form-urlencoded space) and lowercase hex is accepted.
        let raw = parse(&format!(
            "{NATIVE_MESSAGE_PREFIX}%5B%22a%2Bb%22,%22b%22,%22c%22,%22d%22%5D"
        ))
        .unwrap()
        .unwrap();
        assert_eq!(raw.owner, "a+b");
    }

    #[test]
    fn rejects_malformed_escapes_json_and_identity_shapes() {
        for id in [
            "nsh-native:",
            "nsh-native:%",
            "nsh-native:%2",
            "nsh-native:%ZZ",
            "nsh-native:%FF",
            "nsh-native:%E0%A4%A",
            "nsh-native:not-json",
            "nsh-native:%7B%7D",
            "nsh-native:[%22a%22,%22b%22,%22c%22]",
            "nsh-native:[%22a%22,%22b%22,%22c%22,%22d%22,%22e%22]",
            "nsh-native:[%22a%22,%22b%22,%22c%22,42]",
            "nsh-native:[%22a%22,%22b%22,%22c%22,null]",
        ] {
            assert_eq!(parse(id).unwrap_err(), INVALID_MESSAGE_ID, "{id}");
        }
    }
}
