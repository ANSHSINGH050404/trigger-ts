import { and, asc, desc, eq, isNull, lte, or, count } from "drizzle-orm";
import {
  runs,
  steps,
  tasks,
  waitTokens,
  workerSessions,
  type Environment,
} from "@stepwise/db";
import { BETA_LIMITS, DEFAULT_RETRY } from "@stepwise/protocol";
import { db } from "../db";
import { id } from "../lib/ids";
import { config } from "../lib/config";
import {
  assertMonthlyRuns,
  assertOpenWaitTokens,
  assertPayloadSize,
  assertStepOutputSize,
  ApiLimitError,
} from "./limits";

export async function triggerRun(
  env: Environment,
  taskId: string,
  payload: unknown,
  idempotencyKey?: string,
) {
  await assertPayloadSize(payload);
  await assertMonthlyRuns(env.id);

  if (idempotencyKey) {
    const [existing] = await db
      .select()
      .from(runs)
      .where(
        and(
          eq(runs.environmentId, env.id),
          eq(runs.idempotencyKey, idempotencyKey),
        ),
      )
      .limit(1);
    if (existing) {
      return { run: existing, replayed: true as const };
    }
  }

  const [task] = await db
    .select()
    .from(tasks)
    .where(and(eq(tasks.environmentId, env.id), eq(tasks.taskId, taskId)))
    .limit(1);

  // Allow trigger before first worker announce (queued until worker registers)
  const maxAttempts = task?.retryMaxAttempts ?? DEFAULT_RETRY.maxAttempts;

  const runId = id("run");
  try {
    const [run] = await db
      .insert(runs)
      .values({
        id: runId,
        environmentId: env.id,
        taskId,
        status: "queued",
        payload: payload ?? {},
        attempt: 0,
        maxAttempts,
        idempotencyKey: idempotencyKey ?? null,
      })
      .returning();
    return { run, replayed: false as const };
  } catch (err) {
    // unique idempotency race
    if (idempotencyKey) {
      const [existing] = await db
        .select()
        .from(runs)
        .where(
          and(
            eq(runs.environmentId, env.id),
            eq(runs.idempotencyKey, idempotencyKey),
          ),
        )
        .limit(1);
      if (existing) return { run: existing, replayed: true as const };
    }
    throw err;
  }
}

export async function registerWorker(
  env: Environment,
  version: string,
  manifest: Array<{
    id: string;
    retry?: Partial<{
      maxAttempts: number;
      minTimeoutMs: number;
      maxTimeoutMs: number;
      factor: number;
    }>;
    concurrencyLimit?: number;
  }>,
) {
  const [{ value: activeWorkers }] = await db
    .select({ value: count() })
    .from(workerSessions)
    .where(
      and(
        eq(workerSessions.environmentId, env.id),
        eq(workerSessions.active, true),
      ),
    );
  if (Number(activeWorkers) >= BETA_LIMITS.workersPerEnv) {
    throw new ApiLimitError("workersPerEnv");
  }

  if (manifest.length > BETA_LIMITS.tasksPerEnv) {
    throw new ApiLimitError("tasksPerEnv");
  }

  for (const entry of manifest) {
    const retry = { ...DEFAULT_RETRY, ...entry.retry };
    const existing = await db
      .select()
      .from(tasks)
      .where(and(eq(tasks.environmentId, env.id), eq(tasks.taskId, entry.id)))
      .limit(1);

    if (existing[0]) {
      await db
        .update(tasks)
        .set({
          retryMaxAttempts: retry.maxAttempts,
          retryMinTimeoutMs: retry.minTimeoutMs,
          retryMaxTimeoutMs: retry.maxTimeoutMs,
          retryFactor: retry.factor,
          concurrencyLimit: entry.concurrencyLimit ?? null,
          lastVersion: version,
          updatedAt: new Date(),
        })
        .where(eq(tasks.id, existing[0].id));
    } else {
      const [{ value: taskCount }] = await db
        .select({ value: count() })
        .from(tasks)
        .where(eq(tasks.environmentId, env.id));
      if (Number(taskCount) >= BETA_LIMITS.tasksPerEnv) {
        throw new ApiLimitError("tasksPerEnv");
      }
      await db.insert(tasks).values({
        id: id("task"),
        environmentId: env.id,
        taskId: entry.id,
        retryMaxAttempts: retry.maxAttempts,
        retryMinTimeoutMs: retry.minTimeoutMs,
        retryMaxTimeoutMs: retry.maxTimeoutMs,
        retryFactor: retry.factor,
        concurrencyLimit: entry.concurrencyLimit ?? null,
        lastVersion: version,
      });
    }
  }

  const workerId = id("wkr");
  await db.insert(workerSessions).values({
    id: workerId,
    environmentId: env.id,
    version,
    tasksJson: manifest,
    lastHeartbeatAt: new Date(),
    active: true,
  });

  return {
    workerId,
    environmentId: env.id,
    projectId: env.projectId,
    env: env.name as "dev" | "prod",
  };
}

