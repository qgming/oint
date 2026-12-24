use oint_cli::NativeEvent;
use oint_core::MAX_DELTA_BYTES;

pub(super) fn is_stream(event: &NativeEvent) -> bool {
    match event {
        NativeEvent::TextDelta { .. } | NativeEvent::ReasoningDelta { .. } => true,
        NativeEvent::ToolUpdate {
            input,
            output,
            status,
            append_output,
            meta,
            ..
        } => {
            *append_output
                && input.is_none()
                && output.is_some()
                && meta.is_none()
                && status == "running"
        }
        _ => false,
    }
}

fn merge(previous: &mut NativeEvent, next: &NativeEvent) -> bool {
    match (previous, next) {
        (
            NativeEvent::TextDelta {
                text: previous_text,
                source_id: previous_source,
            },
            NativeEvent::TextDelta { text, source_id },
        )
        | (
            NativeEvent::ReasoningDelta {
                text: previous_text,
                source_id: previous_source,
            },
            NativeEvent::ReasoningDelta { text, source_id },
        ) if previous_source.as_ref() == source_id.as_ref()
            && previous_text.len() + text.len() <= MAX_DELTA_BYTES =>
        {
            previous_text.push_str(text);
            true
        }
        (
            NativeEvent::ToolUpdate {
                call_id: previous_call,
                name: previous_name,
                input: previous_input,
                output: Some(previous_output),
                status: previous_status,
                append_output: true,
                meta: previous_meta,
            },
            NativeEvent::ToolUpdate {
                call_id,
                name,
                input,
                output: Some(output),
                status,
                append_output: true,
                meta,
            },
        ) if previous_call.as_str() == call_id.as_str()
            && previous_name.as_ref() == name.as_ref()
            && previous_input.is_none()
            && input.is_none()
            && previous_meta.is_none()
            && meta.is_none()
            && previous_status.as_str() == status.as_str()
            && status == "running"
            && previous_output.len() + output.len() <= MAX_DELTA_BYTES =>
        {
            previous_output.push_str(output);
            true
        }
        _ => false,
    }
}

pub(super) fn extend(buffer: &mut Vec<NativeEvent>, events: Vec<NativeEvent>) {
    for event in events {
        if buffer
            .last_mut()
            .is_some_and(|previous| merge(previous, &event))
        {
            continue;
        }
        buffer.push(event);
    }
}

pub(super) fn coalesce(events: Vec<NativeEvent>) -> Vec<NativeEvent> {
    let mut buffer = Vec::with_capacity(events.len().min(64));
    extend(&mut buffer, events);
    buffer
}

#[cfg(test)]
mod tests {
    use super::*;

    fn text_delta(text: &str, source: &str) -> NativeEvent {
        NativeEvent::TextDelta {
            text: text.into(),
            source_id: Some(source.into()),
        }
    }

    fn tool_output(call: &str, output: &str) -> NativeEvent {
        NativeEvent::ToolUpdate {
            call_id: call.into(),
            name: Some("shell".into()),
            input: None,
            output: Some(output.into()),
            status: "running".into(),
            append_output: true,
            meta: None,
        }
    }

    #[test]
    fn merges_streamed_unicode_across_many_frames_without_losing_content() {
        let mut buffered = Vec::new();
        for _ in 0..10_000 {
            extend(&mut buffered, vec![text_delta("内容🙂", "answer")]);
        }
        assert_eq!(
            buffered,
            vec![text_delta(&"内容🙂".repeat(10_000), "answer")]
        );
    }

    #[test]
    fn preserves_sources_and_lifecycle_boundaries_in_order() {
        let reasoning = NativeEvent::ReasoningDelta {
            text: "Think".into(),
            source_id: Some("reasoning".into()),
        };
        let completed = NativeEvent::TurnCompleted {
            status: oint_cli::TurnStatus::Completed,
            detail: None,
        };
        let events = coalesce(vec![
            text_delta("first", "first"),
            text_delta(" block", "first"),
            reasoning.clone(),
            text_delta("second", "second"),
            completed.clone(),
            text_delta("next turn", "second"),
        ]);
        assert_eq!(
            events,
            vec![
                text_delta("first block", "first"),
                reasoning,
                text_delta("second", "second"),
                completed,
                text_delta("next turn", "second"),
            ]
        );
        assert_eq!(
            coalesce(vec![
                text_delta("first", "first"),
                text_delta("second", "second")
            ]),
            vec![text_delta("first", "first"), text_delta("second", "second")]
        );
    }

    #[test]
    fn only_merges_running_appends_of_the_same_tool() {
        let mut replacement = tool_output("first", "replacement");
        if let NativeEvent::ToolUpdate { append_output, .. } = &mut replacement {
            *append_output = false;
        }
        let mut completed = tool_output("first", "complete");
        if let NativeEvent::ToolUpdate { status, .. } = &mut completed {
            *status = "completed".into();
        }
        let mut input = tool_output("first", "with input");
        if let NativeEvent::ToolUpdate { input, .. } = &mut input {
            *input = Some("{}".into());
        }
        assert!(is_stream(&tool_output("first", "data")));
        assert!(!is_stream(&replacement));
        assert!(!is_stream(&input));
        assert!(!is_stream(&completed));
        assert_eq!(
            coalesce(vec![
                tool_output("first", "one"),
                tool_output("first", " two"),
                tool_output("second", "other"),
                replacement.clone(),
                input.clone(),
                completed.clone(),
            ]),
            vec![
                tool_output("first", "one two"),
                tool_output("second", "other"),
                replacement,
                input,
                completed,
            ]
        );
    }

    #[test]
    fn keeps_coalesced_deltas_within_the_persistence_limit() {
        let large = text_delta(&"x".repeat(MAX_DELTA_BYTES), "answer");
        let next = text_delta("🙂", "answer");
        assert_eq!(
            coalesce(vec![large.clone(), next.clone()]),
            vec![large, next]
        );
        let large = tool_output("first", &"x".repeat(MAX_DELTA_BYTES));
        let next = tool_output("first", "🙂");
        assert_eq!(
            coalesce(vec![large.clone(), next.clone()]),
            vec![large, next]
        );
    }
}
