//! Bounded JSONL transport, owned native processes and backend-specific wire planners.
//!
//! Wire planners do not claim that a native CLI has an enforceable policy gate.
//! Restricted turns fail closed until the caller supplies independently verified gate evidence.

pub mod bridge;
pub mod commands;
pub mod jsonl;
pub mod launcher;
pub mod magpie;
pub mod models;
pub mod permissions;
pub mod process;
pub mod protocol;

pub use jsonl::{DecodeError, JsonlDecoder};
pub use process::{
    DisposeReport, ManagedProcess, ProcessError, ProcessEvent, ProcessOptions, ProcessStop,
};
pub use protocol::{
    ApprovalDecision, Backend, NativeEvent, PromptAttachment, Protocol, ProtocolError,
    ProtocolOptions, ProtocolOutput, TurnStatus,
};