export async function heartbeatWorker(workerId: string, envId: string) {
  await db
    .update(workerSessions)
    .set({ lastHeartbeatAt: new Date(), active: true })
    .where(
      and(
        eq(workerSessions.id, workerId),
        eq(workerSessions.environmentId, envId),
      ),
    );
}

async function countRunningForTask(environmentId: string, taskId: string) {
  const [{ value }] = await db
    .select({ value: count() })
    .from(runs)
    .where(
      and(
        eq(runs.environmentId, environmentId),
        eq(runs.taskId, taskId),
        eq(runs.status, "running"),
      ),
    );
  return Number(value);
}

async function countRunningForEnv(environmentId: string) {
  const [{ value }] = await db
    .select({ value: count() })
    .from(runs)
    .where(
      and(eq(runs.environmentId, environmentId), eq(runs.status, "running")),
    );
  return Number(value);
}

export async function claimRun(env: Environment, workerId: string) {
  const now = new Date();
  await db
    .update(runs)
    .set({
      status: "queued",
      lockedByWorkerId: null,
      lockedUntil: null,
      updatedAt: now,
    })
    .where(
      and(
        eq(runs.environmentId, env.id),
        eq(runs.status, "running"),
        lte(runs.lockedUntil, now),
      ),
    );

  const envRunning = await countRunningForEnv(env.id);
  const envCap = Math.min(
    env.maxConcurrent,
    BETA_LIMITS.platformMaxConcurrentPerEnv,
  );
  if (envRunning >= envCap) return { run: null };

  const candidates = await db
    .select()
    .from(runs)
    .where(
      and(
        eq(runs.environmentId, env.id),
        eq(runs.status, "queued"),
        or(isNull(runs.nextRetryAt), lte(runs.nextRetryAt, now)),
      ),
    )
    .orderBy(asc(runs.createdAt))
    .limit(30);

  for (const candidate of candidates) {
    const [task] = await db
      .select()
      .from(tasks)
      .where(
        and(
          eq(tasks.environmentId, env.id),
          eq(tasks.taskId, candidate.taskId),
        ),
      )
      .limit(1);

    if (task?.concurrencyLimit != null) {
      const running = await countRunningForTask(env.id, candidate.taskId);
      if (running >= task.concurrencyLimit) continue;
    }

    // New attempt: first claim (attempt 0) or scheduled retry (nextRetryAt set).
    // Resume after sleep/wait: keep the same attempt number.
    const isNewAttempt =
      candidate.attempt === 0 || candidate.nextRetryAt != null;
    const attempt = isNewAttempt
      ? candidate.attempt === 0
        ? 1
        : candidate.attempt + 1
      : candidate.attempt;

    const [worker] = await db
      .select()
      .from(workerSessions)
      .where(eq(workerSessions.id, workerId))
      .limit(1);

    const updated = await db
      .update(runs)
      .set({
        status: "running",
        attempt,
        lockedByWorkerId: workerId,
        lockedUntil: new Date(Date.now() + config.leaseMs),
        workerVersion: worker?.version,
        nextRetryAt: null,
        nextWakeAt: null,
        updatedAt: new Date(),
      })
      .where(and(eq(runs.id, candidate.id), eq(runs.status, "queued")))
      .returning();

    if (!updated[0]) continue;

    // Failed steps are not memoized — clear so replay re-executes them
    await db
      .delete(steps)
      .where(and(eq(steps.runId, candidate.id), eq(steps.status, "failed")));
    // Clear in-progress run steps from a crashed worker
    await db
      .delete(steps)
      .where(and(eq(steps.runId, candidate.id), eq(steps.status, "running"), eq(steps.type, "run")));

    return {
      run: {
        id: updated[0].id,
        taskId: updated[0].taskId,
        payload: updated[0].payload,
        attempt: updated[0].attempt,
        maxAttempts: updated[0].maxAttempts,
      },
    };
  }

  return { run: null };
}

