import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import type {
  BackendId,
  BackendInfo,
  QueuedMessage,
  Team,
  TeamDetail,
  TeamInput,
  TeamMember,
  TeamMemberStatus,
  TeamMessage,
  TeamResult,
  TeamTask,
  WorkbenchSession,
} from "@/shared/workbench";
import { childConfiguration, delegationPolicyRank } from "./orchestration-permissions";
import type { StoredWorkbenchSession, WorkbenchData } from "./store";

/** The small host surface a team needs; native execution stays in WorkbenchHost. */
export interface TeamRuntime {
  readonly dataDir: string;
  readonly data: WorkbenchData;
  session(id: string): StoredWorkbenchSession;
  orchestrationOwner(id: string): StoredWorkbenchSession;
  createMemberSession(input: {
    projectId: string;
    backend: BackendId;
    model?: string;
    permissionMode: string;
    permissionCeiling?: 0 | 1 | 2;
    agent?: string;
  }): WorkbenchSession;
  enqueue(session: WorkbenchSession, message: QueuedMessage): void;
  kick(id: string): void;
  isRunning(id: string): boolean;
  stop(id: string, preserveMessages?: boolean): Promise<void>;
  commit(): Promise<void>;
  changed(): void;
  backendInfo(id: BackendId): BackendInfo;
}

const TEAMMATE_LIMIT = 10;

