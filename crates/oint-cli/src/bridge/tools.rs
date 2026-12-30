use serde_json::{Value, json};

const ALL_COLLABORATION_BACKENDS: &[&str] =
    &["claude", "codex", "pi", "antigravity", "opencode", "omp"];

mod discovery;
pub use discovery::discover;

pub fn definitions() -> Vec<Value> {
    definitions_with_backends(&[])
}

pub fn definitions_with_backends(enabled_backends: &[String]) -> Vec<Value> {
    let mut backends = Vec::new();
    for backend in enabled_backends {
        let backend = backend.trim();
        if ALL_COLLABORATION_BACKENDS.contains(&backend) && !backends.contains(&backend) {
            backends.push(backend);
        }
    }
    let (cli_schema, availability) = if backends.is_empty() {
        (
            json!({"type":"string","description":"Check availability before selecting a CLI."}),
            "No enabled CLI confirmed. Check availability before starting agents.".to_string(),
        )
    } else {
        (
            json!({"type":"string","enum":backends}),
            format!("Use only enabled local CLIs: {}.", backends.join(", ")),
        )
    };
    let delegate_desc = format!(
        "Delegate independent tasks to local agents. {availability} Check action=capabilities for installed providers. action=delegate creates a child conversation, action=send continues childSessionId. Default mode=async returns IDs immediately; completion is delivered after the parent's turn. mode=wait returns live status after timeoutMs (default 30000, max 45000) without cancelling. Use taskId for one attempt and childSessionId for the conversation. Inspect owned descendants with list/read/status/wait/cancel. Children inherit root permissions. Coordinate disjoint files in shared workspaces; worktree uses an isolated Git worktree from HEAD. Never poll in a tight loop."
    );
    let swarm_desc = format!(
        "Coordinate persistent Swarm members on a shared board. {availability} The root coordinator can spawn up to 10 active workers with names[] or name+count, using CLI defaults and inherited permissions. The public brief wakes them. Idle workers can be woken by @mentions across waves. Only the coordinator can spawn, set_coordinator, pause, resume, respawn, shutdown (retire a worker), or close. All members can inspect status and manage tasks."
    );
    let kanban_module_schema = json!({
        "type":"object",
        "properties":{
            "key":{"type":"string","maxLength":64},
            "title":{"type":"string","minLength":1,"maxLength":240},
            "prompt":{"type":"string","minLength":1,"maxLength":65536},
            "cli":cli_schema,
            "model":{"type":"string","maxLength":256},
            "workspace":{"type":"string","enum":["worktree","shared"]},
            "readonly":{"type":"boolean"},
            "blockedBy":{"type":"array","items":{"type":"string","maxLength":128},"maxItems":16}
        },
        "required":["title","prompt"],
        "additionalProperties":false
    });
    let kanban_stage_schema = json!({
        "type":"object",
        "properties":{
            "title":{"type":"string","minLength":1,"maxLength":240},
            "summary":{"type":"string","maxLength":8192},
            "checkCommand":{"type":"string","maxLength":1024},
            "pauseGate":{"type":"boolean"},
            "modules":{"type":"array","maxItems":24,"items":kanban_module_schema}
        },
        "required":["title","modules"],
        "additionalProperties":false
    });
    let kanban_desc = format!(
        "Plan project stages and parallel modules. {availability} Each module is a separate session. Use create_board or set_plan to attach a board; set_plan enters Plan Gate for user review before starting. The orchestrator can manage stages, message and inspect modules, pause/resume the board, and set handoffs. Modules can get_board or report_progress to escalate blockers."
    );
    vec![
        json!({
            "name":"oint_fetch",
            "description":"Read a public HTTP(S) page with built-in Webxtract. Returns Markdown by default, or plain text, plus available metadata. Follows up to 5 redirects, validating each destination. Do not use local, private, loopback, link-local, or credential-bearing URLs.",
            "inputSchema":{
                "type":"object",
                "properties":{
                    "url":{"type":"string","minLength":1,"maxLength":4096},
                    "format":{"type":"string","enum":["markdown","text"],"default":"markdown"},
                    "frontmatter":{"type":"boolean","default":false,"description":"Prepend YAML metadata to Markdown extracted from HTML."},
                    "maxChars":{"type":"integer","minimum":1000,"maximum":20000}
                },
                "required":["url"],
                "additionalProperties":false
            }
        }),
        json!({
            "name":"oint_search",
            "description":"Search the web using Oint's built-in sources (free Bing, Baidu, Sogou, and 360 Search, or user-configured AnySearch and Tavily with a saved API key). Paid providers only run when explicitly enabled and configured with a saved API key; provider pricing and rate limits vary. Use this for current or externally verifiable information, then cite the returned URLs.",
            "inputSchema":{
                "type":"object",
                "properties":{
                    "query":{"type":"string","minLength":1,"maxLength":2048},
                    "limit":{"type":"integer","minimum":1,"maximum":10}
                },
                "required":["query"],
                "additionalProperties":false
            }
        }),
        json!({
            "name":"oint_code_index",
            "description":"Query the project's prebuilt Tree-sitter AST + cross-language call/route graph index. Prefer this over Glob/Grep/Read cascades to answer codebase questions in 1-3 calls with minimal tokens. Recommended workflow: (1) action=explore (ONE-SHOT bundle: hybrid search + AST-attributed literal hits + cross-file/cross-language flow across calls/renders/callback/HTTP routes + verbatim auto-sliced code blocks — use this FIRST for most questions); (2) action=grep (indexed literal or regex search that attaches enclosing #symbolId, qualified name, and caller count to every match — beats raw grep); (3) action=batch_symbols (fetch multiple symbolIds, names, and/or file line ranges {path, startLine, endLine, aroundLine, radius} in ONE call); (4) action=impact (1-3 hop reverse blast-radius trace across calls, JSX renders, callbacks, HTTP routes, and imports). Also supports: overview (repo structure & hub files), search (ranked hybrid search with exact hit lines & per-file diversity), outline (file imports & AST symbol signatures with line/kind filters), symbol (exact source of one symbol with startLine/endLine pagination), call_graph (callers/callees with relation kind & confidence), status, reindex.",
            "inputSchema":{
                "type":"object",
                "properties":{
                    "action":{"type":"string","enum":["explore","grep","batch_symbols","impact","search","outline","symbol","call_graph","overview","status","reindex"]},
                    "query":{"type":"string","maxLength":512},
                    "pattern":{"type":"string","maxLength":512},
                    "regex":{"type":"boolean"},
                    "caseSensitive":{"type":"boolean"},
                    "path":{"type":"string","maxLength":1024},
                    "symbolId":{"type":"integer","minimum":1},
                    "name":{"type":"string","maxLength":256},
                    "symbolIds":{"type":"array","items":{"type":"integer","minimum":1},"maxItems":24},
                    "names":{"type":"array","items":{"type":"string","minLength":1,"maxLength":256},"maxItems":24},
                    "ranges":{
                        "type":"array",
                        "maxItems":24,
                        "items":{
                            "type":"object",
                            "properties":{
                                "path":{"type":"string","minLength":1,"maxLength":1024},
                                "startLine":{"type":"integer","minimum":1},
                                "endLine":{"type":"integer","minimum":1},
                                "aroundLine":{"type":"integer","minimum":1},
                                "radius":{"type":"integer","minimum":1,"maximum":120}
                            },
                            "required":["path"],
                            "additionalProperties":false
                        }
                    },
                    "language":{"type":"string","maxLength":64},
                    "kind":{"type":"string","maxLength":128},
                    "direction":{"type":"string","enum":["callers","callees","both"]},
                    "depth":{"type":"integer","minimum":1,"maximum":3},
                    "startLine":{"type":"integer","minimum":1},
                    "endLine":{"type":"integer","minimum":1},
                    "limit":{"type":"integer","minimum":1,"maximum":100},
                    "maxChars":{"type":"integer","minimum":500,"maximum":32000},
                    "full":{"type":"boolean"}
                },
                "required":["action"],
                "additionalProperties":false
            }
        }),
        json!({
            "name":"oint_skills",
            "description":"Manage Oint's global skill library. list shows built-in and user skills; read returns SKILL.md or a companion file; create and update write a skill body with a name and description; enable/disable controls availability; delete removes a user skill.",
            "inputSchema":{
                "type":"object",
                "properties":{
                    "action":{"type":"string","enum":["list","read","create","update","delete","enable","disable"]},
                    "id":{"type":"string","minLength":1,"maxLength":64},
                    "path":{"type":"string","maxLength":1024},
                    "name":{"type":"string","minLength":1,"maxLength":64},
                    "description":{"type":"string","minLength":1,"maxLength":1024},
                    "content":{"type":"string","minLength":1,"maxLength":131072},
                },
                "additionalProperties":false
            }
        }),
        json!({
            "name":"oint_delegate",
            "description":delegate_desc,
            "inputSchema":{
                "type":"object",
                "properties":{
                    "action":{"type":"string","enum":["delegate","send","list","read","status","wait","cancel","capabilities"]},
                    "backend":cli_schema,
                    "task":{"type":"string","maxLength":65536},
                    "context":{"type":"string"},
                    "files":{"type":"array","items":{"type":"string"}},
                    "expectedResult":{"type":"string"},
                    "childSessionId":{"type":"string"},
                    "taskId":{"type":"string"},
                    "mode":{"type":"string","enum":["async","wait"]},
                    "sendMode":{"type":"string","enum":["auto","queue","restart"]},
                    "timeoutMs":{"type":"integer","minimum":0,"maximum":45000},
                    "freshContext":{"type":"boolean"},
                    "workspace":{"type":"string","enum":["shared","worktree"]},
                    "model":{"type":"string"},
                    "reasoningEffort":{"type":"string"},
                    "agent":{"type":"string"}
                },
                "additionalProperties":false
            }
        }),
        json!({
            "name":"oint_swarm",
            "description":swarm_desc,
            "inputSchema":{
                "type":"object",
                "properties":{
                    "action":{"type":"string","enum":["spawn","status","pause","resume","respawn","shutdown","close","set_coordinator","task_create","task_update","task_list","task_get"]},
                    "swarmId":{"type":"string"},
                    "leadSessionId":{"type":"string"},
                    "title":{"type":"string","maxLength":120},
                    "name":{"type":"string","maxLength":64},
                    "names":{"type":"array","items":{"type":"string","maxLength":64},"minItems":1,"maxItems":10},
                    "count":{"type":"integer","minimum":1,"maximum":10},
                    "group":{"type":"string","maxLength":64},
                    "role":{"type":"string","enum":["worker","verifier","reviewer"]},
                    "cli":cli_schema,
                    "workspace":{"type":"string","enum":["shared","worktree"]},
                    "brief":{"type":"string","maxLength":65536},
                    "enabled":{"type":"boolean"},
                    "taskId":{"type":"string"},
                    "subject":{"type":"string","maxLength":500},
                    "description":{"type":"string","maxLength":65536},
                    "result":{"type":"string","maxLength":65536},
                    "owner":{"type":"string"},
                    "blockedBy":{"type":"array","items":{"type":"string"}},
                    "addBlockedBy":{"type":"array","items":{"type":"string"}},
                    "status":{"type":"string","enum":["pending","in_progress","completed"]}
                },
                "required":["action"],
                "additionalProperties":false
            }
        }),
        json!({
            "name":"oint_board_post",
            "description":"Append a message to the Swarm's shared append-only message board and assign the next monotonic #seq number. Mentions in text (@name, @group, @all, @coordinator) act as wake doorbells for parked idle members; prefixing with `fyi @name` informs without waking. Use optional channel (default `general`) and kind (`post`, `verdict`, `status`) to keep discussions structured.",
            "inputSchema":{
                "type":"object",
                "properties":{
                    "text":{"type":"string","minLength":1,"maxLength":49152},
                    "channel":{"type":"string","maxLength":64},
                    "kind":{"type":"string","enum":["post","verdict","status"]},
                    "mentions":{"type":"array","items":{"type":"string","maxLength":64},"maxItems":20},
                    "fyi":{"type":"array","items":{"type":"string","maxLength":64},"maxItems":20}
                },
                "required":["text"],
                "additionalProperties":false
            }
        }),
        json!({
            "name":"oint_board_read",
            "description":"Incrementally read posts from the Swarm's shared message board and advance your read cursor. Omit sinceSeq to read all unread posts since your last read cursor; optionally filter by channel or limit the returned count.",
            "inputSchema":{
                "type":"object",
                "properties":{
                    "sinceSeq":{"type":"integer","minimum":0},
                    "channel":{"type":"string","maxLength":64},
                    "limit":{"type":"integer","minimum":1,"maximum":200}
                },
                "additionalProperties":false
            }
        }),
        json!({
            "name":"oint_kanban",
            "description":kanban_desc,
            "inputSchema":{
                "type":"object",
                "properties":{
                    "action":{"type":"string","enum":["create_board","get_board","set_plan","add_stage","add_module","update_module","remove_module","send_module","read_module","set_handoff","pause_board","resume_board","report_progress"]},
                    "boardId":{"type":"string","maxLength":128},
                    "title":{"type":"string","maxLength":240},
                    "description":{"type":"string","maxLength":16384},
                    "stageId":{"type":"string","maxLength":128},
                    "moduleId":{"type":"string","maxLength":128},
                    "cli":cli_schema,
                    "model":{"type":"string","maxLength":256},
                    "prompt":{"type":"string","maxLength":65536},
                    "message":{"type":"string","maxLength":65536},
                    "summary":{"type":"string","maxLength":16384},
                    "handoffBrief":{"type":"string","maxLength":32768},
                    "checkCommand":{"type":"string","maxLength":1024},
                    "workspace":{"type":"string","enum":["worktree","shared"]},
                    "readonly":{"type":"boolean"},
                    "pauseGate":{"type":"boolean"},
                    "escalate":{"type":"boolean"},
                    "resume":{"type":"boolean"},
                    "blockedBy":{"type":"array","items":{"type":"string","maxLength":128},"maxItems":32},
                    "stages":{"type":"array","maxItems":20,"items":kanban_stage_schema}
                },
                "required":["action"],
                "additionalProperties":false
            }
        }),
    ]
}

