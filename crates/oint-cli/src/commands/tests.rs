use super::*;
use serde_json::json;

#[test]
fn claude_reads_metadata_and_name_only_updates_preserve_known_hints() {
    let initial = claude(&json!({"commands":[{"name":"review","description":"Review code","argumentHint":"<path>","builtin":true}]})).unwrap();
    assert!(initial.supported);
    assert_eq!(initial.commands[0].insert_text, "/review");
    assert_eq!(initial.commands[0].source, "builtin");
    let updated = claude_update(
        &json!({"slash_commands":["review","new-command"]}),
        Some(&initial),
    )
    .unwrap();
    assert_eq!(updated.commands[0], initial.commands[0]);
    assert_eq!(updated.commands[1].name, "new-command");
    assert!(claude(&json!({"commands":[]})).unwrap().commands.is_empty());
    assert!(claude(&json!({"commands":null})).is_none());
}

#[test]
fn invalid_names_duplicates_and_unbounded_metadata_are_not_exposed() {
    let catalog = claude(&json!({"commands":[
        {"name":"/review","description":"x".repeat(2048),"argumentHint":"y".repeat(512)},
        {"name":"review"},{"name":"bad command"},{"name":"bad\ncommand"},
        {"name":"/usr/local"},{"name":""},{"name":"x".repeat(129)},null,42,
        {"name":"plugin:command-name_2","description":"before\u{0000}after"}
    ]}))
    .unwrap();
    assert_eq!(catalog.commands.len(), 2);
    assert_eq!(catalog.commands[0].description.len(), 1024);
    assert_eq!(catalog.commands[0].argument_hint.len(), 256);
    assert_eq!(catalog.commands[1].name, "plugin:command-name_2");
    assert_eq!(catalog.commands[1].description, "beforeafter");
}

#[test]
fn pi_lists_only_the_commands_advertised_by_rpc_including_skill_prefixes() {
    let catalog = pi(&json!({"commands":[
        {"name":"skill:review","description":"Review","source":"skill"},
        {"name":"template","description":"Template","source":"prompt"}
    ]}));
    assert!(catalog.supported);
    assert_eq!(catalog.commands[0].insert_text, "/skill:review");
    assert_eq!(catalog.commands[0].source, "skill");
    assert_eq!(catalog.commands.len(), 2);
    assert!(!pi(&json!({})).supported);
}

#[test]
fn acp_reads_argument_hints_and_empty_full_replacements() {
    let catalog = acp(
        &json!({"sessionUpdate":"available_commands_update","availableCommands":[
            {"name":"review","description":"Review","input":{"hint":"<file>"}}
        ]}),
    )
    .unwrap();
    assert_eq!(catalog.commands[0].argument_hint, "<file>");
    let empty =
        acp(&json!({"sessionUpdate":"available_commands_update","availableCommands":[]})).unwrap();
    assert!(empty.supported);
    assert!(empty.commands.is_empty());
    assert!(acp(&json!({"sessionUpdate":"agent_message_chunk"})).is_none());
}

#[test]
fn codex_uses_enabled_unambiguous_skills_and_native_dollar_invocations() {
    let catalog = codex(&json!({"data":[{"skills":[
        {"name":"review","description":"Long description","interface":{"shortDescription":"Review code"}},
        {"name":"disabled","enabled":false},{"name":"duplicate"},{"name":"duplicate"}
    ],"errors":[{"message":"Invalid SKILL.md"}]}]}));
    assert!(catalog.supported);
    assert_eq!(catalog.commands.len(), 1);
    assert_eq!(catalog.commands[0].insert_text, "$review");
    assert_eq!(catalog.commands[0].description, "Review code");
    assert!(catalog.notice.contains("同名技能"));
    assert!(catalog.notice.contains("部分技能加载失败"));
    assert!(!codex(&json!({})).supported);
}

#[test]
fn command_limits_still_check_duplicates_beyond_the_visible_skill_limit() {
    let mut skills: Vec<_> = (0..MAX_COMMANDS + 10)
        .map(|index| json!({"name":format!("skill-{index}")}))
        .collect();
    skills.push(json!({"name":"skill-0"}));
    let catalog = codex(&json!({"data":[{"skills":skills}]}));
    assert_eq!(catalog.commands.len(), MAX_COMMANDS - 1);
    assert!(
        !catalog
            .commands
            .iter()
            .any(|command| command.name == "skill-0")
    );
    let commands: Vec<_> = (0..MAX_COMMANDS + 10)
        .map(|index| json!({"name":format!("command-{index}")}))
        .collect();
    assert_eq!(
        claude(&json!({"commands":commands}))
            .unwrap()
            .commands
            .len(),
        MAX_COMMANDS
    );
}
