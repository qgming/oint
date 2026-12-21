use super::{delegation::make_agent, dispatch::*, state::*, *};
use serde_json::json;
use std::collections::HashSet;

const MANAGEMENT: [&str; 6] = ["spawn", "shutdown", "pause", "resume", "respawn", "close"];

mod respawn;

pub(super) fn action(
    actor: &mut Actor,
    mut group: Group,
    caller: &str,
    input: &Value,
) -> Result<String, String> {
    let action = text(input, "action", 64)?;
    let lead = caller == group.root;
    if MANAGEMENT.contains(&action.as_str()) && !lead {
        return Err("只有 lead 可以执行此操作".into());
    }
    if !lead
        && !group
            .find(caller)
            .is_some_and(|agent| agent.member && !agent.stopped)
    {
        return Err("当前会话不是团队成员".into());
    }
    let team_id = optional(input, "teamId", 256)?;
    let lead_id = optional(input, "leadSessionId", 256)?;
    if !lead_id.is_empty() && lead_id != group.root {
        return Err("不能操作其他会话的团队".into());
    }
    if !team_id.is_empty() && !group.team.as_ref().is_some_and(|team| team.id == team_id) {
        return Err("团队不存在或不属于当前会话".into());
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
            return Err("同一团队请求 ID 已用于不同参数，不会重放".into());
        }
        return Ok(receipt.result.clone());
    }
    if !request.is_empty() && group.receipts.len() >= 2_000 {
        return Err("团队操作历史达到容量上限".into());
    }
    if action != "spawn" && action != "status" && group.team.is_none() {
        return Err("当前会话尚未创建团队".into());
    }
    if group
        .team
        .as_ref()
        .is_some_and(|team| team.status == "closed")
        && !matches!(action.as_str(), "status" | "task_list" | "task_get")
    {
        return Err("团队已关闭，请新建主会话".into());
    }
    let mut participant = None;
    let mut stop_sessions = Vec::new();
    let result = match action.as_str() {
        "spawn" => {
            let prompt = text(input, "prompt", 48 * 1024)?;
            if group.agents.iter().filter(|agent| agent.member).count() >= 10 { return Err("团队成员已达到上限 10".into()); }
            if group.agents.len() >= 128 { return Err("协作会话数量达到上限".into()); }
            let requested = optional(input, "name", 64)?;
            let base = if requested.is_empty() { "teammate" } else { &requested };
            if base == "lead" { return Err("成员名称不能是 lead".into()); }
            let mut name = base.to_owned();
            let mut suffix = 2;
            while group.agents.iter().any(|agent| agent.member && agent.name == name) {
                name = format!("{base}-{suffix}"); suffix += 1;
            }
            let introduction = format!("[Oint 团队 / independent teammate]\n你是团队成员 {name}，lead 的名称是 lead。你是独立 CLI 会话，可用 oint_delegate 派遣子智能体；用 oint_team 给成员发消息、创建/认领/更新任务。不能创建成员或关闭团队。先看 task_list，再认领未阻塞任务。\n\n{prompt}");
            if introduction.len() > MAX_INPUT { return Err("成员提示超过 64 KiB，请缩短 prompt".into()); }
            if group.mailbox.len() >= 4_000 { return Err("团队消息数量已达到容量上限".into()); }
            let (agent, member) = make_agent(actor, &group, &group.root, input, "cli", true, Some(name.clone()))?;
            if group.team.is_none() { group.team = Some(Team { id:uid(), name:format!("team-{}", &group.root[..group.root.len().min(8)]), status:"active".into(), minutes:String::new() }); }
            group.team.as_mut().expect("team was created").status = "active".into();
            group.send(&group.root.clone(), &agent.id, introduction, "task");
            let result = json!({"teamId":group.team.as_ref().expect("team exists").id,"text":format!("已创建成员 {name}（{}）。", agent.backend),"member":agent}).to_string();
            group.agents.push(agent);
            participant = Some(member);
            result
        }
        "send" => {
            let message = text(input, "message", 48 * 1024)?;
            let names = match input.get("to") {
                Some(Value::String(value)) => vec![value.as_str()],
                Some(Value::Array(values)) if !values.is_empty() && values.len() <= 10 => values.iter().map(|value| value.as_str().ok_or("收件人名称必须是文本")).collect::<Result<Vec<_>, _>>()?,
                _ => return Err("需要指定收件成员".into()),
            };
            let mut targets = Vec::new();
            for name in names { let recipient = group.recipient(name)?; if !targets.contains(&recipient) { targets.push(recipient); } }
            for recipient in &targets { if group.find(recipient).is_some_and(|agent| agent.stopped) { return Err("收件成员已停止，请先 resume 或 respawn".into()); } }
            for target in &targets { group.send(caller, target, message.clone(), "text"); }
            if let Some(team) = &mut group.team && team.status == "paused" { team.status = "active".into(); }
            json!({"teamId":group.team.as_ref().expect("team exists").id,"text":"消息已进入团队邮箱。","to":targets,"status":"queued"}).to_string()
        }
        "task_create" => {
            if group.board.len() >= 1_000 { return Err("团队任务数量已达到上限".into()); }
            let subject = text(input, "subject", 500)?;
            let description = optional(input, "description", 64 * 1024)?;
            let requested_owner = optional(input, "owner", 256)?;
            let owner = if requested_owner.is_empty() { String::new() } else { group.recipient(&requested_owner)? };
            if !lead && !owner.is_empty() && owner != caller { return Err("只有 lead 可以将任务指派给其他成员".into()); }
            let blocked_by = task_ids(&group, input, "blockedBy")?;
            let card = Card { id:uid(), subject, description, owner, status:"pending".into(), result:String::new(), blocked_by };
            let result = json!({"teamId":group.team.as_ref().expect("team exists").id,"text":format!("已创建任务「{}」。", card.subject),"task":card}).to_string();
            group.board.push(card);
            result
        }
        "task_update" => {
            let id = text(input, "taskId", 256)?;
            let index = group.board.iter().position(|card| card.id == id).ok_or("任务不存在")?;
            let mut card = group.board[index].clone();
            if !lead && !card.owner.is_empty() && card.owner != caller { return Err("只能修改自己认领的任务".into()); }
            if input.get("owner").is_some() {
                let owner = optional(input, "owner", 256)?;
                card.owner = if owner.is_empty() { String::new() } else { group.recipient(&owner)? };
                if !lead && !card.owner.is_empty() && card.owner != caller { return Err("只有 lead 可以改派他人任务".into()); }
            }
            if input.get("status").is_some() {
                let status = text(input, "status", 64)?;
                if !matches!(status.as_str(), "pending" | "in_progress" | "completed") { return Err("任务状态无效".into()); }
                card.status = status;
            }
            for dependency in task_ids(&group, input, "addBlockedBy")? {
                if dependency == card.id { return Err("任务不能依赖自身".into()); }
                if !card.blocked_by.contains(&dependency) { card.blocked_by.push(dependency); }
            }
            if card.status != "pending" && card.blocked_by.iter().any(|id| !group.board.iter().any(|item| item.id == *id && item.status == "completed")) { return Err("任务仍被未完成的前置任务阻塞".into()); }
            if input.get("result").is_some() { card.result = optional(input, "result", 64 * 1024)?; }
            group.board[index] = card.clone();
            acyclic(&group.board)?;
            json!({"teamId":group.team.as_ref().expect("team exists").id,"text":format!("任务「{}」已更新。", card.subject),"task":card}).to_string()
        }
        "task_list" => return Ok(json!({"teamId":group.team.as_ref().expect("team exists").id,"tasks":group.board}).to_string()),
        "task_get" => {
            let id = text(input, "taskId", 256)?;
            let card = group.board.iter().find(|item| item.id == id).ok_or("任务不存在")?;
            return Ok(json!({"teamId":group.team.as_ref().expect("team exists").id,"task":card}).to_string());
        }
        "status" => return Ok(json!({"team":group.team,"members":group.agents.iter().filter(|agent| agent.member).collect::<Vec<_>>(),"tasks":group.board,"unread":group.mailbox.iter().filter(|letter| !letter.delivered).count()}).to_string()),
        "shutdown" => {
            let name = text(input, "name", 256)?;
            let target = member(&group, &name)?;
            if target == group.root { return Err("不能关闭 lead".into()); }
            stop_sessions = descendants(&group, &target);
            mark_stopped(&mut group, &stop_sessions, false);
            for card in &mut group.board { if card.owner == target && card.status != "completed" { card.owner.clear(); } }
            json!({"text":format!("已停止成员 {name}。"),"status":"stopped"}).to_string()
        }
        "pause" | "close" => {
            let members: Vec<_> = group.agents.iter().filter(|agent| agent.member).map(|agent| agent.id.clone()).collect();
            for member in members { for target in descendants(&group, &member) { if !stop_sessions.contains(&target) { stop_sessions.push(target); } } }
            mark_stopped(&mut group, &stop_sessions, action == "pause");
            let minutes = if action == "close" { minutes(&group) } else { String::new() };
            let team = group.team.as_mut().expect("team exists");
            team.status = if action == "close" { "closed" } else { "paused" }.into();
            team.minutes = minutes.clone();
            json!({"teamId":team.id,"text":if action=="close" {"团队已关闭。请按「已完成 / 未完成 / 关键决策 / 未决问题 / 成员贡献」整理最终纪要。"} else {"团队已暂停。"},"status":team.status,"minutes":minutes}).to_string()
        }
        "resume" => {
            let name = optional(input, "name", 256)?;
            if !name.is_empty() && group.team.as_ref().is_some_and(|team| team.status == "paused") { return Err("团队已暂停，请先恢复整个团队".into()); }
            let target = if name.is_empty() { None } else { Some(member(&group, &name)?) };
            for agent in &mut group.agents { if agent.member && target.as_ref().is_none_or(|target| agent.id == *target) { agent.stopped=false; agent.status="idle".into(); } }
            group.team.as_mut().expect("team exists").status="active".into();
            json!({"text":"团队已恢复。","status":"active"}).to_string()
        }
        "respawn" => {
            let prepared = respawn::prepare(actor, &group, input)?;
            let agent = prepared.agent;
            let old = prepared.replaced;
            stop_sessions = descendants(&group, &old);
            mark_stopped(&mut group, &stop_sessions, false);
            if let Some(agent) = group.agents.iter_mut().find(|agent| agent.id==old) { agent.member=false; }
            for card in &mut group.board { if card.owner==old && card.status!="completed" { card.owner=agent.id.clone(); } }
            group.send(&group.root.clone(), &agent.id, prepared.prompt, "task");
            let result = json!({"text":format!("已重建成员 {}。",agent.name),"member":agent}).to_string();
            group.agents.push(agent); participant=Some(prepared.participant);
            group.team.as_mut().expect("team exists").status="active".into();
            result
        }
        _ => return Err("不支持的团队操作".into()),
    };
    if !request.is_empty() {
        group.receipts.push(ActionReceipt {
            caller: caller.into(),
            request,
            fingerprint,
            result: result.clone(),
        });
    }
    commit(actor, group, participant.as_ref())?;
    stop(actor, &stop_sessions)?;
    Ok(result)
}