pub(super) fn sleep_definition() -> Value {
    json!({
        "name":"oint_sleep",
        "description":"Wait for external work such as a build, CI run, or deployment for 1 to 3600 seconds without busy polling. Stopping or cancelling the current turn interrupts the wait. Returns the elapsed time and wake reason.",
        "inputSchema":{
            "type":"object",
            "properties":{
                "seconds":{"type":"number","minimum":1,"maximum":3600},
                "reason":{"type":"string","maxLength":512}
            },
            "required":["seconds"],
            "additionalProperties":false
        }
    })
}

pub fn persistent_definitions() -> Vec<Value> {
    vec![
        json!({
            "name":"oint_clock",
            "description":"Read the current wall-clock time (UTC and local), elapsed session and turn durations, persistent mode time budget remaining, and the current checkpoint revision. Use this whenever making time-sensitive decisions, scheduling waits, or checking progress against a time window.",
            "inputSchema":{
                "type":"object",
                "properties":{},
                "additionalProperties":false
            }
        }),
        json!({
            "name":"oint_checkpoint",
            "description":"Persist or inspect a structured progress checkpoint for this persistent session. Saved checkpoints survive context compaction, CLI restarts, and model handoffs, and are automatically re-injected after context compaction. Save checkpoints at major milestones, before long waits, or before risky steps.",
            "inputSchema":{
                "type":"object",
                "properties":{
                    "action":{"type":"string","enum":["save","read","clear"]},
                    "goal":{"type":"string","maxLength":8192},
                    "status":{"type":"string","enum":["in_progress","waiting","blocked","completed"]},
                    "completed":{"type":"array","items":{"type":"string","maxLength":2048},"maxItems":64},
                    "nextSteps":{"type":"array","items":{"type":"string","maxLength":2048},"maxItems":64},
                    "notes":{"type":"string","maxLength":32768}
                },
                "additionalProperties":false
            }
        }),
    ]
}

