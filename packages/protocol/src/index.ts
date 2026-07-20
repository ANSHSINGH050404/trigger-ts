/** Shared wire types between control plane, SDK, and worker. */

export type EnvName = "dev" | "prod";

export type RunStatus =
  | "queued"
  | "running"
  | "waiting"
  | "completed"
  | "failed"
  | "cancelled";

export type StepType = "run" | "sleep" | "wait_token";

export type StepStatus =
  | "pending"
  | "running"
  | "completed"
  | "failed"
  | "skipped";

export type WaitTokenStatus = "pending" | "completed" | "failed" | "expired";

export interface RetryConfig {
  maxAttempts: number;
  minTimeoutMs: number;
  maxTimeoutMs: number;
  factor: number;
}

export const DEFAULT_RETRY: RetryConfig = {
  maxAttempts: 3,
  minTimeoutMs: 1_000,
  maxTimeoutMs: 30_000,
  factor: 2,
};

export interface TaskManifestEntry {
  id: string;
  retry?: Partial<RetryConfig>;
  concurrencyLimit?: number;
}

export interface WorkerRegisterRequest {
  version: string;
  tasks: TaskManifestEntry[];
}

export interface WorkerRegisterResponse {
  workerId: string;
  environmentId: string;
  projectId: string;
  env: EnvName;
}

export interface ClaimRunResponse {
  run: {
    id: string;
    taskId: string;
    payload: unknown;
    attempt: number;
    maxAttempts: number;
  } | null;
}

export type StepCheckpointRequest =
  | {
      runId: string;
      stepId: string;
      type: "run";
    }
  | {
      runId: string;
      stepId: string;
      type: "sleep";
      durationMs: number;
    }
  | {
      runId: string;
      stepId: string;
      type: "wait_token";
      timeoutMs?: number;
    };

export type StepCheckpointResponse =
  | { status: "completed"; output: unknown }
  | { status: "execute" }
  | { status: "suspended"; reason: "sleep" | "wait_token"; tokenId?: string }
  | { status: "failed"; error: string };

export interface StepCompleteRequest {
  runId: string;
  stepId: string;
  output?: unknown;
  error?: { message: string; stack?: string };
}

export interface RunCompleteRequest {
  runId: string;
  output?: unknown;
  error?: { message: string; stack?: string };
}

export interface TriggerRequest {
  payload?: unknown;
  idempotencyKey?: string;
}

export interface TriggerResponse {
  id: string;
  taskId: string;
  status: RunStatus;
  attempt: number;
  createdAt: string;
  /** True when an existing run was returned for the same idempotency key */
  replayed?: boolean;
}

export interface CompleteWaitTokenRequest {
  output?: unknown;
}

export interface FailWaitTokenRequest {
  error?: string;
}

/** Beta platform caps (Q17) */
export const BETA_LIMITS = {
  projectsPerUser: 3,
  runsPerMonth: 100_000,
  payloadMaxBytes: 256 * 1024,
  stepOutputMaxBytes: 256 * 1024,
  runRetentionDays: 14,
  openWaitTokensPerEnv: 5_000,
  workersPerEnv: 20,
  tasksPerEnv: 200,
  platformMaxConcurrentPerEnv: 50,
  defaultEnvConcurrent: 10,
  idempotencyTtlHours: 48,
} as const;

export class LimitError extends Error {
  constructor(
    public readonly limit: string,
    message?: string,
  ) {
    super(message ?? `Limit exceeded: ${limit}`);
    this.name = "LimitError";
  }
}

export class NonRetryableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NonRetryableError";
  }
}
