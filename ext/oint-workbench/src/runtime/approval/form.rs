use super::*;
use crate::dto::ApprovalField;
use oint_cli::protocol::elicitation;

pub(super) fn parse(input: &Value) -> elicitation::ElicitationForm {
    let mut form = elicitation::form(&input["requestedSchema"]);
    if !elicitation::supported_mode(input) {
        form.errors.push(format!(
            "暂不支持 Codex MCP 输入模式 {}。",
            input["mode"].as_str().unwrap_or_default()
        ));
    }
    form
}

pub(super) fn questions(form: &elicitation::ElicitationForm) -> Vec<ApprovalQuestion> {
    form.questions
        .iter()
        .map(|question| {
            let field = &question.field;
            ApprovalQuestion {
                id: question.id.clone(),
                label: question.label.clone(),
                description: question.description.clone().unwrap_or_default(),
                options: question
                    .options
                    .iter()
                    .map(|option| choice(&option.id, &option.label))
                    .collect(),
                required: field.required,
                multiple: field.kind == "string_array",
                secret: false,
                initial: String::new(),
                initial_values: question.initial(),
                field: Some(ApprovalField {
                    kind: field.kind.clone(),
                    has_options: field.has_options,
                    minimum: field.minimum,
                    maximum: field.maximum,
                    min_length: field.min_length.map(|limit| limit as f64),
                    max_length: field.max_length.map(|limit| limit as f64),
                    min_items: field.min_items.map(|limit| limit as f64),
                    max_items: field.max_items.map(|limit| limit as f64),
                    format: field.format.clone(),
                }),
            }
        })
        .collect()
}
