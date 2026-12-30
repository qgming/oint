use super::*;
use oint_cli::bridge::tools;
use serde_json::Value;

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub(super) struct Access {
    pub disabled: Vec<String>,
    pub persistent: bool,
}

impl Access {
    pub fn enabled(&self, name: &str) -> bool {
        !self.disabled.iter().any(|tool| tool == name)
            && (self.persistent || !matches!(name, "oint_clock" | "oint_checkpoint"))
    }

    pub fn automatic(&self) -> bool {
        self.enabled("oint_checkpoint") && self.enabled("oint_todo")
    }

    pub fn instructions(&self) -> String {
        let mut lines = Vec::new();
        for (name, rule) in [
            (
                "oint_code_index",
                "code: prefer the ready index for repository exploration and impact",
            ),
            (
                "oint_search",
                "web: search for current public information, cite URLs",
            ),
            ("oint_fetch", "web: extract a public page"),
            (
                "oint_delegate",
                "delegate: independent subtasks across enabled CLIs",
            ),
            ("oint_swarm", "swarm: coordinated parallel work"),
            (
                "oint_kanban",
                "kanban: staged project delivery with review gates",
            ),
            (
                "oint_todo",
                "progress: track multi-step work without duplicating native plans",
            ),
            (
                "oint_skills",
                "skills: read and manage the global skill library",
            ),
        ] {
            if self.enabled(name) {
                lines.push(rule);
            }
        }
        if self.enabled("oint_board_read") || self.enabled("oint_board_post") {
            lines.push("swarm: team board");
        }
        let mut prompt = String::new();
        if !lines.is_empty() {
            prompt = format!(
                "<oint_capabilities>Use oint_tools (or its MCP-qualified name). Inner names are not standalone tools. Discover with {{\"op\":\"describe\",\"group\":\"...\"}}, execute with {{\"op\":\"call\",\"tool\":\"oint_...\",\"input\":{{...}}}}. Prefer these when applicable: {}. Respect user intent and approvals.</oint_capabilities>",
                lines.join("; ")
            );
        }
        if self.enabled("oint_sleep") {
            prompt.push_str("\nUse oint_sleep (or its MCP-qualified name) for interruptible waits on external work.");
        }
        if self.persistent {
            prompt.push_str("\n<persistent_mode>Work autonomously within the active permission policy until verified or blocked. ");
            if self.enabled("oint_clock") {
                prompt.push_str("Use oint_clock for time and remaining budget. ");
            }
            if self.automatic() {
                prompt.push_str("Use oint_tools progress (oint_todo write) at milestones and before long waits or risky changes. Each write saves a recovery snapshot. Include checkpoint {goal, status, notes} for decisions and blockers. Read current items after compaction; do not repeat completed work. ");
            }
            prompt.push_str("Provide a concise verified summary.</persistent_mode>");
        }
        prompt
    }

    pub fn recommend(&self, text: &str, indexed: bool) -> Option<String> {
        let text = text
            .chars()
            .take(4096)
            .collect::<String>()
            .to_ascii_lowercase();
        let has = |terms: &[&str]| terms.iter().any(|term| text.contains(term));
        let name = if has(&[
            "蜂群",
            "swarm",
            "多个 agent",
            "多个agent",
            "多智能体协作",
            "parallel agents",
        ]) {
            "oint_swarm"
        } else if has(&[
            "看板",
            "kanban",
            "分阶段开发",
            "多阶段开发",
            "staged delivery",
        ]) {
            "oint_kanban"
        } else if has(&[
            "委派",
            "delegate",
            "子智能体",
            "子代理",
            "subagent",
            "让 claude",
            "让 codex",
        ]) {
            "oint_delegate"
        } else if has(&[
            "待办",
            "todo list",
            "任务清单",
            "记录进度",
            "track progress",
        ]) {
            "oint_todo"
        } else if has(&["https://", "http://"]) {
            "oint_fetch"
        } else if has(&[
            "联网",
            "网上搜索",
            "最新文档",
            "最新的官方文档",
            "web search",
            "search online",
            "latest documentation",
        ]) {
            "oint_search"
        } else if indexed
            && has(&[
                "项目架构",
                "分析这个项目",
                "调用链",
                "影响范围",
                "哪些地方调用",
                "call graph",
                "codebase",
                "repository architecture",
            ])
        {
            "oint_code_index"
        } else {
            return None;
        };
        if !self.enabled(name) {
            return None;
        }
        let group = tools::group_for(name)?;
        Some(format!(
            "<oint_recommendation>Consider {name} via oint_tools (group={group}); this suggestion is not authorization.</oint_recommendation>"
        ))
    }
}

