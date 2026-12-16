//! A typed, narrow business bridge. Durable state and process execution belong
//! to the application runtime, never to a view or a message subscription.
#[path = "dto.rs"]
mod dto;
#[path = "files.rs"]
mod files;
#[path = "git/mod.rs"]
mod git;
mod model_catalog;
#[path = "runtime.rs"]
mod runtime;
use std::{
    path::PathBuf,
    sync::{Arc, Mutex},
};

use nsh_core::{element::Local, prelude::*};

use dto::*;
use files::{DirectoryPage, FilePreview};
use git::GitOverview;
use runtime::{Client, Command};

#[derive(Default)]
struct Slot {
    home: Option<PathBuf>,
    client: Option<Arc<Client>>,
    closed: bool,
}

/// Per VM, not a process-global static. Initialization is serialized on a
/// blocking worker; VM teardown drains its owned processes before returning.
#[derive(Default)]
struct RuntimeLocal {
    slot: Arc<Mutex<Slot>>,
}
impl Local for RuntimeLocal {
    fn close(&self) {
        let client = {
            let mut slot = self.slot.lock().unwrap_or_else(|e| e.into_inner());
            slot.closed = true;
            slot.client.take()
        };
        if let Some(client) = client {
            client.stop_and_join();
        }
    }
}

fn current(sys: &System) -> Result<Arc<Client>, String> {
    let local = sys.locals.get::<RuntimeLocal>();
    let slot = local.slot.lock().map_err(|_| "运行时锁已失效")?;
    if slot.closed {
        return Err("工作台已关闭".into());
    }
    slot.client.clone().ok_or_else(|| "工作台尚未初始化".into())
}

fn absolute_home(sys: &System, home: Option<String>) -> Result<PathBuf, String> {
    let path = match home {
        Some(value) if !value.trim().is_empty() => PathBuf::from(value),
        _ => std::env::var_os("OINT_NSH_DATA_HOME")
            .map(PathBuf::from)
            .or_else(|| sys.data_dir.as_ref().map(|path| path.join("workbench")))
            .ok_or("未提供新版数据目录；请设置 OINT_NSH_DATA_HOME")?,
    };
    if !path.is_absolute() {
        return Err("新版数据目录必须是绝对路径".into());
    }
    Ok(path)
}

async fn project_root(sys: &System, project_id: &str) -> Result<PathBuf, String> {
    bounded(project_id, 256, "项目 ID")?;
    let overview: OverviewView = current(sys)?.call(false, Command::Overview).await?;
    overview
        .projects
        .into_iter()
        .find(|project| project.id == project_id)
        .map(|project| PathBuf::from(project.path))
        .ok_or_else(|| "项目不存在".into())
}

fn bounded(value: &str, max: usize, label: &str) -> Result<(), String> {
    if value.is_empty() || value.len() > max {
        return Err(format!("{label}为空或超过长度限制"));
    }
    Ok(())
}

fn validate_backend(backend: &str) -> Result<(), String> {
    if !oint_core::BackendId::NATIVE
        .iter()
        .any(|item| item.as_str() == backend)
    {
        return Err("不支持的 Agent CLI".into());
    }
    Ok(())
}

