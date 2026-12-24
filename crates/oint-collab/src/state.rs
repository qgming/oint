use crate::native::NativeAgent;
pub use crate::swarm::{
    Agent, BoardPost, Card, Letter, Swarm, extract_mentions, now, resolve_mentions_for_agents, uid,
};
pub use oint_subagent::delegation::{ActionReceipt, Delegation};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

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
        resolve_mentions_for_agents(
            &self.root,
            &self.agents,
            author,
            text,
            extra_mentions,
            extra_fyi,
        )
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
