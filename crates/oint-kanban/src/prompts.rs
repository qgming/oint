use crate::state::KanbanBoard;

pub fn build_prompt_prefix(
    board: &KanbanBoard,
    session_id: &str,
    enabled_clis: &[String],
) -> Option<String> {
    let cli_list = if enabled_clis.is_empty() {
        "claude, codex, pi, antigravity, opencode".to_owned()
    } else {
        enabled_clis.join(", ")
    };

    if board.orchestrator_session_id == session_id {
        let mut stage_summary = String::new();
        for (index, stage) in board.stages.iter().enumerate() {
            stage_summary.push_str(&format!(
                "- 阶段 {}「{}」[{}] ({} 个板块)\n",
                index + 1,
                stage.title,
                stage.status,
                stage.modules.len()
            ));
            for module in &stage.modules {
                stage_summary.push_str(&format!(
                    "  - 板块「{}」(id={}, cli={}, status={})\n",
                    module.title, module.id, module.cli, module.status
                ));
            }
        }
        if stage_summary.is_empty() {
            stage_summary.push_str("（尚未拆分阶段与板块）\n");
        }
        return Some(format!(
            "[Oint 看板主控协议]\n\
             你是看板「{}」(boardId={}) 的主控会话（Orchestrator）。\n\
             - 看板当前状态：{}；自动流转：{}；可用 Agent CLI：{}\n\
             - 你的职责：与用户讨论需求后，调用 `oint_kanban(action=\"set_plan\", stages=[...])` 将任务拆分为有序的阶段（Stage）与可并行执行的板块（Module）。每个板块都会作为独立根会话运行（拥有独立上下文、独立 Git Worktree，并可自行启用蜂群 `oint_swarm`）。\n\
             - 提交规划后可在右侧栏「看板」面板等待用户点击「确认并开始执行」（开始前用户可随时与你对话调整计划），也可在自主/持续模式或已获授权时直接调用 `oint_kanban(action=\"resume_board\")` 自动确认并立即开始执行；运行中你可以随时用 `oint_kanban(action=\"read_module\" | \"send_module\" | \"set_handoff\" | \"pause_board\" | \"resume_board\")` 与各板块交互。\n\
             - 当前看板结构：\n{}",
            board.title,
            board.id,
            board.status,
            if board.auto_flow { "开启" } else { "关闭" },
            cli_list,
            stage_summary
        ));
    }

    let (si, mi) = board.find_module(session_id)?;
    let stage = &board.stages[si];
    let module = &stage.modules[mi];
    let prev_handoff = si
        .checked_sub(1)
        .and_then(|prev| board.stages.get(prev))
        .map(|prev| prev.handoff_brief.trim())
        .filter(|text| !text.is_empty())
        .unwrap_or("（无前置阶段交接简报）");
    Some(format!(
        "[Oint 看板板块执行上下文]\n\
         你正在执行看板「{}」的第 {} 阶段「{}」中的板块「{}」(moduleId={})。\n\
         - 你拥有完全独立的会话上下文与隔离工作区（{}），如有需要可自由调用 `oint_swarm`（蜂群模式）或 `oint_delegate`。\n\
         - 前置阶段交接简报：\n{}\n\
         - 完成或遇到阻塞问题时，请调用 `oint_kanban(action=\"report_progress\", summary=\"...\", escalate=false|true)` 汇报简洁结果（包含改动文件与验证依据）。",
        board.title,
        si + 1,
        stage.title,
        module.title,
        module.id,
        if module.readonly {
            "只读模式"
        } else if module.workspace == "shared" {
            "共享集成分支工作区"
        } else {
            "独立 Git Worktree"
        },
        prev_handoff
    ))
}
