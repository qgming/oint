use super::{Actor, Group, state::Agent};
use std::path::PathBuf;

use oint_collab::workspace::{cleanup_in, create_in};

#[cfg(test)]
use oint_git::command::git;
#[cfg(test)]
use oint_git::target_path;
#[cfg(test)]
use std::fs;
#[cfg(test)]
use std::path::Path;

pub(super) fn create(actor: &Actor, agent: &mut Agent) -> Result<(), String> {
    let project = PathBuf::from(&agent.cwd);
    create_in(&project, actor.store.data_dir(), agent)
}

pub(super) fn cleanup(actor: &Actor, agent: &Agent) -> Result<(), String> {
    cleanup_in(actor.store.data_dir(), agent)
}

pub(super) fn validate_group_cleanup(actor: &Actor, group: &Group) -> Result<(), String> {
    oint_collab::validate_group_cleanup_in(actor.store.data_dir(), group)
}

pub(super) fn cleanup_group(actor: &Actor, group: &Group) -> Result<(), String> {
    oint_collab::cleanup_group_in(actor.store.data_dir(), group)
}

#[cfg(test)]
mod tests;