impl Actor {
    pub(super) fn tool_access(
        &self,
        session: &str,
        persistent: bool,
        preferences: &[(String, String)],
    ) -> Result<Access, String> {
        let mut disabled: Vec<_> = preferences
            .iter()
            .filter(|(_, value)| value == "false")
            .filter_map(|(key, _)| key.strip_prefix("builtinTool."))
            .filter(|name| !name.contains('.'))
            .map(str::to_owned)
            .collect();
        let target = self
            .store
            .get_session(session)
            .map_err(|error| error.to_string())?
            .ok_or("会话不存在")?;
        if target.project_id.is_empty() {
            disabled.extend(["oint_code_index".to_owned(), "oint_kanban".to_owned()]);
        } else {
            let overridden = self
                .groups
                .session_cwd(session)
                .or_else(|| self.kanban.session_cwd(session));
            let index_allowed = self
                .store
                .project_index_config(&target.project_id)
                .map_err(|error| error.to_string())?
                .enabled
                && overridden.is_none_or(|cwd| {
                    self.store
                        .project_path(&target.project_id)
                        .is_ok_and(|root| root == Path::new(cwd))
                });
            if !index_allowed {
                disabled.push("oint_code_index".into());
            }
        }
        disabled.sort_unstable();
        disabled.dedup();
        Ok(Access {
            disabled,
            persistent,
        })
    }
}

#[derive(Debug)]
pub(super) enum Route {
    Discovery(Value),
    Call(String, Value),
}

pub(super) fn route(
    access: &Access,
    backends: &[String],
    name: String,
    mut request: Value,
) -> Result<Route, String> {
    if !is_gateway(&name) {
        if !access.enabled(&name) || (name == "oint_checkpoint" && !access.automatic()) {
            return Err(format!("{name} 在当前会话不可用或已关闭。"));
        }
        if tools::group_for(&name).is_none()
            && !matches!(
                name.as_str(),
                "oint_clock" | "oint_sleep" | "oint_checkpoint"
            )
        {
            return Err(format!("未知工具：{name}"));
        }
        return Ok(Route::Call(name, request));
    }
    let catalog = tools::catalog(access.persistent, backends, &access.disabled);
    match request["op"].as_str() {
        Some("list" | "describe") => tools::discover(&catalog, &request).map(Route::Discovery),
        Some("call") => {
            let target = request["tool"]
                .as_str()
                .ok_or("call 需要 tool 名称")?
                .to_owned();
            if request.as_object().is_none_or(|fields| {
                fields
                    .keys()
                    .any(|key| !matches!(key.as_str(), "op" | "tool" | "input"))
            }) {
                return Err("call 参数应放在 input 对象内".into());
            }
            let definition = catalog
                .iter()
                .find(|definition| definition["name"] == target)
                .ok_or_else(|| {
                    format!("{target} 不属于当前可调用的工具组，可能已关闭。请用 list 查看。")
                })?;
            let input = request
                .get_mut("input")
                .map(Value::take)
                .ok_or("call 需要 input 对象，无参数时请传 {}")?;
            validate_input(&definition["inputSchema"], &input, &target)?;
            Ok(Route::Call(target, input))
        }
        _ => Err("oint_tools 需要 op=list、describe 或 call".into()),
    }
}

