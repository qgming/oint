use super::{Group, GroupStore, Workbench, state::now};
use oint_cli::{NativeEvent, protocol::ChildUpdate};

#[cfg(test)]
mod tests;

pub(crate) use oint_collab::native::{MAX_NATIVE_AGENTS as MAX_AGENTS, NativeAgent};
#[cfg(test)]
pub(crate) use oint_collab::native::LegacyNativeMessage;

impl GroupStore {
    pub(in crate::runtime) fn record_native(
        &mut self,
        store: &Workbench,
        owner: &str,
        backend: &str,
        id: &str,
        update: ChildUpdate,
    ) -> Result<(), String> {
        let root = self.root_of(owner);
        let mut group = self.snapshot(&root).unwrap_or_else(|| Group {
            root,
            ..Group::default()
        });
        if id.is_empty() || id.len() > 512 {
            return Err("原生子智能体标识无效".into());
        }
        let agents = &mut group.native_agents;
        let position = agents
            .iter()
            .position(|agent| agent.owner == owner && agent.backend == backend && agent.id == id);
        let position = if let Some(position) = position {
            position
        } else {
            if agents.len() >= MAX_AGENTS {
                return Err("原生子智能体数量已达到上限".into());
            }
            agents.push(NativeAgent {
                id: id.into(),
                owner: owner.into(),
                backend: backend.into(),
                name: id.into(),
                started_at: now(),
                status: "running".into(),
                ..NativeAgent::default()
            });
            agents.len() - 1
        };
        agents[position].import_messages(store)?;
        agents[position].record_update(store, &update)?;
        let terminal_status = update.events.iter().rev().find_map(|event| match event {
            NativeEvent::TurnCompleted { status, .. } => Some(match status {
                oint_cli::TurnStatus::Completed => "completed",
                oint_cli::TurnStatus::Cancelled => "cancelled",
                oint_cli::TurnStatus::Error | oint_cli::TurnStatus::Denied => "failed",
                oint_cli::TurnStatus::Interrupted => "interrupted",
            }),
            _ => None,
        });
        agents[position].update(&update);
        if let Some(status) = terminal_status {
            agents[position].status = status.into();
        }
        self.commit(store, group, None)
    }

    pub(in crate::runtime) fn interrupt_native(
        &mut self,
        store: &Workbench,
        owner: &str,
    ) -> Result<(), String> {
        let Some(mut group) = self.snapshot(&self.root_of(owner)) else {
            return Ok(());
        };
        let mut changed = false;
        for agent in group
            .native_agents
            .iter_mut()
            .filter(|agent| agent.owner == owner)
        {
            changed |= agent.interrupt();
        }
        if changed {
            self.commit(store, group, None)?;
        }
        Ok(())
    }
}
