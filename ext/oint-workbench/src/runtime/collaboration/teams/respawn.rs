use super::*;
use crate::runtime::collaboration::delegation::{initialize_workspace, prepare_agent};

#[cfg(test)]
mod tests;

pub(super) struct Prepared {
    pub agent: Agent,
    pub participant: oint_core::Participant,
    pub replaced: String,
    pub prompt: String,
}

pub(super) fn prepare(actor: &mut Actor, group: &Group, input: &Value) -> Result<Prepared, String> {
    let name = text(input, "name", 256)?;
    let old = member(group, &name)?;
    if old == group.root {
        return Err("不能重建 lead".into());
    }
    if group.agents.len() >= 128 {
        return Err("协作会话数量达到上限".into());
    }
    if group.mailbox.len() >= 4_000 {
        return Err("团队消息数量已达到容量上限".into());
    }
    let old_agent = group.find(&old).ok_or("成员不存在")?;
    let current = session(actor, &old)?;
    let requested = optional(input, "prompt", 48 * 1024)?;
    let open = group
        .board
        .iter()
        .filter(|card| card.owner == old && card.status != "completed")
        .map(|card| format!("- {}：{}", card.subject, card.description))
        .collect::<Vec<_>>()
        .join("\n");
    let prompt = if requested.is_empty() {
        format!(
            "[Oint 团队 / 重建成员]\n你是成员 {}，lead 的名称是 lead。前一个同名成员已离线。使用 task_list/task_update 继续。以下任务尚未完成：\n{}",
            old_agent.name, open
        )
    } else {
        requested
    };
    if prompt.len() > MAX_INPUT {
        return Err("重建提示超过 64 KiB，请提供简短 prompt".into());
    }
    let mut configuration = input.clone();
    if configuration.get("cli").is_none_or(Value::is_null) {
        configuration["cli"] = json!(current.backend.as_str());
    }
    if configuration.get("model").is_none_or(Value::is_null) {
        let model = if configuration["cli"] == current.backend.as_str() {
            current.model.as_str()
        } else {
            ""
        };
        configuration["model"] = json!(model);
    }
    if configuration
        .get("reasoningEffort")
        .is_none_or(Value::is_null)
    {
        let effort = if configuration["cli"] == current.backend.as_str()
            && configuration["model"] == current.model
        {
            current.reasoning_effort.as_str()
        } else {
            ""
        };
        configuration["reasoningEffort"] = json!(effort);
    }
    if configuration.get("workspace").is_none_or(Value::is_null) {
        configuration["workspace"] = json!(
            old_agent
                .workspace
                .as_ref()
                .map_or("shared", |workspace| workspace.mode.as_str())
        );
    }
    let (mut agent, participant) = prepare_agent(
        actor,
        group,
        &group.root,
        &configuration,
        "cli",
        true,
        Some(old_agent.name.clone()),
    )?;
    if configuration["workspace"] == "worktree" {
        agent.cwd.clone_from(&old_agent.cwd);
    }
    initialize_workspace(actor, &configuration, &mut agent)?;
    Ok(Prepared {
        agent,
        participant,
        replaced: old,
        prompt,
    })
}
