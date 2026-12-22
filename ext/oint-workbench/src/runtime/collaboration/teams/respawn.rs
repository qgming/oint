use super::*;
use crate::runtime::collaboration::delegation::{initialize_workspace, prepare_agent};

#[cfg(test)]
mod tests;

pub(super) struct Prepared {
    pub agent: Agent,
    pub participant: oint_core::Participant,
    pub replaced: String,
    pub brief: String,
    pub channel: String,
}

pub(super) fn prepare(actor: &mut Actor, group: &Group, input: &Value) -> Result<Prepared, String> {
    let name = text(input, "name", 256)?;
    let old = member(group, &name)?;
    if old == group.root {
        return Err("不能重建 coordinator".into());
    }
    if group.agents.len() >= 128 {
        return Err("协作会话数量达到上限".into());
    }
    if group.posts.len() >= 4_000 {
        return Err("蜂群看板消息数量已达到容量上限".into());
    }
    let old_agent = group.find(&old).ok_or("成员不存在")?;
    let current = session(actor, &old)?;
    let requested = {
        let brief = optional(input, "brief", 48 * 1024)?;
        if brief.is_empty() {
            optional(input, "prompt", 48 * 1024)?
        } else {
            brief
        }
    };
    let channel = optional(input, "channel", 64)?;
    let open = group
        .board
        .iter()
        .filter(|card| card.owner == old && card.status != "completed")
        .map(|card| format!("- {}：{}", card.subject, card.description))
        .collect::<Vec<_>>()
        .join("\n");
    let brief = if requested.is_empty() {
        if open.is_empty() {
            format!(
                "已重建成员 {}，请先用 oint_board_read 查看近期蜂群看板上下文并继续协作。",
                old_agent.name
            )
        } else {
            format!(
                "已重建成员 {}，请继续跟进以下未完成任务并使用 oint_board_post 汇报：\n{}",
                old_agent.name, open
            )
        }
    } else {
        requested
    };
    if brief.len() > MAX_INPUT {
        return Err("重建简报超过 64 KiB，请提供简短 brief".into());
    }
    let mut configuration = input.clone();
    if configuration.get("cli").is_none_or(Value::is_null) {
        configuration["cli"] = json!(current.backend.as_str());
    }
    if configuration.get("workspace").is_none_or(Value::is_null) {
        configuration["workspace"] = json!(
            old_agent
                .workspace
                .as_ref()
                .map_or("shared", |workspace| workspace.mode.as_str())
        );
    }
    let role = {
        let requested_role = optional(input, "role", 32)?;
        if requested_role.is_empty() {
            if old_agent.role.is_empty() {
                "worker".to_owned()
            } else {
                old_agent.role.clone()
            }
        } else {
            validate_role(&requested_role)?
        }
    };
    let group_tag = {
        let requested_group = optional(input, "group", 64)?;
        if requested_group.is_empty() {
            old_agent.group.clone()
        } else {
            validate_group_tag(&requested_group)?
        }
    };
    let (mut agent, participant) = prepare_agent(
        actor,
        group,
        &group.root,
        &configuration,
        "cli",
        true,
        Some(old_agent.name.clone()),
    )?;
    agent.role = role;
    agent.group = group_tag;
    if configuration["workspace"] == "worktree" {
        agent.cwd.clone_from(&old_agent.cwd);
    }
    initialize_workspace(actor, &configuration, &mut agent)?;
    Ok(Prepared {
        agent,
        participant,
        replaced: old,
        brief,
        channel,
    })
}
