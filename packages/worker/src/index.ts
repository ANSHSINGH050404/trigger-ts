import {
  NonRetryableError,
  type ClaimRunResponse,
  type StepCheckpointResponse,
  type WorkerRegisterResponse,
} from "@stepwise/protocol";
import {
  createStepTools,
  SuspendedError,
  toManifest,
  type TaskDefinition,
} from "@stepwise/sdk";

export interface WorkerOptions {
  apiUrl: string;
  workerToken: string;
  tasks: TaskDefinition[];
  /** Defaults to package version or "dev" */
  version?: string;
  /** Poll interval when queue empty (ms) */
  pollIntervalMs?: number;
  /** Max concurrent run attempts on this process */
  maxConcurrent?: number;
  onLog?: (msg: string, extra?: Record<string, unknown>) => void;
}

export class Worker {
  private workerId: string | null = null;
  private stopped = false;
  private inFlight = 0;
  private readonly version: string;
  private readonly pollIntervalMs: number;
  private readonly maxConcurrent: number;
  private readonly taskMap: Map<string, TaskDefinition>;
  private readonly log: (msg: string, extra?: Record<string, unknown>) => void;

  constructor(private readonly opts: WorkerOptions) {
    this.version = opts.version ?? process.env.STEPWISE_VERSION ?? "dev";
    this.pollIntervalMs = opts.pollIntervalMs ?? 1000;
    this.maxConcurrent = opts.maxConcurrent ?? 5;
    this.taskMap = new Map(opts.tasks.map((t) => [t.id, t]));
    this.log = opts.onLog ?? ((msg, extra) => console.log(`[worker] ${msg}`, extra ?? ""));
  }

  async start() {
    await this.register();
    this.log("registered", { workerId: this.workerId, version: this.version });
    while (!this.stopped) {
      if (this.inFlight >= this.maxConcurrent) {
        await sleep(200);
        continue;
      }
      try {
        const claimed = await this.claim();
        if (!claimed.run) {
          await this.heartbeat();
          await sleep(this.pollIntervalMs);
          continue;
        }
        this.inFlight++;
        void this.executeRun(claimed.run).finally(() => {
          this.inFlight--;
        });
      } catch (err) {
        this.log("poll error", {
          error: err instanceof Error ? err.message : String(err),
        });
        await sleep(this.pollIntervalMs);
      }
    }
  }

  stop() {
    this.stopped = true;
  }

  private async register() {
    const res = await this.fetchJson<WorkerRegisterResponse>("/v1/worker/register", {
      method: "POST",
      body: JSON.stringify({
        version: this.version,
        tasks: toManifest(this.opts.tasks),
      }),
    });
    this.workerId = res.workerId;
  }

  private async heartbeat() {
    if (!this.workerId) return;
    await this.fetchJson(`/v1/worker/${this.workerId}/heartbeat`, {
      method: "POST",
      body: JSON.stringify({}),
    });
  }

  private async claim() {
    if (!this.workerId) throw new Error("not registered");
    return this.fetchJson<ClaimRunResponse>("/v1/worker/claim", {
      method: "POST",
      body: JSON.stringify({ workerId: this.workerId }),
    });
  }

  private async executeRun(run: NonNullable<ClaimRunResponse["run"]>) {
    const def = this.taskMap.get(run.taskId);
    if (!def) {
      await this.completeRun(run.id, {
        error: { message: `Unknown task on worker: ${run.taskId}` },
      });
      return;
    }

    this.log("run start", {
      runId: run.id,
      taskId: run.taskId,
      attempt: run.attempt,
    });

    const client = {
      checkpoint: (body: {
        runId: string;
        stepId: string;
        type: "run" | "sleep" | "wait_token";
        durationMs?: number;
        timeoutMs?: number;
      }) =>
        this.fetchJson<StepCheckpointResponse>("/v1/worker/steps/checkpoint", {
          method: "POST",
          body: JSON.stringify(body),
        }),
      completeStep: async (body: {
        runId: string;
        stepId: string;
        output?: unknown;
        error?: { message: string; stack?: string };
      }) => {
        await this.fetchJson("/v1/worker/steps/complete", {
          method: "POST",
          body: JSON.stringify(body),
        });
      },
    };

    const step = createStepTools(client, run.id);
    const ctx = {
      attempt: run.attempt,
      maxAttempts: run.maxAttempts,
      runId: run.id,
      taskId: run.taskId,
    };

    try {
      const output = await def.run(run.payload, { step, ctx });
      await this.completeRun(run.id, { output });
      this.log("run completed", { runId: run.id });
    } catch (err) {
      if (err instanceof SuspendedError) {
        this.log("run suspended", { runId: run.id, reason: err.reason });
        return;
      }
      const message = err instanceof Error ? err.message : String(err);
      const stack = err instanceof Error ? err.stack : undefined;
      const nonRetryable = err instanceof NonRetryableError;
      await this.completeRun(run.id, {
        error: { message, stack, nonRetryable },
      });
      this.log("run failed", { runId: run.id, message });
    }
  }

  private async completeRun(
    runId: string,
    body: {
      output?: unknown;
      error?: { message: string; stack?: string; nonRetryable?: boolean };
    },
  ) {
    await this.fetchJson("/v1/worker/runs/complete", {
      method: "POST",
      body: JSON.stringify({ runId, ...body }),
    });
  }

  private async fetchJson<T>(path: string, init: RequestInit): Promise<T> {
    const url = `${trimSlash(this.opts.apiUrl)}${path}`;
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.opts.workerToken}`,
      "Content-Type": "application/json",
      ...(this.workerId ? { "X-Worker-Id": this.workerId } : {}),
    };
    const res = await fetch(url, { ...init, headers: { ...headers, ...init.headers } });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`${init.method ?? "GET"} ${path} → ${res.status}: ${text}`);
    }
    if (res.status === 204) return undefined as T;
    return res.json() as Promise<T>;
  }
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

function trimSlash(url: string) {
  return url.replace(/\/$/, "");
}

export async function runWorker(opts: WorkerOptions) {
  const worker = new Worker(opts);
  const shutdown = () => {
    console.log("[worker] shutting down…");
    worker.stop();
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  await worker.start();
}