fn validate_preference(key: &str, value: &str) -> Result<(), String> {
    if key.len() > 64 || value.len() > 16 * 1024 {
        return Err("界面偏好设置超出长度限制".into());
    }
    let max = match key {
        "selectedSession" | "selectedProject" => 256,
        "sidebarWidth" | "inspectorWidth" => {
            let width = value.parse::<u32>().map_err(|_| "面板宽度无效")?;
            if !(160..=1200).contains(&width) {
                return Err("面板宽度超出范围".into());
            }
            10
        }
        "sidebarOpen" | "inspectorOpen" => {
            if !matches!(value, "true" | "false") {
                return Err("面板状态无效".into());
            }
            5
        }
        "appearance" => {
            if !matches!(value, "system" | "light" | "dark") {
                return Err("外观设置无效".into());
            }
            6
        }
        "lightStyle" | "darkStyle" => {
            if !matches!(value, "classic" | "blue" | "green" | "sand") {
                return Err("配色样式无效".into());
            }
            7
        }
        "builtinTool.oint_delegate" | "builtinTool.oint_team" => {
            if !matches!(value, "true" | "false") {
                return Err("内置工具状态无效".into());
            }
            5
        }
        "language" => {
            if !matches!(value, "zh" | "en") {
                return Err("语言设置无效".into());
            }
            2
        }
        "expandedProjects" => {
            let projects: Vec<String> =
                serde_json::from_str(value).map_err(|_| "展开项目列表无效")?;
            if projects.len() > 512
                || projects
                    .iter()
                    .any(|project| project.is_empty() || project.len() > 256)
            {
                return Err("展开项目列表超出范围".into());
            }
            16 * 1024
        }
        "modelCatalogCache" => 16 * 1024,
        _ => return Err("不支持的界面偏好设置".into()),
    };
    if value.len() > max {
        return Err("界面偏好设置超出长度限制".into());
    }
    Ok(())
}

#[module]
pub struct Workbench;

#[module]
impl Workbench {
    pub fn api_version() -> u32 {
        7
    }

    /// Opens only the new data directory. No old Oint data is inspected.
    pub async fn initialize(sys: System, home: Option<String>) -> Result<OverviewView, String> {
        let path = absolute_home(&sys, home)?;
        let local = sys.locals.get::<RuntimeLocal>();
        let slot = local.slot.clone();
        let client = blocking(move || {
            let mut slot = slot.lock().map_err(|_| "运行时锁已失效")?;
            if slot.closed {
                return Err("工作台已关闭".to_owned());
            }
            if let Some(client) = &slot.client {
                if slot.home.as_ref() != Some(&path) {
                    return Err("工作台已经打开另一个数据目录".into());
                }
                return Ok(client.clone());
            }
            let client = Client::open(path.clone())?;
            slot.home = Some(path);
            slot.client = Some(client.clone());
            Ok(client)
        })
        .await
        .map_err(|e| format!("初始化任务失败: {e}"))??;
        client.call(false, Command::Overview).await
    }

    /// Cheap coalesced notification stamp; does not read SQLite or messages.
    pub fn change_stamp(sys: System) -> Result<ChangeStamp, String> {
        let client = current(&sys)?;
        Ok(client.stamp())
    }

    /// Registers a bounded notification stream. It posts only a small stamp;
    /// the UI must explicitly read a page after receiving it.
    pub fn watch(
        sys: System,
        listener: Callback<ChangeStamp>,
        cx: CallCx<'_>,
    ) -> Result<Stop, String> {
        let mut changes = current(&sys)?.subscribe();
        let (stop_tx, mut stop_rx) = tokio::sync::oneshot::channel();
        cx.start(async move {
            // Post once after registration, too: a mutation between the UI's
            // initial snapshot and this subscription must not be missed.
            listener.post(changes.borrow_and_update().clone());
            loop {
                tokio::select! {
                    _ = &mut stop_rx => break,
                    result = changes.changed() => {
                        if result.is_err() {
                            break;
                        }
                        listener.post(changes.borrow_and_update().clone());
                    }
                }
            }
        });
        Ok(Stop::new(move || {
            let _ = stop_tx.send(());
        }))
    }

    pub async fn overview(sys: System) -> Result<OverviewView, String> {
        current(&sys)?.call(false, Command::Overview).await
    }

    pub async fn add_project(sys: System, path: String) -> Result<ProjectView, String> {
        bounded(&path, 32 * 1024, "项目路径")?;
        current(&sys)?
            .call(false, |reply| Command::AddProject { path, reply })
            .await
    }

