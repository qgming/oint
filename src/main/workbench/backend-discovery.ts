import {
  BACKEND_IDS,
  type BackendId,
  type BackendInfo,
  type WorkbenchSettings,
} from "@/shared/workbench";
import type { BackendMetadataCache } from "./backend-metadata-cache";
import { backendDetectionKey, backendInfo, detectBackend, validateCliVersion } from "./discovery";
import type { BackendDiscoveryState, WorkbenchHost } from "./host";
import {
  confirmedInstallation,
  inspectInstallation,
  installationCacheKey,
  sameInstallation,
} from "./installation-metadata";
import { sharedMetadataScheduler } from "./metadata-scheduler";
import { workbenchPerformance } from "./performance";

export type BackendProbe = (
  id: BackendId,
  settings: WorkbenchSettings,
  signal: AbortSignal,
) => Promise<BackendInfo>;

interface DetectionJob {
  id: BackendId;
  key: string;
  settings: WorkbenchSettings;
  controller: AbortController;
  promise: Promise<BackendInfo>;
  resolve: (result: BackendInfo | PromiseLike<BackendInfo>) => void;
  force: boolean;
  priority: number;
  cacheGeneration?: number;
  queuedProbe?: () => Promise<BackendInfo>;
}

export interface BackendDiscoveryOptions {
  cache?: BackendMetadataCache;
  inspect?: typeof inspectInstallation;
  now?: () => number;
}

function priority(state: BackendDiscoveryState): BackendId[] {
  const recent = state.sessions
    .filter((session) => session.archivedAt === undefined)
    .sort((a, b) => b.updatedAt - a.updatedAt || b.createdAt - a.createdAt)
    .map((session) => session.pendingBackend ?? session.backend);
  return [...new Set([state.settings.defaultBackend, ...recent, ...BACKEND_IDS])].filter(
    (id): id is BackendId => id !== undefined,
  );
}

/** Startup, settings saves and manual checks share a bounded queue of installation probes. */
export class BackendDiscovery {
  private readonly jobs = new Map<BackendId, DetectionJob>();
  private readonly configurations = new Map<BackendId, string>();
  private readonly active = new Set<DetectionJob>();
  private queue: DetectionJob[] = [];
  private disposed = false;
  private suspended = false;
  private readonly failures = new Map<
    BackendId,
    { key: string; retryAt: number; count: number; info: BackendInfo }
  >();

  constructor(
    private readonly host: Pick<WorkbenchHost, "discoveryState" | "setBackends">,
    private readonly probe: BackendProbe = detectBackend,
    private readonly options: BackendDiscoveryOptions = {},
  ) {
    const { settings } = host.discoveryState();
    for (const id of BACKEND_IDS) this.configurations.set(id, backendDetectionKey(settings, id));
  }

