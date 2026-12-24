//! Pure-Rust multi-agent swarm collaboration engine: blackboard channels,
//! `@mention` / `fyi` wake routing, coordinator lifecycle metadata, and
//! isolated git worktree workspace management.

pub mod board;
pub mod coordinator;
pub mod model;
pub mod routing;
pub mod workspace;

pub use board::{board_post_meta, board_read_meta};
pub use coordinator::swarm_tool_meta;
pub use model::{Agent, BoardPost, Card, Letter, Swarm, now, uid};
pub use routing::{extract_mentions, resolve_mentions_for_agents};
pub use workspace::{
    Workspace, cleanup_agents_in, cleanup_in, create_in, validate_agents_cleanup_in,
    validate_cleanup,
};