function text(value: unknown, name: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${name} 不能为空。`);
  return value.trim();
}

function optionalText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function memberStatus(status: WorkbenchSession["status"]): TeamMemberStatus {
  if (status === "error") return "failed";
  if (status === "running" || status === "queued") return "running";
  if (status === "waiting-approval" || status === "waiting-child") return "waiting";
  return "idle";
}

function time(value: number): string {
  return new Date(value).toISOString();
}

/** Per-team task board and mailbox. Metadata lives in workbench.json. */
export class TeamManager {
  private readonly details = new Map<string, TeamDetail>();
  private readonly detailLoads = new Map<string, Promise<TeamDetail>>();
  private writes: Promise<void> = Promise.resolve();

  constructor(private readonly runtime: TeamRuntime) {}

  snapshot(): Team[] {
    return this.runtime.data.teams;
  }

  async detail(teamId: string): Promise<TeamDetail> {
    this.find(teamId);
    return structuredClone(await this.load(teamId));
  }

  /** Entry point for both the native oint_team tool and renderer actions. */
  async action(input: TeamInput, callerSessionId?: string): Promise<TeamResult> {
    if (!input || typeof input !== "object") throw new Error("团队请求格式无效。");
    switch (input.action) {
      case "spawn":
        return this.spawn(input, callerSessionId);
      case "send":
        return this.send(input, callerSessionId);
      case "task_create":
        return this.taskCreate(input, callerSessionId);
      case "task_update":
        return this.taskUpdate(input, callerSessionId);
      case "task_list":
        return this.taskList(input, callerSessionId);
      case "task_get":
        return this.taskGet(input, callerSessionId);
      case "shutdown":
        return this.shutdown(input, callerSessionId);
      case "pause":
        return this.pause(input, callerSessionId);
      case "resume":
        return this.resume(input, callerSessionId);
      case "respawn":
        return this.respawn(input, callerSessionId);
      case "close":
        return this.close(input, callerSessionId);
      case "status":
        return this.status(input, callerSessionId);
      default:
        throw new Error("不支持的团队操作。");
    }
  }

  /** A finished teammate goes idle and immediately receives queued mail. */
  async onSessionFinished(sessionId: string): Promise<void> {
    const found = this.membership(sessionId);
    if (!found) return;
    const { team, member } = found;
    // An explicit shutdown or a restart-time offline marker outranks the turn's idle status.
    if (member.status === "stopped" || member.status === "offline") return;
    const session = this.runtime.session(sessionId);
    member.status = memberStatus(session.status);
    member.lastActiveAt = Date.now();
    const usage = session.contextUsage;
    if (usage && (usage.inputTokens || usage.outputTokens)) {
      member.tokenUsage = {
        inputTokens: usage.inputTokens ?? 0,
        outputTokens: usage.outputTokens ?? 0,
        totalTokens: (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0),
      };
    }
    team.updatedAt = Date.now();
    await this.deliver(team, member);
    this.runtime.changed();
  }

  /** Live status is mirrored into the member record for the team panel. */
  onSessionStatus(sessionId: string, status: WorkbenchSession["status"]): void {
    const found = this.membership(sessionId);
    if (!found) return;
    const session = this.runtime.session(sessionId);
    found.member.backend = session.backend;
    found.member.model = session.model;
    if (["offline", "stopped", "failed"].includes(found.member.status)) return;
    found.member.status = status === "waiting-approval" ? "waiting" : memberStatus(status);
    found.member.lastActiveAt = Date.now();
  }

  /** On restart every live teammate is offline until the lead resumes or respawns it. */
  recover(): boolean {
    let changed = false;
    for (const team of this.runtime.data.teams) {
      if (this.isArchived(team)) continue;
      if (team.status === "closed") continue;
      if (team.status === "active") {
        team.status = "paused";
        changed = true;
      }
      for (const member of team.members) {
        if (member.role !== "teammate") continue;
        if (!["stopped", "failed"].includes(member.status)) {
          member.status = "offline";
          changed = true;
        }
        // A restarted teammate must stay stopped until the lead resumes it.
        const session = this.runtime.session(member.sessionId);
        if (!session.orchestrationPaused) {
          session.orchestrationPaused = true;
          changed = true;
        }
      }
    }
    return changed;
  }

  /** Active teams with every member idle for 30 minutes pause to stop token spend. */
  checkIdle(now = Date.now()): boolean {
    let changed = false;
    for (const team of this.runtime.data.teams) {
      if (this.isArchived(team)) continue;
      if (team.status !== "active") continue;
      const lead = team.members.find((member) => member.role === "lead");
      const teammates = team.members.filter((member) => member.role === "teammate");
      if (!lead || !teammates.length) continue;
      const resting = [lead, ...teammates].every(
        (member) => member.status === "idle" || member.status === "offline",
      );
      if (!resting) continue;
      const last = Math.max(...team.members.map((member) => member.lastActiveAt));
      if (now - last < 30 * 60_000) continue;
      team.status = "paused";
      team.updatedAt = now;
      for (const member of teammates) {
        const session = this.runtime.session(member.sessionId);
        if (!session.orchestrationPaused) session.orchestrationPaused = true;
      }
      changed = true;
    }
    return changed;
  }

  /** Closed teams expire after 30 days; their board and mailbox files go with them. */
  async prune(now = Date.now()): Promise<boolean> {
    const expired = this.runtime.data.teams.filter(
      (team) =>
        !this.isArchived(team) &&
        team.status === "closed" &&
        now - team.updatedAt > 30 * 24 * 60 * 60_000,
    );
    if (!expired.length) return false;
    const ids = new Set(expired.map((team) => team.id));
    await this.removeDetails(ids);
    this.runtime.data.teams = this.runtime.data.teams.filter((team) => !ids.has(team.id));
    for (const session of this.runtime.data.sessions)
      if (session.teamId && ids.has(session.teamId)) {
        delete session.teamId;
        delete session.teamRole;
      }
    return true;
  }

  async deleteSessionFiles(sessionIds: ReadonlySet<string>): Promise<void> {
    const led = this.runtime.data.teams.filter((team) => sessionIds.has(team.leadSessionId));
    const ledIds = new Set(led.map((team) => team.id));
    // A separately deleted member releases its unfinished board tasks.
    for (const team of this.runtime.data.teams) {
      if (ledIds.has(team.id)) continue;
      const members = new Set(
        team.members.filter((item) => sessionIds.has(item.sessionId)).map((item) => item.id),
      );
      if (!members.size) continue;
      const detail = await this.load(team.id);
      for (const task of detail.tasks) {
        if (task.owner && members.has(task.owner) && task.status !== "completed") delete task.owner;
      }
      await this.save(team.id, detail);
    }
    await this.removeDetails(ledIds);
  }

  /** Applied synchronously with host deletion so no snapshot contains dangling member records. */
  onSessionsDeleted(sessionIds: ReadonlySet<string>): void {
    this.runtime.data.teams = this.runtime.data.teams.filter(
      (team) => !sessionIds.has(team.leadSessionId),
    );
    for (const team of this.runtime.data.teams) {
      const members = team.members.filter((item) => !sessionIds.has(item.sessionId));
      if (members.length === team.members.length) continue;
      team.members = members;
      team.updatedAt = Date.now();
    }
    for (const session of this.runtime.data.sessions)
      if (sessionIds.has(session.id)) {
        delete session.teamId;
        delete session.teamRole;
      }
  }

  private async spawn(input: TeamInput, callerSessionId?: string): Promise<TeamResult> {
    const prompt = text(input.prompt, "prompt");
    const leadSession = this.resolveLead(input, callerSessionId);
    let team = this.runtime.data.teams.find(
      (item) => item.leadSessionId === leadSession.id && item.status !== "closed",
    );
    if (!team) team = await this.create(leadSession);
    // Creating the team persists asynchronously; the lead may have been deleted meanwhile.
    this.runtime.session(leadSession.id);
    this.find(team.id);
    if (team.status === "closed") throw new Error("团队已关闭，请新建团队。");
    const caller = team.members.find((member) => member.sessionId === callerSessionId);
    if (caller && caller.role !== "lead") throw new Error("只有 lead 可以创建成员。");
    if (team.members.filter((member) => member.role === "teammate").length >= TEAMMATE_LIMIT)
      throw new Error(`团队成员已达到上限 ${TEAMMATE_LIMIT}。`);
    const base = optionalText(input.name) ?? "teammate";
    const name = uniqueName(team, base);
    const backend = input.cli ?? leadSession.backend;
    const info = this.runtime.backendInfo(backend);
    if (!info.available || !info.path) throw new Error(info.error || `${info.label} 当前不可用。`);
    const configuration = childConfiguration(
      this.runtime.orchestrationOwner(leadSession.id),
      backend,
      {},
    );
    const child = this.runtime.createMemberSession({
      projectId: team.projectId,
      backend,
      ...(input.model ? { model: input.model } : {}),
      ...configuration,
    });
    child.cwd = leadSession.cwd;
    child.title = name;
    child.titleSource = "manual";
    child.teamId = team.id;
    child.teamRole = "teammate";
    child.teamLeadSessionId = leadSession.id;
    const now = Date.now();
    const member: TeamMember = {
      id: randomUUID(),
      sessionId: child.id,
      name,
      role: "teammate",
      backend,
      model: child.model,
      status: "starting",
      joinedAt: now,
      lastActiveAt: now,
    };
    team.members.push(member);
    this.activate(team);
    this.runtime.enqueue(child, {
      id: randomUUID(),
      text: this.teammatePrompt(team, member, prompt),
      attachments: [],
      createdAt: now,
    });
    await this.runtime.commit();
    this.runtime.kick(child.id);
    return {
      teamId: team.id,
      text: `已创建成员 ${name}（${info.label}）。`,
      data: { member },
    };
  }

  private async send(input: TeamInput, callerSessionId?: string): Promise<TeamResult> {
    const { team, member } = this.context(input, callerSessionId);
    if (team.status === "closed") throw new Error("团队已关闭。");
    const targets = (Array.isArray(input.to) ? input.to : [input.to])
      .map((value) => optionalText(value))
      .filter((value): value is string => Boolean(value));
    if (!targets.length) throw new Error("需要指定收件成员。");
    const recipients = targets.map((name) => this.memberByName(team, name));
    const body = text(input.message, "message");
    const from = member?.name ?? "user";
    for (const recipient of recipients)
      if (["offline", "failed", "stopped"].includes(recipient.status))
        throw new Error(`成员 ${recipient.name} 当前离线，请先 resume 或 respawn。`);
    const now = Date.now();
    const created: TeamMessage[] = recipients.map((recipient) => ({
      id: randomUUID(),
      teamId: team.id,
      from,
      to: recipient.name,
      kind: "text",
      text: body,
      ...(optionalText(input.summary) ? { summary: optionalText(input.summary) } : {}),
      createdAt: now,
    }));
    const detail = await this.load(team.id);
    detail.messages.push(...created);
    if (team.status === "paused") this.activate(team);
    team.updatedAt = now;
    await this.save(team.id, detail);
    for (const recipient of recipients) await this.deliver(team, recipient);
    await this.runtime.commit();
    return {
      teamId: team.id,
      text: `已发送给 ${recipients.map((item) => item.name).join("、")}。`,
      data: { messages: created },
    };
  }

  private async taskCreate(input: TeamInput, callerSessionId?: string): Promise<TeamResult> {
    const { team, member } = this.context(input, callerSessionId);
    if (team.status === "closed") throw new Error("团队已关闭。");
    const detail = await this.load(team.id);
    const owner = input.owner ? this.memberByName(team, input.owner) : undefined;
    if (member && member.role !== "lead" && owner && owner.id !== member.id)
      throw new Error("只有 lead 可以将任务指派给其他成员。");
    const now = Date.now();
    const task: TeamTask = {
      id: randomUUID(),
      teamId: team.id,
      subject: text(input.subject, "subject"),
      description: optionalText(input.description) ?? "",
      status: "pending",
      ...(owner ? { owner: owner.id } : {}),
      blockedBy: this.taskIds(detail.tasks, input.blockedBy),
      createdBy: member?.name ?? "user",
      createdAt: now,
      updatedAt: now,
    };
    detail.tasks.push(task);
    team.updatedAt = now;
    await this.save(team.id, detail);
    await this.runtime.commit();
    return { teamId: team.id, text: `已创建任务「${task.subject}」。`, data: { task } };
  }

  private async taskUpdate(input: TeamInput, callerSessionId?: string): Promise<TeamResult> {
    const { team, member } = this.context(input, callerSessionId);
    if (team.status === "closed") throw new Error("团队已关闭。");
    const detail = await this.load(team.id);
    const task = detail.tasks.find((item) => item.id === text(input.taskId, "taskId"));
    if (!task) throw new Error("任务不存在。");
    const lead = member?.role === "lead" || !member;
    if (member && member.role !== "lead" && task.owner && task.owner !== member.id)
      throw new Error("只能修改自己认领的任务。");
    let nextOwner = task.owner;
    if (input.owner !== undefined) {
      if (!input.owner.trim()) {
        if (!lead && task.owner !== member?.id) throw new Error("只有 lead 可以改派他人任务。");
        nextOwner = undefined;
      } else {
        const owner = this.memberByName(team, input.owner);
        if (!lead && owner.id !== member?.id) throw new Error("只有 lead 可以改派他人任务。");
        nextOwner = owner.id;
      }
    }
    let nextStatus = task.status;
    if (input.status !== undefined) {
      if (!["pending", "in_progress", "completed"].includes(input.status))
        throw new Error("任务状态无效。");
      nextStatus = input.status;
    }
    const nextBlockedBy = [...task.blockedBy];
    if (input.addBlockedBy !== undefined) {
      for (const id of this.taskIds(detail.tasks, input.addBlockedBy)) {
        if (id === task.id) throw new Error("任务不能依赖自身。");
        if (!nextBlockedBy.includes(id)) nextBlockedBy.push(id);
      }
    }
    if (
      (nextStatus === "in_progress" || nextStatus === "completed") &&
      nextBlockedBy.some(
        (id) => detail.tasks.find((item) => item.id === id)?.status !== "completed",
      )
    )
      throw new Error("任务仍被未完成的前置任务阻塞。");
    if (input.addBlockedBy !== undefined) {
      this.assertAcyclic(
        detail.tasks.map((item) =>
          item.id === task.id ? { ...item, blockedBy: nextBlockedBy } : item,
        ),
      );
    }
    if (nextOwner === undefined) delete task.owner;
    else task.owner = nextOwner;
    task.status = nextStatus;
    task.blockedBy = nextBlockedBy;
    task.updatedAt = Date.now();
    team.updatedAt = task.updatedAt;
    await this.save(team.id, detail);
    await this.runtime.commit();
    return { teamId: team.id, text: `任务「${task.subject}」已更新。`, data: { task } };
  }

  private async taskList(input: TeamInput, callerSessionId?: string): Promise<TeamResult> {
    const { team } = this.context(input, callerSessionId);
    const detail = await this.load(team.id);
    return {
      teamId: team.id,
      text: detail.tasks.length ? `${detail.tasks.length} 个任务。` : "任务板为空。",
      data: { tasks: detail.tasks },
    };
  }

  private async taskGet(input: TeamInput, callerSessionId?: string): Promise<TeamResult> {
    const { team } = this.context(input, callerSessionId);
    const detail = await this.load(team.id);
    const task = detail.tasks.find((item) => item.id === text(input.taskId, "taskId"));
    if (!task) throw new Error("任务不存在。");
    return { teamId: team.id, text: `任务「${task.subject}」。`, data: { task } };
  }

  private async shutdown(input: TeamInput, callerSessionId?: string): Promise<TeamResult> {
    const { team } = this.context(input, callerSessionId);
    this.requireLead(team, callerSessionId);
    if (team.status === "closed") throw new Error("团队已关闭。");
    const member = this.memberByName(team, text(input.name, "name"));
    if (member.role === "lead") throw new Error("不能关闭 lead。");
    await this.runtime.stop(member.sessionId);
    member.status = "stopped";
    member.lastActiveAt = Date.now();
    const detail = await this.load(team.id);
    for (const task of detail.tasks)
      if (task.owner === member.id && task.status !== "completed") delete task.owner;
    team.updatedAt = Date.now();
    await this.save(team.id, detail);
    await this.runtime.commit();
    return { teamId: team.id, text: `已停止成员 ${member.name}。`, data: { member } };
  }

  private async pause(input: TeamInput, callerSessionId?: string): Promise<TeamResult> {
    const { team } = this.context(input, callerSessionId);
    this.requireLead(team, callerSessionId);
    if (team.status === "closed") throw new Error("团队已关闭。");
    team.status = "paused";
    team.updatedAt = Date.now();
    for (const member of team.members) {
      if (member.role === "lead") continue;
      const session = this.runtime.session(member.sessionId);
      session.orchestrationPaused = true;
      await this.runtime.stop(member.sessionId, true);
      if (!["offline", "stopped", "failed"].includes(member.status)) {
        member.status = "idle";
      }
    }
    await this.runtime.commit();
    return { teamId: team.id, text: "团队已暂停。", data: { status: team.status } };
  }

  private async resume(input: TeamInput, callerSessionId?: string): Promise<TeamResult> {
    const { team } = this.context(input, callerSessionId);
    this.requireLead(team, callerSessionId);
    if (team.status === "closed") throw new Error("团队已关闭。");
    const name = optionalText(input.name);
    if (name) {
      // Resuming one member inside a paused team would leave the rest silently
      // paused while the team claims to be active.
      if (team.status === "paused") throw new Error("团队已暂停，请先恢复整个团队。");
      const member = this.memberByName(team, name);
      if (member.role !== "lead" && ["offline", "stopped", "failed"].includes(member.status))
        member.status = "idle";
      this.runtime.session(member.sessionId).orchestrationPaused = false;
      team.updatedAt = Date.now();
      await this.deliver(team, member);
      this.runtime.kick(member.sessionId);
      await this.runtime.commit();
      return {
        teamId: team.id,
        text: `已恢复成员 ${name}。`,
        data: { status: team.status },
      };
    }
    this.activate(team);
    for (const member of team.members) {
      this.runtime.session(member.sessionId).orchestrationPaused = false;
      if (member.role !== "lead" && ["offline", "stopped", "failed"].includes(member.status))
        member.status = "idle";
      await this.deliver(team, member);
      this.runtime.kick(member.sessionId);
    }
    await this.runtime.commit();
    return {
      teamId: team.id,
      text: "团队已恢复。",
      data: { status: team.status },
    };
  }

  private async respawn(input: TeamInput, callerSessionId?: string): Promise<TeamResult> {
    const { team } = this.context(input, callerSessionId);
    this.requireLead(team, callerSessionId);
    if (team.status === "closed") throw new Error("团队已关闭。");
    const member = this.memberByName(team, text(input.name, "name"));
    if (member.role === "lead") throw new Error("不能重建 lead。");
    await this.runtime.stop(member.sessionId);
    const leadSession = this.runtime.session(team.leadSessionId);
    const old = this.runtime.session(member.sessionId);
    const owner = this.runtime.orchestrationOwner(leadSession.id);
    // Rebuilding retains the member's delegated limit, including after a restart
    // has discarded the lead's live mode that originally imposed that limit.
    const permissionSource = delegationPolicyRank(old) <= delegationPolicyRank(owner) ? old : owner;
    const configuration = childConfiguration(permissionSource, member.backend, {});
    delete old.teamId;
    delete old.teamRole;
    const child = this.runtime.createMemberSession({
      projectId: team.projectId,
      backend: member.backend,
      ...(input.model ? { model: input.model } : {}),
      ...configuration,
    });
    child.cwd = leadSession.cwd;
    child.title = member.name;
    child.titleSource = "manual";
    child.teamId = team.id;
    child.teamRole = "teammate";
    child.teamLeadSessionId = leadSession.id;
    member.sessionId = child.id;
    member.model = child.model;
    member.status = "starting";
    member.lastActiveAt = Date.now();
    this.activate(team);
    const detail = await this.load(team.id);
    const open = detail.tasks.filter(
      (task) => task.owner === member.id && task.status !== "completed",
    );
    const prompt = optionalText(input.prompt) ?? this.respawnPrompt(team, member, open);
    this.runtime.enqueue(child, {
      id: randomUUID(),
      text: prompt,
      attachments: [],
      createdAt: Date.now(),
    });
    await this.save(team.id, detail);
    await this.runtime.commit();
    this.runtime.kick(child.id);
    return { teamId: team.id, text: `已重建成员 ${member.name}。`, data: { member } };
  }

  private async close(input: TeamInput, callerSessionId?: string): Promise<TeamResult> {
    const { team } = this.context(input, callerSessionId);
    this.requireLead(team, callerSessionId);
    if (team.status === "closed") throw new Error("团队已关闭。");
    for (const member of team.members) {
      if (member.role === "lead") continue;
      await this.runtime.stop(member.sessionId);
      member.status = "idle";
    }
    const detail = await this.load(team.id);
    const minutes = this.minutes(team, detail);
    detail.minutes = minutes;
    team.minutes = minutes;
    team.status = "closed";
    team.updatedAt = Date.now();
    await this.save(team.id, detail);
    await this.runtime.commit();
    return {
      teamId: team.id,
      text: `团队已关闭。请在回复中按「已完成 / 未完成 / 关键决策 / 未决问题 / 成员贡献」写出纪要。\n\n${minutes}`,
      data: { minutes },
    };
  }

  private async status(input: TeamInput, callerSessionId?: string): Promise<TeamResult> {
    const { team } = this.context(input, callerSessionId);
    const detail = await this.load(team.id);
    return {
      teamId: team.id,
      text: `${team.name} · ${team.status} · ${team.members.length} 名成员 · ${detail.tasks.length} 个任务。`,
      data: {
        team,
        tasks: detail.tasks,
        unread: detail.messages.filter((message) => message.deliveredAt === undefined).length,
      },
    };
  }

  private async create(leadSession: StoredWorkbenchSession): Promise<Team> {
    const now = Date.now();
    const team: Team = {
      id: randomUUID(),
      projectId: leadSession.projectId,
      leadSessionId: leadSession.id,
      name: `team-${leadSession.id.slice(0, 8)}`,
      status: "active",
      createdAt: now,
      updatedAt: now,
      members: [
        {
          id: randomUUID(),
          sessionId: leadSession.id,
          name: "lead",
          role: "lead",
          backend: leadSession.backend,
          model: leadSession.model,
          status: "idle",
          joinedAt: now,
          lastActiveAt: now,
        },
      ],
    };
    this.runtime.data.teams.push(team);
    leadSession.teamId = team.id;
    leadSession.teamRole = "lead";
    this.details.set(team.id, { tasks: [], messages: [] });
    await this.save(team.id, { tasks: [], messages: [] });
    await this.runtime.commit();
    return team;
  }

  private resolveLead(input: TeamInput, callerSessionId?: string): StoredWorkbenchSession {
    if (callerSessionId) {
      const found = this.membership(callerSessionId);
      if (found && found.member.role !== "lead") throw new Error("只有 lead 可以创建团队。");
      return this.runtime.session(callerSessionId);
    }
    if (input.teamId) return this.runtime.session(this.find(input.teamId).leadSessionId);
    if (input.leadSessionId) return this.runtime.session(input.leadSessionId);
    throw new Error("需要 lead 会话。");
  }

  private context(input: TeamInput, callerSessionId?: string): { team: Team; member?: TeamMember } {
    if (callerSessionId) {
      this.runtime.session(callerSessionId);
      const found = this.membership(callerSessionId);
      if (!found) throw new Error("当前会话不在团队中。");
      this.runtime.session(found.team.leadSessionId);
      return found;
    }
    const team = input.teamId
      ? this.find(input.teamId)
      : input.leadSessionId
        ? this.runtime.data.teams.find(
            (item) => item.leadSessionId === input.leadSessionId && item.status !== "closed",
          )
        : undefined;
    if (!team) throw new Error("团队不存在。");
    this.runtime.session(team.leadSessionId);
    return { team };
  }

  private requireLead(team: Team, callerSessionId?: string): void {
    if (!callerSessionId) return; // renderer actions are the human operator
    const member = team.members.find((item) => item.sessionId === callerSessionId);
    if (member?.role !== "lead") throw new Error("只有 lead 可以执行此操作。");
  }

  /** Activating a team must clear every teammate's pause gate, not just the flag. */
  private activate(team: Team): void {
    team.status = "active";
    team.updatedAt = Date.now();
    for (const member of team.members) {
      if (member.role === "lead") continue;
      this.runtime.session(member.sessionId).orchestrationPaused = false;
    }
  }

  private membership(sessionId: string): { team: Team; member: TeamMember } | undefined {
    const session = this.runtime.data.sessions.find((item) => item.id === sessionId);
    if (session?.teamId) {
      const team = this.runtime.data.teams.find((item) => item.id === session.teamId);
      const member = team?.members.find((item) => item.sessionId === sessionId);
      if (team && member) return { team, member };
    }
    for (const team of this.runtime.data.teams) {
      const member = team.members.find((item) => item.sessionId === sessionId);
      if (member) return { team, member };
    }
  }

  private isArchived(team: Team): boolean {
    return (
      this.runtime.data.sessions.find((session) => session.id === team.leadSessionId)
        ?.archivedAt !== undefined
    );
  }

  private find(teamId: string): Team {
    const team = this.runtime.data.teams.find((item) => item.id === teamId);
    if (!team) throw new Error("团队不存在。");
    this.runtime.session(team.leadSessionId);
    return team;
  }

  private memberByName(team: Team, name: string): TeamMember {
    const value = name.trim();
    const member = team.members.find(
      (item) =>
        item.name === value ||
        (item.role === "lead" && ["lead", "team-lead", "main"].includes(value)),
    );
    if (!member) throw new Error(`团队成员 ${value} 不存在。`);
    return member;
  }

  private taskIds(tasks: TeamTask[], ids: string[] | undefined): string[] {
    if (!ids?.length) return [];
    const unique = [...new Set(ids)];
    for (const id of unique)
      if (!tasks.some((task) => task.id === id)) throw new Error(`任务 ${id} 不存在。`);
    return unique;
  }

  private assertAcyclic(tasks: TeamTask[]): void {
    const byId = new Map(tasks.map((task) => [task.id, task]));
    const visiting = new Set<string>();
    const visited = new Set<string>();
    const visit = (id: string): void => {
      if (visited.has(id)) return;
      if (visiting.has(id)) throw new Error("任务依赖不能形成环。");
      visiting.add(id);
      for (const dependency of byId.get(id)?.blockedBy ?? []) {
        if (byId.has(dependency)) visit(dependency);
      }
      visiting.delete(id);
      visited.add(id);
    };
    for (const task of tasks) visit(task.id);
  }

  private async deliver(team: Team, member: TeamMember): Promise<void> {
    if (team.status !== "active") return;
    if (["offline", "failed", "stopped"].includes(member.status)) return;
    if (this.runtime.isRunning(member.sessionId)) return;
    if (this.runtime.session(member.sessionId).orchestrationPaused) return;
    const detail = await this.load(team.id);
    const pending = detail.messages.filter(
      (message) => message.to === member.name && message.deliveredAt === undefined,
    );
    if (!pending.length) return;
    const now = Date.now();
    for (const message of pending) message.deliveredAt = now;
    const body = pending
      .map((message) => `- ${message.from} · ${time(message.createdAt)}\n${message.text.trim()}`)
      .join("\n\n");
    this.runtime.enqueue(this.runtime.session(member.sessionId), {
      id: randomUUID(),
      text: `[Oint 团队消息 / team messages]\n${body}`,
      attachments: [],
      createdAt: now,
    });
    await this.save(team.id, detail);
    this.runtime.kick(member.sessionId);
  }

  private teammatePrompt(team: Team, member: TeamMember, prompt: string): string {
    return [
      `[Oint 团队 / team "${team.name}"]`,
      `你是团队成员 ${member.name}，lead 的名称是 lead。`,
      "你是独立的 Agent 会话，可以使用 oint_delegate 派遣自己的子代理；团队成员之间通过 oint_team 协作。",
      "使用 oint_team 给成员发消息、创建/认领/更新任务；不能创建成员、不能关闭团队。",
      "任务板是共享的；先看 task_list，再认领未阻塞的任务。",
      "",
      prompt,
    ].join("\n");
  }

  private respawnPrompt(team: Team, member: TeamMember, open: TeamTask[]): string {
    const tasks = open.length
      ? open.map((task) => `- ${task.subject}: ${task.description}`).join("\n")
      : "没有未完成任务。";
    return [
      `[Oint 团队 / team "${team.name}"]`,
      `你是重建后的成员 ${member.name}，lead 的名称是 lead。`,
      "你是独立的 Agent 会话，可以使用 oint_delegate 派遣自己的子代理。",
      "前一个同名成员已离线；以下是它未完成的任务：",
      tasks,
      "使用 task_list/task_update 继续；需要上下文时向 lead 或其他成员发消息。",
    ].join("\n");
  }

  private minutes(team: Team, detail: TeamDetail): string {
    const completed = detail.tasks.filter((task) => task.status === "completed");
    const open = detail.tasks.filter((task) => task.status !== "completed");
    const list = (tasks: TeamTask[]) =>
      tasks.length
        ? tasks
            .map(
              (task) =>
                `- ${task.subject}${task.owner ? `（${this.memberName(team, task.owner)}）` : ""}`,
            )
            .join("\n")
        : "- 无";
    return [
      `# ${team.name} 纪要`,
      "",
      `关闭时间：${time(Date.now())}`,
      "",
      "## 已完成",
      list(completed),
      "",
      "## 未完成",
      list(open),
      "",
      "## 关键决策",
      "- 由 lead 补充",
      "",
      "## 未决问题",
      "- 由 lead 补充",
      "",
      "## 成员贡献",
      team.members
        .filter((member) => member.role === "teammate")
        .map((member) => `- ${member.name}（${member.backend}/${member.model}）`)
        .join("\n") || "- 无",
    ].join("\n");
  }

  private memberName(team: Team, id: string): string {
    return team.members.find((member) => member.id === id)?.name ?? id;
  }

  private async load(teamId: string): Promise<TeamDetail> {
    const cached = this.details.get(teamId);
    if (cached) return cached;
    const loading = this.detailLoads.get(teamId);
    if (loading) return loading;
    const pending = this.readDetail(teamId);
    this.detailLoads.set(teamId, pending);
    try {
      return await pending;
    } finally {
      if (this.detailLoads.get(teamId) === pending) this.detailLoads.delete(teamId);
    }
  }

  private async readDetail(teamId: string): Promise<TeamDetail> {
    const directory = path.join(this.runtime.dataDir, "teams", teamId);
    const read = async (file: string, fallback: string): Promise<string> => {
      try {
        return await readFile(path.join(directory, file), "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return fallback;
        throw error;
      }
    };
    const tasks = JSON.parse(await read("tasks.json", "[]")) as TeamTask[];
    const messages = JSON.parse(await read("messages.json", "[]")) as TeamMessage[];
    if (!Array.isArray(tasks) || !Array.isArray(messages))
      throw new Error("团队任务或消息文件损坏。");
    const minutes = await read("minutes.md", "");
    const detail: TeamDetail = { tasks, messages, ...(minutes ? { minutes } : {}) };
    this.find(teamId);
    this.details.set(teamId, detail);
    return detail;
  }

  private save(teamId: string, detail: TeamDetail): Promise<void> {
    const directory = path.join(this.runtime.dataDir, "teams", teamId);
    const payload = {
      tasks: JSON.stringify(detail.tasks),
      messages: JSON.stringify(detail.messages),
    };
    const write = this.writes.then(async () => {
      this.find(teamId);
      await mkdir(directory, { recursive: true });
      await atomic(path.join(directory, "tasks.json"), payload.tasks);
      await atomic(path.join(directory, "messages.json"), payload.messages);
      if (detail.minutes !== undefined)
        await atomic(path.join(directory, "minutes.md"), detail.minutes);
      else await rm(path.join(directory, "minutes.md"), { force: true });
    });
    this.writes = write.catch(() => undefined);
    return write;
  }

  private removeDetails(teamIds: ReadonlySet<string>): Promise<void> {
    // Serialize removal behind pending writes so an in-flight save cannot recreate a deleted team.
    const removal = this.writes.then(async () => {
      const root = path.resolve(this.runtime.dataDir, "teams");
      for (const id of teamIds) {
        const directory = path.resolve(root, id);
        if (path.dirname(directory) !== root) throw new Error("团队目录无效。");
        await rm(directory, { recursive: true, force: true });
        this.details.delete(id);
      }
    });
    this.writes = removal.catch(() => undefined);
    return removal;
  }
}

function uniqueName(team: Team, base: string): string {
  const safe = base.replace(/[^A-Za-z0-9_-]/gu, "").slice(0, 64) || "teammate";
  const used = new Set(team.members.map((member) => member.name));
  if (!used.has(safe)) return safe;
  for (let index = 1; ; index++) {
    const candidate = `${safe}${index}`;
    if (!used.has(candidate)) return candidate;
  }
}

async function atomic(file: string, content: string): Promise<void> {
  const temporary = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, content, { encoding: "utf8", mode: 0o600 });
    for (let attempt = 0; ; attempt++) {
      try {
        await rename(temporary, file);
        return;
      } catch (error) {
        if (
          process.platform !== "win32" ||
          attempt >= 5 ||
          !["EPERM", "EACCES", "EBUSY"].includes((error as NodeJS.ErrnoException).code ?? "")
        )
          throw error;
        await delay(100 * (attempt + 1));
      }
    }
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
}
