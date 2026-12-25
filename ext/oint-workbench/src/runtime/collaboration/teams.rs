use super::{delegation::make_agent, dispatch::*, state::*, *};
use serde_json::json;
use std::collections::HashSet;

const MANAGEMENT: [&str; 7] = [
    "spawn",
    "shutdown",
    "pause",
    "resume",
    "respawn",
    "close",
    "set_coordinator",
];
const RESERVED_NAMES: [&str; 5] = ["coordinator", "lead", "all", "user", "watchdog"];

mod respawn;

pub(super) fn validate_role(raw: &str) -> Result<String, String> {
    match raw.trim() {
        "" | "worker" => Ok("worker".into()),
        "verifier" => Ok("verifier".into()),
        "reviewer" => Ok("reviewer".into()),
        _ => Err("role 必须是 worker、verifier 或 reviewer".into()),
    }
}

pub(super) fn validate_group_tag(raw: &str) -> Result<String, String> {
    let tag = raw.trim().trim_start_matches('@');
    if tag.is_empty() {
        return Ok(String::new());
    }
    if RESERVED_NAMES.iter().any(|r| r.eq_ignore_ascii_case(tag)) {
        return Err(format!("分组名不能使用保留词 {tag}"));
    }
    if !tag
        .chars()
        .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '_' | '-'))
    {
        return Err("分组名仅支持字母、数字、下划线和连字符".into());
    }
    Ok(tag.to_owned())
}

fn validate_member_name(raw: &str) -> Result<String, String> {
    let name = raw.trim().trim_start_matches('@');
    if name.is_empty() {
        return Err("成员名称不能为空".into());
    }
    if RESERVED_NAMES.iter().any(|r| r.eq_ignore_ascii_case(name)) {
        return Err(format!("成员名称不能是保留词 {name}"));
    }
    if !name
        .chars()
        .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '_' | '-' | '.'))
    {
        return Err(format!(
            "成员名称 {name} 仅支持字母、数字、点、下划线和连字符"
        ));
    }
    Ok(name.to_owned())
}

fn string_list(input: &Value, field: &str, max_items: usize) -> Result<Vec<String>, String> {
    match input.get(field) {
        None | Some(Value::Null) => Ok(Vec::new()),
        Some(Value::Array(values)) if values.len() <= max_items => values
            .iter()
            .map(|value| {
                value
                    .as_str()
                    .map(str::trim)
                    .filter(|s| !s.is_empty() && s.len() <= 64 && !s.contains('\0'))
                    .map(str::to_owned)
                    .ok_or_else(|| format!("{field} 元素必须是非空短文本"))
            })
            .collect(),
        _ => Err(format!("{field} 格式无效或数量过多")),
    }
}