fn is_gateway(name: &str) -> bool {
    matches!(
        name,
        "oint_tools" | "mcp__oint__oint_tools" | "oint__oint_tools"
    )
}

fn validate_input(schema: &Value, value: &Value, path: &str) -> Result<(), String> {
    let invalid = || format!("{path} 不符合工具定义，请先用 describe 获取参数");
    if let Some(options) = schema["enum"].as_array()
        && !options.contains(value)
    {
        return Err(invalid());
    }
    let within = |count: usize, min: &str, max: &str| {
        schema[min]
            .as_u64()
            .is_none_or(|bound| count as u64 >= bound)
            && schema[max]
                .as_u64()
                .is_none_or(|bound| (count as u64) <= bound)
    };
    match schema["type"].as_str() {
        Some("object") => {
            let fields = value.as_object().ok_or_else(invalid)?;
            for key in schema["required"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
            {
                if !fields.contains_key(key) {
                    return Err(format!("{path} 缺少 {key}"));
                }
            }
            for (key, field) in fields {
                if let Some(child) = schema["properties"].get(key) {
                    validate_input(child, field, &format!("{path}.{key}"))?;
                } else if schema["additionalProperties"] == false {
                    return Err(format!("{path} 未定义参数 {key}"));
                }
            }
        }
        Some("array") => {
            let items = value.as_array().ok_or_else(invalid)?;
            if !within(items.len(), "minItems", "maxItems") {
                return Err(invalid());
            }
            for (index, item) in items.iter().enumerate() {
                validate_input(&schema["items"], item, &format!("{path}[{index}]"))?;
            }
        }
        Some("integer" | "number") => {
            let number = value.as_f64().ok_or_else(invalid)?;
            if (schema["type"] == "integer" && !(value.is_i64() || value.is_u64()))
                || schema["minimum"].as_f64().is_some_and(|min| number < min)
                || schema["maximum"].as_f64().is_some_and(|max| number > max)
            {
                return Err(invalid());
            }
        }
        Some("string")
            if !value
                .as_str()
                .is_some_and(|text| within(text.chars().count(), "minLength", "maxLength")) =>
        {
            return Err(invalid());
        }
        Some("boolean") if !value.is_boolean() => return Err(invalid()),
        _ => {}
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn access() -> Access {
        Access {
            disabled: Vec::new(),
            persistent: false,
        }
    }

    #[test]
    fn qualified_gateway_names_use_the_same_route_as_oint_tools() {
        for name in ["oint_tools", "mcp__oint__oint_tools", "oint__oint_tools"] {
            let route = route(&access(), &[], name.to_owned(), json!({"op": "list"}))
                .expect("gateway discovery should be accepted");
            assert!(matches!(route, Route::Discovery(_)));
        }
    }

    #[test]
    fn default_mode_wait_routes_only_when_enabled() {
        let mut access = access();
        let input = json!({"seconds": 1});
        let resolved = route(&access, &[], "oint_sleep".into(), input.clone()).unwrap();
        assert!(
            matches!(resolved, Route::Call(name, params) if name == "oint_sleep" && params == input)
        );
        assert!(access.instructions().contains("oint_sleep"));

        access.disabled.push("oint_sleep".into());
        assert!(route(&access, &[], "oint_sleep".into(), input).is_err());
        assert!(!access.instructions().contains("oint_sleep"));
    }

    #[test]
    fn gateway_call_validates_inner_tool_and_input() {
        let resolved = route(
            &access(),
            &[],
            "oint_tools".into(),
            json!({
                "op": "call",
                "tool": "oint_todo",
                "input": {"action": "read"}
            }),
        )
        .expect("todo call should be available");
        assert!(matches!(resolved, Route::Call(name, _) if name == "oint_todo"));

        let error = route(
            &access(),
            &[],
            "oint_tools".into(),
            json!({
                "op": "call",
                "tool": "oint_search",
                "input": {"limit": 1}
            }),
        )
        .expect_err("required query should be validated");
        assert!(error.contains("缺少 query"));
    }
}
