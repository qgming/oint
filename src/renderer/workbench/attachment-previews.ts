import type { WorkbenchApi } from "@/shared/workbench";

const MAX_CONCURRENT_PREVIEWS = 2;
const MAX_CACHE_BYTES = 8 * 1024 * 1024;
const MAX_CACHE_ENTRIES = 128;

interface PreviewJob {
  path: string;
  users: number;
  started: boolean;
  promise: Promise<string | undefined>;
  resolve(source: string | undefined): void;
}

interface PreviewScheduler {
  running: number;
  queue: { job: PreviewJob; start(): void }[];
}

// Several conversations can be visible in the main pane and inspector. The
// same limit also covers requests still finishing after a session switch.
const schedulers = new WeakMap<Pick<WorkbenchApi, "attachmentPreview">, PreviewScheduler>();

/** One conversation keeps small thumbnails, and releases offscreen consumers. */
export class AttachmentPreviews {
  private readonly cache = new Map<string, string>();
  private readonly pending = new Map<string, PreviewJob>();
  private readonly scheduler: PreviewScheduler;
  private cacheBytes = 0;

  constructor(private readonly api: Pick<WorkbenchApi, "attachmentPreview">) {
    let scheduler = schedulers.get(api);
    if (!scheduler) {
      scheduler = { running: 0, queue: [] };
      schedulers.set(api, scheduler);
    }
    this.scheduler = scheduler;
  }

  request(path: string): { promise: Promise<string | undefined>; release(): void } {
    const cached = this.cache.get(path);
    if (cached !== undefined) {
      this.cache.delete(path);
      this.cache.set(path, cached);
      return { promise: Promise.resolve(cached), release() {} };
    }
    let job = this.pending.get(path);
    if (!job) {
      let resolve!: PreviewJob["resolve"];
      const promise = new Promise<string | undefined>((done) => {
        resolve = done;
      });
      job = { path, users: 0, started: false, promise, resolve };
      this.pending.set(path, job);
      const created = job;
      this.scheduler.queue.push({ job: created, start: () => this.load(created) });
    }
    const current = job;
    current.users += 1;
    this.drain();
    let released = false;
    return {
      promise: current.promise,
      release: () => {
        if (released) return;
        released = true;
        current.users -= 1;
        if (current.users || this.pending.get(path) !== current) return;
        this.pending.delete(path);
        if (!current.started) {
          const index = this.scheduler.queue.findIndex((item) => item.job === current);
          if (index >= 0) this.scheduler.queue.splice(index, 1);
          current.resolve(undefined);
        }
      },
    };
  }

  invalidate(path: string): void {
    const source = this.cache.get(path);
    if (source !== undefined) this.cacheBytes -= source.length * 2;
    this.cache.delete(path);
  }

  private remember(path: string, source: string): void {
    this.invalidate(path);
    const bytes = source.length * 2;
    if (bytes > MAX_CACHE_BYTES) return;
    this.cache.set(path, source);
    this.cacheBytes += bytes;
    while (this.cacheBytes > MAX_CACHE_BYTES || this.cache.size > MAX_CACHE_ENTRIES) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.invalidate(oldest);
    }
  }

  private drain(): void {
    while (this.scheduler.running < MAX_CONCURRENT_PREVIEWS && this.scheduler.queue.length) {
      const next = this.scheduler.queue.shift();
      if (!next?.job.users) continue;
      next.job.started = true;
      this.scheduler.running += 1;
      next.start();
    }
  }

  private load(job: PreviewJob): void {
    void this.api
      .attachmentPreview(job.path, true)
      .then(
        (source) => {
          if (job.users) this.remember(job.path, source);
          job.resolve(source);
        },
        () => job.resolve(undefined),
      )
      .finally(() => {
        if (this.pending.get(job.path) === job) this.pending.delete(job.path);
        this.scheduler.running -= 1;
        this.drain();
      });
  }
}