fn descendants(group: &Group, member: &str) -> Vec<String> {
    group
        .agents
        .iter()
        .filter(|agent| agent.id == member || group.descendant(&agent.id, member))
        .map(|agent| agent.id.clone())
        .collect()
}

fn member(group: &Group, name: &str) -> Result<String, String> {
    if name == "lead" || name == group.root {
        return Ok(group.root.clone());
    }
    group
        .agents
        .iter()
        .find(|agent| agent.member && (agent.name == name || agent.id == name))
        .map(|agent| agent.id.clone())
        .ok_or_else(|| format!("找不到队友 {name}"))
}

fn mark_stopped(group: &mut Group, targets: &[String], preserve_mail: bool) {
    for agent in &mut group.agents {
        if targets.contains(&agent.id) {
            agent.stopped = !preserve_mail;
            agent.status = if preserve_mail { "offline" } else { "stopped" }.into();
        }
    }
    for task in &mut group.tasks {
        if targets.contains(&task.child_session_id) && !terminal(&task.status) {
            task.status = "cancelled".into();
            task.finished_at = Some(now());
            task.notify = false;
        }
    }
    if !preserve_mail {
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
        "# {} 纪要\n\n## 已完成\n{}\n\n## 未完成\n{}\n\n## 关键决策 / 未决问题\n请根据真实会话结果补充。\n\n## 成员贡献\n{}",
        group
            .team
            .as_ref()
            .map(|team| team.name.as_str())
            .unwrap_or("Agent 团队"),
        list(true),
        list(false),
        group
            .agents
            .iter()
            .filter(|agent| agent.member)
            .map(|agent| format!("- {}（{}）", agent.name, agent.backend))
            .collect::<Vec<_>>()
            .join("\n")
    )
}