export async function checkpointStep(
  env: Environment,
  workerId: string,
  body:
    | { runId: string; stepId: string; type: "run" }
    | { runId: string; stepId: string; type: "sleep"; durationMs: number }
    | {
        runId: string;
        stepId: string;
        type: "wait_token";
        timeoutMs?: number;
      },
) {
  const run = await getRunForWorker(env.id, body.runId, workerId);
  if (!run) return { status: "failed" as const, error: "Run not found or not leased" };

  const [existing] = await db
    .select()
    .from(steps)
    .where(and(eq(steps.runId, run.id), eq(steps.stepId, body.stepId)))
    .limit(1);

  if (existing?.status === "completed") {
    return { status: "completed" as const, output: existing.output };
  }
  if (existing?.status === "failed") {
    return {
      status: "failed" as const,
      error:
        (existing.error as { message?: string } | null)?.message ?? "Step failed",
    };
  }

  if (body.type === "run") {
    if (!existing) {
      await db.insert(steps).values({
        id: id("step"),
        runId: run.id,
        stepId: body.stepId,
        type: "run",
        status: "running",
        startedAt: new Date(),
      });
    } else {
      await db
        .update(steps)
        .set({ status: "running", startedAt: new Date() })
        .where(eq(steps.id, existing.id));
    }
    // extend lease
    await extendLease(run.id, workerId);
    return { status: "execute" as const };
  }

  if (body.type === "sleep") {
    if (existing?.status === "completed") {
      return { status: "completed" as const, output: null };
    }
    const wakeAt = new Date(Date.now() + body.durationMs);
    if (!existing) {
      await db.insert(steps).values({
        id: id("step"),
        runId: run.id,
        stepId: body.stepId,
        type: "sleep",
        status: "running",
        startedAt: new Date(),
      });
    }
    await db
      .update(runs)
      .set({
        status: "waiting",
        nextWakeAt: wakeAt,
        lockedByWorkerId: null,
        lockedUntil: null,
        updatedAt: new Date(),
      })
      .where(eq(runs.id, run.id));

    // store wake metadata on step output partially
    await db
      .update(steps)
      .set({
        status: "running",
        output: { wakeAt: wakeAt.toISOString(), durationMs: body.durationMs },
      })
      .where(and(eq(steps.runId, run.id), eq(steps.stepId, body.stepId)));

    return { status: "suspended" as const, reason: "sleep" as const };
  }

  // wait_token
  await assertOpenWaitTokens(env.id);
  const tokenId = id("wt");
  const timeoutAt =
    body.timeoutMs != null ? new Date(Date.now() + body.timeoutMs) : null;

  if (!existing) {
    await db.insert(steps).values({
      id: id("step"),
      runId: run.id,
      stepId: body.stepId,
      type: "wait_token",
      status: "running",
      startedAt: new Date(),
      output: { tokenId },
    });
  } else if (existing.status === "completed") {
    return { status: "completed" as const, output: existing.output };
  }

  // If token already completed (race), complete step
  const [priorToken] = await db
    .select()
    .from(waitTokens)
    .where(and(eq(waitTokens.runId, run.id), eq(waitTokens.stepId, body.stepId)))
    .limit(1);

  if (priorToken?.status === "completed") {
    await db
      .update(steps)
      .set({
        status: "completed",
        output: priorToken.result,
        completedAt: new Date(),
      })
      .where(and(eq(steps.runId, run.id), eq(steps.stepId, body.stepId)));
    return { status: "completed" as const, output: priorToken.result };
  }

  if (!priorToken) {
    await db.insert(waitTokens).values({
      id: tokenId,
      runId: run.id,
      stepId: body.stepId,
      status: "pending",
      timeoutAt,
    });
  }

  await db
    .update(runs)
    .set({
      status: "waiting",
      nextWakeAt: timeoutAt,
      lockedByWorkerId: null,
      lockedUntil: null,
      updatedAt: new Date(),
    })
    .where(eq(runs.id, run.id));

  return {
    status: "suspended" as const,
    reason: "wait_token" as const,
    tokenId: priorToken?.id ?? tokenId,
  };
}

export async function completeStep(
  env: Environment,
  workerId: string,
  body: {
    runId: string;
    stepId: string;
    output?: unknown;
    error?: { message: string; stack?: string };
  },
) {
  const run = await getRunForWorker(env.id, body.runId, workerId);
  if (!run) throw new Error("Run not found or not leased");

  if (body.error) {
    await db
      .update(steps)
      .set({
        status: "failed",
        error: body.error,
        completedAt: new Date(),
      })
      .where(and(eq(steps.runId, run.id), eq(steps.stepId, body.stepId)));
    return;
  }

  await assertStepOutputSize(body.output);
  await db
    .update(steps)
    .set({
      status: "completed",
      output: body.output ?? null,
      completedAt: new Date(),
      error: null,
    })
    .where(and(eq(steps.runId, run.id), eq(steps.stepId, body.stepId)));
  await extendLease(run.id, workerId);
}

