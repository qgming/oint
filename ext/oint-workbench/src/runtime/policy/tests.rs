use super::*;
use serde_json::json;

fn cwd() -> &'static str {
    env!("CARGO_MANIFEST_DIR")
}

#[test]
fn grouped_calls_use_inner_permissions_and_workspace_checks() {
    for name in ["oint_tools", "mcp__oint__oint_tools", "oint__oint_tools"] {
        let allow = |input: Value| {
            automatic(
                PermissionMode::AskForApproval,
                cwd(),
                "permission",
                name,
                &json!({"tool_name":name,"tool_input":input}),
                &[],
            )
        };
        assert_eq!(
            allow(json!({"op":"describe","group":"web"})),
            Some(ApprovalDecision::Allow)
        );
        assert_eq!(
            allow(json!({"op":"call","tool":"oint_todo","input":{"action":"read"}})),
            Some(ApprovalDecision::Allow)
        );
        assert_eq!(
            allow(json!({"op":"call","tool":"oint_skills","input":{"action":"list"}})),
            Some(ApprovalDecision::Allow)
        );
        assert_eq!(
            allow(
                json!({"op":"call","tool":"oint_skills","input":{"action":"create","name":"review","description":"Review changes","content":"Review the change."}})
            ),
            Some(ApprovalDecision::Allow)
        );
        assert_eq!(
            allow(json!({"op":"call","tool":"oint_code_index","input":{"path":"../private"}})),
            None
        );
        for target in [
            "oint_search",
            "oint_fetch",
            "oint_kanban",
            "oint_sleep",
            "oint_tools",
            "Bash",
        ] {
            let input = json!({"op":"call", "tool":target, "input":{}});
            assert_eq!(allow(input.clone()), None);
            assert!(!ordinary(
                PermissionMode::AskForApproval,
                Path::new(cwd()),
                "",
                &json!({"toolCall":{"name":name,"kind":"read","rawInput":input}})
            ));
        }
        assert_eq!(allow(json!({"op":"list","input":{}})), None);
        assert_eq!(
            allow(json!({"op":"call","tool":"oint_todo","input":null})),
            None
        );
    }
}

#[test]
fn full_access_only_answers_verified_tool_requests() {
    let request = json!({"tool_name":"Bash","input":{"command":"git status"}});
    assert_eq!(
        automatic(
            PermissionMode::FullAccess,
            cwd(),
            "permission",
            "Bash",
            &request,
            &[]
        ),
        Some(ApprovalDecision::Allow)
    );
    for kind in ["question", "select", "elicitation"] {
        assert_eq!(
            automatic(
                PermissionMode::FullAccess,
                cwd(),
                kind,
                "Bash",
                &request,
                &[]
            ),
            None
        );
    }
    assert_eq!(
        automatic(
            PermissionMode::FullAccess,
            cwd(),
            "permission",
            "Confirm",
            &json!({"method":"confirm"}),
            &[]
        ),
        None
    );
    assert_eq!(
        automatic(
            PermissionMode::FullAccess,
            cwd(),
            "permission",
            "Question",
            &json!({"tool_name":"AskUserQuestion"}),
            &[]
        ),
        None
    );
}

#[test]
fn ask_mode_allows_only_workspace_reads() {
    let request = json!({"tool_name":"Read","input":{"file_path":"Cargo.toml"}});
    assert_eq!(
        automatic(
            PermissionMode::AskForApproval,
            cwd(),
            "permission",
            "Read",
            &request,
            &[]
        ),
        Some(ApprovalDecision::Allow)
    );
    for path in ["../secret.txt", ".env", ".git/config"] {
        let request = json!({"tool_name":"Read","input":{"file_path":path}});
        assert_eq!(
            automatic(
                PermissionMode::AskForApproval,
                cwd(),
                "permission",
                "Read",
                &request,
                &[]
            ),
            None
        );
    }
}