    /// Permanently removes a project from the new workbench store, without
    /// touching its directory. Fails if any project session is still active.
    pub async fn remove_project(sys: System, project_id: String) -> Result<bool, String> {
        bounded(&project_id, 256, "项目 ID")?;
        let removed = current(&sys)?
            .call(false, |reply| Command::RemoveProject {
                project: project_id.clone(),
                reply,
            })
            .await?;
        Ok(removed)
    }

    /// Permanently removes a session and local history. Active turns must stop first.
    pub async fn delete_session(sys: System, session_id: String) -> Result<bool, String> {
        bounded(&session_id, 256, "会话 ID")?;
        current(&sys)?
            .call(false, |reply| Command::DeleteSession {
                session: session_id,
                reply,
            })
            .await
    }

    /// Explicit, user-triggered native picker. Cancelling leaves state alone.
    pub async fn choose_directory() -> Result<Option<String>, String> {
        files::choose_directory().await
    }

    pub async fn open_project_folder(sys: System, project_id: String) -> Result<bool, String> {
        files::open_folder(project_root(&sys, &project_id).await?).await
    }

    pub async fn list_directory(
        sys: System,
        project_id: String,
        path: String,
    ) -> Result<DirectoryPage, String> {
        let root = project_root(&sys, &project_id).await?;
        blocking(move || files::list_directory(root, path))
            .await
            .map_err(|e| format!("目录读取任务失败: {e}"))?
    }

    pub async fn read_file(
        sys: System,
        project_id: String,
        path: String,
    ) -> Result<FilePreview, String> {
        let root = project_root(&sys, &project_id).await?;
        blocking(move || files::read_file(root, path))
            .await
            .map_err(|e| format!("文件读取任务失败: {e}"))?
    }

    pub async fn read_image(
        sys: System,
        project_id: String,
        path: String,
    ) -> Result<String, String> {
        let root = project_root(&sys, &project_id).await?;
        blocking(move || files::read_image(root, path))
            .await
            .map_err(|e| format!("图片读取任务失败: {e}"))?
    }

    pub async fn git_overview(sys: System, project_id: String) -> Result<GitOverview, String> {
        let root = project_root(&sys, &project_id).await?;
        blocking(move || git::overview(root))
            .await
            .map_err(|error| error.to_string())?
    }

    pub async fn git_patch(
        sys: System,
        project_id: String,
        path: String,
        mode: String,
    ) -> Result<String, String> {
        let root = project_root(&sys, &project_id).await?;
        blocking(move || git::patch(root, path, mode))
            .await
            .map_err(|error| error.to_string())?
    }

    pub async fn git_stage(
        sys: System,
        project_id: String,
        path: String,
        value: bool,
    ) -> Result<GitOverview, String> {
        let root = project_root(&sys, &project_id).await?;
        blocking(move || git::stage(root, path, value))
            .await
            .map_err(|error| error.to_string())?
    }

    pub async fn create_session(sys: System, project_id: String) -> Result<SessionView, String> {
        bounded(&project_id, 256, "项目 ID")?;
        current(&sys)?
            .call(false, |reply| Command::NewSession {
                project: project_id,
                reply,
            })
            .await
    }

    pub async fn agent_catalog(sys: System) -> Result<AgentCatalog, String> {
        current(&sys)?
            .call(false, |reply| Command::AgentCatalog {
                refresh: false,
                reply,
            })
            .await
    }

    pub async fn backend_version(sys: System, backend_id: String) -> Result<String, String> {
        validate_backend(&backend_id)?;
        let catalog = current(&sys)?
            .call(false, |reply| Command::AgentCatalog {
                refresh: false,
                reply,
            })
            .await?;
        let backend = catalog
            .backends
            .into_iter()
            .find(|backend| backend.id == backend_id)
            .ok_or("未知 Agent CLI")?;
        if !backend.enabled || !backend.available {
            return Err("Agent CLI 未启用或路径无效".into());
        }
        let launcher = runtime::resolve_launcher(&backend)?;
        blocking(move || launcher.version())
            .await
            .map_err(|error| error.to_string())?
    }

