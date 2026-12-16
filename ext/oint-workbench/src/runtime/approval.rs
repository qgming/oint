use super::{ApprovalAnswer, ApprovalChoice, ApprovalQuestion, ApprovalView};
use oint_cli::{ApprovalDecision, protocol::PermissionOption};
use serde_json::Value;

#[path = "approval/form.rs"]
mod form;
#[cfg(test)]
#[path = "approval/tests.rs"]
mod tests;

pub(super) struct PendingApproval {
    pub request_id: String,
    choices: Vec<ApprovalChoice>,
    options: Vec<PermissionOption>,
    questions: Vec<ApprovalQuestion>,
    form: Option<oint_cli::protocol::elicitation::ElicitationForm>,
    url: String,
}

fn choice(id: &str, label: &str) -> ApprovalChoice {
    ApprovalChoice {
        id: id.into(),
        label: label.into(),
    }
}

fn questions(input: &Value) -> Vec<ApprovalQuestion> {
    if matches!(input["method"].as_str(), Some("input" | "editor")) {
        return vec![ApprovalQuestion {
            id: "input".into(),
            label: input["placeholder"].as_str().unwrap_or("请输入回答").into(),
            description: String::new(),
            options: vec![],
            required: true,
            multiple: false,
            secret: false,
            initial: input["prefill"].as_str().unwrap_or_default().into(),
            initial_values: Some(vec![input["prefill"].as_str().unwrap_or_default().into()]),
            field: None,
        }];
    }
    input
        .get("questions")
        .or_else(|| input.pointer("/input/questions"))
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .enumerate()
        .map(|(index, question)| ApprovalQuestion {
            id: question["id"]
                .as_str()
                .map(str::to_owned)
                .unwrap_or_else(|| index.to_string()),
            label: question["question"]
                .as_str()
                .or_else(|| question["header"].as_str())
                .unwrap_or("请输入回答")
                .into(),
            description: question["description"].as_str().unwrap_or_default().into(),
            options: question["options"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|option| {
                    let label = option["label"].as_str()?;
                    Some(choice(option["id"].as_str().unwrap_or(label), label))
                })
                .collect(),
            required: question["required"] != false,
            multiple: question["multiSelect"] == true,
            secret: question["isSecret"] == true,
            initial: String::new(),
            initial_values: None,
            field: None,
        })
        .collect()
}

impl PendingApproval {
    pub(super) fn new(
        request_id: String,
        kind: &str,
        input: &Value,
        options: Vec<PermissionOption>,
    ) -> Self {
        let mut questions_view = Vec::new();
        let mut elicitation = None;
        let url = if kind == "elicitation" && input["mode"] == "url" {
            input["url"].as_str().unwrap_or_default().to_owned()
        } else {
            String::new()
        };
        let choices = match kind {
            "decision" | "select" | "permissions" => {
                let mut choices = Vec::new();
                for (index, option) in options.iter().enumerate() {
                    let scope = match option.kind.as_deref() {
                        Some("allow_once") => "允许这次",
                        Some("allow_session") => "允许本会话",
                        Some("allow_always") => "始终允许",
                        Some("reject_once") => "拒绝",
                        Some("reject_always") => "始终拒绝",
                        Some("select" | "cancel") => "",
                        _ => continue,
                    };
                    let label = if option.label.is_empty() {
                        scope
                    } else {
                        &option.label
                    };
                    let label = if kind == "decision"
                        && input.get("toolCall").is_some()
                        && label != scope
                        && !scope.is_empty()
                    {
                        format!("{scope}（{label}）")
                    } else {
                        label.to_owned()
                    };
                    choices.push(choice(&index.to_string(), &label));
                }
                if !options
                    .iter()
                    .any(|option| option.kind.as_deref() == Some("cancel"))
                {
                    choices.push(choice("cancel", "取消"));
                }
                choices
            }
            "question" => {
                questions_view = questions(input);
                let mut actions = vec![];
                if !questions_view.is_empty() {
                    actions.push(choice("submit", "提交"));
                }
                actions.push(choice("cancel", "取消"));
                actions
            }
            "elicitation" => {
                if input["mode"] != "url" {
                    let parsed = form::parse(input);
                    questions_view = form::questions(&parsed);
                    elicitation = Some(parsed);
                }
                vec![
                    choice("accept", "提交"),
                    choice("decline", "拒绝"),
                    choice("cancel", "取消"),
                ]
            }
            _ => vec![choice("allow", "允许"), choice("deny", "拒绝")],
        };
        Self {
            request_id,
            choices,
            options,
            questions: questions_view,
            form: elicitation,
            url,
        }
    }

