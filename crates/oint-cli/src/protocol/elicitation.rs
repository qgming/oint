use super::*;

mod schema;
#[cfg(test)]
mod tests;
mod values;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ElicitationOption {
    pub id: String,
    pub label: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ElicitationField {
    pub kind: String,
    pub required: bool,
    pub default: Option<Value>,
    pub has_options: bool,
    pub minimum: Option<f64>,
    pub maximum: Option<f64>,
    pub min_length: Option<usize>,
    pub max_length: Option<usize>,
    pub min_items: Option<usize>,
    pub max_items: Option<usize>,
    pub format: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ElicitationQuestion {
    pub id: String,
    pub label: String,
    pub description: Option<String>,
    pub options: Vec<ElicitationOption>,
    pub field: ElicitationField,
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ElicitationForm {
    pub questions: Vec<ElicitationQuestion>,
    pub errors: Vec<String>,
}

pub use schema::form;
pub use values::{content, validate};

pub fn is_permission(params: &Value) -> bool {
    let meta = &params["_meta"];
    supported_mode(params)
        && params["mode"] != "url"
        && meta["codex_requires_user_input"] != true
        && params
            .pointer("/requestedSchema/type")
            .and_then(Value::as_str)
            == Some("object")
        && params
            .pointer("/requestedSchema/properties")
            .and_then(Value::as_object)
            .is_some_and(serde_json::Map::is_empty)
        && (meta["codex_request_type"].as_str() == Some("approval_request")
            || meta["codex_approval_kind"].as_str() == Some("mcp_tool_call"))
}

pub fn supported_mode(params: &Value) -> bool {
    params.get("mode").is_none_or(|mode| {
        mode.is_null()
            || matches!(
                mode.as_str(),
                Some("" | "form" | "openai/form" | "openaiForm" | "url")
            )
    })
}

pub(super) fn response(
    params: &Value,
    decision: &ApprovalDecision,
) -> Result<Value, ProtocolError> {
    let url = params["mode"] == "url";
    let (action, content) = match decision {
        ApprovalDecision::Cancel => ("cancel", Value::Null),
        ApprovalDecision::Deny => ("decline", Value::Null),
        ApprovalDecision::Allow if url => ("accept", Value::Null),
        ApprovalDecision::Allow
            if is_permission(params) && form(&params["requestedSchema"]).errors.is_empty() =>
        {
            ("accept", json!({}))
        }
        ApprovalDecision::Elicit(answers) if !url && supported_mode(params) => {
            validate(&params["requestedSchema"], answers)
                .map_err(|_| ProtocolError::InvalidApproval)?;
            ("accept", answers.clone())
        }
        _ => return Err(ProtocolError::InvalidApproval),
    };
    Ok(json!({"action":action,"content":content,"_meta":null}))
}
