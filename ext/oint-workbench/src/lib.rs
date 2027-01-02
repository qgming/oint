//! A typed, narrow business bridge. Durable state and process execution belong
//! to the application runtime, never to a view or a message subscription.
mod code_index_dto;
mod collaboration_dto;
#[path = "dto.rs"]
mod dto;
#[path = "files.rs"]
mod files;
#[path = "git/mod.rs"]
mod git;
mod git_watch;
mod model_catalog;
mod project_board_dto;
mod project_images;
#[path = "runtime.rs"]
mod runtime;
mod secrets;
#[path = "terminal.rs"]
mod terminal;
mod transcript_id;
use base64::Engine as _;
use std::{
    path::PathBuf,
    sync::{Arc, Mutex},
};

use nsh_core::{element::Local, prelude::*};

use code_index_dto::*;
use collaboration_dto::CollaborationStateView;
use dto::*;
use files::{DirectoryPage, FilePreview};
use git::{GitBranchesView, GitOverview, GitRepoProbe};
use project_board_dto::{BoardActionInput, ProjectBoardView};
use runtime::{Client, Command, user_home_directory};
use terminal::{TerminalChunk, TerminalManager};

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
    terminals: TerminalManager,
}
impl Local for RuntimeLocal {
    fn close(&self) {
        self.terminals.close_all();
        let client = {
            let mut slot = self.slot.lock().unwrap_or_else(|e| e.into_inner());
            slot.closed = true;
            slot.client.take()
        };
        if let Some(client) = client {
            let _ = client.stop_and_join();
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

const BOARD_TASK_ROOT_PREFIX: &str = "board-task:";

async fn project_root(sys: &System, project_id: &str) -> Result<PathBuf, String> {
    if project_id.is_empty() {
        return user_home_directory();
    }
    bounded(project_id, 256, "项目 ID")?;
    if let Some(key) = project_id.strip_prefix(BOARD_TASK_ROOT_PREFIX) {
        let (project, task) = key.split_once(':').ok_or("任务路径无效")?;
        let (root, data, workspace) = current(sys)?
            .call(false, |reply| Command::TaskWorkspace {
                project: project.into(),
                task: task.into(),
                reply,
            })
            .await?;
        return blocking(move || oint_git::project_task::verified_cwd(&root, &data, &workspace))
            .await
            .map_err(|error| format!("验证任务工作区失败：{error}"))?;
    }
    current(sys)?
        .call(false, |reply| Command::ProjectRoot {
            project: project_id.into(),
            reply,
        })
        .await
}

async fn git_write_root(sys: &System, project_id: &str) -> Result<PathBuf, String> {
    if project_id.starts_with(BOARD_TASK_ROOT_PREFIX) {
        return Err("任务工作树的 Git 面板仅用于查看。请从任务详情完成并合并。".into());
    }
    project_root(sys, project_id).await
}

fn bounded(value: &str, max: usize, label: &str) -> Result<(), String> {
    if value.is_empty() || value.len() > max {
        return Err(format!("{label}为空或超过长度限制"));
    }
    Ok(())
}

async fn read_native_transcript_text(
    sys: &System,
    parts: transcript_id::NativeMessageId,
    offset: u64,
    tool_input: bool,
) -> Result<String, String> {
    bounded(&parts.owner, 256, "主会话 ID")?;
    bounded(&parts.backend, 64, "后端 ID")?;
    bounded(&parts.agent, 512, "原生子智能体 ID")?;
    bounded(&parts.message, 256, "消息 ID")?;
    current(sys)?
        .call(false, |reply| Command::NativeTranscriptText {
            owner: parts.owner,
            backend: parts.backend,
            agent: parts.agent,
            message: parts.message,
            offset,
            tool_input,
            reply,
        })
        .await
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
        return Err("工作台设置超出长度限制".into());
    }
    let max = match key {
        "builtinTool.oint_delegate"
        | "builtinTool.oint_swarm"
        | "builtinTool.oint_board_post"
        | "builtinTool.oint_board_read"
        | "builtinTool.oint_kanban"
        | "builtinTool.oint_search"
        | "builtinTool.oint_fetch"
        | "builtinTool.oint_code_index"
        | "builtinTool.oint_skills"
        | "builtinTool.oint_clock"
        | "builtinTool.oint_sleep"
        | "builtinTool.oint_checkpoint"
        | "builtinTool.oint_todo" => {
            if !matches!(value, "true" | "false") {
                return Err("内置工具状态无效".into());
            }
            5
        }
        "builtinTool.oint_search.sources" => {
            let sources = value.split(',').collect::<std::collections::HashSet<_>>();
            if sources.is_empty()
                || sources.iter().any(|source| {
                    !matches!(
                        *source,
                        "bing" | "baidu" | "sogou" | "360" | "anysearch" | "tavily"
                    )
                })
                || sources.len() != value.split(',').count()
            {
                return Err("网络搜索来源无效".into());
            }
            48
        }
        "builtinTool.oint_search.timeoutSeconds" => {
            if !matches!(value, "5" | "10" | "15" | "20") {
                return Err("网络搜索超时无效".into());
            }
            2
        }
        "builtinTool.oint_search.language" => {
            if !matches!(value, "en" | "zh") {
                return Err("网络搜索语言无效".into());
            }
            2
        }
        "builtinTool.oint_fetch.timeoutSeconds" => {
            if !matches!(value, "5" | "10" | "15" | "20") {
                return Err("网页读取超时无效".into());
            }
            2
        }
        "builtinTool.oint_fetch.maxChars" => {
            if !matches!(value, "4000" | "8000" | "12000" | "20000") {
                return Err("网页读取长度无效".into());
            }
            5
        }
        "builtinTool.oint_code_index.maxChars" => {
            if !matches!(
                value,
                "4000" | "6000" | "10000" | "16000" | "24000" | "30000"
            ) {
                return Err("代码索引单次输出上限无效".into());
            }
            5
        }
        _ => return Err("不支持的运行设置".into()),
    };
    if value.len() > max {
        return Err("工作台设置超出长度限制".into());
    }
    Ok(())
}

/// Native Rust workbench bridge exposed to TSX.
#[module]
pub struct Workbench;

#[module]
impl Workbench {
    /// Returns the native bridge API version.
    pub fn api_version() -> u32 {
        11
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

    /// Posts the project ID on registration and coalesced Git changes.
    /// An empty string means watching failed; fall back to refreshing on demand.
    pub fn watch_git(
        sys: System,
        project_id: String,
        listener: Callback<String>,
        cx: CallCx<'_>,
    ) -> Stop {
        let (stop_tx, stop_rx) = tokio::sync::oneshot::channel();
        cx.start(async move {
            let failed_listener = listener.clone();
            tokio::select! {
                biased;
                _ = stop_rx => {},
                ok = git_watch::listen(&sys, &project_id, &listener) => {
                    if !ok { failed_listener.post(String::new()); }
                },
            }
        });
        Stop::new(move || {
            let _ = stop_tx.send(());
        })
    }

    /// Returns projects, sessions, and collaboration memberships overview.
    pub async fn overview(sys: System) -> Result<OverviewView, String> {
        current(&sys)?.call(false, Command::Overview).await
    }

    /// Registers an existing local directory as a workbench project.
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

    /// Opens a registered project's folder in the system file manager.
    pub async fn open_project_folder(sys: System, project_id: String) -> Result<bool, String> {
        files::open_folder(project_root(&sys, &project_id).await?).await
    }

    /// Lists entries inside a project-relative directory.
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

    /// Reads a bounded preview of a project-relative file.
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

    /// Reads an image within a registered project directory.
    pub async fn read_image(
        sys: System,
        project_id: String,
        path: String,
    ) -> Result<files::VerifiedImage, String> {
        let root = project_root(&sys, &project_id).await?;
        blocking(move || files::read_image(root, path))
            .await
            .map_err(|e| format!("图片读取任务失败: {e}"))?
    }

    /// Reads an image from a project-relative or any verified local absolute path.
    pub async fn read_local_image(
        sys: System,
        project_id: String,
        path: String,
    ) -> Result<files::VerifiedImage, String> {
        if path.starts_with("image:") {
            bounded(&path, 96, "项目图片引用")?;
            let image = current(&sys)?
                .call(false, |reply| Command::ProjectImage { icon: path, reply })
                .await?;
            return Ok(image);
        }
        let root = project_root(&sys, &project_id).await.ok();
        blocking(move || files::read_local_image(root, path))
            .await
            .map_err(|e| format!("图片读取任务失败: {e}"))?
    }

    /// Opens a verified local image (inside or outside a project) in the OS default viewer.
    pub async fn open_local_image(
        sys: System,
        project_id: String,
        path: String,
    ) -> Result<bool, String> {
        let root = project_root(&sys, &project_id).await.ok();
        files::open_local_image(root, path).await
    }

    /// Stages or unstages all changed files in the project repository.
    pub async fn git_stage_all(
        sys: System,
        project_id: String,
        value: bool,
    ) -> Result<GitOverview, String> {
        let root = git_write_root(&sys, &project_id).await?;
        blocking(move || git::stage_all(root, value))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Commits staged changes (or amends the latest commit) in the project repository.
    pub async fn git_commit(
        sys: System,
        project_id: String,
        message: String,
        amend: bool,
    ) -> Result<GitOverview, String> {
        let root = git_write_root(&sys, &project_id).await?;
        blocking(move || git::commit(root, message, amend))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Lists local branches, remote branches, and tags for the project repository.
    pub async fn git_branches(sys: System, project_id: String) -> Result<GitBranchesView, String> {
        let root = project_root(&sys, &project_id).await?;
        blocking(move || git::branches(root))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Checks out a local branch, remote tracking branch, or tag.
    pub async fn git_checkout(
        sys: System,
        project_id: String,
        name: String,
        kind: String,
    ) -> Result<GitOverview, String> {
        let root = git_write_root(&sys, &project_id).await?;
        blocking(move || git::checkout(root, name, kind))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Creates and checks out a new local branch.
    pub async fn git_create_branch(
        sys: System,
        project_id: String,
        name: String,
    ) -> Result<GitOverview, String> {
        let root = git_write_root(&sys, &project_id).await?;
        blocking(move || git::create_branch(root, name))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Runs a bounded Git sync operation (`fetch`, `pull`, or `push`).
    pub async fn git_sync(
        sys: System,
        project_id: String,
        action: String,
    ) -> Result<GitOverview, String> {
        let root = git_write_root(&sys, &project_id).await?;
        blocking(move || git::sync(root, action))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Opens an interactive ConPTY shell rooted in `cwd` (empty defaults to user home).
    pub fn terminal_open(
        sys: System,
        cwd: String,
        cols: u32,
        rows: u32,
        listener: Callback<TerminalChunk>,
        cx: CallCx<'_>,
    ) -> Result<String, String> {
        let dir = if cwd.trim().is_empty() {
            std::env::var_os("USERPROFILE")
                .or_else(|| std::env::var_os("HOME"))
                .map(PathBuf::from)
                .ok_or("未找到默认终端工作目录")?
        } else {
            let path = PathBuf::from(cwd.trim());
            if !path.is_absolute() || !path.is_dir() {
                return Err("终端工作目录必须是已存在的绝对目录路径".into());
            }
            path
        };
        let local = sys.locals.get::<RuntimeLocal>();
        local.terminals.open(dir, cols, rows, listener, cx)
    }

    /// Writes UTF-8 keystrokes or pasted text to an open terminal session.
    pub fn terminal_write(sys: System, id: String, data: String) -> Result<bool, String> {
        let local = sys.locals.get::<RuntimeLocal>();
        local.terminals.write(&id, data)
    }

    /// Resizes an open ConPTY terminal session.
    pub fn terminal_resize(sys: System, id: String, cols: u32, rows: u32) -> Result<bool, String> {
        let local = sys.locals.get::<RuntimeLocal>();
        local.terminals.resize(&id, cols, rows)
    }

    /// Closes an open terminal session and disposes its Windows Job tree.
    pub fn terminal_close(sys: System, id: String) -> bool {
        let local = sys.locals.get::<RuntimeLocal>();
        local.terminals.close(&id)
    }

    /// Returns the Git status overview for a project repository.
    pub async fn git_overview(sys: System, project_id: String) -> Result<GitOverview, String> {
        let root = git::review_root(&sys, &project_id).await?;
        blocking(move || git::overview(root))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Returns a unified diff patch for a changed path in a project repository.
    pub async fn git_patch(
        sys: System,
        project_id: String,
        path: String,
        mode: String,
    ) -> Result<String, String> {
        let root = git::review_root(&sys, &project_id).await?;
        blocking(move || git::patch(root, path, mode))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Stages or unstages a single file path in a project repository.
    pub async fn git_stage(
        sys: System,
        project_id: String,
        path: String,
        value: bool,
    ) -> Result<GitOverview, String> {
        let root = git_write_root(&sys, &project_id).await?;
        blocking(move || git::stage(root, path, value))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Creates a new conversation session for a registered project.
    pub async fn create_session(sys: System, project_id: String) -> Result<SessionView, String> {
        if project_id.len() > 256 {
            return Err("项目 ID 超过长度限制".into());
        }
        current(&sys)?
            .call(false, |reply| Command::NewSession {
                project: project_id,
                reply,
            })
            .await
    }

    /// Reads a session, including sessions accessible only through their owner.
    pub async fn get_session(
        sys: System,
        session_id: String,
    ) -> Result<Option<SessionView>, String> {
        bounded(&session_id, 256, "会话 ID")?;
        current(&sys)?
            .call(false, |reply| Command::GetSession {
                session: session_id,
                reply,
            })
            .await
    }

    /// Reads the project board, initializing the default columns on its first visit.
    pub async fn project_board(
        sys: System,
        project_id: String,
    ) -> Result<ProjectBoardView, String> {
        bounded(&project_id, 256, "项目 ID")?;
        current(&sys)?
            .call(false, |reply| Command::ProjectBoardGet {
                project: project_id,
                reply,
            })
            .await
    }

    /// Applies a project-scoped board action and returns the new board snapshot.
    pub async fn project_board_action(
        sys: System,
        project_id: String,
        input: BoardActionInput,
    ) -> Result<ProjectBoardView, String> {
        bounded(&project_id, 256, "项目 ID")?;
        let action = input.into_action()?;
        current(&sys)?
            .call(false, |reply| Command::ProjectBoardAction {
                project: project_id,
                action,
                reply,
            })
            .await
    }

    /// Opens or creates the conversation owned by a project's board or task.
    pub async fn open_board_conversation(
        sys: System,
        project_id: String,
        task_id: Option<String>,
    ) -> Result<SessionView, String> {
        bounded(&project_id, 256, "项目 ID")?;
        if let Some(task) = &task_id {
            bounded(task, 256, "任务 ID")?;
        }
        current(&sys)?
            .call(false, |reply| Command::OpenBoardConversation {
                project: project_id,
                task: task_id,
                reply,
            })
            .await
    }

    /// Opens or creates the independent side conversation owned by a main session.
    pub async fn open_side_conversation(
        sys: System,
        parent_id: String,
    ) -> Result<SessionView, String> {
        bounded(&parent_id, 256, "主会话 ID")?;
        current(&sys)?
            .call(false, |reply| Command::OpenSideConversation {
                parent: parent_id,
                reply,
            })
            .await
    }

    /// Returns the discovered Agent CLI catalog with cached/prewarmed models.
    pub async fn agent_catalog(sys: System) -> Result<AgentCatalog, String> {
        current(&sys)?
            .call(false, |reply| Command::AgentCatalog {
                refresh: false,
                reply,
            })
            .await
    }

    /// Queries a discovered CLI binary for its version string.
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
        let client = current(&sys)?;
        let catalog = client
            .call(false, |reply| Command::AgentCatalog {
                refresh: true,
                reply,
            })
            .await?;
        client.prewarm_models(catalog.clone(), None);
        Ok(catalog)
    }

    /// Reads the live model catalog from an available Agent CLI and refreshes cache.
    pub async fn backend_models(
        sys: System,
        project_id: String,
        backend: String,
        model: String,
        refresh: bool,
    ) -> Result<ModelCatalogView, String> {
        validate_backend(&backend)?;
        if model.len() > 512 || model.chars().any(char::is_control) {
            return Err("模型 ID 无效。".into());
        }
        let client = current(&sys)?;
        let root = project_root(&sys, &project_id).await?;
        let catalog = Self::agent_catalog(sys).await?;
        let entry = catalog
            .backends
            .into_iter()
            .find(|entry| entry.id == backend && entry.enabled && entry.available)
            .ok_or("请先在设置中启用 CLI 并检查路径。")?;
        let cache = client.model_cache();
        let entry_for_read = entry.clone();
        let result = blocking(move || cache.load(&entry_for_read, &root, &model, refresh))
            .await
            .map_err(|_| "读取 CLI 选项失败，请重试。")??;
        let models = result.models?;
        client.notify_model_catalog(entry.id, result.identity, models.clone());
        Ok(models)
    }

    /// Reads executable commands from the session's CLI or its cached catalog.
    pub async fn session_commands(
        sys: System,
        session_id: String,
        refresh: bool,
    ) -> Result<CommandCatalogView, String> {
        bounded(&session_id, 256, "会话 ID")?;
        let client = current(&sys)?;
        let context = client
            .call(false, |reply| Command::SessionCommandContext {
                session: session_id,
                reply,
            })
            .await?;
        if !refresh && let Some(catalog) = context.live {
            return Ok(catalog);
        }
        let cache = client.model_cache();
        blocking(move || cache.load(&context.backend, &context.root, &context.model, refresh))
            .await
            .map_err(|_| "读取 CLI 指令失败，请重试。")??
            .commands
    }

    /// Saves a backend's CLI configuration and prewarms its model catalog if needed.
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
        let client = current(&sys)?;
        let catalog = client
            .call(false, |reply| Command::ConfigureBackend {
                backend,
                enabled,
                path,
                model,
                launch_mode,
                magpie_executable,
                reply,
            })
            .await?;
        client.prewarm_models(catalog.clone(), None);
        Ok(catalog)
    }

    /// Updates the default backend and default permission mode.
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

    /// Updates a session's backend, model, permission mode, reasoning effort, and optional session mode.
    pub async fn configure_session(
        sys: System,
        session_id: String,
        backend: String,
        model: String,
        permission_mode: String,
        reasoning_effort: String,
        session_mode: Option<String>,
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
        if let Some(ref mode) = session_mode {
            oint_core::SessionMode::parse(mode).map_err(|error| error.to_string())?;
        }
        current(&sys)?
            .call(false, |reply| Command::ConfigureSession {
                session: session_id,
                backend,
                model,
                reasoning_effort,
                permission_mode,
                session_mode,
                reply,
            })
            .await
    }

    /// Updates a registered project's display name and icon.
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
        bounded(&icon, project_images::MAX_ICON_INPUT, "项目图标")?;
        current(&sys)?
            .call(false, |reply| Command::UpdateProject {
                project: project_id,
                name,
                icon,
                reply,
            })
            .await
    }

    /// Renames a conversation session.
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

    /// Archives or restores a conversation session.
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

    /// Lists runtime preferences and legacy UI entries for Storage migration.
    pub async fn preferences(sys: System) -> Result<Vec<PreferenceView>, String> {
        current(&sys)?.call(false, Command::Preferences).await
    }

    /// Returns the original Agent tool definition and its discovery router as JSON.
    pub async fn builtin_tool_definition(sys: System, name: String) -> Result<String, String> {
        bounded(&name, 64, "工具名称")?;
        current(&sys)?
            .call(false, |reply| Command::BuiltinToolDefinition {
                name,
                reply,
            })
            .await
    }

    /// Lists the global skills, with built-ins ordered before user skills.
    pub async fn skills(sys: System) -> Result<Vec<SkillView>, String> {
        current(&sys)?.call(false, Command::Skills).await
    }

    /// Reads a skill's SKILL.md or one of its companion files.
    pub async fn read_skill(
        sys: System,
        id: String,
        path: Option<String>,
    ) -> Result<SkillFileView, String> {
        bounded(&id, 64, "技能 ID")?;
        if let Some(path) = &path {
            bounded(path, 1024, "技能文件路径")?;
        }
        current(&sys)?
            .call(false, |reply| Command::ReadSkill { id, path, reply })
            .await
    }

    /// Imports a local SKILL.md directory into the global skill library.
    pub async fn import_skill(sys: System, source_path: String) -> Result<SkillView, String> {
        bounded(&source_path, 4096, "技能目录")?;
        current(&sys)?
            .call(false, |reply| Command::ImportSkill { source_path, reply })
            .await
    }

    /// Creates a user-owned skill in the global skill library.
    pub async fn create_skill(
        sys: System,
        name: String,
        description: String,
        content: String,
    ) -> Result<SkillView, String> {
        bounded(&name, 64, "技能名称")?;
        bounded(&description, 1024, "技能简介")?;
        bounded(&content, 131072, "技能正文")?;
        current(&sys)?
            .call(false, |reply| Command::CreateSkill {
                name,
                description,
                content,
                reply,
            })
            .await
    }

    /// Copies a built-in skill, including companion files, into a user-owned skill.
    pub async fn copy_skill(
        sys: System,
        id: String,
        name: String,
        description: String,
        content: String,
    ) -> Result<SkillView, String> {
        bounded(&id, 64, "技能 ID")?;
        bounded(&name, 64, "技能名称")?;
        bounded(&description, 1024, "技能简介")?;
        bounded(&content, 131072, "技能正文")?;
        current(&sys)?
            .call(false, |reply| Command::CopySkill {
                id,
                name,
                description,
                content,
                reply,
            })
            .await
    }

    /// Updates a user-owned skill's metadata and SKILL.md body.
    pub async fn update_skill(
        sys: System,
        id: String,
        name: String,
        description: String,
        content: String,
    ) -> Result<SkillView, String> {
        bounded(&id, 64, "技能 ID")?;
        bounded(&name, 64, "技能名称")?;
        bounded(&description, 1024, "技能简介")?;
        bounded(&content, 131072, "技能正文")?;
        current(&sys)?
            .call(false, |reply| Command::UpdateSkill {
                id,
                name,
                description,
                content,
                reply,
            })
            .await
    }

    /// Enables or disables a skill in slash commands and skill discovery.
    pub async fn set_skill_enabled(
        sys: System,
        id: String,
        enabled: bool,
    ) -> Result<SkillView, String> {
        bounded(&id, 64, "技能 ID")?;
        current(&sys)?
            .call(false, |reply| Command::SetSkillEnabled {
                id,
                enabled,
                reply,
            })
            .await
    }

    /// Deletes a user-owned skill from the global skill library.
    pub async fn delete_skill(sys: System, id: String) -> Result<bool, String> {
        bounded(&id, 64, "技能 ID")?;
        current(&sys)?
            .call(false, |reply| Command::DeleteSkill { id, reply })
            .await
    }

    /// Persists a validated runtime preference; UI preferences belong to Storage.
    pub async fn set_preference(sys: System, key: String, value: String) -> Result<bool, String> {
        validate_preference(&key, &value)?;
        current(&sys)?
            .call(false, |reply| Command::SetPreference { key, value, reply })
            .await
    }

    /// Reports whether an allowlisted search provider has a saved API key.
    pub async fn search_credential_configured(provider: String) -> Result<bool, String> {
        secrets::configured(&provider)
    }

    /// Saves an allowlisted search provider API key in the OS credential store.
    pub async fn set_search_credential(provider: String, value: String) -> Result<bool, String> {
        secrets::save(&provider, &value)
    }

    /// Removes an allowlisted search provider API key from the OS credential store.
    pub async fn remove_search_credential(provider: String) -> Result<bool, String> {
        secrets::remove(&provider)
    }

    /// Reads a paginated slice of messages and pending approvals for a session.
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

    /// Reads a chunk of message text starting at `offset` bytes (regular or `nsh-native:` ID).
    pub async fn message_text(sys: System, id: String, offset: u64) -> Result<String, String> {
        if let Some(parts) = transcript_id::parse(&id)? {
            return read_native_transcript_text(&sys, parts, offset, false).await;
        }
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

    /// Reads a chronological page of persisted native sub-agent messages.
    pub async fn native_transcript_page(
        sys: System,
        owner: String,
        backend: String,
        agent: String,
        before: Option<i64>,
    ) -> Result<NativeTranscriptPageView, String> {
        bounded(&owner, 256, "主会话 ID")?;
        bounded(&backend, 64, "后端 ID")?;
        bounded(&agent, 512, "原生子智能体 ID")?;
        current(&sys)?
            .call(false, |reply| Command::NativeTranscriptPage {
                owner,
                backend,
                agent,
                before,
                reply,
            })
            .await
    }

    /// Reads a bounded UTF-8 chunk of a native message body or tool input.
    pub async fn native_transcript_text(
        sys: System,
        owner: String,
        backend: String,
        agent: String,
        message: String,
        offset: u64,
        tool_input: bool,
    ) -> Result<String, String> {
        read_native_transcript_text(
            &sys,
            transcript_id::NativeMessageId {
                owner,
                backend,
                agent,
                message,
            },
            offset,
            tool_input,
        )
        .await
    }

    /// Reads a chunk of tool input JSON starting at `offset` bytes (regular or `nsh-native:` ID).
    pub async fn tool_input(sys: System, id: String, offset: u64) -> Result<String, String> {
        if let Some(parts) = transcript_id::parse(&id)? {
            return read_native_transcript_text(&sys, parts, offset, true).await;
        }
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

    /// Starts a new agent turn with an idempotent client command ID.
    pub async fn start_turn(
        sys: System,
        session_id: String,
        command_id: String,
        text: String,
    ) -> Result<TurnView, String> {
        bounded(&session_id, 256, "会话 ID")?;
        bounded(&command_id, 256, "命令 ID")?;
        bounded(&text, oint_core::MAX_INPUT_BYTES, "输入")?;
        current(&sys)?
            .call(false, |reply| Command::Start {
                session: session_id,
                command: command_id,
                text,
                attachments: Vec::new(),
                reply,
            })
            .await
    }

    /// Starts a new conversation turn with optional imported attachments.
    pub async fn start_turn_with_attachments(
        sys: System,
        session_id: String,
        command_id: String,
        text: String,
        attachments: Vec<AttachmentView>,
    ) -> Result<TurnView, String> {
        bounded(&session_id, 256, "会话 ID")?;
        bounded(&command_id, 256, "命令 ID")?;
        if text.len() > oint_core::MAX_INPUT_BYTES {
            return Err("输入超过 10 MiB".into());
        }
        let attachments = attachments
            .into_iter()
            .map(|value| oint_core::MessageAttachment {
                id: value.id,
                name: value.name,
                media_type: value.media_type,
                size: value.size,
                hash: value.hash,
            })
            .collect();
        current(&sys)?
            .call(false, |reply| Command::Start {
                session: session_id,
                command: command_id,
                text,
                attachments,
                reply,
            })
            .await
    }

    /// Imports an attachment's bytes (up to 10 MiB) into the workbench blob store.
    pub async fn import_attachment(
        sys: System,
        name: String,
        media_type: String,
        bytes: Vec<u8>,
    ) -> Result<AttachmentView, String> {
        bounded(&name, 512, "附件名称")?;
        bounded(&media_type, 128, "附件 MIME 类型")?;
        if bytes.len() > oint_core::MAX_ATTACHMENT_BYTES {
            return Err("单个附件不能超过 10 MiB".into());
        }
        current(&sys)?
            .call(false, |reply| Command::ImportAttachment {
                name,
                media_type,
                bytes,
                reply,
            })
            .await
            .map(Into::into)
    }

    /// Reads an imported attachment back from the workbench blob store as base64.
    pub async fn read_attachment(
        sys: System,
        attachment: AttachmentView,
    ) -> Result<String, String> {
        if attachment.size > 10 * 1024 * 1024 {
            return Err("附件超过读取限制".into());
        }
        let attachment = oint_core::MessageAttachment {
            id: attachment.id,
            name: attachment.name,
            media_type: attachment.media_type,
            size: attachment.size,
            hash: attachment.hash,
        };
        let bytes = current(&sys)?
            .call(false, |reply| Command::ReadAttachment {
                attachment: attachment.clone(),
                reply,
            })
            .await?;
        Ok(format!(
            "data:{};base64,{}",
            attachment.media_type,
            base64::engine::general_purpose::STANDARD.encode(bytes)
        ))
    }

    /// Requests cancellation of an active agent turn.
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

    /// Submits a user response for a pending permission or elicitation approval.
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

    /// Returns the typed collaboration state (subagents and team) for a session.
    pub async fn collaboration_state(
        sys: System,
        session_id: String,
    ) -> Result<CollaborationStateView, String> {
        bounded(&session_id, 256, "会话 ID")?;
        current(&sys)?
            .call(false, |reply| Command::CollaborationState {
                session: session_id,
                reply,
            })
            .await
    }

    /// Returns the persistent mode runtime status and saved checkpoint for a session.
    pub async fn persistent_status(
        sys: System,
        session_id: String,
    ) -> Result<PersistentStatusView, String> {
        bounded(&session_id, 256, "会话 ID")?;
        current(&sys)?
            .call(false, |reply| Command::PersistentStatus {
                session: session_id,
                reply,
            })
            .await
    }

    /// Resolves a conflicting canonical todo/checkpoint progress record.
    pub async fn resolve_progress(
        sys: System,
        session_id: String,
        source: String,
    ) -> Result<PersistentStatusView, String> {
        bounded(&session_id, 256, "会话 ID")?;
        if !matches!(source.as_str(), "todos" | "checkpoint") {
            return Err("请选择待办或检查点作为进度来源".into());
        }
        current(&sys)?
            .call(true, |reply| Command::ResolveProgress {
                session: session_id,
                source,
                reply,
            })
            .await
    }

    /// Executes a user-initiated collaboration action (`oint_delegate`, `oint_swarm`, `oint_board_post`, `oint_board_read`).
    pub async fn collaboration_action(
        sys: System,
        session_id: String,
        tool: String,
        input: String,
    ) -> Result<String, String> {
        bounded(&session_id, 256, "会话 ID")?;
        bounded(&input, 256 * 1024, "协作请求")?;
        if !matches!(
            tool.as_str(),
            "oint_delegate" | "oint_swarm" | "oint_board_post" | "oint_board_read"
        ) {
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

    /// Probes whether a project directory is a Git repository and whether it has an initial commit.
    pub async fn git_probe(sys: System, project_id: String) -> Result<GitRepoProbe, String> {
        let root = project_root(&sys, &project_id).await?;
        blocking(move || git::probe(root))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Initializes a Git repository in the project directory (optionally creating an initial commit).
    pub async fn git_init_repository(
        sys: System,
        project_id: String,
        create_initial_commit: bool,
    ) -> Result<GitRepoProbe, String> {
        let root = git_write_root(&sys, &project_id).await?;
        blocking(move || git::init_repository(root, create_initial_commit))
            .await
            .map_err(|error| error.to_string())?
    }

    /// Reads the code index status, stats, language breakdown, and config for a project.
    pub async fn project_index_status(
        sys: System,
        project_id: String,
        check_stale: bool,
    ) -> Result<ProjectIndexStatusView, String> {
        bounded(&project_id, 256, "项目 ID")?;
        current(&sys)?
            .call(false, |reply| Command::CodeIndexStatus {
                project_id,
                check_stale,
                reply,
            })
            .await
    }

    /// Starts incremental or full background code indexing for a project.
    pub async fn start_project_index(
        sys: System,
        project_id: String,
        full: bool,
    ) -> Result<ProjectIndexStatusView, String> {
        bounded(&project_id, 256, "项目 ID")?;
        current(&sys)?
            .call(false, |reply| Command::CodeIndexStart {
                project_id,
                full,
                reply,
            })
            .await
    }

    /// Cancels an in-flight background indexing job for a project.
    pub async fn cancel_project_index(sys: System, project_id: String) -> Result<bool, String> {
        bounded(&project_id, 256, "项目 ID")?;
        current(&sys)?
            .call(true, |reply| Command::CodeIndexCancel { project_id, reply })
            .await
    }

    /// Clears a project's local code index database.
    pub async fn clear_project_index(
        sys: System,
        project_id: String,
    ) -> Result<ProjectIndexStatusView, String> {
        bounded(&project_id, 256, "项目 ID")?;
        current(&sys)?
            .call(false, |reply| Command::CodeIndexClear { project_id, reply })
            .await
    }

    /// Explicit shutdown waits off the engine thread. VM teardown has an
    /// independent synchronous cleanup path; it does not rely on a JS callback.
    pub async fn shutdown(sys: System) -> Result<bool, String> {
        let local = sys.locals.get::<RuntimeLocal>();
        local.terminals.close_all();
        let client = {
            let mut slot = local.slot.lock().map_err(|_| "运行时锁已失效")?;
            if slot.closed {
                return Ok(true);
            }
            slot.closed = true;
            slot.client.take().ok_or("工作台尚未初始化")?
        };
        blocking(move || client.stop_and_join())
            .await
            .map_err(|error| error.to_string())??;
        Ok(true)
    }
}

#[cfg(test)]
mod board_bridge_tests {
    use super::*;
    use nsh_core::element::{from_json, to_json};
    use serde_json::{Value, json};

    struct Case {
        path: PathBuf,
        system: System,
    }

    impl Case {
        fn new() -> Self {
            let path = std::env::temp_dir().join("opencode").join(format!(
                "oint-typed-board-{}",
                oint_core::Workbench::collaboration_id()
            ));
            for name in ["alpha", "beta"] {
                std::fs::create_dir_all(path.join(name)).unwrap();
            }
            let home = path.join("data");
            let store = oint_core::Workbench::open(&home).unwrap();
            // Never prewarm or launch an installed CLI during bridge tests.
            for backend in oint_core::BackendId::NATIVE {
                store
                    .configure_backend(backend.as_str(), false, "", "")
                    .unwrap();
            }
            drop(store);
            let client = Client::open(home.clone()).unwrap();
            let system = System::default();
            {
                let local = system.locals.get::<RuntimeLocal>();
                let mut slot = local.slot.lock().unwrap();
                slot.home = Some(home);
                slot.client = Some(client);
            }
            Self { path, system }
        }
    }

    impl Drop for Case {
        fn drop(&mut self) {
            self.system.locals.get::<RuntimeLocal>().close();
            let _ = std::fs::remove_dir_all(&self.path);
        }
    }

    async fn apply(case: &Case, project: &str, input: Value) -> Result<ProjectBoardView, String> {
        Workbench::project_board_action(
            case.system.clone(),
            project.into(),
            from_json::<BoardActionInput>(&input).unwrap(),
        )
        .await
    }

    #[test]
    fn typed_decode_to_actor_preserves_scope_and_failures_do_not_write() {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
                let case = Case::new();
                let mut projects = Vec::new();
                for name in ["alpha", "beta"] {
                    let project = Workbench::add_project(
                        case.system.clone(),
                        case.path.join(name).to_string_lossy().into_owned(),
                    )
                    .await
                    .unwrap();
                    apply(&case, &project.id, json!({"action":"create_task", "title":name, "agent":""}))
                        .await
                        .unwrap();
                    projects.push(project.id);
                }
                let alpha = Workbench::project_board(case.system.clone(), projects[0].clone())
                    .await
                    .unwrap();
                let beta = Workbench::project_board(case.system.clone(), projects[1].clone())
                    .await
                    .unwrap();
                let overview = Workbench::overview(case.system.clone()).await.unwrap();
                assert!(overview.sessions.is_empty());
                assert!(overview.owned_sessions.is_empty());
                for input in [
                    json!({"action":"create_task", "title":"Foreign", "agent":"", "projectId":projects[1]}),
                    json!({"action":"create_task", "title":"Foreign", "agent":"", "sessionId":"other"}),
                    json!({"action":"create_task", "title":42}),
                    json!({"action":"update_task", "taskId":beta.tasks[0].id, "title":"Foreign update"}),
                    json!({"action":"delete_task", "taskId":alpha.tasks[0].id}),
                    json!({"action":"stop_task", "taskId":alpha.tasks[0].id}),
                    json!({"action":"create_task", "title":"", "agent":""}),
                    json!({"action":"create_task", "title":"Priority", "agent":"", "priority":"invalid"}),
                    json!({"action":"create_task", "title":"Agent", "agent":"invalid"}),
                    json!({"action":"create_task", "title":"Date", "agent":"", "deadline":"2027-02-29"}),
                    json!({"action":"create_task", "title":"Tags", "agent":"", "tags":["duplicate", "duplicate"]}),
                    json!({"action":"create_task", "title":"Tags", "agent":"", "tags":(0..65).map(|i| i.to_string()).collect::<Vec<_>>()}),
                ] {
                    assert!(apply(&case, &projects[0], input.clone()).await.is_err(), "{input}");
                    assert_eq!(
                        to_json(&Workbench::project_board(case.system.clone(), projects[0].clone()).await.unwrap()).unwrap(),
                        to_json(&alpha).unwrap(),
                        "alpha changed after {input}"
                    );
                    assert_eq!(
                        to_json(&Workbench::project_board(case.system.clone(), projects[1].clone()).await.unwrap()).unwrap(),
                        to_json(&beta).unwrap(),
                        "beta changed after {input}"
                    );
                    assert_eq!(
                        to_json(&Workbench::overview(case.system.clone()).await.unwrap()).unwrap(),
                        to_json(&overview).unwrap(),
                        "workbench changed after {input}"
                    );
                }
                assert!(
                    Workbench::open_board_conversation(
                        case.system.clone(),
                        projects[0].clone(),
                        Some(beta.tasks[0].id.clone())
                    )
                    .await
                    .is_err()
                );
                assert_eq!(
                    to_json(&Workbench::overview(case.system.clone()).await.unwrap()).unwrap(),
                    to_json(&overview).unwrap()
                );
            });
    }
}

#[cfg(test)]
mod project_root_tests {
    use super::*;

    #[test]
    fn standalone_image_root_resolves_user_home_without_a_registered_project() {
        let system = System::default();
        let mut root = std::pin::pin!(project_root(&system, ""));
        let mut context = std::task::Context::from_waker(std::task::Waker::noop());
        let std::task::Poll::Ready(root) = std::future::Future::poll(root.as_mut(), &mut context)
        else {
            panic!("user home resolution must not wait for a project runtime");
        };
        assert_eq!(root.unwrap(), user_home_directory().unwrap());
    }
}

#[cfg(test)]
mod preference_tests {
    use super::validate_preference;

    #[test]
    fn rejects_preferences_owned_by_ui_storage() {
        for key in [
            "selectedSession",
            "selectedProject",
            "activeTabId",
            "sidebarWidth",
            "inspectorWidth",
            "sidebarOpen",
            "inspectorOpen",
            "appearance",
            "lightStyle",
            "darkStyle",
            "language",
            "expandedProjects",
            "navigationSections",
            "workspaceTabs",
            "modelCatalogCache",
            "oint:model-catalogs:v1",
        ] {
            assert!(validate_preference(key, "").is_err(), "{key}");
        }
    }

    #[test]
    fn allows_only_bounded_runtime_keys_and_values() {
        for (key, value) in [
            ("builtinTool.oint_delegate", "true"),
            ("builtinTool.oint_swarm", "false"),
            ("builtinTool.oint_board_post", "true"),
            ("builtinTool.oint_board_read", "true"),
            ("builtinTool.oint_search", "true"),
            ("builtinTool.oint_search.sources", "bing,baidu,sogou,360"),
            ("builtinTool.oint_search.sources", "baidu"),
            ("builtinTool.oint_search.sources", "anysearch,tavily"),
            ("builtinTool.oint_search.timeoutSeconds", "10"),
            ("builtinTool.oint_search.language", "zh"),
            ("builtinTool.oint_fetch", "true"),
            ("builtinTool.oint_fetch.timeoutSeconds", "10"),
            ("builtinTool.oint_fetch.maxChars", "12000"),
            ("builtinTool.oint_code_index", "true"),
            ("builtinTool.oint_skills", "false"),
            ("builtinTool.oint_code_index.maxChars", "4000"),
            ("builtinTool.oint_code_index.maxChars", "24000"),
            ("builtinTool.oint_code_index.maxChars", "30000"),
        ] {
            assert!(validate_preference(key, value).is_ok(), "{key}={value}");
        }
        for (key, value) in [
            ("unknown", "value"),
            ("builtinTool.oint_delegate", "on"),
            ("builtinTool.oint_search", "maybe"),
            ("builtinTool.oint_search.sources", "bing,bing"),
            ("builtinTool.oint_search.sources", ""),
            ("builtinTool.oint_search.timeoutSeconds", "1"),
            ("builtinTool.oint_search.language", "fr"),
            ("builtinTool.oint_fetch", "on"),
            ("builtinTool.oint_fetch.timeoutSeconds", "1"),
            ("builtinTool.oint_fetch.maxChars", "30000"),
            ("builtinTool.oint_code_index.maxChars", "32000"),
            ("builtinTool.oint_code_index.maxChars", "500"),
            ("builtinTool.unknown", "true"),
        ] {
            assert!(validate_preference(key, value).is_err(), "{key}={value}");
        }
        assert!(
            validate_preference("builtinTool.oint_search", &"x".repeat(16 * 1024 + 1)).is_err()
        );
    }
}

#[cfg(test)]
mod transcript_bridge_tests {
    use super::*;
    use serde_json::json;

    struct Guard(PathBuf, System);

    impl Drop for Guard {
        fn drop(&mut self) {
            self.1.locals.get::<RuntimeLocal>().close();
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn native_id(owner: &str, backend: &str, agent: &str, message: &str) -> String {
        let json = serde_json::to_string(&json!([owner, backend, agent, message])).unwrap();
        let mut id = String::from("nsh-native:");
        for byte in json.bytes() {
            if byte.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&byte) {
                id.push(byte as char);
            } else {
                id.push_str(&format!("%{byte:02X}"));
            }
        }
        id
    }

    #[test]
    fn message_and_tool_reads_decode_native_envelopes() {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(async {
                let fresh = System::default();
                let probe = native_id("owner", "claude", "agent", "message");
                assert_eq!(
                    Workbench::message_text(fresh.clone(), probe.clone(), 0).await.unwrap_err(),
                    "工作台尚未初始化"
                );
                assert_eq!(
                    Workbench::tool_input(fresh, probe, 0).await.unwrap_err(),
                    "工作台尚未初始化"
                );

                let path = std::env::temp_dir().join("opencode").join(format!(
                    "oint-native-bridge-{}",
                    oint_core::Workbench::collaboration_id()
                ));
                std::fs::create_dir_all(&path).unwrap();
                let home = path.join("data");
                let store = oint_core::Workbench::open(&home).unwrap();
                for backend in oint_core::BackendId::NATIVE {
                    store.configure_backend(backend.as_str(), false, "", "").unwrap();
                }
                let project = store.add_project(path.to_str().unwrap(), "Project").unwrap();
                let root = store
                    .create_session_with_configuration(&project.id, oint_core::BackendId::Claude, "", oint_core::PermissionMode::AskForApproval, "Parent")
                    .unwrap();
                let (agent, message) = ("子".repeat(120), "msg\"\\+%/🐱");
                let body = "原生正文🐱".repeat(40_000);
                let input = json!({ "cmd": "printf 输入🐱", "pad": "x".repeat(140_000) }).to_string();
                let agent_view = json!({
                    "id": agent, "owner": root.id, "backend": "claude", "model": "", "parentId": "", "parentToolId": "",
                    "name": "Worker", "instruction": "", "status": "completed", "startedAt": 1, "updatedAt": 2, "truncated": false,
                    "messages": [{ "id": message, "source": "answer", "role": "assistant", "createdAt": 1234, "text": body, "toolName": "exec", "toolStatus": "completed", "toolInput": input, "version": 1 }],
                });
                store.save_collaboration(&root.id, &json!({ "root": root.id, "agents": [], "tasks": [], "nativeAgents": [agent_view] }).to_string(), None).unwrap();
                drop(store);
                let client = Client::open(home.clone()).unwrap();
                let system = System::default();
                {
                    let local = system.locals.get::<RuntimeLocal>();
                    let mut slot = local.slot.lock().unwrap();
                    slot.home = Some(home);
                    slot.client = Some(client);
                }
                let _guard = Guard(path.clone(), system.clone());
                let id = native_id(&root.id, "claude", &agent, message);
                assert!(id.len() > 256, "native envelope bypasses the 256-byte regular ID limit");
                for (tool, expected) in [(false, body.as_str()), (true, input.as_str())] {
                    let (mut text, mut offset) = (String::new(), 0);
                    loop {
                        let chunk = if tool {
                            Workbench::tool_input(system.clone(), id.clone(), offset).await.unwrap()
                        } else {
                            Workbench::message_text(system.clone(), id.clone(), offset).await.unwrap()
                        };
                        if chunk.is_empty() { break; }
                        offset += chunk.len() as u64;
                        text.push_str(&chunk);
                    }
                    assert_eq!(text, expected);
                }
                assert_eq!(
                    Workbench::message_text(system.clone(), id.clone(), 1).await.unwrap_err(),
                    "消息正文的 UTF-8 字节偏移无效"
                );
                for bad in ["nsh-native:%", "nsh-native:not-json", "nsh-native:%5B%22a%22%5D"] {
                    assert_eq!(Workbench::message_text(system.clone(), bad.into(), 0).await.unwrap_err(), "原生消息标识无效");
                    assert_eq!(Workbench::tool_input(system.clone(), bad.into(), 0).await.unwrap_err(), "原生消息标识无效");
                }
                assert_eq!(
                    Workbench::message_text(system.clone(), native_id("", "claude", &agent, "m"), 0).await.unwrap_err(),
                    "主会话 ID为空或超过长度限制"
                );
                assert_eq!(
                    Workbench::message_text(system, "x".repeat(257), 0).await.unwrap_err(),
                    "消息 ID为空或超过长度限制"
                );
            });
    }
}

#[native_module("oint-workbench")]
fn native(registry: &mut Registry) {
    registry.module::<Workbench>();
}