    pub(super) fn view(&self, item: oint_core::Approval) -> ApprovalView {
        ApprovalView {
            id: item.id,
            session_id: item.session_id,
            source_name: String::new(),
            turn_id: item.turn_id,
            summary: item.summary,
            choices: self.choices.clone(),
            questions: self.questions.clone(),
            form: self.form.is_some(),
            form_errors: self
                .form
                .as_ref()
                .map(|form| form.errors.clone())
                .unwrap_or_default(),
            url: self.url.clone(),
        }
    }

    pub(super) fn resolve(
        &self,
        answer: ApprovalAnswer,
    ) -> Result<(ApprovalDecision, bool), String> {
        if !self.choices.iter().any(|choice| choice.id == answer.choice) {
            return Err("选项无效或已失效".into());
        }
        Ok(match answer.choice.as_str() {
            "allow" => (ApprovalDecision::Allow, true),
            "deny" | "decline" => (ApprovalDecision::Deny, false),
            "cancel" => (ApprovalDecision::Cancel, false),
            "submit" => {
                let values: Vec<Vec<String>> = if answer.form_answers.is_empty() {
                    answer
                        .answers
                        .into_iter()
                        .map(|answer| vec![answer])
                        .collect()
                } else {
                    answer
                        .form_answers
                        .into_iter()
                        .map(Option::unwrap_or_default)
                        .collect()
                };
                if values.len() != self.questions.len() {
                    return Err("请回答所有问题".into());
                }
                for (question, values) in self.questions.iter().zip(&values) {
                    if question.required
                        && (values.is_empty()
                            || values.iter().all(|value| value.trim().is_empty())
                                && !question
                                    .options
                                    .iter()
                                    .any(|option| values.contains(&option.id)))
                    {
                        return Err(format!("{}：必填", question.label));
                    }
                }
                (ApprovalDecision::Respond(values), true)
            }
            "accept" => {
                if let Some(form) = &self.form {
                    (
                        ApprovalDecision::Elicit(oint_cli::protocol::elicitation::content(
                            form,
                            &answer.form_answers,
                        )?),
                        true,
                    )
                } else {
                    (ApprovalDecision::Allow, true)
                }
            }
            index => {
                let option = index
                    .parse::<usize>()
                    .ok()
                    .and_then(|index| self.options.get(index))
                    .ok_or("选项已失效")?;
                let allowed = matches!(
                    option.kind.as_deref(),
                    Some("allow_once" | "allow_session" | "allow_always" | "select")
                );
                (ApprovalDecision::Select(option.id.clone()), allowed)
            }
        })
    }
}

pub(super) fn summary(kind: &str, title: &str, input: &Value) -> String {
    let label = match title {
        "item/commandExecution/requestApproval" => "请求执行命令",
        "item/fileChange/requestApproval" => "请求修改文件",
        "item/permissions/requestApproval" => "请求额外权限",
        "item/tool/requestUserInput" | "AskUserQuestion" => "需要补充信息",
        "mcpServer/elicitation/request" => "MCP 请求输入",
        _ => title,
    };
    let mut lines = vec![label.to_owned()];
    if kind != "question" {
        for field in [
            "command",
            "cwd",
            "reason",
            "description",
            "message",
            "url",
            "grantRoot",
            "changes",
            "permissions",
            "input",
            "tool_input",
        ] {
            if let Some(value) = input.get(field).filter(|value| !value.is_null()) {
                lines.push(
                    value
                        .as_str()
                        .map(str::to_owned)
                        .unwrap_or_else(|| value.to_string()),
                );
            }
        }
        if let Some(raw) = input
            .pointer("/toolCall/rawInput")
            .filter(|value| !value.is_null())
        {
            lines.push(raw.to_string());
        }
        for decision in input["availableDecisions"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|value| value.is_object())
        {
            lines.push(decision.to_string());
        }
    }
    let mut summary = lines.join("\n");
    if summary.len() > 60 * 1024 {
        summary.truncate(summary.floor_char_boundary(60 * 1024));
        summary.push_str("\n… 请求内容过长，已截断");
    }
    summary
}