export async function completeRun(
  env: Environment,
  workerId: string,
  body: {
    runId: string;
    output?: unknown;
    error?: { message: string; stack?: string; nonRetryable?: boolean };
  },
) {
  const run = await getRunForWorker(env.id, body.runId, workerId);
  if (!run) throw new Error("Run not found or not leased");

  if (!body.error) {
    await db
      .update(runs)
      .set({
        status: "completed",
        output: body.output ?? null,
        error: null,
        lockedByWorkerId: null,
        lockedUntil: null,
        completedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(runs.id, run.id));
    return;
  }

  const nonRetryable = body.error.nonRetryable === true;
  const canRetry = !nonRetryable && run.attempt < run.maxAttempts;

  if (canRetry) {
    const [task] = await db
      .select()
      .from(tasks)
      .where(
        and(eq(tasks.environmentId, env.id), eq(tasks.taskId, run.taskId)),
      )
      .limit(1);
    const minT = task?.retryMinTimeoutMs ?? DEFAULT_RETRY.minTimeoutMs;
    const maxT = task?.retryMaxTimeoutMs ?? DEFAULT_RETRY.maxTimeoutMs;
    const factor = task?.retryFactor ?? DEFAULT_RETRY.factor;
    const delay = Math.min(maxT, minT * Math.pow(factor, run.attempt - 1));
    const nextRetryAt = new Date(Date.now() + delay);

    await db
      .update(runs)
      .set({
        status: "queued",
        error: body.error,
        nextRetryAt,
        lockedByWorkerId: null,
        lockedUntil: null,
        updatedAt: new Date(),
      })
      .where(eq(runs.id, run.id));
    // Note: steps stay memoized — only failed incomplete steps matter on replay
    return;
  }

  await db
    .update(runs)
    .set({
      status: "failed",
      error: body.error,
      lockedByWorkerId: null,
      lockedUntil: null,
      completedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(runs.id, run.id));
}

export async function completeWaitToken(
  env: Environment,
  tokenId: string,
  output?: unknown,
) {
  const [token] = await db
    .select()
    .from(waitTokens)
    .where(eq(waitTokens.id, tokenId))
    .limit(1);
  if (!token) return { ok: false as const, error: "not_found" };
  if (token.status !== "pending") return { ok: false as const, error: "not_pending" };

  const [run] = await db
    .select()
    .from(runs)
    .where(and(eq(runs.id, token.runId), eq(runs.environmentId, env.id)))
    .limit(1);
  if (!run) return { ok: false as const, error: "not_found" };

  await assertStepOutputSize(output);

  await db
    .update(waitTokens)
    .set({
      status: "completed",
      result: output ?? null,
      completedAt: new Date(),
    })
    .where(eq(waitTokens.id, tokenId));

  await db
    .update(steps)
    .set({
      status: "completed",
      output: output ?? null,
      completedAt: new Date(),
    })
    .where(and(eq(steps.runId, run.id), eq(steps.stepId, token.stepId)));

  await db
    .update(runs)
    .set({
      status: "queued",
      nextWakeAt: null,
      updatedAt: new Date(),
    })
    .where(eq(runs.id, run.id));

  return { ok: true as const, runId: run.id };
}

export async function failWaitToken(
  env: Environment,
  tokenId: string,
  error?: string,
) {
  const [token] = await db
    .select()
    .from(waitTokens)
    .where(eq(waitTokens.id, tokenId))
    .limit(1);
  if (!token) return { ok: false as const, error: "not_found" };

  const [run] = await db
    .select()
    .from(runs)
    .where(and(eq(runs.id, token.runId), eq(runs.environmentId, env.id)))
    .limit(1);
  if (!run) return { ok: false as const, error: "not_found" };

  await db
    .update(waitTokens)
    .set({
      status: "failed",
      error: error ?? "failed",
      completedAt: new Date(),
    })
    .where(eq(waitTokens.id, tokenId));

  await db
    .update(steps)
    .set({
      status: "failed",
      error: { message: error ?? "Wait token failed" },
      completedAt: new Date(),
    })
    .where(and(eq(steps.runId, run.id), eq(steps.stepId, token.stepId)));

  await db
    .update(runs)
    .set({
      status: "failed",
      error: { message: error ?? "Wait token failed" },
      completedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(runs.id, run.id));

  return { ok: true as const, runId: run.id };
}

/** Wake sleeps and expire wait tokens; re-queue runs. */
export async function schedulerTick() {
  const now = new Date();

  // Complete sleep steps whose wake time passed
  const sleeping = await db
    .select()
    .from(runs)
    .where(
      and(
        eq(runs.status, "waiting"),
        lte(runs.nextWakeAt, now),
        // only pure sleeps: no pending wait tokens OR wait token timed out
      ),
    )
    .limit(100);

  for (const run of sleeping) {
    const [pendingToken] = await db
      .select()
      .from(waitTokens)
      .where(
        and(eq(waitTokens.runId, run.id), eq(waitTokens.status, "pending")),
      )
      .limit(1);

    if (pendingToken) {
      // timeout wait token
      if (pendingToken.timeoutAt && pendingToken.timeoutAt <= now) {
        await db
          .update(waitTokens)
          .set({ status: "expired", completedAt: now, error: "timeout" })
          .where(eq(waitTokens.id, pendingToken.id));
        await db
          .update(steps)
          .set({
            status: "failed",
            error: { message: "Wait token timed out" },
            completedAt: now,
          })
          .where(
            and(
              eq(steps.runId, run.id),
              eq(steps.stepId, pendingToken.stepId),
            ),
          );
        await db
          .update(runs)
          .set({
            status: "failed",
            error: { message: "Wait token timed out" },
            completedAt: now,
            nextWakeAt: null,
            updatedAt: now,
          })
          .where(eq(runs.id, run.id));
      }
      continue;
    }

    // sleep complete — mark sleep steps completed and re-queue
    await db
      .update(steps)
      .set({ status: "completed", completedAt: now })
      .where(
        and(
          eq(steps.runId, run.id),
          eq(steps.type, "sleep"),
          eq(steps.status, "running"),
        ),
      );

    await db
      .update(runs)
      .set({
        status: "queued",
        nextWakeAt: null,
        updatedAt: now,
      })
      .where(eq(runs.id, run.id));
  }

  // Promote delayed retries
  await db
    .update(runs)
    .set({ status: "queued", nextRetryAt: null, updatedAt: now })
    .where(
      and(
        eq(runs.status, "queued"),
        // already queued with nextRetryAt in past was set while still showing queued
        // handle runs that are waiting on retry — we set status queued with nextRetryAt
        // so claim should skip until nextRetryAt — fix claim instead
      ),
    );

  // Deactivate stale workers
  const staleBefore = new Date(Date.now() - config.workerHeartbeatStaleMs);
  await db
    .update(workerSessions)
    .set({ active: false })
    .where(
      and(
        eq(workerSessions.active, true),
        lte(workerSessions.lastHeartbeatAt, staleBefore),
      ),
    );
}

async function getRunForWorker(
  environmentId: string,
  runId: string,
  workerId: string,
) {
  const [run] = await db
    .select()
    .from(runs)
    .where(
      and(
        eq(runs.id, runId),
        eq(runs.environmentId, environmentId),
        eq(runs.lockedByWorkerId, workerId),
        eq(runs.status, "running"),
      ),
    )
    .limit(1);
  return run ?? null;
}

async function extendLease(runId: string, workerId: string) {
  await db
    .update(runs)
    .set({ lockedUntil: new Date(Date.now() + config.leaseMs) })
    .where(and(eq(runs.id, runId), eq(runs.lockedByWorkerId, workerId)));
}

export async function listRuns(
  environmentId: string,
  opts?: { status?: string; taskId?: string; limit?: number },
) {
  const limit = Math.min(opts?.limit ?? 50, 100);
  const conditions = [eq(runs.environmentId, environmentId)];
  if (opts?.status) conditions.push(eq(runs.status, opts.status));
  if (opts?.taskId) conditions.push(eq(runs.taskId, opts.taskId));

  return db
    .select()
    .from(runs)
    .where(and(...conditions))
    .orderBy(desc(runs.createdAt))
    .limit(limit);
}

export async function getRunDetail(environmentId: string, runId: string) {
  const [run] = await db
    .select()
    .from(runs)
    .where(and(eq(runs.id, runId), eq(runs.environmentId, environmentId)))
    .limit(1);
  if (!run) return null;
  const stepRows = await db
    .select()
    .from(steps)
    .where(eq(steps.runId, runId))
    .orderBy(asc(steps.createdAt));
  const tokens = await db
    .select()
    .from(waitTokens)
    .where(eq(waitTokens.runId, runId));
  return { run, steps: stepRows, waitTokens: tokens };
}


