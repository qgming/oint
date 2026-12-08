import type { BackendHooks } from "../backend";
import {
  cancelled,
  deferred,
  type JsonObject,
  type JsonTransport,
  type OwnedProcess,
  timeout,
} from "./process";

/** Long-lived SDK callbacks and MCP bridges must use the current turn's approvals. */
export class SessionHooks {
  private current?: BackendHooks;
  private readonly idle = AbortSignal.abort();
  private turn?: ReturnType<typeof deferred<void>>;
  private pendingTurn = false;
  readonly hooks: BackendHooks;

  constructor() {
    const owner = this;
    this.hooks = {
      get signal() {
        return owner.current?.signal ?? owner.idle;
      },
      event: (event) => this.current?.event(event),
      approve: (request) => this.active().approve(request),
      delegate: (input) => this.active().delegate(input),
      team: (input) => {
        const team = this.active().team;
        if (!team) throw new Error("团队工具未启用。");
        return team(input);
      },
    };
  }

  get busy(): boolean {
    return this.current !== undefined;
  }

  get settled(): boolean {
    return !this.pendingTurn;
  }

  bind(hooks: BackendHooks): BackendHooks {
    if (this.current || this.pendingTurn) throw new Error("会话尚未确认本轮结束。");
    this.turn = undefined;
    this.current = hooks;
    return this.hooks;
  }

  release(): void {
    this.current = undefined;
  }

  startTurn(): void {
    this.pendingTurn = true;
    this.turn = deferred<void>();
  }

  settleTurn(): void {
    this.pendingTurn = false;
    this.turn?.resolve();
  }

  async waitForTurn(process?: OwnedProcess): Promise<void> {
    if (!this.turn) return;
    await timeout(
      Promise.race([this.turn.promise, ...(process ? [process.nativeExited.promise] : [])]),
      10_000,
      "CLI 尚未确认本轮中断；后台服务仍保留。",
    );
  }

  private active(): BackendHooks {
    if (!this.current) throw cancelled();
    this.current.signal.throwIfAborted();
    return this.current;
  }
}

/** Keep draining native output between turns, without accepting new agent requests. */
export function idleTransport(
  transport: JsonTransport,
  notification?: (message: JsonObject) => void,
): void {
  transport.onMessage = (message) => {
    if (message.id !== undefined && message.method)
      transport.reject(message.id, "此会话当前没有正在执行的轮次。");
    else if (message.type === "extension_ui_request")
      transport.send({ type: "extension_ui_response", id: message.id, cancelled: true });
    else notification?.(message);
  };
}

/** A streaming SDK input/output queue; closing wakes a pending reader. */
export class SessionQueue<T> implements AsyncIterableIterator<T> {
  private values: T[] = [];
  private ready = deferred<void>();
  private closed = false;
  private error?: unknown;

  push(value: T): void {
    if (this.closed) return;
    this.values.push(value);
    this.ready.resolve();
  }

  clear(): void {
    this.values = [];
  }

  close(error?: unknown): void {
    this.closed = true;
    this.error = error;
    this.ready.resolve();
  }

  async next(): Promise<IteratorResult<T>> {
    while (!this.values.length && !this.closed) {
      await this.ready.promise;
      this.ready = deferred<void>();
    }
    if (this.error) throw this.error;
    if (this.values.length) return { done: false, value: this.values.shift() as T };
    return { done: true, value: undefined };
  }

  [Symbol.asyncIterator](): AsyncIterableIterator<T> {
    return this;
  }
}
