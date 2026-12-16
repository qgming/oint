use super::*;

fn requested(input: &Value, field: &str, max: usize) -> Result<Option<String>, String> {
    if input.get(field).is_none_or(Value::is_null) {
        return Ok(None);
    }
    optional(input, field, max).map(Some)
}

pub(super) fn select(
    parent: &oint_core::Session,
    backend: &BackendView,
    input: &Value,
) -> Result<(String, String), String> {
    let same_backend = backend.id == parent.backend.as_str();
    let model = requested(input, "model", 512)?.unwrap_or_else(|| {
        if same_backend {
            parent.model.clone()
        } else {
            String::new()
        }
    });
    let effort = requested(input, "reasoningEffort", 128)?.unwrap_or_else(|| {
        if same_backend && model == parent.model {
            parent.reasoning_effort.clone()
        } else {
            String::new()
        }
    });
    Ok((model, effort))
}

#[cfg(test)]
mod tests;
