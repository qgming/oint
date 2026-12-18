use super::*;
use std::collections::HashMap;

mod state;
pub(super) use state::Group;
mod capabilities;
mod delegation;
mod dispatch;
mod native;
mod teams;
#[cfg(test)]
mod tests;
mod workspace;

pub(super) struct PendingWait {
    pub root: String,
    pub caller: String,
    pub task: String,
    pub deadline: Instant,
    pub reply: Reply<String>,
}

/// Runtime view of an orchestration group. SQLite remains the durable source
/// of truth while the actor owns native connections and live turns.
pub(super) struct GroupStore {
    groups: HashMap<String, Group>,
    pub waits: Vec<PendingWait>,
    queries: Vec<capabilities::PendingQuery>,
    pub next_tick: Instant,
}

impl GroupStore {
    pub(super) fn load(workbench: &Workbench) -> Result<Self, String> {
        let mut groups = HashMap::new();
        for (root, raw) in workbench
            .collaborations()
            .map_err(|error| error.to_string())?
        {
            let mut group: Group = serde_json::from_str(&raw)
                .map_err(|error| format!("协作状态损坏（{root}）：{error}"))?;
            if group.root.is_empty() {
                group.root = root.clone();
            }
            if group.root != root {
                return Err(format!("协作状态根会话不匹配：{root}"));
            }
            group.validate()?;
            for agent in &mut group.native_agents {
                agent.import_messages(workbench)?;
            }
            group.restore();
            let state = serde_json::to_string(&group).map_err(|error| error.to_string())?;
            workbench
                .save_collaboration(&root, &state, None)
                .map_err(|error| error.to_string())?;
            groups.insert(root, group);
        }
        Ok(Self {
            groups,
            waits: Vec::new(),
            queries: Vec::new(),
            next_tick: Instant::now(),
        })
    }

    pub(super) fn get(&self, root: &str) -> Option<&Group> {
        self.groups.get(root)
    }

    pub(super) fn snapshot(&self, root: &str) -> Option<Group> {
        self.groups.get(root).cloned()
    }

    pub(super) fn roots(&self) -> Vec<String> {
        self.groups.keys().cloned().collect()
    }

    pub(super) fn root_of(&self, session: &str) -> String {
        self.groups
            .iter()
            .find_map(|(root, group)| {
                (root == session || group.find(session).is_some()).then(|| root.clone())
            })
            .unwrap_or_else(|| session.to_owned())
    }

    pub(super) fn session_cwd(&self, session: &str) -> Option<&str> {
        self.groups
            .values()
            .find_map(|group| group.find(session))
            .map(|agent| agent.cwd.as_str())
    }

    pub(super) fn commit(
        &mut self,
        workbench: &Workbench,
        group: Group,
        member: Option<&oint_core::Participant>,
    ) -> Result<(), String> {
        group.validate()?;
        let state = serde_json::to_string(&group).map_err(|error| error.to_string())?;
        if state.len() > 8 * 1024 * 1024 {
            return Err("协作历史已达到容量上限".into());
        }
        workbench
            .save_collaboration(&group.root, &state, member)
            .map_err(|error| error.to_string())?;
        self.groups.insert(group.root.clone(), group);
        Ok(())
    }

    pub(super) fn remove(&mut self, root: &str) {
        self.groups.remove(root);
    }

    pub(super) fn persist(&self, workbench: &Workbench, root: &str) -> Result<(), String> {
        let Some(group) = self.groups.get(root) else {
            return Ok(());
        };
        let state = serde_json::to_string(group).map_err(|error| error.to_string())?;
        workbench
            .save_collaboration(root, &state, None)
            .map_err(|error| error.to_string())
    }

    pub(super) fn restore_and_persist(&mut self, workbench: &Workbench) -> Result<(), String> {
        for root in self.roots() {
            if let Some(group) = self.groups.get_mut(&root) {
                group.restore();
            }
            self.persist(workbench, &root)?;
        }
        Ok(())
    }
}
