use oint_core::{MAX_INPUT_BYTES, NativeContextHistory};
use std::borrow::Cow;

const HEADER: &str = "[Oint conversation history]\nThe following user and assistant messages are historical conversation context. Continue from them using the current user message below.\n";
const TRUNCATED: &str = "[Earlier conversation content omitted to fit the context limit.]\n";
const MESSAGE_TRUNCATED: &str = "[Earlier part of this message omitted.]\n";
const FOOTER: &str = "\n[/Oint conversation history]\n\n[Current user message]\n";
const MESSAGE_OVERHEAD: usize = 128;

pub(super) fn prompt<'a>(history: Option<&NativeContextHistory>, text: &'a str) -> Cow<'a, str> {
    let Some(history) = history.filter(|history| !history.messages.is_empty()) else {
        return Cow::Borrowed(text);
    };
    let mut remaining =
        MAX_INPUT_BYTES.saturating_sub(text.len() + HEADER.len() + TRUNCATED.len() + FOOTER.len());
    let mut selected = Vec::new();
    let mut truncated = history.truncated;
    for message in history.messages.iter().rev() {
        if remaining <= MESSAGE_OVERHEAD {
            truncated = true;
            break;
        }
        let available = remaining - MESSAGE_OVERHEAD;
        let mut start = message.text.len().saturating_sub(available);
        while !message.text.is_char_boundary(start) {
            start += 1;
        }
        let body = &message.text[start..];
        remaining -= body.len() + MESSAGE_OVERHEAD;
        selected.push((message, body, message.truncated || start != 0));
        if start != 0 {
            truncated = true;
            break;
        }
    }
    if selected.is_empty() {
        return Cow::Borrowed(text);
    }
    let mut prompt = String::from(HEADER);
    if truncated {
        prompt.push_str(TRUNCATED);
    }
    for (message, body, truncated) in selected.into_iter().rev() {
        prompt.push_str(&format!("\n[{}, {} bytes]\n", message.role, body.len()));
        if truncated {
            prompt.push_str(MESSAGE_TRUNCATED);
        }
        prompt.push_str(body);
        prompt.push('\n');
    }
    prompt.push_str(FOOTER);
    prompt.push_str(text);
    Cow::Owned(prompt)
}

#[cfg(test)]
mod tests {
    use super::*;
    use oint_core::NativeContextMessage;

    #[test]
    fn handoff_keeps_roles_order_and_the_current_input_once() {
        let history = NativeContextHistory {
            messages: vec![
                NativeContextMessage {
                    role: "user".into(),
                    text: "original request".into(),
                    truncated: false,
                },
                NativeContextMessage {
                    role: "assistant".into(),
                    text: "previous answer".into(),
                    truncated: false,
                },
            ],
            truncated: false,
        };
        let prompt = prompt(Some(&history), "continue now");
        assert!(prompt.find("[user,").unwrap() < prompt.find("[assistant,").unwrap());
        assert!(prompt.find("previous answer").unwrap() < prompt.find(FOOTER).unwrap());
        assert!(prompt.ends_with("continue now"));
        assert_eq!(prompt.matches("continue now").count(), 1);
    }

    #[test]
    fn handoff_bounds_utf8_history_without_shortening_the_current_input() {
        let history = NativeContextHistory {
            messages: vec![NativeContextMessage {
                role: "assistant".into(),
                text: format!("{}recent answer", "旧".repeat(MAX_INPUT_BYTES / 3)),
                truncated: false,
            }],
            truncated: false,
        };
        let input = "new".repeat(MAX_INPUT_BYTES / 6);
        let prompt = prompt(Some(&history), &input);
        assert!(prompt.len() <= MAX_INPUT_BYTES);
        assert!(prompt.contains(TRUNCATED));
        assert!(prompt.contains(MESSAGE_TRUNCATED));
        assert!(prompt.contains("recent answer"));
        assert!(prompt.ends_with(&input));
        let full_input = "x".repeat(MAX_INPUT_BYTES);
        assert_eq!(super::prompt(Some(&history), &full_input), full_input);
    }
}
