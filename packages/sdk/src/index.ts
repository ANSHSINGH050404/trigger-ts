import {
  DEFAULT_RETRY,
  NonRetryableError,
  type RetryConfig,
  type TaskManifestEntry,
  type StepCheckpointResponse,
} from "@stepwise/protocol";

export { NonRetryableError, DEFAULT_RETRY };
export type { RetryConfig };

export type Json =
  | null
  | boolean
  | number
  | string
  | Json[]
  | { [key: string]: Json };

export interface StepTools {
  run<T>(stepId: string, fn: () => Promise<T> | T): Promise<T>;
  sleep(stepId: string, duration: Duration): Promise<void>;
  waitForToken<T = unknown>(
    stepId: string,
    opts?: { timeoutMs?: number },
  ): Promise<T>;
}

export type Duration =
  | number
  | `${number}ms`
  | `${number}s`
  | `${number}m`
  | `${number}h`
  | `${number}d`;

export function parseDuration(duration: Duration): number {
  if (typeof duration === "number") return duration;
  const m = /^(\d+)(ms|s|m|h|d)$/.exec(duration);
  if (!m) throw new Error(`Invalid duration: ${duration}`);
  const n = Number(m[1]);
  const unit = m[2];
  switch (unit) {
    case "ms":
      return n;
    case "s":
      return n * 1000;
    case "m":
      return n * 60_000;
    case "h":
      return n * 3_600_000;
    case "d":
      return n * 86_400_000;
    default:
      throw new Error(`Invalid duration unit: ${unit}`);
  }
}

export interface TaskContext {
  attempt: number;
  maxAttempts: number;
  runId: string;
  taskId: string;
}

export interface TaskDefinition<TPayload = unknown, TOutput = unknown> {
  id: string;
  retry?: Partial<RetryConfig>;
  concurrencyLimit?: number;
  run: (payload: TPayload, tools: { step: StepTools; ctx: TaskContext }) => Promise<TOutput>;
}

export function task<TPayload = unknown, TOutput = unknown>(
  def: TaskDefinition<TPayload, TOutput>,
): TaskDefinition<TPayload, TOutput> {
  if (!def.id || typeof def.id !== "string") {
    throw new Error("task id is required");
  }
  return def;
}

export function toManifest(tasks: TaskDefinition[]): TaskManifestEntry[] {
  return tasks.map((t) => ({
    id: t.id,
    retry: t.retry,
    concurrencyLimit: t.concurrencyLimit,
  }));
}

export interface StepClient {
  checkpoint(body: {
    runId: string;
    stepId: string;
    type: "run" | "sleep" | "wait_token";
    durationMs?: number;
    timeoutMs?: number;
  }): Promise<StepCheckpointResponse>;
  completeStep(body: {
    runId: string;
    stepId: string;
    output?: unknown;
    error?: { message: string; stack?: string };
  }): Promise<void>;
}

export function createStepTools(
  client: StepClient,
  runId: string,
): StepTools {
  return {
    async run(stepId, fn) {
      const cp = await client.checkpoint({ runId, stepId, type: "run" });
      if (cp.status === "completed") {
        return cp.output as Awaited<ReturnType<typeof fn>>;
      }
      if (cp.status === "failed") {
        throw new Error(cp.error);
      }
      if (cp.status === "suspended") {
        throw new SuspendedError(cp.reason);
      }
      try {
        const output = await fn();
        assertJsonSerializable(output, stepId);
        await client.completeStep({ runId, stepId, output });
        return output;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const stack = err instanceof Error ? err.stack : undefined;
        await client.completeStep({
          runId,
          stepId,
          error: { message, stack },
        });
        throw err;
      }
    },

    async sleep(stepId, duration) {
      const durationMs = parseDuration(duration);
      const cp = await client.checkpoint({
        runId,
        stepId,
        type: "sleep",
        durationMs,
      });
      if (cp.status === "completed") return;
      if (cp.status === "suspended") {
        throw new SuspendedError("sleep");
      }
      if (cp.status === "failed") {
        throw new Error(cp.error);
      }
      throw new SuspendedError("sleep");
    },

    async waitForToken(stepId, opts) {
      const cp = await client.checkpoint({
        runId,
        stepId,
        type: "wait_token",
        timeoutMs: opts?.timeoutMs,
      });
      if (cp.status === "completed") {
        return cp.output as never;
      }
      if (cp.status === "suspended") {
        throw new SuspendedError("wait_token");
      }
      if (cp.status === "failed") {
        throw new Error(cp.error);
      }
      throw new SuspendedError("wait_token");
    },
  };
}

export class SuspendedError extends Error {
  constructor(public readonly reason: "sleep" | "wait_token") {
    super(`Run suspended: ${reason}`);
    this.name = "SuspendedError";
  }
}

function assertJsonSerializable(value: unknown, stepId: string) {
  try {
    JSON.stringify(value);
  } catch {
    throw new Error(
      `Step "${stepId}" output is not JSON-serializable. Only JSON values may be returned from step.run.`,
    );
  }
}

/** Client for triggering runs from your application (uses secret key). */
export class StepwiseClient {
  constructor(
    private readonly opts: {
      apiUrl: string;
      secretKey: string;
    },
  ) {}

  async trigger(
    taskId: string,
    options?: { payload?: unknown; idempotencyKey?: string },
  ) {
    const res = await fetch(
      `${trimSlash(this.opts.apiUrl)}/v1/tasks/${encodeURIComponent(taskId)}/trigger`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.opts.secretKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          payload: options?.payload ?? {},
          idempotencyKey: options?.idempotencyKey,
        }),
      },
    );
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Trigger failed (${res.status}): ${text}`);
    }
    return res.json() as Promise<{
      id: string;
      taskId: string;
      status: string;
      attempt: number;
      createdAt: string;
      replayed?: boolean;
    }>;
  }

  async completeWaitToken(tokenId: string, output?: unknown) {
    const res = await fetch(
      `${trimSlash(this.opts.apiUrl)}/v1/wait-tokens/${encodeURIComponent(tokenId)}/complete`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.opts.secretKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ output }),
      },
    );
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`completeWaitToken failed (${res.status}): ${text}`);
    }
    return res.json();
  }

  async failWaitToken(tokenId: string, error?: string) {
    const res = await fetch(
      `${trimSlash(this.opts.apiUrl)}/v1/wait-tokens/${encodeURIComponent(tokenId)}/fail`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.opts.secretKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ error }),
      },
    );
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`failWaitToken failed (${res.status}): ${text}`);
    }
    return res.json();
  }
}

function trimSlash(url: string) {
  return url.replace(/\/$/, "");
}