pub fn todo_definition() -> Value {
    json!({
        "name":"oint_todo",
        "description":"Manage a per-session todo list displayed in the Oint conversation status panel. Use action=write (or pass items directly) to update the todo list with pending, in_progress, and completed items; action=read to inspect the saved list; action=clear to remove all items. Keep the list concise and mark items completed as soon as finished.",
        "inputSchema":{
            "type":"object",
            "properties":{
                "action":{"type":"string","enum":["write","read","clear"]},
                "items":{
                    "type":"array",
                    "maxItems":128,
                    "items":{
                        "type":"object",
                        "properties":{
                            "id":{"type":"string","maxLength":64},
                            "content":{"type":"string","minLength":1,"maxLength":2048},
                            "status":{"type":"string","enum":["pending","in_progress","completed"]}
                        },
                        "required":["content"],
                        "additionalProperties":false
                    }
                }
            },
            "additionalProperties":false
        }
    })
}

pub fn group_for(tool: &str) -> Option<&'static str> {
    match tool {
        "oint_code_index" => Some("code"),
        "oint_fetch" | "oint_search" => Some("web"),
        "oint_delegate" => Some("delegate"),
        "oint_swarm" | "oint_board_post" | "oint_board_read" => Some("swarm"),
        "oint_kanban" => Some("kanban"),
        "oint_todo" => Some("progress"),
        "oint_skills" => Some("skills"),
        _ => None,
    }
}

