use super::*;
use serde::{Deserialize, Serialize};

#[derive(Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Group {
    pub root: String,
    pub agents: Vec<Agent>,
    #[serde(default)]
    pub native_agents: Vec<native::NativeAgent>,
    pub tasks: Vec<Delegation>,
    pub team: Option<Team>,
    pub mailbox: Vec<Letter>,
    pub board: Vec<Card>,
    #[serde(default)]
    pub receipts: Vec<ActionReceipt>,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ActionReceipt {
    pub caller: String,
    pub request: String,
    pub fingerprint: String,
    pub result: String,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Agent {
    pub id: String,
    pub parent: String,
    pub name: String,
    pub backend: String,
    pub model: String,
    pub member: bool,
    pub stopped: bool,
    pub cwd: String,
    #[serde(default)]
    pub workspace: Option<workspace::Workspace>,
    #[serde(default)]
    pub status: String,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Delegation {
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
pub(crate) struct Team {
    pub id: String,
    pub name: String,
    pub status: String,
    pub minutes: String,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Letter {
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
pub(crate) struct Card {
    pub id: String,
    pub subject: String,
    pub description: String,
    pub owner: String,
    pub status: String,
    pub result: String,
    pub blocked_by: Vec<String>,
}

pub(super) fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

pub(super) fn uid() -> String {
    Workbench::collaboration_id()
}

impl Group {
    pub fn validate(&self) -> Result<(), String> {
        if self.root.is_empty()
            || self.agents.len() > 128
            || self.board.len() > 1_000
            || self.tasks.len() > 2_000
            || self.mailbox.len() > 4_000
        {
            return Err("协作状态无效或超过容量上限".into());
        }
        let mut ids = std::collections::HashSet::new();
        ids.insert(self.root.as_str());
        for agent in &self.agents {
            if agent.id.is_empty() || !ids.insert(&agent.id) || agent.parent == agent.id {
                return Err("协作成员标识无效或重复".into());
            }
        }
        for agent in &self.agents {
            let mut parent = agent.parent.as_str();
            let mut path = std::collections::HashSet::from([agent.id.as_str()]);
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
        let mut tasks = std::collections::HashSet::new();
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
                        .team
                        .as_ref()
                        .is_some_and(|team| team.status == "active"))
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
        self.find(id)
            .map_or_else(|| "lead".into(), |agent| agent.name.clone())
    }
    pub fn recipient(&self, name: &str) -> Result<String, String> {
        if name == "lead" || name == self.root {
            return Ok(self.root.clone());
        }
        self.agents
            .iter()
            .find(|agent| {
                agent.member && !agent.stopped && (agent.name == name || agent.id == name)
            })
            .map(|agent| agent.id.clone())
            .ok_or_else(|| format!("找不到队友 {name}"))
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
    pub fn restore(&mut self) {
        for agent in &mut self.native_agents {
            agent.interrupt();
        }
        if let Some(team) = &mut self.team
            && team.status == "active"
        {
            team.status = "paused".into();
        }
        for task in &mut self.tasks {
            if matches!(
                task.status.as_str(),
                "running" | "waiting" | "queued" | "dispatching"
            ) {
                task.status = "interrupted".into();
                task.finished_at = Some(now());
                task.notify = false;
            }
        }
        for agent in &mut self.agents {
            agent.status = if agent.stopped {
                "stopped"
            } else if agent.member {
                "offline"
            } else {
                "idle"
            }
            .into();
        }
        for letter in &mut self.mailbox {
            if !letter.delivered && !letter.turn.is_empty() && letter.error.is_empty() {
                letter.error = "应用退出，投递结果未确认".into();
            }
        }
    }
}
