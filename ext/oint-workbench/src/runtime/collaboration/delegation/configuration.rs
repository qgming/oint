use super::*;

fn requested(input: &Value, field: &str, max: usize) -> Result<Option<String>, String> {
    if input.get(field).is_none_or(Value::is_null) {
        return Ok(None);
    }
    optional(input, field, max).map(Some)
}

pub(super) fn select(input: &Value) -> Result<(String, String), String> {
    let model = requested(input, "model", 512)?.unwrap_or_default();
    let effort = requested(input, "reasoningEffort", 128)?.unwrap_or_default();
    Ok((model, effort))
}

#[cfg(test)]
mod tests;