pub(super) fn action(
    actor: &mut Actor,
    mut group: Group,
    caller: &str,
    input: &Value,
) -> Result<String, String> {
    let action = text(input, "action", 64)?;
    let coordinator = caller == group.root;
    if MANAGEMENT.contains(&action.as_str()) && !coordinator {
        return Err("只有 coordinator 可以执行此操作".into());
    }
    if !coordinator
        && !group
            .find(caller)
            .is_some_and(|agent| agent.member && !agent.stopped)
    {
        return Err("当前会话不是蜂群成员".into());
    }
    let request = optional(input, "requestId", 256)?;
    let fingerprint = input.to_string();
    if !request.is_empty()
        && let Some(receipt) = group
            .receipts
            .iter()
            .find(|item| item.caller == caller && item.request == request)
    {
        if receipt.fingerprint != fingerprint {
            return Err("同一蜂群请求 ID 已用于不同参数，不会重放".into());
        }
        return Ok(receipt.result.clone());
    }
    if !request.is_empty() && group.receipts.len() >= 2_000 {
        return Err("蜂群操作历史达到容量上限".into());
    }
    if !matches!(action.as_str(), "spawn" | "status" | "set_coordinator") && group.swarm.is_none() {
        return Err("当前会话尚未启动蜂群".into());
    }
    if group
        .swarm
        .as_ref()
        .is_some_and(|swarm| swarm.status == "closed")
        && !matches!(
            action.as_str(),
            "spawn" | "set_coordinator" | "resume" | "status" | "task_list" | "task_get"
        )
    {
        return Err(
            "蜂群已关闭；如需在当前会话继续新一轮协作，请直接 spawn 新成员或 resume 恢复蜂群"
                .into(),
        );
    }

    let mut participants = Vec::new();
    let mut stop_sessions = Vec::new();

    let result = match action.as_str() {
        "set_coordinator" => {
            let enabled = input
                .get("enabled")
                .and_then(Value::as_bool)
                .ok_or("enabled 必须是布尔值")?;
            let title = optional(input, "title", 120)?;
            let swarm = group.ensure_swarm();
            swarm.coordinator_mode = enabled;
            if !title.is_empty() {
                swarm.name = title;
            }
            if enabled && swarm.status == "closed" {
                swarm.status = "active".into();
                swarm.had_busy_worker = false;
            }
            let swarm_id = swarm.id.clone();
            let swarm_name = swarm.name.clone();
            json!({
                "swarmId": swarm_id,
                "title": swarm_name,
                "coordinatorMode": enabled,
                "text": if enabled {
                    "已开启协调者模式（仅拆解、派发与汇总，保持当前执行模式与默认模型不变）。"
                } else {
                    "已关闭协调者模式。"
                }
            })
            .to_string()
        }
        "spawn" => {
            let brief = {
                let raw = optional(input, "brief", 48 * 1024)?;
                if raw.is_empty() {
                    text(input, "prompt", 48 * 1024)?
                } else {
                    raw
                }
            };
            let title = optional(input, "title", 120)?;
            let role = validate_role(&optional(input, "role", 32)?)?;
            let mut group_tag = validate_group_tag(&optional(input, "group", 64)?)?;
            let channel = optional(input, "channel", 64)?;
            let count = match input.get("count") {
                None | Some(Value::Null) => None,
                Some(value) => {
                    let parsed = value
                        .as_u64()
                        .filter(|n| (1..=10).contains(n))
                        .ok_or("count 必须是 1 到 10 之间的整数")?;
                    Some(parsed as usize)
                }
            };

            let mut requested_names = string_list(input, "names", 10)?;
            if requested_names.is_empty() {
                let single = optional(input, "name", 64)?;
                let base = if single.is_empty() {
                    role.clone()
                } else {
                    single
                };
                if let Some(pool_size) = count
                    && pool_size > 1
                {
                    let clean_base = validate_member_name(&base)?;
                    if group_tag.is_empty() {
                        let candidate = clean_base.replace('.', "-");
                        if let Ok(tag) = validate_group_tag(&candidate) {
                            group_tag = tag;
                        }
                    }
                    for idx in 1..=pool_size {
                        requested_names.push(format!("{clean_base}-{idx}"));
                    }
                } else {
                    requested_names.push(base);
                }
            }
            let existing_members = group
                .agents
                .iter()
                .filter(|agent| agent.member && !agent.stopped)
                .count();
            if existing_members + requested_names.len() > 10 {
                return Err("活跃蜂群成员已达到上限 10（可先 shutdown 退役不需要的成员）".into());
            }
            if group.agents.len() + requested_names.len() > 128 {
                return Err("协作会话数量达到上限".into());
            }
            if group.posts.len() >= 4_000 {
                return Err("蜂群看板消息数量已达到容量上限".into());
            }

            let mut spawned_agents = Vec::new();
            let mut spawned_names = Vec::new();
            for raw_name in requested_names {
                let base = validate_member_name(&raw_name)?;
                let mut name = base.clone();
                let mut suffix = 2;
                while group.agents.iter().any(|agent| {
                    agent.member && !agent.stopped && agent.name.eq_ignore_ascii_case(&name)
                }) || spawned_names
                    .iter()
                    .any(|existing: &String| existing.eq_ignore_ascii_case(&name))
                {
                    name = format!("{base}-{suffix}");
                    suffix += 1;
                }
                let (mut agent, participant) = match make_agent(
                    actor,
                    &group,
                    &group.root,
                    input,
                    "cli",
                    true,
                    Some(name.clone()),
                ) {
                    Ok(pair) => pair,
                    Err(error) => {
                        for created in &spawned_agents {
                            let _ = workspace::cleanup(actor, created);
                        }
                        return Err(error);
                    }
                };
                agent.role = role.clone();
                agent.group = group_tag.clone();
                agent.status = "waiting".into();
                spawned_names.push(name);
                spawned_agents.push(agent);
                participants.push(participant);
            }

            {
                let swarm = group.ensure_swarm();
                swarm.status = "active".into();
                swarm.had_busy_worker = false;
                if !title.is_empty() {
                    swarm.name = title;
                }
            }
            for agent in &spawned_agents {
                group.agents.push(agent.clone());
            }
            let root = group.root.clone();
            let post = group.post_board(
                &root,
                "coordinator",
                &channel,
                "brief",
                brief,
                &spawned_names,
                &[],
            );
            let swarm_id = group.swarm.as_ref().expect("swarm exists").id.clone();
            let summary = if spawned_agents.len() == 1 {
                let first = &spawned_agents[0];
                format!(
                    "已创建蜂群成员 {}（{} · {}），简报已发布到看板 #{}。",
                    first.name, first.backend, first.role, post.seq
                )
            } else {
                format!(
                    "已批量创建 {} 名蜂群成员（{}），简报已发布到看板 #{}。",
                    spawned_agents.len(),
                    spawned_names.join(", "),
                    post.seq
                )
            };
            json!({
                "swarmId": swarm_id,
                "text": summary,
                "member": spawned_agents.first(),
                "members": spawned_agents,
                "post": post,
            })
            .to_string()
        }
        "task_create" => {
            if group.board.len() >= 1_000 {
                return Err("蜂群任务数量已达到上限".into());
            }
            let subject = text(input, "subject", 500)?;
            let description = optional(input, "description", 64 * 1024)?;
            let requested_owner = optional(input, "owner", 256)?;
            let owner = if requested_owner.is_empty() {
                String::new()
            } else {
                group.recipient(&requested_owner)?
            };
            if !coordinator && !owner.is_empty() && owner != caller {
                return Err("只有 coordinator 可以将任务指派给其他成员".into());
            }
            let blocked_by = task_ids(&group, input, "blockedBy")?;
            let card = Card {
                id: uid(),
                subject,
                description,
                owner,
                status: "pending".into(),
                result: String::new(),
                blocked_by,
            };
            let author_name = group.name(caller);
            let owner_label = if card.owner.is_empty() {
                "未指派".to_owned()
            } else {
                group.name(&card.owner)
            };
            let note = format!("创建任务「{}」（负责人：{}）", card.subject, owner_label);
            group.post_board(caller, &author_name, "general", "task", note, &[], &[]);
            let result = json!({
                "swarmId": group.swarm.as_ref().expect("swarm exists").id,
                "text": format!("已创建任务「{}」。", card.subject),
                "task": card
            })
            .to_string();
            group.board.push(card);
            result
        }
        "task_update" => {
            let id = text(input, "taskId", 256)?;
            let index = group
                .board
                .iter()
                .position(|card| card.id == id)
                .ok_or("任务不存在")?;
            let mut card = group.board[index].clone();
            if !coordinator && !card.owner.is_empty() && card.owner != caller {
                return Err("只能修改自己认领的任务".into());
            }
            if input.get("owner").is_some() {
                let owner = optional(input, "owner", 256)?;
                card.owner = if owner.is_empty() {
                    String::new()
                } else {
                    group.recipient(&owner)?
                };
                if !coordinator && !card.owner.is_empty() && card.owner != caller {
                    return Err("只有 coordinator 可以改派他人任务".into());
                }
            }
            if input.get("status").is_some() {
                let status = text(input, "status", 64)?;
                if !matches!(status.as_str(), "pending" | "in_progress" | "completed") {
                    return Err("任务状态无效".into());
                }
                card.status = status;
            }
            for dependency in task_ids(&group, input, "addBlockedBy")? {
                if dependency == card.id {
                    return Err("任务不能依赖自身".into());
                }
                if !card.blocked_by.contains(&dependency) {
                    card.blocked_by.push(dependency);
                }
            }
            if card.status != "pending"
                && card.blocked_by.iter().any(|id| {
                    !group
                        .board
                        .iter()
                        .any(|item| item.id == *id && item.status == "completed")
                })
            {
                return Err("任务仍被未完成的前置任务阻塞".into());
            }
            if input.get("result").is_some() {
                card.result = optional(input, "result", 64 * 1024)?;
            }
            group.board[index] = card.clone();
            acyclic(&group.board)?;
            let author_name = group.name(caller);
            let note = format!("更新任务「{}」→ {}", card.subject, card.status);
            group.post_board(caller, &author_name, "general", "task", note, &[], &[]);
            json!({
                "swarmId": group.swarm.as_ref().expect("swarm exists").id,
                "text": format!("任务「{}」已更新。", card.subject),
                "task": card
            })
            .to_string()
        }
        "task_list" => {
            return Ok(json!({
                "swarmId": group.swarm.as_ref().expect("swarm exists").id,
                "tasks": group.board
            })
            .to_string());
        }
        "task_get" => {
            let id = text(input, "taskId", 256)?;
            let card = group
                .board
                .iter()
                .find(|item| item.id == id)
                .ok_or("任务不存在")?;
            return Ok(json!({
                "swarmId": group.swarm.as_ref().expect("swarm exists").id,
                "task": card
            })
            .to_string());
        }
        "status" => {
            let read_seq = caller_read_seq(&group, caller);
            let unread_count = group
                .posts
                .iter()
                .filter(|post| post.seq > read_seq)
                .count();
            let recent_start = group.posts.len().saturating_sub(10);
            let enabled_clis: Vec<String> = actor
                .agent_catalog()
                .ok()
                .map(|catalog| {
                    catalog
                        .backends
                        .into_iter()
                        .filter(|backend| backend.enabled && backend.available)
                        .map(|backend| backend.id)
                        .collect()
                })
                .unwrap_or_default();
            return Ok(json!({
                "swarm": group.swarm,
                "enabledClis": enabled_clis,
                "members": group.agents.iter().filter(|agent| agent.member).collect::<Vec<_>>(),
                "tasks": group.board,
                "latestSeq": group.next_seq,
                "readSeq": read_seq,
                "unreadCount": unread_count,
                "recentPosts": &group.posts[recent_start..],
            })
            .to_string());
        }
        "shutdown" => {
            let name = text(input, "name", 256)?;
            let target = member(&group, &name)?;
            if target == group.root {
                return Err("不能关闭 coordinator".into());
            }
            let target_name = group.name(&target);
            stop_sessions = descendants(&group, &target);
            mark_stopped(&mut group, &stop_sessions, false);
            for card in &mut group.board {
                if card.owner == target && card.status != "completed" {
                    card.owner.clear();
                }
            }
            let root = group.root.clone();
            group.post_board(
                &root,
                "coordinator",
                "general",
                "system",
                format!("成员 {target_name} 已停止。"),
                &[],
                &[],
            );
            json!({"text": format!("已停止成员 {target_name}。"), "status": "stopped"}).to_string()
        }
        "pause" | "close" => {
            let members: Vec<_> = group
                .agents
                .iter()
                .filter(|agent| agent.member && !agent.stopped)
                .map(|agent| agent.id.clone())
                .collect();
            for member_id in members {
                for target in descendants(&group, &member_id) {
                    if !stop_sessions.contains(&target) {
                        stop_sessions.push(target);
                    }
                }
            }
            mark_stopped(&mut group, &stop_sessions, action == "pause");
            let minutes = if action == "close" {
                minutes(&group)
            } else {
                String::new()
            };
            let (swarm_id, status_str) = {
                let swarm = group.swarm.as_mut().expect("swarm exists");
                swarm.status = if action == "close" {
                    "closed"
                } else {
                    "paused"
                }
                .into();
                swarm.minutes = minutes.clone();
                swarm.had_busy_worker = false;
                (swarm.id.clone(), swarm.status.clone())
            };
            let root = group.root.clone();
            group.post_board(
                &root,
                "coordinator",
                "general",
                "system",
                if action == "close" {
                    "蜂群已关闭（成员已退役，看板与任务记录已保留）。".into()
                } else {
                    "蜂群已暂停。".into()
                },
                &[],
                &[],
            );
            json!({
                "swarmId": swarm_id,
                "text": if action == "close" {
                    "蜂群已关闭（当前成员已退役，看板与任务记录已保留）。后续可在同一会话随时再次 spawn 新成员开启新一轮协作。"
                } else {
                    "蜂群已暂停。"
                },
                "status": status_str,
                "minutes": minutes
            })
            .to_string()
        }
        "resume" => {
            let name = optional(input, "name", 256)?;
            if !name.is_empty()
                && group
                    .swarm
                    .as_ref()
                    .is_some_and(|swarm| swarm.status == "paused")
            {
                return Err("蜂群已暂停，请先恢复整个蜂群".into());
            }
            let target = if name.is_empty() {
                None
            } else {
                Some(member(&group, &name)?)
            };
            for agent in &mut group.agents {
                if !agent.member {
                    continue;
                }
                let should_resume = match &target {
                    Some(target_id) => agent.id == *target_id,
                    None => !agent.stopped,
                };
                if should_resume {
                    agent.stopped = false;
                    agent.status = "waiting".into();
                    agent.failed_notified = false;
                    agent.stalled_notified = false;
                    agent.last_activity_at = now();
                }
            }
            if let Some(swarm) = group.swarm.as_mut() {
                swarm.status = "active".into();
                swarm.had_busy_worker = false;
            }
            let root = group.root.clone();
            group.post_board(
                &root,
                "coordinator",
                "general",
                "system",
                if name.is_empty() {
                    "蜂群已恢复活跃。".into()
                } else {
                    format!("成员 {name} 已恢复待命。")
                },
                &[],
                &[],
            );
            json!({"text": "蜂群已恢复。", "status": "active"}).to_string()
        }
        "respawn" => {
            let prepared = respawn::prepare(actor, &group, input)?;
            let agent = prepared.agent;
            let old = prepared.replaced;
            stop_sessions = descendants(&group, &old);
            mark_stopped(&mut group, &stop_sessions, false);
            if let Some(old_agent) = group.agents.iter_mut().find(|a| a.id == old) {
                old_agent.member = false;
            }
            for card in &mut group.board {
                if card.owner == old && card.status != "completed" {
                    card.owner = agent.id.clone();
                }
            }
            let agent_name = agent.name.clone();
            let agent_clone = agent.clone();
            group.agents.push(agent);
            participants.push(prepared.participant);
            group.swarm.as_mut().expect("swarm exists").status = "active".into();
            let root = group.root.clone();
            let post = group.post_board(
                &root,
                "coordinator",
                &prepared.channel,
                "brief",
                prepared.brief,
                std::slice::from_ref(&agent_name),
                &[],
            );
            json!({
                "text": format!("已重建成员 {}，简报已发布到看板 #{}。", agent_name, post.seq),
                "member": agent_clone,
                "post": post
            })
            .to_string()
        }
        _ => return Err("不支持的蜂群操作".into()),
    };

    if !request.is_empty() {
        group.receipts.push(ActionReceipt {
            caller: caller.into(),
            request,
            fingerprint,
            result: result.clone(),
        });
    }
    commit_many(actor, group, &participants)?;
    stop(actor, &stop_sessions)?;
    Ok(result)
}