    /// Discovery runs inside the actor's worker; no process or filesystem probe
    /// is performed on the JavaScript/UI thread.
    pub async fn refresh_agents(sys: System) -> Result<AgentCatalog, String> {
        current(&sys)?
            .call(false, |reply| Command::AgentCatalog {
                refresh: true,
                reply,
            })
            .await
    }

    pub async fn magpie_models(sys: System) -> Result<Vec<String>, String> {
        let catalog = Self::agent_catalog(sys).await?;
        let agent = catalog
            .backends
            .into_iter()
            .find(|entry| entry.id == "antigravity" && entry.launch_mode == "magpie")
            .ok_or("请先保存 Antigravity 的 Magpie 启动配置。")?;
        if !agent.enabled || !agent.available {
            return Err("请先启用 Antigravity 并检查 CLI 与 Magpie 路径。".into());
        }
        blocking(move || oint_cli::magpie::model_ids(&agent.magpie_executable))
            .await
            .map_err(|_| "读取 Magpie 模型失败。")?
    }

    pub async fn backend_models(
        sys: System,
        project_id: String,
        backend: String,
        model: String,
    ) -> Result<ModelCatalogView, String> {
        validate_backend(&backend)?;
        if model.len() > 512 || model.chars().any(char::is_control) {
            return Err("模型 ID 无效。".into());
        }
        let root = project_root(&sys, &project_id).await?;
        let catalog = Self::agent_catalog(sys).await?;
        let entry = catalog
            .backends
            .into_iter()
            .find(|entry| entry.id == backend && entry.enabled && entry.available)
            .ok_or("请先在设置中启用 CLI 并检查路径。")?;
        blocking(move || model_catalog::read(&entry, &root, &model))
            .await
            .map_err(|_| "读取 CLI 选项失败，请重试。")?
    }

    pub async fn configure_backend(
        sys: System,
        backend: String,
        enabled: bool,
        path: String,
        model: String,
        launch_mode: String,
        magpie_executable: String,
    ) -> Result<AgentCatalog, String> {
        validate_backend(&backend)?;
        if path.len() > 4096 || model.len() > 512 || magpie_executable.len() > 4096 {
            return Err("configured path or model exceeds its length limit".into());
        }
        current(&sys)?
            .call(false, |reply| Command::ConfigureBackend {
                backend,
                enabled,
                path,
                model,
                launch_mode,
                magpie_executable,
                reply,
            })
            .await
    }

    pub async fn set_defaults(
        sys: System,
        backend: String,
        permission_mode: String,
    ) -> Result<AgentCatalog, String> {
        validate_backend(&backend)?;
        oint_core::PermissionMode::parse(&permission_mode).map_err(|error| error.to_string())?;
        current(&sys)?
            .call(false, |reply| Command::SetDefaults {
                backend,
                permission_mode,
                reply,
            })
            .await
    }

    pub async fn configure_session(
        sys: System,
        session_id: String,
        backend: String,
        model: String,
        permission_mode: String,
        reasoning_effort: String,
    ) -> Result<SessionView, String> {
        if reasoning_effort.len() > 128 {
            return Err("思考强度超出长度限制".into());
        }
        bounded(&session_id, 256, "session ID")?;
        validate_backend(&backend)?;
        if model.len() > 512 {
            return Err("model exceeds its length limit".into());
        }
        oint_core::PermissionMode::parse(&permission_mode).map_err(|error| error.to_string())?;
        current(&sys)?
            .call(false, |reply| Command::ConfigureSession {
                session: session_id,
                backend,
                model,
                reasoning_effort,
                permission_mode,
                reply,
            })
            .await
    }

