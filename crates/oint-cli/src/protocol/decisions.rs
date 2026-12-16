use super::*;

pub(super) fn permission_scopes() -> Vec<PermissionOption> {
    [
        ("turn", "允许本轮", "allow_once"),
        ("session", "允许本会话", "allow_session"),
        ("deny", "拒绝", "reject_once"),
    ]
    .into_iter()
    .map(|(id, label, kind)| PermissionOption {
        id: id.into(),
        label: label.into(),
        kind: Some(kind.into()),
    })
    .collect()
}

pub(super) fn codex_options(params: &mut Value) -> Vec<PermissionOption> {
    if params["availableDecisions"]
        .as_array()
        .is_none_or(Vec::is_empty)
    {
        params["availableDecisions"] = if params["options"].is_array() {
            params["options"].clone()
        } else {
            json!(["accept", "acceptForSession", "decline", "cancel"])
        };
    }
    params["availableDecisions"]
        .as_array()
        .into_iter()
        .flatten()
        .enumerate()
        .filter_map(|(index, candidate)| {
            let name = candidate.as_str().or_else(|| string(candidate, "id"));
            let (label, kind) = match name {
                Some("accept") => ("允许这次", "allow_once"),
                Some("acceptForSession") => ("允许本会话", "allow_session"),
                Some("decline") => ("拒绝", "reject_once"),
                Some("cancel") => ("停止此次请求", "cancel"),
                None if candidate.get("acceptWithExecpolicyAmendment").is_some() => {
                    ("允许并记住命令规则", "allow_always")
                }
                None if candidate.get("applyNetworkPolicyAmendment").is_some() => {
                    if candidate
                        .pointer("/applyNetworkPolicyAmendment/networkPolicyAmendment/action")
                        == Some(&json!("deny"))
                    {
                        ("禁止并记住网络规则", "reject_always")
                    } else {
                        ("允许并记住网络规则", "allow_always")
                    }
                }
                _ => return None,
            };
            Some(PermissionOption {
                id: index.to_string(),
                label: label.into(),
                kind: Some(kind.into()),
            })
        })
        .collect()
}

pub(super) fn codex_decision(
    approval: &Approval,
    decision: &ApprovalDecision,
) -> Result<Value, ProtocolError> {
    if approval.kind == "elicitation" {
        return elicitation::response(&approval.input, decision);
    }
    if approval.kind == "question" {
        let questions = approval.input["questions"]
            .as_array()
            .ok_or(ProtocolError::InvalidApproval)?;
        let replies = match decision {
            ApprovalDecision::Respond(answers) if answers.len() == questions.len() => Some(answers),
            ApprovalDecision::Cancel | ApprovalDecision::Deny => None,
            _ => return Err(ProtocolError::InvalidApproval),
        };
        let mut result = json!({"answers":{}});
        for (index, question) in questions.iter().enumerate() {
            let id = string(question, "id").ok_or(ProtocolError::InvalidApproval)?;
            let answers: Vec<_> = replies
                .map(|items| items[index].clone())
                .unwrap_or_default();
            result["answers"][id] = json!({"answers":answers});
        }
        return Ok(result);
    }
    if approval.kind == "permissions" {
        let scope = match decision {
            ApprovalDecision::Allow => Some("turn"),
            ApprovalDecision::Select(id) if matches!(id.as_str(), "session" | "turn") => {
                Some(id.as_str())
            }
            _ => None,
        };
        let granted = if scope.is_some() && approval.input["permissions"].is_object() {
            approval.input["permissions"].clone()
        } else {
            json!({})
        };
        return Ok(json!({"permissions":granted,"scope":scope.unwrap_or("turn")}));
    }
    let value = match decision {
        ApprovalDecision::Select(id) => {
            let index: usize = id.parse().map_err(|_| ProtocolError::InvalidApproval)?;
            let candidate = approval.input["availableDecisions"]
                .get(index)
                .ok_or(ProtocolError::InvalidApproval)?;
            candidate.get("id").unwrap_or(candidate).clone()
        }
        ApprovalDecision::Cancel => json!("cancel"),
        ApprovalDecision::Deny => json!("decline"),
        _ => return Err(ProtocolError::InvalidApproval),
    };
    Ok(json!({"decision":value}))
}