  detect(
    ids: readonly BackendId[] = BACKEND_IDS,
    options: { force?: boolean; priority?: number; ignoreBackoff?: boolean } = {},
  ): Promise<BackendInfo[]> {
    if (this.disposed) return Promise.reject(new Error("CLI discovery is closed."));
    if (this.suspended)
      return Promise.reject(new Error("CLI discovery is paused for installation."));
    if (ids.some((id) => !BACKEND_IDS.includes(id)))
      return Promise.reject(new Error("不支持的 Agent 后端。"));

    const state = this.host.discoveryState();
    const requested = [...new Set(ids)];
    const wanted = new Set(requested);
    // A settings save may affect a probe outside this particular manual request.
    for (const [id, job] of this.jobs)
      if (job.key !== backendDetectionKey(state.settings, id)) wanted.add(id);

    const waiting = new Map<BackendId, Promise<BackendInfo>>();
    const updates: BackendInfo[] = [];
    for (const id of priority(state).filter((id) => wanted.has(id))) {
      const key = backendDetectionKey(state.settings, id);
      const previousJob = this.jobs.get(id);
      if (state.settings.backends[id].enabled === false) {
        const disabled = { ...backendInfo(id), detecting: false };
        this.configurations.set(id, key);
        this.jobs.delete(id);
        previousJob?.resolve(disabled);
        previousJob?.controller.abort();
        waiting.set(id, Promise.resolve(disabled));
        updates.push(disabled);
        continue;
      }
      if (previousJob?.key === key) {
        previousJob.force ||= options.force === true;
        previousJob.priority = Math.max(previousJob.priority, options.priority ?? 0);
        if (previousJob.queuedProbe)
          void sharedMetadataScheduler()
            .run(`installation:${id}`, previousJob.queuedProbe, {
              priority: 10 - previousJob.priority,
            })
            .catch(() => undefined);
        waiting.set(id, previousJob.promise);
        continue;
      }
      const failure = this.failures.get(id);
      if (
        !options.force &&
        !options.ignoreBackoff &&
        failure?.key === key &&
        failure.retryAt > this.now()
      ) {
        this.jobs.delete(id);
        previousJob?.resolve(failure.info);
        previousJob?.controller.abort();
        this.configurations.set(id, key);
        waiting.set(id, Promise.resolve(failure.info));
        updates.push(failure.info);
        continue;
      }

      const previous = state.backends.find((info) => info.id === id);
      const pending = {
        ...(this.configurations.get(id) === key && previous ? previous : backendInfo(id)),
        detecting: true,
        error: undefined,
      };
      let resolve!: DetectionJob["resolve"];
      const promise = new Promise<BackendInfo>((yes) => {
        resolve = yes;
      });
      const job: DetectionJob = {
        id,
        key,
        settings: structuredClone(state.settings),
        controller: new AbortController(),
        promise,
        resolve,
        force: options.force === true,
        priority: options.priority ?? 0,
        cacheGeneration: this.options.cache?.begin(
          "installation",
          installationCacheKey(id, state.settings),
        ),
      };
      this.configurations.set(id, key);
      this.jobs.set(id, job);
      this.queue.push(job);
      // Existing callers follow the replacement; a cancelled version can never escape as current.
      previousJob?.resolve(promise);
      previousJob?.controller.abort();
      waiting.set(id, promise);
      updates.push(pending);
    }
    this.publish(updates);
    this.pump();
    return Promise.all(
      requested.map((id) => {
        const result = waiting.get(id);
        if (!result) throw new Error(`Missing CLI discovery request: ${id}`);
        return result;
      }),
    );
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const state = this.host.discoveryState();
    for (const job of new Set([...this.jobs.values(), ...this.active])) {
      const current = state.backends.find((info) => info.id === job.id) ?? backendInfo(job.id);
      job.resolve({ ...current, detecting: false });
      job.controller.abort();
    }
    this.jobs.clear();
    this.queue = [];
  }

  /** Updates may fail; cancel current probes while retaining a reusable discovery service. */
  suspend(): () => void {
    if (this.disposed) return () => {};
    this.suspended = true;
    const state = this.host.discoveryState();
    for (const job of new Set([...this.jobs.values(), ...this.active])) {
      const current = state.backends.find((info) => info.id === job.id) ?? backendInfo(job.id);
      job.resolve({ ...current, detecting: false });
      job.controller.abort();
    }
    this.jobs.clear();
    this.queue = [];
    return () => {
      if (!this.disposed) this.suspended = false;
    };
  }

  async verify(id: BackendId, signal?: AbortSignal): Promise<BackendInfo> {
    signal?.throwIfAborted();
    const [info] = await this.detect([id], { priority: 100, ignoreBackoff: true });
    signal?.throwIfAborted();
    if (!info?.available || !info.path) throw new Error(info?.error || "CLI 不可用，请检查路径。");
    return info;
  }

  private pump(): void {
    if (this.disposed || this.suspended) return;
    this.queue = this.queue.filter((job) => this.jobs.get(job.id) === job);
    const order = priority(this.host.discoveryState());
    this.queue.sort((a, b) => b.priority - a.priority || order.indexOf(a.id) - order.indexOf(b.id));
    while (this.active.size < 2) {
      // Even an obsolete process occupies its slot until cancellation has finished.
      const index = this.queue.findIndex(
        (job) => ![...this.active].some((running) => running.id === job.id),
      );
      if (index === -1) return;
      const job = this.queue.splice(index, 1)[0];
      if (!job) return;
      this.active.add(job);
      void this.run(job);
    }
  }

  private async run(job: DetectionJob): Promise<void> {
    let result: BackendInfo;
    try {
      job.controller.signal.throwIfAborted();
      if (backendDetectionKey(this.host.discoveryState().settings, job.id) !== job.key) {
        this.finish(job);
        return;
      }
      result = await this.readInstallation(job);
    } catch (error) {
      result = {
        ...backendInfo(job.id),
        error: error instanceof Error ? error.message : String(error),
      };
    }
    this.finish(job, result);
  }