    pub async fn update_project(
        sys: System,
        project_id: String,
        name: String,
        icon: String,
    ) -> Result<ProjectView, String> {
        bounded(&project_id, 256, "项目 ID")?;
        if name.trim().is_empty() || name.len() > 512 {
            return Err("项目名称为空或超过长度限制".into());
        }
        bounded(&icon, 32, "项目图标")?;
        current(&sys)?
            .call(false, |reply| Command::UpdateProject {
                project: project_id,
                name,
                icon,
                reply,
            })
            .await
    }

    pub async fn rename_session(
        sys: System,
        session_id: String,
        title: String,
    ) -> Result<SessionView, String> {
        bounded(&session_id, 256, "会话 ID")?;
        if title.trim().is_empty() || title.len() > 1024 {
            return Err("会话名称为空或超过长度限制".into());
        }
        current(&sys)?
            .call(false, |reply| Command::RenameSession {
                session: session_id,
                title,
                reply,
            })
            .await
    }

    pub async fn archive_session(
        sys: System,
        session_id: String,
        archived: bool,
    ) -> Result<SessionView, String> {
        bounded(&session_id, 256, "会话 ID")?;
        current(&sys)?
            .call(false, |reply| Command::ArchiveSession {
                session: session_id,
                archived,
                reply,
            })
            .await
    }

    pub async fn preferences(sys: System) -> Result<Vec<PreferenceView>, String> {
        current(&sys)?.call(false, Command::Preferences).await
    }

    pub async fn set_preference(sys: System, key: String, value: String) -> Result<bool, String> {
        validate_preference(&key, &value)?;
        current(&sys)?
            .call(false, |reply| Command::SetPreference { key, value, reply })
            .await
    }

    pub async fn messages(
        sys: System,
        session_id: String,
        before: Option<i64>,
    ) -> Result<SessionPage, String> {
        bounded(&session_id, 256, "会话 ID")?;
        current(&sys)?
            .call(false, |reply| Command::Page {
                session: session_id,
                before,
                reply,
            })
            .await
    }

    pub async fn message_text(sys: System, id: String, offset: u64) -> Result<String, String> {
        bounded(&id, 256, "消息 ID")?;
        current(&sys)?
            .call(false, |reply| Command::MessageText {
                id,
                offset,
                tool_input: false,
                reply,
            })
            .await
    }

    pub async fn tool_input(sys: System, id: String, offset: u64) -> Result<String, String> {
        bounded(&id, 256, "消息 ID")?;
        current(&sys)?
            .call(false, |reply| Command::MessageText {
                id,
                offset,
                tool_input: true,
                reply,
            })
            .await
    }

    pub async fn start_turn(
        sys: System,
        session_id: String,
        command_id: String,
        text: String,
    ) -> Result<TurnView, String> {
        bounded(&session_id, 256, "会话 ID")?;
        bounded(&command_id, 256, "命令 ID")?;
        bounded(&text, 64 * 1024, "输入")?;
        current(&sys)?
            .call(false, |reply| Command::Start {
                session: session_id,
                command: command_id,
                text,
                reply,
            })
            .await
    }

    pub async fn cancel_turn(
        sys: System,
        session_id: String,
        turn_id: String,
    ) -> Result<bool, String> {
        bounded(&session_id, 256, "会话 ID")?;
        bounded(&turn_id, 256, "轮次 ID")?;
        current(&sys)?
            .call(true, |reply| Command::Cancel {
                session: session_id,
                turn: turn_id,
                reply,
            })
            .await
    }

    pub async fn answer_approval(
        sys: System,
        session_id: String,
        approval_id: String,
        turn_id: String,
        answer: ApprovalAnswer,
    ) -> Result<bool, String> {
        bounded(&session_id, 256, "会话 ID")?;
        bounded(&approval_id, 256, "审批 ID")?;
        bounded(&turn_id, 256, "轮次 ID")?;
        bounded(&answer.choice, 64, "审批选项")?;
        if answer.answers.len() > 64
            || answer.answers.iter().map(String::len).sum::<usize>() > 64 * 1024
        {
            return Err("回答过长".into());
        }
        current(&sys)?
            .call(true, |reply| Command::Approve {
                session: session_id,
                approval: approval_id,
                turn: turn_id,
                answer,
                reply,
            })
            .await
    }