pub(super) fn board_post(
    actor: &mut Actor,
    mut group: Group,
    caller: &str,
    input: &Value,
) -> Result<String, String> {
    let coordinator = caller == group.root;
    if !coordinator
        && !group
            .find(caller)
            .is_some_and(|agent| agent.member && !agent.stopped)
    {
        return Err("当前会话不是蜂群成员，不能在看板发言".into());
    }
    if group
        .swarm
        .as_ref()
        .is_some_and(|swarm| swarm.status == "closed")
    {
        return Err("蜂群已关闭，看板为只读状态".into());
    }
    if group.posts.len() >= 4_000 {
        return Err("蜂群看板消息数量已达到容量上限".into());
    }
    let body = text(input, "text", 48 * 1024)?;
    let channel = optional(input, "channel", 64)?;
    let as_user = coordinator
        && input
            .get("asUser")
            .and_then(Value::as_bool)
            .unwrap_or(false);
    let requested_kind = optional(input, "kind", 32)?;
    let kind = if as_user {
        "user"
    } else {
        match requested_kind.as_str() {
            "" | "post" => "post",
            "status" => "status",
            "brief" => "brief",
            "task" => "task",
            "verdict" => "verdict",
            "system" if coordinator => "system",
            _ => return Err("看板消息 kind 无效".into()),
        }
    };
    let extra_mentions = string_list(input, "mentions", 16)?;
    let extra_fyi = string_list(input, "fyi", 16)?;

    if group.swarm.is_none() {
        group.ensure_swarm();
    }
    let (author_id, author_name) = if as_user {
        ("user".to_owned(), "user".to_owned())
    } else {
        (caller.to_owned(), group.name(caller))
    };
    let post = group.post_board(
        &author_id,
        &author_name,
        &channel,
        kind,
        body,
        &extra_mentions,
        &extra_fyi,
    );
    if !post.mentions.is_empty()
        && let Some(swarm) = &mut group.swarm
        && swarm.status == "paused"
    {
        swarm.status = "active".into();
        for agent in &mut group.agents {
            if agent.member && !agent.stopped && agent.status == "offline" {
                agent.status = "waiting".into();
            }
        }
    }
    let woken: Vec<String> = post.mentions.iter().map(|id| group.name(id)).collect();
    let swarm_id = group.swarm.as_ref().expect("swarm exists").id.clone();
    let latest_seq = group.next_seq;
    commit(actor, group, None)?;
    Ok(json!({
        "swarmId": swarm_id,
        "post": post,
        "latestSeq": latest_seq,
        "woken": woken,
        "text": if woken.is_empty() {
            format!("已发布到看板 #{}（未触发唤醒）。", post.seq)
        } else {
            format!("已发布到看板 #{}，将唤醒：{}。", post.seq, woken.join(", "))
        }
    })
    .to_string())
}

