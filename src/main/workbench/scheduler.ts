import { realpath, stat } from "node:fs/promises";
import path from "node:path";

export function directoryKey(directory: string): string {
  const normalized = path.normalize(directory);
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

export async function resolveDirectory(directory: string): Promise<string> {
  if (typeof directory !== "string" || !directory.trim() || !path.isAbsolute(directory)) {
    throw new Error("请选择有效的绝对项目路径。");
  }
  const resolved = await realpath(directory);
  if (!(await stat(resolved)).isDirectory()) throw new Error("项目路径必须是文件夹。");
  return path.normalize(resolved);
}

export function cancelledError(): Error {
  return new DOMException("任务已取消。", "AbortError");
}

interface Waiter {
  signal: AbortSignal;
  grant: () => void;
  reject: (error: Error) => void;
  onAbort: () => void;
}

/** One native turn per conversation. Different conversations can share a directory. */
export class SessionScheduler {
  private readonly occupied = new Set<string>();
  private readonly waiters = new Map<string, Waiter[]>();
  async run<T>(key: string, signal: AbortSignal, operation: () => Promise<T>): Promise<T> {
    await this.acquire(key, signal);
    try {
      if (signal.aborted) throw cancelledError();
      return await operation();
    } finally {
      this.release(key);
    }
  }

  private acquire(key: string, signal: AbortSignal): Promise<void> {
    if (signal.aborted) return Promise.reject(cancelledError());
    if (!this.occupied.has(key)) {
      this.occupied.add(key);
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      const queue = this.waiters.get(key) ?? [];
      const waiter: Waiter = {
        signal,
        grant: resolve,
        reject,
        onAbort: () => {
          const index = queue.indexOf(waiter);
          if (index >= 0) queue.splice(index, 1);
          if (queue.length === 0) this.waiters.delete(key);
          reject(cancelledError());
        },
      };
      queue.push(waiter);
      this.waiters.set(key, queue);
      signal.addEventListener("abort", waiter.onAbort, { once: true });
    });
  }

  private release(key: string): void {
    const queue = this.waiters.get(key);
    while (queue?.length) {
      const next = queue.shift();
      if (!next) break;
      next.signal.removeEventListener("abort", next.onAbort);
      if (next.signal.aborted) {
        next.reject(cancelledError());
        continue;
      }
      if (queue.length === 0) this.waiters.delete(key);
      next.grant();
      return;
    }
    this.waiters.delete(key);
    this.occupied.delete(key);
  }
}
