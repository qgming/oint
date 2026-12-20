use super::*;
use oint_cli::{NativeEvent, TurnStatus as Status};

impl Actor {
    pub(super) fn start(
        &mut self,
        session: &str,
        command: &str,
        text: &str,
        approval: bool,
        slow: bool,
    ) -> Result<TurnView, String> {
        self.submit(
            session,
            command,
            text,
            &[],
            connection::Dispatch { approval, slow },
        )
    }
}

pub(super) fn open(actor: &Actor, cwd: &str) -> Result<ManagedProcess, String> {
    let exe = actor.fixture.as_ref().ok_or("missing test fixture")?;
    let process = ManagedProcess::spawn(exe, &[], cwd).map_err(|error| error.to_string())?;
    actor.track_process(&process);
    process
        .send(json!({"type":"init","id":"init"}))
        .map_err(|error| error.to_string())?;
    match process
        .recv_timeout(Duration::from_secs(3))
        .map_err(|error| error.to_string())?
    {
        ProcessEvent::Frame(value) if value["type"] == "ready" && value["id"] == "init" => {
            Ok(process)
        }
        _ => Err("fixture handshake mismatch".into()),
    }
}

pub(super) fn frame(turn: Option<&str>, value: Value) -> Result<Vec<NativeEvent>, String> {
    let kind = value["type"].as_str().ok_or("missing type")?;
    let field = if kind == "permission" {
        "turn_id"
    } else {
        "id"
    };
    if turn.is_none() || value[field].as_str() != turn {
        return Err("incorrect turn".into());
    }
    Ok(vec![match kind {
        "text" => NativeEvent::TextDelta {
            text: value["text"].as_str().ok_or("missing text")?.into(),
            source_id: None,
        },
        "permission" => NativeEvent::PermissionRequested {
            request_id: value["id"].as_str().ok_or("missing id")?.into(),
            kind: "permission".into(),
            title: "test approval".into(),
            input: Value::Null,
            options: vec![],
        },
        "done" => NativeEvent::TurnCompleted {
            status: match value["status"].as_str() {
                Some("completed") => Status::Completed,
                Some("cancelled") => Status::Cancelled,
                Some("denied" | "failed") => Status::Error,
                _ => return Err("unknown terminal status".into()),
            },
            detail: None,
        },
        _ => return Err("unknown test frame".into()),
    }])
}