    pub async fn collaboration_state(sys: System, session_id: String) -> Result<String, String> {
        bounded(&session_id, 256, "会话 ID")?;
        current(&sys)?
            .call(false, |reply| Command::CollaborationState {
                session: session_id,
                reply,
            })
            .await
    }

    pub async fn collaboration_action(
        sys: System,
        session_id: String,
        tool: String,
        input: String,
    ) -> Result<String, String> {
        bounded(&session_id, 256, "会话 ID")?;
        bounded(&input, 256 * 1024, "协作请求")?;
        if !matches!(tool.as_str(), "oint_delegate" | "oint_team") {
            return Err("未知协作工具".into());
        }
        let input =
            serde_json::from_str(&input).map_err(|error| format!("协作请求格式无效：{error}"))?;
        current(&sys)?
            .call(false, |reply| Command::CollaborationAction {
                session: session_id,
                tool,
                input,
                reply,
            })
            .await
    }

    /// Explicit shutdown waits off the engine thread. VM teardown has an
    /// independent synchronous cleanup path; it does not rely on a JS callback.
    pub async fn shutdown(sys: System) -> Result<bool, String> {
        let client = current(&sys)?;
        let result = client.call(true, Command::Shutdown).await;
        if result.is_ok() {
            blocking(move || client.stop_and_join())
                .await
                .map_err(|e| e.to_string())?;
        }
        result
    }
}

#[cfg(test)]
mod preference_tests {
    use super::validate_preference;

    #[test]
    fn allows_only_bounded_ui_keys_and_values() {
        for (key, value) in [
            ("selectedSession", ""),
            ("selectedSession", "session-id"),
            ("selectedProject", ""),
            ("selectedProject", "project-id"),
            ("sidebarWidth", "260"),
            ("inspectorWidth", "360"),
            ("sidebarOpen", "true"),
            ("inspectorOpen", "false"),
            ("appearance", "system"),
            ("appearance", "light"),
            ("appearance", "dark"),
            ("lightStyle", "classic"),
            ("lightStyle", "sand"),
            ("darkStyle", "blue"),
            ("darkStyle", "green"),
            ("builtinTool.oint_delegate", "true"),
            ("builtinTool.oint_team", "false"),
            ("language", "zh"),
            ("language", "en"),
            ("expandedProjects", "[]"),
            ("expandedProjects", "[\"project-id\"]"),
        ] {
            assert!(validate_preference(key, value).is_ok(), "{key}={value}");
        }
        for (key, value) in [
            ("unknown", "value"),
            ("sidebarWidth", "159"),
            ("inspectorWidth", "1201"),
            ("sidebarWidth", "not-a-number"),
            ("sidebarOpen", "1"),
            ("inspectorOpen", "TRUE"),
            ("appearance", "other"),
            ("darkStyle", "unknown"),
            ("builtinTool.oint_delegate", "on"),
            ("builtinTool.unknown", "true"),
            ("lightStyle", ""),
            ("language", "fr"),
            ("expandedProjects", "[1]"),
            ("expandedProjects", "[\"\"]"),
            ("expandedProjects", "{}"),
        ] {
            assert!(validate_preference(key, value).is_err(), "{key}={value}");
        }
        assert!(validate_preference("selectedSession", &"x".repeat(257)).is_err());
        let too_many = serde_json::to_string(&vec!["project"; 513]).unwrap();
        assert!(validate_preference("expandedProjects", &too_many).is_err());
        assert!(validate_preference("expandedProjects", &"x".repeat(16 * 1024 + 1)).is_err());
    }
}

#[native_module("oint-workbench")]
fn native(registry: &mut Registry) {
    registry.module::<Workbench>();
}