pub(super) fn board_read(
    actor: &mut Actor,
    mut group: Group,
    caller: &str,
    input: &Value,
) -> Result<String, String> {
    let coordinator = caller == group.root;
    if !coordinator && !group.find(caller).is_some_and(|agent| agent.member) {
        return Err("当前会话不是蜂群成员".into());
    }
    let default_since = caller_read_seq(&group, caller);
    let since_seq = match input.get("sinceSeq") {
        None | Some(Value::Null) => default_since,
        Some(value) => value.as_u64().ok_or("sinceSeq 必须是非负整数")?,
    };
    let channel = optional(input, "channel", 64)?;
    let channel = channel.trim_start_matches('#');
    let mentions_only = input
        .get("mentionsOnly")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let limit = input
        .get("limit")
        .and_then(Value::as_u64)
        .unwrap_or(30)
        .clamp(1, 100) as usize;

    let matching: Vec<BoardPost> = group
        .posts
        .iter()
        .filter(|post| post.seq > since_seq)
        .filter(|post| channel.is_empty() || post.channel.eq_ignore_ascii_case(channel))
        .filter(|post| !mentions_only || post.mentions.iter().any(|id| id == caller))
        .cloned()
        .collect();
    let has_more = matching.len() > limit;
    let posts: Vec<BoardPost> = matching.into_iter().take(limit).collect();

    let new_read_seq = if let Some(last) = posts.last() {
        last.seq
    } else if channel.is_empty() && !mentions_only {
        group.next_seq
    } else {
        default_since
    };
    let mut dirty = false;
    if coordinator {
        if let Some(swarm) = &mut group.swarm
            && new_read_seq > swarm.coordinator_read_seq
        {
            swarm.coordinator_read_seq = new_read_seq;
            dirty = true;
        }
    } else if let Some(agent) = group.find_mut(caller)
        && new_read_seq > agent.last_read_seq
    {
        agent.last_read_seq = new_read_seq;
        dirty = true;
    }
    let swarm_id = group
        .swarm
        .as_ref()
        .map(|swarm| swarm.id.clone())
        .unwrap_or_default();
    let latest_seq = group.next_seq;
    if dirty {
        commit(actor, group, None)?;
    }
    Ok(json!({
        "swarmId": swarm_id,
        "posts": posts,
        "latestSeq": latest_seq,
        "readSeq": new_read_seq,
        "hasMore": has_more,
    })
    .to_string())
}