pub fn catalog(persistent: bool, enabled_backends: &[String], disabled: &[String]) -> Vec<Value> {
    let mut items = definitions_with_backends(enabled_backends);
    let mut todo = todo_definition();
    if persistent && !disabled.iter().any(|name| name == "oint_checkpoint") {
        todo["description"] = json!(
            "Manage the session task list and durable checkpoint. write accepts items, checkpoint or both; omit items to preserve the list. read inspects progress. clear removes only the list; clear_checkpoint removes only the checkpoint."
        );
        let fields = &mut todo["inputSchema"]["properties"];
        fields["action"]["enum"] = json!(["read", "write", "clear", "clear_checkpoint"]);
        fields["checkpoint"] = json!({
            "type":"object",
            "properties":{
                "goal":{"type":"string","maxLength":8192},
                "status":{"type":"string","enum":["in_progress","waiting","blocked","completed"]},
                "notes":{"type":"string","maxLength":32768}
            },
            "additionalProperties":false
        });
    }
    items.push(todo);
    items.retain(|item| !disabled.iter().any(|name| item["name"] == *name));
    items
}

pub fn published(persistent: bool, enabled_backends: &[String], disabled: &[String]) -> Vec<Value> {
    let catalog = catalog(persistent, enabled_backends, disabled);
    let mut tools = Vec::new();
    if !catalog.is_empty() {
        let names: Vec<_> = catalog
            .iter()
            .filter_map(|item| item["name"].as_str())
            .collect();
        let mut groups: Vec<_> = names.iter().filter_map(|name| group_for(name)).collect();
        groups.sort_unstable();
        groups.dedup();
        tools.push(json!({
            "name":"oint_tools",
            "description":"Use Oint tools. list optionally filters by group. describe a tool or group, optionally by action, for input schema and example. call requires tool and input; put the tool's action inside input. Call directly if you know the arguments.",
            "inputSchema":{
                "type":"object",
                "properties":{
                    "op":{"type":"string","enum":["list","describe","call"]},
                    "group":{"type":"string","enum":groups},
                    "tool":{"type":"string","enum":names},
                    "action":{"type":"string"},
                    "input":{"type":"object","additionalProperties":true}
                },
                "required":["op"],
                "additionalProperties":false
            }
        }));
    }
    if persistent {
        tools.extend(persistent_definitions().into_iter().filter(|item| {
            item["name"] != "oint_checkpoint" && !disabled.iter().any(|name| item["name"] == *name)
        }));
    }
    if !disabled.iter().any(|name| name == "oint_sleep") {
        tools.push(sleep_definition());
    }
    tools
}

