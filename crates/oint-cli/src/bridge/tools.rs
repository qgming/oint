use serde_json::{Value, json};

const ALL_COLLABORATION_BACKENDS: &[&str] = &["claude", "codex", "pi", "antigravity", "opencode"];

fn collaboration_backends(enabled_backends: &[String]) -> (Vec<String>, bool) {
    let mut selected = Vec::new();
    for backend in enabled_backends {
        let trimmed = backend.trim();
        if !trimmed.is_empty() && !selected.iter().any(|existing| existing == trimmed) {
            selected.push(trimmed.to_owned());
        }
    }
    if selected.is_empty() {
        (
            ALL_COLLABORATION_BACKENDS
                .iter()
                .map(|backend| (*backend).to_owned())
                .collect(),
            false,
        )
    } else {
        (selected, true)
    }
}

pub fn definitions() -> Vec<Value> {
    definitions_with_backends(&[])
}

pub fn definitions_with_backends(enabled_backends: &[String]) -> Vec<Value> {
    let (backends, filtered) = collaboration_backends(enabled_backends);
    let backend_list = backends.join(", ");
    let delegate_desc = if filtered {
        format!(
            "Orchestrate enabled local agents ({backend_list}). Only use these currently enabled CLIs; never select uninstalled or disabled CLIs. action=delegate creates an independent child conversation, including nested delegation. Default mode=async returns IDs immediately; completion is durably delivered as an internal notification after the parent's current turn. Use results without quoting receipt payloads or repeating an already delivered answer. mode=wait waits at most timeoutMs (default 30000, max 45000) then returns live status without cancelling. action=send continues childSessionId. action=list/read/status/wait/cancel inspect owned descendants; capabilities reports only enabled installed providers. Use taskId for one attempt and childSessionId for the conversation. Child agents inherit the root permission policy; omit permissionMode. Coordinate disjoint files in a shared workspace; workspace=worktree uses an isolated Git worktree from HEAD. Return concise results with verification evidence. Never poll in a tight loop."
        )
    } else {
        format!(
            "Orchestrate enabled local agents ({backend_list}). Only use CLIs that are installed and enabled in Agent CLI settings (check action=capabilities). action=delegate creates an independent child conversation, including nested delegation. Default mode=async returns IDs immediately; completion is durably delivered as an internal notification after the parent's current turn. Use results without quoting receipt payloads or repeating an already delivered answer. mode=wait waits at most timeoutMs (default 30000, max 45000) then returns live status without cancelling. action=send continues childSessionId. action=list/read/status/wait/cancel inspect owned descendants; capabilities reports only enabled installed providers. Use taskId for one attempt and childSessionId for the conversation. Child agents inherit the root permission policy; omit permissionMode. Coordinate disjoint files in a shared workspace; workspace=worktree uses an isolated Git worktree from HEAD. Return concise results with verification evidence. Never poll in a tight loop."
        )
    };
    let swarm_desc = if filtered {
        format!(
            "Orchestrate a native cross-CLI Swarm of independent agent sessions using currently enabled CLIs ({backend_list}). Only use these enabled CLIs; never specify uninstalled or disabled CLIs. One conversation owns one persistent Swarm and shared Board across multiple waves. The calling root conversation is the coordinator. action=spawn creates one or a batch of named members (up to 10 active workers; supports title to name the swarm, names[] or name+count for numbered worker pools with auto @group, group for @group wakeups, role=worker|verifier|reviewer, workspace=shared|worktree). Spawned members always use their CLI's default model and inherit the coordinator's permission policy; never specify or switch models. The brief is posted publicly to the shared board and wakes the new members. Waiting members park at zero token cost and stay ready for follow-up waves via @mentions — you do not need to close the swarm between waves. action=shutdown permanently retires a worker (freeing its slot from the 10-worker cap). Even after close, calling spawn/resume/set_coordinator reactivates the swarm on the same board. Only the coordinator can spawn, set_coordinator, pause, resume, respawn, shutdown, or close. All members can inspect status and manage shared tasks (task_create/task_update/task_list/task_get)."
        )
    } else {
        format!(
            "Orchestrate a native cross-CLI Swarm of independent agent sessions ({backend_list}). Only use CLIs that are installed and enabled in Agent CLI settings. One conversation owns one persistent Swarm and shared Board across multiple waves. The calling root conversation is the coordinator. action=spawn creates one or a batch of named members (up to 10 active workers; supports title to name the swarm, names[] or name+count for numbered worker pools with auto @group, group for @group wakeups, role=worker|verifier|reviewer, workspace=shared|worktree). Spawned members always use their CLI's default model and inherit the coordinator's permission policy; never specify or switch models. The brief is posted publicly to the shared board and wakes the new members. Waiting members park at zero token cost and stay ready for follow-up waves via @mentions — you do not need to close the swarm between waves. action=shutdown permanently retires a worker (freeing its slot from the 10-worker cap). Even after close, calling spawn/resume/set_coordinator reactivates the swarm on the same board. Only the coordinator can spawn, set_coordinator, pause, resume, respawn, shutdown, or close. All members can inspect status and manage shared tasks (task_create/task_update/task_list/task_get)."
        )
    };
    let kanban_module_schema = json!({
        "type":"object",
        "properties":{
            "key":{"type":"string","maxLength":64},
            "title":{"type":"string","minLength":1,"maxLength":240},
            "prompt":{"type":"string","minLength":1,"maxLength":65536},
            "cli":{"type":"string","enum":backends},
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
        "Project-level staged orchestration mode for any project session (complementing oint_swarm). Organizes complex work into ordered Stages -> parallel Modules, where each Module runs as an independent root session with its own CLI [{backend_list}], isolated Git worktree, automatic stage squash-merge, and full ability to spawn its own Swarm or subagents. Any project session can start Kanban directly by calling action=create_board or action=set_plan (which auto-attaches a board to the current session and enters Plan Gate so the user can review/adjust in the right-sidebar Kanban panel before starting). Orchestrator actions: create_board, get_board, set_plan, add_stage, add_module, update_module, remove_module, send_module (talk directly to a module session), read_module (inspect module output & diff), set_handoff (record stage handoff brief for the next stage and optionally resume auto-flow), pause_board, resume_board. Module actions: get_board, report_progress (send summary or escalate a blocking question to the Orchestrator)."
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
            "name":"oint_delegate",
            "description":delegate_desc,
            "inputSchema":{
                "type":"object",
                "properties":{
                    "action":{"type":"string","enum":["delegate","send","list","read","status","wait","cancel","capabilities"]},
                    "backend":{"type":"string","enum":backends},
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
                    "cli":{"type":"string","enum":backends},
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
                    "cli":{"type":"string","enum":backends},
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
            "name":"oint_sleep",
            "description":"Pause low-overhead execution for a bounded interval (1 to 3600 seconds) while waiting for external work (CI runs, deployments, timers, builds, or background processes) instead of busy-looping in a shell. Immediately wakes up if the user sends a new message or cancels the turn, returning the wake reason and current time.",
            "inputSchema":{
                "type":"object",
                "properties":{
                    "seconds":{"type":"number","minimum":1,"maximum":3600},
                    "reason":{"type":"string","maxLength":512}
                },
                "required":["seconds"],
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
                    "maxItems":64,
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
    items
}

#[cfg(test)]
mod tests {
    use super::*;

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
                "oint_delegate",
                "oint_swarm",
                "oint_board_post",
                "oint_board_read",
                "oint_kanban",
                "oint_todo",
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
                "oint_delegate",
                "oint_swarm",
                "oint_board_post",
                "oint_board_read",
                "oint_kanban",
                "oint_clock",
                "oint_sleep",
                "oint_checkpoint",
            ]
        );
    }
}