  private finish(job: DetectionJob, result?: BackendInfo): void {
    this.active.delete(job);
    if (this.disposed || this.suspended) return;
    if (this.jobs.get(job.id) === job) {
      if (backendDetectionKey(this.host.discoveryState().settings, job.id) !== job.key) {
        // Also cover settings changed directly while a version check was running.
        void this.detect([job.id]).catch(() => undefined);
      } else {
        const previous = this.host.discoveryState().backends.find((info) => info.id === job.id);
        const current = {
          ...(result ?? backendInfo(job.id)),
          ...(!result?.available && this.options.cache && previous?.path
            ? {
                path: previous.path,
                version: previous.version,
                catalogIdentity: previous.catalogIdentity,
              }
            : {}),
          id: job.id,
          detecting: false,
        };
        if (this.options.cache) {
          if (current.available) this.failures.delete(job.id);
          else {
            const last = this.failures.get(job.id);
            const count = last?.key === job.key ? last.count + 1 : 1;
            this.failures.set(job.id, {
              key: job.key,
              count,
              retryAt: this.now() + Math.min(300_000, 15_000 * 2 ** Math.min(count - 1, 5)),
              info: current,
            });
          }
        }
        this.jobs.delete(job.id);
        this.publish([current]);
        job.resolve(current);
      }
    }
    this.pump();
  }

  private publish(updates: BackendInfo[]): void {
    if (this.disposed || updates.length === 0) return;
    const { backends } = this.host.discoveryState();
    const changed = new Map(updates.map((info) => [info.id, info]));
    this.host.setBackends(
      BACKEND_IDS.map(
        (id) => changed.get(id) ?? backends.find((info) => info.id === id) ?? backendInfo(id),
      ),
    );
  }

  private now(): number {
    return this.options.now?.() ?? Date.now();
  }

  private async readInstallation(job: DetectionJob): Promise<BackendInfo> {
    const cache = this.options.cache;
    if (!cache) return this.probe(job.id, job.settings, job.controller.signal);
    const inspect = this.options.inspect ?? inspectInstallation;
    const before = await inspect(job.id, job.settings, job.controller.signal);
    const key = installationCacheKey(job.id, job.settings);
    const previous = cache.peek("installation", key);
    if (
      !job.force &&
      previous?.value.available &&
      previous.value.version &&
      previous.identity === before.fingerprint &&
      sameInstallation(previous.value, before.info)
    ) {
      // Check minimum-version requirements as part of normal detection, including app upgrades.
      try {
        validateCliVersion(job.id, previous.value.version);
        return confirmedInstallation(
          {
            ...previous.value,
            ...before.info,
            available: true,
            version: previous.value.version,
            error: undefined,
          },
          before.fingerprint,
        );
      } catch {
        /* An outdated confirmed version requires a fresh native probe. */
      }
    }
    const probe = () => {
      job.controller.signal.throwIfAborted();
      workbenchPerformance.count("metadata.installation.native_reads");
      return workbenchPerformance.measure("metadata.installation.probe", () =>
        this.probe(job.id, job.settings, job.controller.signal),
      );
    };
    job.queuedProbe = probe;
    let result: BackendInfo;
    try {
      result = await sharedMetadataScheduler().run(`installation:${job.id}`, probe, {
        priority: 10 - job.priority,
      });
    } finally {
      job.queuedProbe = undefined;
    }
    job.controller.signal.throwIfAborted();
    if (!result.available || !result.path || !result.version) return result;
    const after = await inspect(job.id, job.settings, job.controller.signal);
    if (before.fingerprint !== after.fingerprint || !sameInstallation(result, after.info))
      throw new Error(
        "CLI 安装在检测期间发生变化，请重新检测。 / CLI installation changed during verification. Retry detection.",
      );
    const confirmed = confirmedInstallation(result, after.fingerprint);
    // A concurrently upgraded executable cannot cache a version read from its old file.
    if (
      !this.disposed &&
      !this.suspended &&
      this.jobs.get(job.id) === job &&
      backendDetectionKey(this.host.discoveryState().settings, job.id) === job.key
    )
      await cache
        .put("installation", key, after.fingerprint, confirmed, job.cacheGeneration)
        .catch((error: unknown) => console.warn("CLI 安装缓存保存失败：", error));
    return confirmed;
  }
}
