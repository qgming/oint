use super::state::{Agent, Delegation, Group, Letter, Team};

pub(super) mod support;

fn agent(id: &str, parent: &str, member: bool) -> Agent {
    Agent {
        id: id.into(),
        parent: parent.into(),
        name: id.into(),
        backend: "claude".into(),
        model: String::new(),
        member,
        stopped: false,
        cwd: String::new(),
        workspace: None,
        status: "running".into(),
    }
}

fn task(status: &str) -> Delegation {
    Delegation {
        task_id: format!("task-{status}"),
        parent: "lead".into(),
        child_session_id: "child".into(),
        request_id: String::new(),
        task: "Review permission state".into(),
        status: status.into(),
        result: String::new(),
        turn: "turn".into(),
        created_at: 1,
        finished_at: None,
        notify: true,
        prompt: String::new(),
        fingerprint: String::new(),
        fresh_context: false,
        restart: false,
    }
}

fn letter(delivered: bool, turn: &str) -> Letter {
    Letter {
        id: format!("letter-{delivered}-{turn}"),
        from: "child".into(),
        to: "lead".into(),
        text: "Review complete".into(),
        kind: "receipt".into(),
        created_at: 1,
        delivered,
        turn: turn.into(),
        error: String::new(),
    }
}

#[test]
fn restart_settles_every_unfinished_task_without_replay() {
    let mut group = Group {
        root: "lead".into(),
        agents: vec![agent("child", "lead", false)],
        tasks: ["queued", "dispatching", "running", "waiting", "completed"]
            .into_iter()
            .map(task)
            .collect(),
        ..Group::default()
    };
    group.validate().expect("valid collaboration");
    group.restore();
    for task in &group.tasks[..4] {
        assert_eq!(task.status, "interrupted");
        assert!(task.finished_at.is_some());
        assert!(!task.notify);
    }
    assert_eq!(group.tasks[4].status, "completed");
    assert_eq!(group.agents[0].status, "idle");
}

#[test]
fn restart_preserves_confirmed_mail_and_blocks_uncertain_delivery() {
    let mut group = Group {
        root: "lead".into(),
        agents: vec![agent("child", "lead", false)],
        mailbox: vec![
            letter(true, "confirmed"),
            letter(false, "dispatching"),
            letter(false, ""),
        ],
        ..Group::default()
    };
    group.restore();
    assert!(group.mailbox[0].delivered);
    assert_eq!(group.mailbox[0].turn, "confirmed");
    assert!(group.mailbox[0].error.is_empty());
    assert_eq!(group.mailbox[1].turn, "dispatching");
    assert!(!group.mailbox[1].error.is_empty());
    assert!(group.mailbox[2].turn.is_empty());
    assert!(group.mailbox[2].error.is_empty());
}

#[test]
fn paused_or_stopped_ancestors_block_all_descendants() {
    let mut group = Group {
        root: "lead".into(),
        agents: vec![
            agent("member", "lead", true),
            agent("child", "member", false),
        ],
        team: Some(Team {
            status: "active".into(),
            ..Team::default()
        }),
        ..Group::default()
    };
    group.validate().expect("valid hierarchy");
    assert!(group.allowed("child"));
    group.restore();
    assert!(!group.allowed("member"));
    assert!(!group.allowed("child"));
    assert!(group.allowed("lead"));
    group.team.as_mut().expect("team").status = "active".into();
    group.agents[0].stopped = true;
    assert!(!group.allowed("child"));
}

#[test]
fn invalid_hierarchies_never_restore_as_owned_children() {
    let mut group = Group {
        root: "lead".into(),
        agents: vec![agent("one", "two", false), agent("two", "one", false)],
        ..Group::default()
    };
    assert!(group.validate().is_err());
    group.agents[0].parent = "missing".into();
    assert!(group.validate().is_err());
}
