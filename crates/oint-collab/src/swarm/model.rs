use super::workspace::Workspace;
use oint_core::Workbench;
use serde::{Deserialize, Serialize};
use std::time::{SystemTime, UNIX_EPOCH};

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
