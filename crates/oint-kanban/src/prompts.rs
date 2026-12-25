use crate::state::KanbanBoard;

pub fn build_prompt_prefix(
    board: &KanbanBoard,
    session_id: &str,
    enabled_clis: &[String],
) -> Option<String> {
    let cli_list = if enabled_clis.is_empty() {
        "尚未确认；请先检查可用 CLI".to_owned()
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
             - 与用户讨论需求后，用 oint_tools {{\"op\":\"describe\",\"tool\":\"oint_kanban\",\"action\":\"set_plan\"}} 查看参数。将任务拆为有序阶段和并行板块，每个板块拥有独立会话。用 op=call、tool=oint_kanban，在 input 里传 action=set_plan 和 stages。\n\
             - 提交后等待用户点击「确认并开始执行」；允许自动启动时可用 oint_tools {{\"op\":\"call\",\"tool\":\"oint_kanban\",\"input\":{{\"action\":\"resume_board\"}}}}。运行中用同一入口执行 read_module、send_module、set_handoff、pause_board 或 resume_board。\n\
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
         - 本板块使用独立会话上下文，工作区：{}。如需协作，先用 oint_tools 的 list 查看可用能力。\n\
         - 前置阶段交接简报：\n{}\n\
         - 用 oint_tools {{\"op\":\"call\",\"tool\":\"oint_kanban\",\"input\":{{\"action\":\"report_progress\",\"summary\":\"改动文件与验证依据\",\"escalate\":false}}}} 汇报结果；遇到阻塞需要主控介入时设 escalate=true。",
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
