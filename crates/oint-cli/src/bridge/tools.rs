use serde_json::{Value, json};

pub fn definitions() -> Vec<Value> {
    vec![
        json!({
            "name":"oint_fetch",
            "description":"Fetch the main readable text from one public HTTP or HTTPS webpage. Do not use for local, private, loopback, link-local, or credential-bearing URLs. Redirects are not followed.",
            "inputSchema":{
                "type":"object",
                "properties":{
                    "url":{"type":"string","minLength":1,"maxLength":4096},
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
            "name":"oint_delegate",
            "description":"Orchestrate local agents (claude, codex, pi, antigravity, opencode). action=delegate creates an independent child conversation, including nested delegation. Default mode=async returns IDs immediately; completion is durably delivered as an internal notification after the parent's current turn. Use results without quoting receipt payloads or repeating an already delivered answer. mode=wait waits at most timeoutMs (default 30000, max 45000) then returns live status without cancelling. action=send continues childSessionId. action=list/read/status/wait/cancel inspect owned descendants; capabilities reports installed providers. Use taskId for one attempt and childSessionId for the conversation. Child agents inherit the root permission policy; omit permissionMode. Coordinate disjoint files in a shared workspace; workspace=worktree uses an isolated Git worktree from HEAD. Return concise results with verification evidence. Never poll in a tight loop.",
            "inputSchema":{
                "type":"object",
                "properties":{
                    "action":{"type":"string","enum":["delegate","send","list","read","status","wait","cancel","capabilities"]},
                    "backend":{"type":"string","enum":["claude","codex","pi","antigravity","opencode"]},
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
            "name":"oint_team",
            "description":"Coordinate a team of independent agent sessions. The calling root conversation is the lead. action=spawn creates a named teammate using any installed CLI (up to 10); members inherit the lead's permission policy. Members share a task board (task_create/task_update/task_list/task_get), owners and blockedBy dependencies. action=send addresses lead or members by name. Every member can create or claim tasks and send messages. Only the lead can spawn, pause, resume, respawn, shutdown or close. action=status reports members, tasks and messages. close produces draft minutes. Keep the shared task board current and send concise messages.",
            "inputSchema":{
                "type":"object",
                "properties":{
                    "action":{"type":"string","enum":["spawn","send","task_create","task_update","task_list","task_get","shutdown","pause","resume","respawn","close","status"]},
                    "teamId":{"type":"string"},
                    "leadSessionId":{"type":"string"},
                    "name":{"type":"string","maxLength":64},
                    "cli":{"type":"string","enum":["claude","codex","pi","antigravity","opencode"]},
                    "model":{"type":"string"},
                    "reasoningEffort":{"type":"string"},
                    "workspace":{"type":"string","enum":["shared","worktree"]},
                    "prompt":{"type":"string","maxLength":65536},
                    "to":{"oneOf":[{"type":"string"},{"type":"array","items":{"type":"string"}}]},
                    "message":{"type":"string","maxLength":65536},
                    "summary":{"type":"string"},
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
    let mut items = definitions();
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
                "oint_delegate",
                "oint_team",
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
                "oint_delegate",
                "oint_team",
                "oint_clock",
                "oint_sleep",
                "oint_checkpoint",
            ]
        );
    }
}