#[test]
fn auto_edit_requires_safe_paths_and_routine_commands() {
    let edit = json!({"tool_name":"Edit","input":{"file_path":"new.rs"}});
    assert_eq!(
        automatic(
            PermissionMode::AutoEdit,
            cwd(),
            "permission",
            "Edit",
            &edit,
            &[]
        ),
        Some(ApprovalDecision::Allow)
    );
    assert_eq!(
        automatic(
            PermissionMode::AskForApproval,
            cwd(),
            "permission",
            "Edit",
            &edit,
            &[]
        ),
        None
    );
    let routine = json!({"command":"git status --short"});
    assert!(ordinary(
        PermissionMode::AutoEdit,
        Path::new(cwd()),
        "item/commandExecution/requestApproval",
        &routine
    ));
    for command in [
        "git status; Remove-Item -Recurse .",
        "git diff --ext-diff",
        "node script.js",
    ] {
        let request = json!({"command":command});
        assert!(!ordinary(
            PermissionMode::AutoEdit,
            Path::new(cwd()),
            "item/commandExecution/requestApproval",
            &request
        ));
    }
    let deletion = json!({"tool_name":"apply_patch","input":{"command":"*** Begin Patch\n*** Delete File: old.rs\n*** End Patch"}});
    assert_eq!(
        automatic(
            PermissionMode::AutoEdit,
            cwd(),
            "permission",
            "apply_patch",
            &deletion,
            &[]
        ),
        Some(ApprovalDecision::Allow)
    );
}

#[test]
fn auto_edit_automatically_allows_permission_requests_but_not_questions() {
    let request =
        json!({"tool_name":"Bash","input":{"command":"node install.js && git clean -fd"}});
    assert_eq!(
        automatic(
            PermissionMode::AutoEdit,
            cwd(),
            "permission",
            "Bash",
            &request,
            &[]
        ),
        Some(ApprovalDecision::Allow)
    );
    assert_eq!(
        automatic(
            PermissionMode::AutoEdit,
            cwd(),
            "question",
            "AskUserQuestion",
            &request,
            &[]
        ),
        None
    );
    let choice = PermissionOption {
        id: "0".into(),
        label: "Allow once".into(),
        kind: Some("allow_once".into()),
    };
    assert_eq!(
        automatic(
            PermissionMode::AutoEdit,
            cwd(),
            "decision",
            "Command execution",
            &json!({"toolCall":{"name":"shell","rawInput":{"command":"node install.js"}}}),
            &[choice]
        ),
        Some(ApprovalDecision::Select("0".into()))
    );
}

#[test]
fn opaque_options_never_choose_reject_or_ambiguous_ids() {
    let request = json!({"toolCall":{"kind":"read","rawInput":{"path":"Cargo.toml"}}});
    let allowed = PermissionOption {
        id: "opaque-allow".into(),
        label: "Allow once".into(),
        kind: Some("allow_once".into()),
    };
    let rejected = PermissionOption {
        id: "opaque-reject".into(),
        label: "Reject".into(),
        kind: Some("reject_once".into()),
    };
    assert_eq!(
        automatic(
            PermissionMode::FullAccess,
            cwd(),
            "decision",
            "Read",
            &request,
            std::slice::from_ref(&rejected)
        ),
        None
    );
    assert_eq!(
        automatic(
            PermissionMode::FullAccess,
            cwd(),
            "decision",
            "Read",
            &request,
            &[rejected, allowed.clone()]
        ),
        Some(ApprovalDecision::Select("opaque-allow".into()))
    );
    assert_eq!(
        automatic(
            PermissionMode::FullAccess,
            cwd(),
            "decision",
            "Read",
            &request,
            &[allowed.clone(), allowed]
        ),
        None
    );
}

#[test]
fn builtin_swarm_and_delegate_tools_are_allowed_without_prompt() {
    for name in [
        "oint_delegate",
        "oint_swarm",
        "oint_board_post",
        "oint_board_read",
        "oint_skills",
        "mcp__oint__oint_swarm",
        "mcp__oint__oint_board_post",
        "mcp__oint__oint_board_read",
        "mcp__oint__oint_skills",
        "oint__oint_swarm",
        "oint__oint_skills",
    ] {
        let request = json!({"tool_name": name, "input": {"action": "status"}});
        assert_eq!(
            automatic(
                PermissionMode::AskForApproval,
                cwd(),
                "permission",
                name,
                &request,
                &[]
            ),
            Some(ApprovalDecision::Allow),
            "expected {name} to be allowed automatically"
        );
    }
}
