use crate::state::Group;
pub use crate::swarm::workspace::{Workspace, cleanup_in, create_in, validate_cleanup};
use std::path::Path;

pub fn validate_group_cleanup_in(data_dir: &Path, group: &Group) -> Result<(), String> {
    crate::swarm::validate_agents_cleanup_in(data_dir, &group.agents)
}

pub fn cleanup_group_in(data_dir: &Path, group: &Group) -> Result<(), String> {
    crate::swarm::cleanup_agents_in(data_dir, &group.agents)
}
