use crate::{native::NativeAgent, workspace::Workspace};
use oint_core::Workbench;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Group {
    pub root: String,
    pub agents: Vec<Agent>,
    #[serde(default)]
    pub native_agents: Vec<NativeAgent>,
    pub tasks: Vec<Delegation>,
    #[serde(default)]
    pub swarm: Option<Swarm>,
    #[serde(default)]
    pub posts: Vec<BoardPost>,
    #[serde(default)]
    pub next_seq: u64,
    #[serde(default)]
    pub mailbox: Vec<Letter>,
    #[serde(default)]
    pub board: Vec<Card>,
    #[serde(default)]
    pub receipts: Vec<ActionReceipt>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActionReceipt {
    pub caller: String,
    pub request: String,
    pub fingerprint: String,
    pub result: String,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Agent {
    pub id: String,
    pub parent: String,
    pub name: String,
    pub backend: String,
    pub model: String,
    pub member: bool,
    pub stopped: bool,
    pub cwd: String,
    #[serde(default)]
    pub workspace: Option<Workspace>,
    #[serde(default)]
    pub status: String,
    #[serde(default)]
    pub role: String,
    #[serde(default)]
    pub group: String,
    #[serde(default)]
    pub last_read_seq: u64,
    #[serde(default)]
    pub last_woken_seq: u64,
    #[serde(default)]
    pub last_activity_at: u64,
    #[serde(default)]
    pub failed_notified: bool,
    #[serde(default)]
    pub stalled_notified: bool,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Delegation {
    pub task_id: String,
    pub parent: String,
    pub child_session_id: String,
    pub request_id: String,
    pub task: String,
    pub status: String,
    pub result: String,
    pub turn: String,
    pub created_at: u64,
    pub finished_at: Option<u64>,
    pub notify: bool,
    #[serde(default)]
    pub prompt: String,
    #[serde(default)]
    pub fingerprint: String,
    #[serde(default)]
    pub fresh_context: bool,
    #[serde(default)]
    pub restart: bool,
}

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Swarm {
    pub id: String,
    pub name: String,
    pub status: String,
    pub minutes: String,
    #[serde(default)]
    pub coordinator_mode: bool,
    #[serde(default)]
    pub coordinator_read_seq: u64,
    #[serde(default)]
    pub coordinator_woken_seq: u64,
    #[serde(default)]
    pub idle_notified_seq: u64,
    #[serde(default)]
    pub had_busy_worker: bool,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BoardPost {
    pub seq: u64,
    pub id: String,
    pub author: String,
    pub author_name: String,
    pub channel: String,
    pub kind: String,
    pub text: String,
    #[serde(default)]
    pub mentions: Vec<String>,
    #[serde(default)]
    pub mention_names: Vec<String>,
    #[serde(default)]
    pub fyi: Vec<String>,
    pub created_at: u64,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Letter {
    pub id: String,
    pub from: String,
    pub to: String,
    pub text: String,
    pub kind: String,
    pub created_at: u64,
    pub delivered: bool,
    pub turn: String,
    pub error: String,
}

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Card {
    pub id: String,
    pub subject: String,
    pub description: String,
    pub owner: String,
    pub status: String,
    pub result: String,
    pub blocked_by: Vec<String>,
}

pub fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

pub fn uid() -> String {
    Workbench::collaboration_id()
}

fn is_mention_char(ch: char) -> bool {
    ch.is_ascii_alphanumeric() || matches!(ch, '_' | '-' | '.')
}

/// Parses `@mention` wake tokens and `fyi @mention` non-waking tokens from text.
pub fn extract_mentions(text: &str) -> (Vec<String>, Vec<String>) {
    let mut wake: Vec<String> = Vec::new();
    let mut fyi: Vec<String> = Vec::new();
    let bytes = text.as_bytes();
    let mut index = 0;

    while index < bytes.len() {
        if bytes[index] == b'@' {
            let preceded_by_ident = index > 0 && {
                let prev = text[..index].chars().next_back().unwrap_or(' ');
                prev.is_alphanumeric() || prev == '_'
            };
            if !preceded_by_ident {
                let start = index + 1;
                let mut end = start;
                while end < bytes.len() && is_mention_char(bytes[end] as char) {
                    end += 1;
                }
                let token = text[start..end].trim_end_matches('.');
                if !token.is_empty() {
                    let is_fyi = preceded_by_fyi(&text[..index]);
                    let target = if is_fyi { &mut fyi } else { &mut wake };
                    if !target
                        .iter()
                        .any(|existing| existing.eq_ignore_ascii_case(token))
                    {
                        target.push(token.to_owned());
                    }
                    index = end;
                    continue;
                }
            }
        }
        index += 1;
    }

    wake.retain(|token| {
        !fyi.iter()
            .any(|ignored| ignored.eq_ignore_ascii_case(token))
    });
    (wake, fyi)
}

/// Checks if the clause immediately before `@token` is an `fyi` chain such as
/// `fyi @alice`, `FYI: @alice, @bob`, or `(fyi @alice @bob)`.
fn preceded_by_fyi(prefix: &str) -> bool {
    let mut slice = prefix.trim_end();
    loop {
        if let Some(stripped) = slice.strip_suffix([',', ';', ':', '、']) {
            slice = stripped.trim_end();
            continue;
        }
        if let Some(at) = slice.rfind('@') {
            let tail = &slice[at + 1..];
            if !tail.is_empty() && tail.chars().all(is_mention_char) {
                let before_at = &slice[..at];
                let boundary = before_at
                    .chars()
                    .next_back()
                    .is_none_or(|ch| !ch.is_alphanumeric() && ch != '_');
                if boundary {
                    slice = before_at.trim_end();
                    continue;
                }
            }
        }
        break;
    }
    let slice = slice.trim_end_matches([':', '：', '-', '—', ' ']);
    if slice.len() < 3 {
        return false;
    }
    let tail_start = slice.len() - 3;
    if !slice.is_char_boundary(tail_start) {
        return false;
    }
    if !slice[tail_start..].eq_ignore_ascii_case("fyi") {
        return false;
    }
    slice[..tail_start]
        .chars()
        .next_back()
        .is_none_or(|ch| !ch.is_alphanumeric() && ch != '_')
}

impl Group {
    pub fn validate(&self) -> Result<(), String> {
        if self.root.is_empty()
            || self.agents.len() > 128
            || self.board.len() > 1_000
            || self.tasks.len() > 2_000
            || self.mailbox.len() > 4_000
            || self.posts.len() > 4_000
        {
            return Err("协作状态无效或超过容量上限".into());
        }
        let mut ids = HashSet::new();
        ids.insert(self.root.as_str());
        for agent in &self.agents {
            if agent.id.is_empty() || !ids.insert(&agent.id) || agent.parent == agent.id {
                return Err("协作成员标识无效或重复".into());
            }
        }
        for agent in &self.agents {
            let mut parent = agent.parent.as_str();
            let mut path = HashSet::from([agent.id.as_str()]);
            while parent != self.root {
                if !path.insert(parent) {
                    return Err("子智能体关系不能形成环".into());
                }
                parent = self
                    .find(parent)
                    .ok_or("子智能体的父会话不存在")?
                    .parent
                    .as_str();
            }
        }
        let mut tasks = HashSet::new();
        for task in &self.tasks {
            if !tasks.insert(&task.task_id)
                || self.find(&task.child_session_id).is_none()
                || !self.descendant(&task.child_session_id, &task.parent)
            {
                return Err("子智能体任务记录无效".into());
            }
        }
        Ok(())
    }

    pub fn find(&self, id: &str) -> Option<&Agent> {
        self.agents.iter().find(|agent| agent.id == id)
    }

    pub fn find_mut(&mut self, id: &str) -> Option<&mut Agent> {
        self.agents.iter_mut().find(|agent| agent.id == id)
    }

    pub fn descendant(&self, session: &str, parent: &str) -> bool {
        let mut current = self.find(session);
        for _ in 0..=self.agents.len() {
            let Some(agent) = current else { break };
            if agent.parent == parent {
                return true;
            }
            current = self.find(&agent.parent);
        }
        false
    }

    pub fn allowed(&self, session: &str) -> bool {
        if session == self.root {
            return true;
        }
        let mut current = self.find(session);
        for _ in 0..=self.agents.len() {
            let Some(agent) = current else { return false };
            if agent.stopped
                || (agent.member
                    && !self
                        .swarm
                        .as_ref()
                        .is_some_and(|swarm| swarm.status == "active"))
            {
                return false;
            }
            if agent.parent == self.root {
                return true;
            }
            current = self.find(&agent.parent);
        }
        false
    }

    pub fn name(&self, id: &str) -> String {
        if id == "user" || id == "watchdog" {
            return id.into();
        }
        if id == self.root {
            return "coordinator".into();
        }
        self.find(id)
            .map_or_else(|| "coordinator".into(), |agent| agent.name.clone())
    }

    pub fn recipient(&self, name: &str) -> Result<String, String> {
        let trimmed = name.trim().trim_start_matches('@');
        if trimmed.eq_ignore_ascii_case("coordinator")
            || trimmed.eq_ignore_ascii_case("lead")
            || trimmed == self.root
        {
            return Ok(self.root.clone());
        }
        self.agents
            .iter()
            .find(|agent| {
                agent.member
                    && !agent.stopped
                    && (agent.name.eq_ignore_ascii_case(trimmed) || agent.id == trimmed)
            })
            .map(|agent| agent.id.clone())
            .ok_or_else(|| format!("找不到蜂群成员 {name}"))
    }

    pub fn ensure_swarm(&mut self) -> &mut Swarm {
        if self.swarm.is_none() {
            self.swarm = Some(Swarm {
                id: uid(),
                name: format!("swarm-{}", &self.root[..self.root.len().min(8)]),
                status: "active".into(),
                minutes: String::new(),
                coordinator_mode: false,
                coordinator_read_seq: self.next_seq,
                coordinator_woken_seq: self.next_seq,
                idle_notified_seq: 0,
                had_busy_worker: false,
            });
        }
        self.swarm.as_mut().expect("swarm exists")
    }

    pub fn resolve_mentions(
        &self,
        author: &str,
        text: &str,
        extra_mentions: &[String],
        extra_fyi: &[String],
    ) -> (Vec<String>, Vec<String>, Vec<String>) {
        let (mut wake_tokens, mut fyi_tokens) = extract_mentions(text);
        for token in extra_fyi {
            let clean = token.trim().trim_start_matches('@');
            if !clean.is_empty() && !fyi_tokens.iter().any(|x| x.eq_ignore_ascii_case(clean)) {
                fyi_tokens.push(clean.to_owned());
            }
        }
        for token in extra_mentions {
            let clean = token.trim().trim_start_matches('@');
            if !clean.is_empty()
                && !fyi_tokens.iter().any(|x| x.eq_ignore_ascii_case(clean))
                && !wake_tokens.iter().any(|x| x.eq_ignore_ascii_case(clean))
            {
                wake_tokens.push(clean.to_owned());
            }
        }
        wake_tokens.retain(|token| !fyi_tokens.iter().any(|x| x.eq_ignore_ascii_case(token)));

        let mut target_ids: Vec<String> = Vec::new();
        let mut display_names: Vec<String> = Vec::new();
        let mut push_target = |id: String| {
            if id != author && !target_ids.contains(&id) {
                target_ids.push(id);
            }
        };

        for token in wake_tokens {
            if token.eq_ignore_ascii_case("all") {
                let mut matched = false;
                for agent in &self.agents {
                    if agent.member && !agent.stopped && agent.id != author {
                        push_target(agent.id.clone());
                        matched = true;
                    }
                }
                if author != self.root && author != "watchdog" {
                    push_target(self.root.clone());
                    matched = true;
                }
                if matched && !display_names.iter().any(|x| x.eq_ignore_ascii_case("all")) {
                    display_names.push("all".into());
                }
                continue;
            }
            if token.eq_ignore_ascii_case("coordinator")
                || token.eq_ignore_ascii_case("lead")
                || token == self.root
            {
                if author != self.root {
                    push_target(self.root.clone());
                    if !display_names
                        .iter()
                        .any(|x| x.eq_ignore_ascii_case("coordinator"))
                    {
                        display_names.push("coordinator".into());
                    }
                }
                continue;
            }
            if let Some(agent) = self.agents.iter().find(|agent| {
                agent.member
                    && !agent.stopped
                    && (agent.name.eq_ignore_ascii_case(&token) || agent.id == token)
            }) {
                push_target(agent.id.clone());
                if !display_names
                    .iter()
                    .any(|x| x.eq_ignore_ascii_case(&agent.name))
                {
                    display_names.push(agent.name.clone());
                }
                continue;
            }
            let group_matches: Vec<&Agent> = self
                .agents
                .iter()
                .filter(|agent| {
                    agent.member
                        && !agent.stopped
                        && !agent.group.is_empty()
                        && agent.group.eq_ignore_ascii_case(&token)
                })
                .collect();
            if !group_matches.is_empty() {
                for agent in group_matches {
                    push_target(agent.id.clone());
                }
                if !display_names.iter().any(|x| x.eq_ignore_ascii_case(&token)) {
                    display_names.push(token);
                }
            }
        }

        (target_ids, display_names, fyi_tokens)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn post_board(
        &mut self,
        author: &str,
        author_name: &str,
        channel: &str,
        kind: &str,
        text: String,
        extra_mentions: &[String],
        extra_fyi: &[String],
    ) -> BoardPost {
        let floor = self.posts.last().map_or(0, |post| post.seq);
        self.next_seq = self.next_seq.max(floor) + 1;
        let seq = self.next_seq;
        let clean_channel = channel.trim().trim_start_matches('#');
        let channel = if clean_channel.is_empty() {
            "general".to_owned()
        } else {
            clean_channel.to_owned()
        };
        let (mentions, mention_names, fyi) =
            self.resolve_mentions(author, &text, extra_mentions, extra_fyi);
        let post = BoardPost {
            seq,
            id: uid(),
            author: author.into(),
            author_name: author_name.into(),
            channel,
            kind: kind.into(),
            text,
            mentions,
            mention_names,
            fyi,
            created_at: now(),
        };
        self.posts.push(post.clone());
        if author == self.root {
            if let Some(swarm) = &mut self.swarm {
                swarm.coordinator_read_seq = swarm.coordinator_read_seq.max(seq);
                swarm.coordinator_woken_seq = swarm.coordinator_woken_seq.max(seq);
            }
        } else if let Some(agent) = self.find_mut(author) {
            agent.last_read_seq = agent.last_read_seq.max(seq);
            agent.last_woken_seq = agent.last_woken_seq.max(seq);
            agent.last_activity_at = now();
            agent.stalled_notified = false;
        }
        post
    }

    pub fn send(&mut self, from: &str, to: &str, text: String, kind: &str) {
        self.mailbox.push(Letter {
            id: uid(),
            from: from.into(),
            to: to.into(),
            text,
            kind: kind.into(),
            created_at: now(),
            delivered: false,
            turn: String::new(),
            error: String::new(),
        });
    }

    pub fn restore(&mut self) -> bool {
        let mut changed = false;
        for agent in &mut self.native_agents {
            if agent.interrupt() {
                changed = true;
            }
        }
        if let Some(swarm) = &mut self.swarm
            && swarm.status == "active"
        {
            swarm.status = "paused".into();
            changed = true;
        }
        for task in &mut self.tasks {
            if matches!(
                task.status.as_str(),
                "running" | "waiting" | "queued" | "dispatching"
            ) {
                task.status = "interrupted".into();
                task.finished_at = Some(now());
                task.notify = false;
                changed = true;
            }
        }
        for agent in &mut self.agents {
            let next = if agent.stopped {
                "stopped"
            } else if agent.member {
                "offline"
            } else {
                "idle"
            };
            if agent.status != next {
                agent.status = next.into();
                changed = true;
            }
        }
        for letter in &mut self.mailbox {
            if !letter.delivered && !letter.turn.is_empty() && letter.error.is_empty() {
                letter.error = "应用退出，投递结果未确认".into();
                changed = true;
            }
        }
        changed
    }
}
