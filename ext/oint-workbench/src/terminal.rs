//! Bounded per-VM ConPTY terminal manager. Every session is disposed on close
//! or VM teardown; no shell outlives the workbench.
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
    },
    thread,
};

use nsh_core::prelude::*;

const MAX_TERMINALS: usize = 8;

#[derive(Clone, Debug, JsObject)]
pub struct TerminalChunk {
    pub id: String,
    pub data: String,
    pub closed: bool,
}

#[cfg(windows)]
struct Entry {
    terminal: oint_cli::process::Terminal,
    stop: Option<tokio::sync::oneshot::Sender<()>>,
}

#[cfg(not(windows))]
struct Entry {
    stop: Option<tokio::sync::oneshot::Sender<()>>,
}

#[derive(Default)]
pub struct TerminalManager {
    next: AtomicU64,
    sessions: Arc<Mutex<HashMap<String, Entry>>>,
}

impl TerminalManager {
    pub fn close_all(&self) {
        let drained: Vec<Entry> = {
            let mut guard = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
            guard.drain().map(|(_, entry)| entry).collect()
        };
        for mut entry in drained {
            if let Some(tx) = entry.stop.take() {
                let _ = tx.send(());
            }
            dispose_entry(entry);
        }
    }

    pub fn open(
        &self,
        cwd: PathBuf,
        cols: u32,
        rows: u32,
        listener: Callback<TerminalChunk>,
        cx: CallCx<'_>,
    ) -> Result<String, String> {
        #[cfg(not(windows))]
        {
            let _ = (cwd, cols, rows, listener, cx);
            Err("当前平台暂不支持内置终端".into())
        }
        #[cfg(windows)]
        {
            {
                let guard = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
                if guard.len() >= MAX_TERMINALS {
                    return Err("最多同时打开 8 个终端标签".into());
                }
            }
            let (terminal, receiver) = oint_cli::process::Terminal::open(&cwd, cols, rows)
                .map_err(|error| format!("无法启动终端：{error}"))?;
            let id = format!("term-{}", self.next.fetch_add(1, Ordering::Relaxed) + 1);
            let (stop_tx, mut stop_rx) = tokio::sync::oneshot::channel();
            {
                let mut guard = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
                guard.insert(
                    id.clone(),
                    Entry {
                        terminal,
                        stop: Some(stop_tx),
                    },
                );
            }
            let (async_tx, mut async_rx) = tokio::sync::mpsc::channel::<String>(64);
            let pump_id = id.clone();
            let sessions_ref = self.sessions.clone();
            thread::Builder::new()
                .name(format!("oint-term-pump-{pump_id}"))
                .spawn(move || {
                    while let Ok(chunk) = receiver.recv() {
                        if async_tx.blocking_send(chunk).is_err() {
                            break;
                        }
                    }
                })
                .map_err(|e| format!("无法启动终端输出线程：{e}"))?;
            let stream_id = id.clone();
            cx.start(async move {
                loop {
                    tokio::select! {
                        _ = &mut stop_rx => break,
                        item = async_rx.recv() => {
                            match item {
                                Some(data) => {
                                    listener.post(TerminalChunk {
                                        id: stream_id.clone(),
                                        data,
                                        closed: false,
                                    });
                                }
                                None => {
                                    listener.post(TerminalChunk {
                                        id: stream_id.clone(),
                                        data: String::new(),
                                        closed: true,
                                    });
                                    let entry = sessions_ref.lock().unwrap_or_else(|e| e.into_inner()).remove(&stream_id);
                                    if let Some(entry) = entry { dispose_entry(entry); }
                                    break;
                                }
                            }
                        }
                    }
                }
            });
            Ok(id)
        }
    }

    pub fn write(&self, id: &str, data: String) -> Result<bool, String> {
        #[cfg(not(windows))]
        {
            let _ = (id, data);
            Err("当前平台暂不支持内置终端".into())
        }
        #[cfg(windows)]
        {
            let guard = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
            let entry = guard.get(id).ok_or("终端会话已关闭")?;
            entry
                .terminal
                .write(data)
                .map_err(|error| format!("终端写入失败：{error}"))?;
            Ok(true)
        }
    }

    pub fn resize(&self, id: &str, cols: u32, rows: u32) -> Result<bool, String> {
        #[cfg(not(windows))]
        {
            let _ = (id, cols, rows);
            Err("当前平台暂不支持内置终端".into())
        }
        #[cfg(windows)]
        {
            let guard = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
            let entry = guard.get(id).ok_or("终端会话已关闭")?;
            entry
                .terminal
                .resize(cols, rows)
                .map_err(|error| format!("终端调整尺寸失败：{error}"))?;
            Ok(true)
        }
    }

    pub fn close(&self, id: &str) -> bool {
        let removed = {
            let mut guard = self.sessions.lock().unwrap_or_else(|e| e.into_inner());
            guard.remove(id)
        };
        if let Some(mut entry) = removed {
            if let Some(tx) = entry.stop.take() {
                let _ = tx.send(());
            }
            dispose_entry(entry);
            true
        } else {
            false
        }
    }
}

fn dispose_entry(entry: Entry) {
    let _ = thread::Builder::new()
        .name("oint-terminal-close".into())
        .spawn(move || drop(entry));
}