pub(super) fn caller_read_seq(group: &Group, caller: &str) -> u64 {
    if caller == group.root {
        group
            .swarm
            .as_ref()
            .map_or(0, |swarm| swarm.coordinator_read_seq)
    } else {
        group.find(caller).map_or(0, |agent| agent.last_read_seq)
    }
}

pub(super) fn build_wake_prompt(
    group: &Group,
    target_id: &str,
    is_first_wake: bool,
    unread_posts: &[&BoardPost],
) -> String {
    let mut out = String::new();
    let is_coordinator = target_id == group.root;
    let roster: Vec<String> = group
        .agents
        .iter()
        .filter(|a| a.member && !a.stopped)
        .map(|a| {
            let role = if a.role.is_empty() { "worker" } else { &a.role };
            if a.group.is_empty() {
                format!("@{}[{role}/{}]", a.name, a.backend)
            } else {
                format!("@{}[{role}/{} #{}]", a.name, a.backend, a.group)
            }
        })
        .collect();

    if is_coordinator {
        out.push_str("[Oint 蜂群唤醒 / swarm wake]\n");
        out.push_str("这不是用户直接输入，而是蜂群看板的增量唤醒。请根据以下最新动态决定下一步协调、验收或总结。\n");
        if !roster.is_empty() {
            out.push_str(&format!("活跃成员：{}\n", roster.join(" ")));
        }
    } else if let Some(agent) = group.find(target_id) {
        let role = if agent.role.is_empty() {
            "worker"
        } else {
            agent.role.as_str()
        };
        if is_first_wake {
            out.push_str(&format!(
                "[Oint 蜂群成员入职 / swarm member onboarding]\n你是蜂群成员 @{}（角色：{}，CLI：{}）。\n",
                agent.name, role, agent.backend
            ));
            match role {
                "verifier" => {
                    out.push_str(
                        "职责边界（严格遵守）：你是独立对抗验证者，只做代码审查、运行测试与复现验证，严禁直接修改业务实现代码。验证完成后用 oint_board_post 发布 kind=\"verdict\" 的 [PASS] 或 [REJECT] 结论，列出实际执行的命令与证据，并 @修改作者 和 @coordinator。\n",
                    );
                }
                "reviewer" => {
                    out.push_str(
                        "职责边界：你负责审查设计、边界条件与风险。审查完成后用 oint_board_post 发布结构化结论，并 @相关成员 或 @coordinator。\n",
                    );
                }
                _ => {
                    out.push_str(
                        "协作规则：按简报推进你的独立工作面；完成或遇阻时用 oint_board_post 发布简洁交接并 @下一环成员或 @coordinator；仅作知会请用 `fyi @成员`（不唤醒）。无需调用任何等待工具——本轮结束后会自动零开销休眠，有新 @mention 时 Oint 会再次唤醒你。\n",
                    );
                }
            }
            if !roster.is_empty() {
                out.push_str(&format!("当前蜂群成员：{}\n", roster.join(" ")));
            }
        } else {
            out.push_str(&format!(
                "[Oint 蜂群唤醒 / swarm wake]\n你是蜂群成员 @{}（角色：{}）。以下是自上次已读以来看板的新动态（含 @你 的消息）。处理完毕后用 oint_board_post 交接即可停下等待下次唤醒。\n",
                agent.name, role
            ));
        }
    }

    out.push_str("\n--- 蜂群共享看板增量 ---\n");
    for post in unread_posts {
        let mark = if post.mentions.iter().any(|id| id == target_id) {
            " [MENTIONED]"
        } else {
            ""
        };
        let snippet: String = post.text.chars().take(4_000).collect();
        out.push_str(&format!(
            "#{} [#{}][{}] {}:{}\n{}\n\n",
            post.seq, post.channel, post.kind, post.author_name, mark, snippet
        ));
    }
    out
}

