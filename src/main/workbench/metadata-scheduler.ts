interface MetadataJob {
  key: string;
  task: () => Promise<unknown>;
  force: boolean;
  priority: number;
  sequence: number;
  promise: Promise<unknown>;
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
}

interface MetadataSlot {
  current: MetadataJob;
  following?: MetadataJob;
}

export interface MetadataTaskOptions {
  force?: boolean;
  /** Smaller numbers are scheduled first. An existing active job is never interrupted. */
  priority?: number;
}

/** Options and command catalogs share a bounded queue and one native read per context. */
export class MetadataScheduler {
  private readonly slots = new Map<string, MetadataSlot>();
  private readonly active = new Set<MetadataJob>();
  private queue: MetadataJob[] = [];
  private sequence = 0;
  private closed = false;
  private closing?: Promise<void>;

  constructor(private readonly concurrency = 2) {
    if (!Number.isInteger(concurrency) || concurrency < 1)
      throw new Error("CLI metadata concurrency must be a positive integer.");
  }

  run<T>(key: string, task: () => Promise<T>, options: MetadataTaskOptions = {}): Promise<T> {
    if (this.closed) return Promise.reject(new Error("CLI metadata scheduler is closed."));
    const existing = this.slots.get(key);
    if (existing) {
      existing.current.priority = Math.min(
        existing.current.priority,
        options.priority ?? existing.current.priority,
      );
      if (existing.following)
        existing.following.priority = Math.min(
          existing.following.priority,
          options.priority ?? existing.following.priority,
        );
      if (options.force && !existing.current.force) {
        if (!this.active.has(existing.current)) {
          existing.current.force = true;
          existing.current.task = task;
        } else if (existing.following) existing.following.task = task;
        else existing.following = this.job(key, task, options);
      }
      this.pump();
      return (existing.following?.promise ?? existing.current.promise) as Promise<T>;
    }
    const job = this.job(key, task, options);
    this.slots.set(key, { current: job });
    this.queue.push(job);
    this.pump();
    return job.promise as Promise<T>;
  }

  close(): Promise<void> {
    if (this.closing) return this.closing;
    this.closed = true;
    const error = new Error("CLI metadata scheduler is closed.");
    for (const job of this.queue) {
      job.reject(error);
      const slot = this.slots.get(job.key);
      slot?.following?.reject(error);
      this.slots.delete(job.key);
    }
    this.queue = [];
    for (const job of this.active) {
      this.slots.get(job.key)?.following?.reject(error);
      const slot = this.slots.get(job.key);
      if (slot) slot.following = undefined;
    }
    this.closing = Promise.allSettled([...this.active].map((job) => job.promise)).then(
      () => undefined,
    );
    return this.closing;
  }

  private job(
    key: string,
    task: () => Promise<unknown>,
    options: MetadataTaskOptions,
  ): MetadataJob {
    let resolve!: MetadataJob["resolve"];
    let reject!: MetadataJob["reject"];
    const promise = new Promise<unknown>((yes, no) => {
      resolve = yes;
      reject = no;
    });
    // A caller may attach a handler after a shutdown rejects a queued request.
    void promise.catch(() => undefined);
    return {
      key,
      task,
      force: options.force === true,
      priority: options.priority ?? 1,
      sequence: this.sequence++,
      promise,
      resolve,
      reject,
    };
  }

  private pump(): void {
    if (this.closed) return;
    this.queue.sort((a, b) => a.priority - b.priority || a.sequence - b.sequence);
    while (this.active.size < this.concurrency) {
      const job = this.queue.shift();
      if (!job) return;
      this.active.add(job);
      void this.execute(job);
    }
  }

  private async execute(job: MetadataJob): Promise<void> {
    try {
      job.resolve(await job.task());
    } catch (error) {
      job.reject(error);
    } finally {
      this.active.delete(job);
      const slot = this.slots.get(job.key);
      if (slot?.current === job) {
        if (slot.following && !this.closed) {
          slot.current = slot.following;
          slot.following = undefined;
          this.queue.push(slot.current);
        } else this.slots.delete(job.key);
      }
      this.pump();
    }
  }
}

let configuredScheduler = new MetadataScheduler();

export function sharedMetadataScheduler(): MetadataScheduler {
  return configuredScheduler;
}

/** Lifecycle owners may replace a drained scheduler after a cancelled update. */
export function configureMetadataScheduler(scheduler = new MetadataScheduler()): MetadataScheduler {
  configuredScheduler = scheduler;
  return scheduler;
}