pub fn definitions_for(persistent: bool) -> Vec<Value> {
    definitions_for_backends(persistent, &[])
}

pub fn definitions_for_backends(persistent: bool, enabled_backends: &[String]) -> Vec<Value> {
    let mut items = definitions_with_backends(enabled_backends);
    if persistent {
        items.extend(persistent_definitions());
    } else {
        items.push(todo_definition());
    }
    items.push(sleep_definition());
    items
}

/// The unabridged definitions used by discovery and publication, for the
/// settings inspector. Disabled tools remain inspectable here.
pub fn documentation(name: &str, enabled_backends: &[String]) -> Result<Value, String> {
    let catalog = catalog(true, enabled_backends, &[]);
    let published = published(true, enabled_backends, &[]);
    if group_for(name).is_some() {
        let mut discovery = discover(&catalog, &json!({"op":"describe", "tool":name}))?;
        let mut entry = discovery["tools"][0].take();
        entry["router"] = published
            .into_iter()
            .find(|tool| tool["name"] == "oint_tools")
            .ok_or("Oint tool router is unavailable")?;
        return Ok(entry);
    }
    published
        .into_iter()
        .find(|tool| tool["name"] == name)
        .ok_or_else(|| format!("Unknown built-in tool: {name}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_documentation_matches_agent_discovery_and_router() {
        let backends = vec!["codex".to_owned()];
        let catalog = catalog(true, &backends, &[]);
        let published = published(true, &backends, &[]);
        for definition in &catalog {
            let name = definition["name"].as_str().unwrap();
            let inspected = documentation(name, &backends).unwrap();
            let discovered = discover(&catalog, &json!({"op":"describe","tool":name})).unwrap();
            assert_eq!(
                inspected["description"],
                discovered["tools"][0]["description"]
            );
            assert_eq!(inspected["inputSchema"], definition["inputSchema"]);
            assert_eq!(inspected["example"], discovered["tools"][0]["example"]);
            assert_eq!(inspected["router"], published[0]);
        }
        assert_eq!(
            documentation("oint_clock", &backends).unwrap(),
            published[1]
        );
        assert_eq!(
            documentation("oint_sleep", &backends).unwrap(),
            published[2]
        );
        assert!(documentation("missing", &backends).is_err());
        assert!(documentation("oint_checkpoint", &backends).is_err());
    }

    #[test]
    fn definitions_for_backends_restricts_enums_to_enabled_clis() {
        let defs = definitions_for_backends(false, &["claude".into(), "codex".into()]);
        let delegate = defs
            .iter()
            .find(|item| item["name"] == "oint_delegate")
            .unwrap();
        let swarm = defs
            .iter()
            .find(|item| item["name"] == "oint_swarm")
            .unwrap();
        assert_eq!(
            delegate["inputSchema"]["properties"]["backend"]["enum"],
            json!(["claude", "codex"])
        );
        assert_eq!(
            swarm["inputSchema"]["properties"]["cli"]["enum"],
            json!(["claude", "codex"])
        );
        assert!(
            swarm["description"]
                .as_str()
                .unwrap()
                .contains("claude, codex")
        );
        assert!(!swarm["description"].as_str().unwrap().contains("opencode"));
    }

    #[test]
    fn definitions_for_backends_includes_enabled_omp() {
        let defs = definitions_for_backends(false, &["omp".into()]);
        let delegate = defs
            .iter()
            .find(|item| item["name"] == "oint_delegate")
            .unwrap();
        assert_eq!(
            delegate["inputSchema"]["properties"]["backend"]["enum"],
            json!(["omp"])
        );
    }

    #[test]
    fn published_sleep_is_available_in_both_modes_unless_disabled() {
        for persistent in [false, true] {
            let tools = published(persistent, &[], &[]);
            assert!(tools.contains(&sleep_definition()));
            assert_eq!(
                tools.iter().any(|tool| tool["name"] == "oint_clock"),
                persistent
            );
            let tools = published(persistent, &[], &["oint_sleep".into()]);
            assert!(!tools.iter().any(|tool| tool["name"] == "oint_sleep"));
        }
    }

    #[test]
    fn definitions_for_appends_persistent_tools_only_when_enabled() {
        let base_defs = definitions_for(false);
        let base_names: Vec<&str> = base_defs
            .iter()
            .filter_map(|item| item["name"].as_str())
            .collect();
        assert_eq!(
            base_names,
            vec![
                "oint_fetch",
                "oint_search",
                "oint_code_index",
                "oint_skills",
                "oint_delegate",
                "oint_swarm",
                "oint_board_post",
                "oint_board_read",
                "oint_kanban",
                "oint_todo",
                "oint_sleep",
            ]
        );

        let persistent_defs = definitions_for(true);
        let persistent_names: Vec<&str> = persistent_defs
            .iter()
            .filter_map(|item| item["name"].as_str())
            .collect();
        assert_eq!(
            persistent_names,
            vec![
                "oint_fetch",
                "oint_search",
                "oint_code_index",
                "oint_skills",
                "oint_delegate",
                "oint_swarm",
                "oint_board_post",
                "oint_board_read",
                "oint_kanban",
                "oint_clock",
                "oint_checkpoint",
                "oint_sleep",
            ]
        );
    }
}