pub(crate) fn activate_coordinator(
    actor: &mut Actor,
    session_id: &str,
    title: Option<&str>,
) -> Result<(), String> {
    let root = actor.groups.root_of(session_id);
    if root != session_id {
        return Ok(());
    }
    let mut group = actor.groups.snapshot(&root).unwrap_or_else(|| Group {
        root: root.clone(),
        ..Group::default()
    });
    let swarm = group.ensure_swarm();
    swarm.coordinator_mode = true;
    swarm.status = "active".into();
    swarm.had_busy_worker = false;
    if let Some(name) = title.map(str::trim).filter(|s| !s.is_empty())
        && swarm.name.starts_with("swarm-")
    {
        swarm.name = name.chars().take(60).collect();
    }
    commit(actor, group, None)
}

pub(super) fn swarm_prompt_prefix(
    group: &Group,
    session_id: &str,
    enabled_backends: &[String],
    access: &crate::runtime::toolbox::Access,
) -> Option<String> {
    let swarm = group.swarm.as_ref()?;
    let manage = access.enabled("oint_swarm");
    let read = access.enabled("oint_board_read");
    let post = access.enabled("oint_board_post");
    if swarm.status == "closed" || !(manage || read || post) {
        return None;
    }
    let active_members: Vec<&Agent> = group
        .agents
        .iter()
        .filter(|a| a.member && !a.stopped)
        .collect();
    if session_id == group.root {
        if !swarm.coordinator_mode && active_members.is_empty() {
            return None;
        }
        let mut lines = Vec::new();
        lines.push("<swarm_context>".to_owned());
        if !swarm.name.is_empty() {
            lines.push(format!("当前蜂群：{}（{}）", swarm.name, swarm.status));
        }
        lines.push(r#"通过 oint_tools {"op":"describe","group":"swarm"} 查看可用操作，调用时使用 op=call、tool 和 input。"#.into());
        if manage {
            if !enabled_backends.is_empty() {
                lines.push(format!(
                    "可派遣 CLI（仅限这些）：{}。",
                    enabled_backends.join(", ")
                ));
            }
            if swarm.coordinator_mode {
                lines.push(r#"你是协调者。需要并行协作时，按文件边界拆分独立任务，用 oint_tools {"op":"call","tool":"oint_swarm","input":{"action":"spawn","name":"worker","brief":"..."}} 拉起成员。沿用 CLI 默认模型。"#.into());
            } else {
                lines.push("可用 oint_swarm 管理活跃成员。".into());
            }
        }
        if post {
            lines.push("用 oint_board_post 通过 @成员、@分组、@all 派发任务或唤醒待命成员；fyi @成员 仅知会。".into());
        }
        if !active_members.is_empty() {
            let roster = active_members
                .iter()
                .map(|a| {
                    let role = if a.role.is_empty() { "worker" } else { &a.role };
                    if a.group.is_empty() {
                        format!("@{}({role}/{}/{})", a.name, a.backend, a.status)
                    } else {
                        format!(
                            "@{}({role}/{}/#{}/{})",
                            a.name, a.backend, a.group, a.status
                        )
                    }
                })
                .collect::<Vec<_>>()
                .join(", ");
            lines.push(format!("活跃成员：{roster}"));
        }
        let retired_count = group
            .agents
            .iter()
            .filter(|a| a.member && a.stopped)
            .count();
        if retired_count > 0 {
            lines.push(format!(
                "已退役成员：{retired_count} 名（不占用 10 名活跃上限，也不会被 @ 唤醒）。"
            ));
        }
        let unread = group
            .posts
            .iter()
            .filter(|p| p.seq > swarm.coordinator_read_seq)
            .count();
        if read && unread > 0 {
            lines.push(format!(
                "共享看板有 {unread} 条未读消息（最新 #{}，已读到 #{}），可调用 oint_board_read 读取。",
                group.next_seq, swarm.coordinator_read_seq
            ));
        }
        lines.push("</swarm_context>".to_owned());
        return Some(lines.join("\n"));
    }
    let agent = group.find(session_id)?;
    if !agent.member || agent.stopped || swarm.status != "active" {
        return None;
    }
    let unread = group
        .posts
        .iter()
        .filter(|p| p.seq > agent.last_read_seq)
        .count();
    if !read || unread == 0 {
        return None;
    }
    Some(format!(
        "<swarm_board>共享看板有 {unread} 条新动态（最新 #{}，已读到 #{}）。用 oint_tools 调用 oint_board_read 查看。</swarm_board>",
        group.next_seq, agent.last_read_seq
    ))
}

fn descendants(group: &Group, member: &str) -> Vec<String> {
    group
        .agents
        .iter()
        .filter(|agent| agent.id == member || group.descendant(&agent.id, member))
        .map(|agent| agent.id.clone())
        .collect()
}

pub(super) fn member(group: &Group, name: &str) -> Result<String, String> {
    let clean = name.trim().trim_start_matches('@');
    if clean.eq_ignore_ascii_case("coordinator")
        || clean.eq_ignore_ascii_case("lead")
        || clean == group.root
    {
        return Ok(group.root.clone());
    }
    group
        .agents
        .iter()
        .find(|agent| {
            agent.member
                && !agent.stopped
                && (agent.name.eq_ignore_ascii_case(clean) || agent.id == clean)
        })
        .or_else(|| {
            group.agents.iter().rev().find(|agent| {
                agent.member && (agent.name.eq_ignore_ascii_case(clean) || agent.id == clean)
            })
        })
        .map(|agent| agent.id.clone())
        .ok_or_else(|| format!("找不到蜂群成员 {name}"))
}

fn mark_stopped(group: &mut Group, targets: &[String], preserve_offline: bool) {
    for agent in &mut group.agents {
        if targets.contains(&agent.id) {
            agent.stopped = !preserve_offline;
            agent.status = if preserve_offline {
                "offline"
            } else {
                "stopped"
            }
            .into();
        }
    }
    for task in &mut group.tasks {
        if targets.contains(&task.child_session_id) && !terminal(&task.status) {
            task.status = "cancelled".into();
            task.finished_at = Some(now());
            task.notify = false;
        }
    }
    if !preserve_offline {
        for letter in &mut group.mailbox {
            if !letter.delivered && targets.contains(&letter.to) {
                letter.error = "收件成员已停止，消息未投递".into();
            }
        }
    }
}

fn task_ids(group: &Group, input: &Value, field: &str) -> Result<Vec<String>, String> {
    let Some(values) = input.get(field) else {
        return Ok(vec![]);
    };
    let values = values
        .as_array()
        .filter(|values| values.len() <= 1_000)
        .ok_or("任务依赖必须是 ID 数组")?;
    let mut result = Vec::new();
    for value in values {
        let id = value.as_str().ok_or("任务 ID 必须是文本")?;
        if !group.board.iter().any(|card| card.id == id) {
            return Err(format!("任务 {id} 不存在"));
        };
        if !result.iter().any(|item| item == id) {
            result.push(id.to_owned())
        }
    }
    Ok(result)
}

fn acyclic(board: &[Card]) -> Result<(), String> {
    fn visit<'a>(
        id: &'a str,
        board: &'a [Card],
        visiting: &mut HashSet<&'a str>,
        visited: &mut HashSet<&'a str>,
    ) -> Result<(), String> {
        if visited.contains(id) {
            return Ok(());
        }
        if !visiting.insert(id) {
            return Err("任务依赖不能形成环".into());
        }
        if let Some(card) = board.iter().find(|card| card.id == id) {
            for dependency in &card.blocked_by {
                visit(dependency, board, visiting, visited)?
            }
        }
        visiting.remove(id);
        visited.insert(id);
        Ok(())
    }
    let mut visiting = HashSet::new();
    let mut visited = HashSet::new();
    for card in board {
        visit(&card.id, board, &mut visiting, &mut visited)?
    }
    Ok(())
}

fn minutes(group: &Group) -> String {
    let list = |completed| {
        group
            .board
            .iter()
            .filter(|card| (card.status == "completed") == completed)
            .map(|card| {
                format!(
                    "- {}{}",
                    card.subject,
                    if card.owner.is_empty() {
                        String::new()
                    } else {
                        format!("（{}）", group.name(&card.owner))
                    }
                )
            })
            .collect::<Vec<_>>()
            .join("\n")
    };
    format!(
        "# {} 纪要\n\n## 已完成\n{}\n\n## 未完成\n{}\n\n## 关键决策 / 未决问题\n请根据共享看板与真实会话结果补充。\n\n## 成员贡献\n{}",
        group
            .swarm
            .as_ref()
            .map(|swarm| swarm.name.as_str())
            .unwrap_or("蜂群"),
        list(true),
        list(false),
        group
            .agents
            .iter()
            .filter(|agent| agent.member)
            .map(|agent| {
                let role = if agent.role.is_empty() {
                    "worker"
                } else {
                    &agent.role
                };
                format!("- {}（{} · {}）", agent.name, agent.backend, role)
            })
            .collect::<Vec<_>>()
            .join("\n")
    )
}
