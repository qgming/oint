//! Background verification owns neither the actor nor the database. Only an
//! explicit task setting can select a host command, never a model response.
use super::*;

const MAX_REPAIRS: u8 = 2;

pub(super) fn command(check: &str) -> Result<&'static str, String> {
    match check {
        "cargo" => Ok("cargo test --locked --offline"),
        "nsh" => Ok("nsh test --offline"),
        _ => Err("未知的验收命令".into()),
    }
}

pub(super) fn failed(message: &str) -> BoardTaskRunPatch<'_> {
    BoardTaskRunPatch {
        move_to_status: Some("blocked"),
        ..run_patch("failed", message)
    }
}

enum Outcome {
    Rejected(String),
    Published {
        branch: String,
        commit: String,
        summary: String,
    },
}

pub(super) struct CheckJob {
    project: String,
    id: String,
    // The first side claiming the flag wins: stop or publish, never both.
    claimed: Arc<AtomicBool>,
    worker: thread::JoinHandle<Result<Outcome, String>>,
}

impl CheckJob {
    pub(super) fn in_project(&self, project: &str) -> bool {
        self.project == project
    }

    pub(super) fn matches(&self, project: &str, id: &str) -> bool {
        self.project == project && self.id == id
    }

    pub(super) fn stop(&self, actor: &Actor) -> Result<ProjectBoardView, String> {
        if self.claimed.swap(true, Ordering::AcqRel) {
            return Err("正在收尾，请等待验收结束".into());
        }
        actor.patch_run(
            &self.project,
            &self.id,
            run_patch("stopped", "用户已停止自动验收"),
        )?;
        actor.project_board(&self.project).map(Into::into)
    }
}

impl BoardJobs {
    pub(super) fn start_check(
        &mut self,
        actor: &mut Actor,
        project: String,
        task: BoardTask,
    ) -> Result<(), String> {
        let claimed = Arc::new(AtomicBool::new(false));
        let cancel = claimed.clone();
        let wake = actor.wake.clone();
        let prepare = || {
            command(&task.verification)?;
            let (root, data, workspace) = actor.task_workspace(&project, &task.id)?;
            if let Some(session) = &task.session_id {
                actor.dispose_owned_session(session)?;
            }
            thread::Builder::new()
                .name("oint-acceptance".into())
                .spawn(move || {
                    let result = (|| {
                        let cwd = project_task::verified_cwd(&root, &data, &workspace)?;
                        let commit = project_task::snapshot_candidate(
                            &root,
                            &data,
                            &workspace,
                            &task.title,
                        )?;
                        if cancel.load(Ordering::Acquire) {
                            return Err("验收已停止".into());
                        }
                        let summary = match verification::verify(&cwd, &task.verification, &cancel)
                        {
                            Ok(summary) => summary,
                            Err(reason) => return Ok(Outcome::Rejected(reason)),
                        };
                        if cancel.swap(true, Ordering::AcqRel) {
                            return Err("验收已停止".into());
                        }
                        let branch =
                            project_task::publish_candidate(&root, &data, &workspace, &commit)
                                .map_err(|reason| {
                                    format!("测试已通过，但候选成果无法安全发布：{reason}")
                                })?;
                        Ok(Outcome::Published {
                            branch,
                            commit,
                            summary,
                        })
                    })();
                    wake.wake();
                    result
                })
                .map_err(|error| error.to_string())
        };
        match prepare() {
            Ok(worker) => self.checks.push(CheckJob {
                project,
                id: task.id,
                claimed,
                worker,
            }),
            Err(error) => actor.patch_run(&project, &task.id, failed(&error))?,
        }
        Ok(())
    }

    pub(super) fn pump_checks(&mut self, actor: &Actor, shutdown: bool) -> Result<(), String> {
        if shutdown {
            for job in &self.checks {
                job.claimed.store(true, Ordering::Release);
            }
        }
        for index in (0..self.checks.len()).rev() {
            if !shutdown && !self.checks[index].worker.is_finished() {
                continue;
            }
            if shutdown && !self.checks[index].worker.is_finished() {
                // Leave the persisted status at verifying. The next scheduler
                // resumes the check directly, without another model turn.
                self.checks.swap_remove(index);
                self.scanned = None;
                continue;
            }
            let CheckJob {
                project,
                id,
                worker,
                claimed,
            } = self.checks.swap_remove(index);
            self.scanned = None;
            let result = worker
                .join()
                .unwrap_or_else(|_| Err("验收线程异常终止".into()));
            let task = actor.task(&project, &id)?;
            if task.run_status != "verifying" {
                continue;
            }
            let mut record = workspace_record(&task)?;
            match result {
                Ok(Outcome::Published {
                    branch,
                    commit,
                    summary,
                }) => {
                    // Preserve the verified workspace for read-only diff inspection.
                    record.workspace.target_branch.clone_from(&branch);
                    let message = format!("{summary} · {branch}");
                    actor.patch_workspace_run(
                        &project,
                        &id,
                        &record,
                        BoardTaskRunPatch {
                            move_to_status: Some("completed"),
                            merged_commit: Some(&commit),
                            ..run_patch("published", &message)
                        },
                    )?;
                }
                _ if shutdown => continue, // Recheck this exact candidate after reopening.
                Ok(Outcome::Rejected(_)) if claimed.load(Ordering::Acquire) => {
                    actor.task_stopped(&project, &task)?
                }
                Ok(Outcome::Rejected(reason)) if record.repairs < MAX_REPAIRS => {
                    record.repairs += 1;
                    record.verification_failure.clone_from(&reason);
                    let message = format!(
                        "验收失败，自动返工 {}/{MAX_REPAIRS}：{reason}",
                        record.repairs
                    );
                    actor.patch_workspace_run(
                        &project,
                        &id,
                        &record,
                        run_patch("queued", &message),
                    )?;
                }
                Err(reason) if reason == "验收已停止" => {
                    actor.task_stopped(&project, &task)?
                }
                Err(reason) | Ok(Outcome::Rejected(reason)) => {
                    actor.patch_run(&project, &id, failed(&reason))?
                }
            }
        }
        Ok(())
    }
}
