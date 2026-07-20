import { Hono } from "hono";
import {
  requireSecretKey,
  requireWorkerToken,
  type AuthedEnv,
} from "../middleware/auth";
import { ApiLimitError } from "../services/limits";
import {
  checkpointStep,
  claimRun,
  completeRun,
  completeStep,
  completeWaitToken,
  failWaitToken,
  getRunDetail,
  heartbeatWorker,
  listRuns,
  registerWorker,
  triggerRun,
} from "../services/runs";

export const v1Routes = new Hono<AuthedEnv>();

// ——— App secret key ———

v1Routes.post("/tasks/:taskId/trigger", requireSecretKey, async (c) => {
  const env = c.get("environment")!;
  const body = await c.req.json().catch(() => ({} as { payload?: unknown; idempotencyKey?: string }));
  try {
    const { run, replayed } = await triggerRun(
      env,
      c.req.param("taskId"),
      body.payload ?? {},
      body.idempotencyKey,
    );
    return c.json(
      {
        id: run.id,
        taskId: run.taskId,
        status: run.status,
        attempt: run.attempt,
        createdAt: run.createdAt.toISOString(),
        replayed,
      },
      replayed ? 200 : 201,
    );
  } catch (err) {
    if (err instanceof ApiLimitError) {
      return c.json({ error: err.message, limit: err.limit }, 429);
    }
    throw err;
  }
});

v1Routes.get("/runs", requireSecretKey, async (c) => {
  const env = c.get("environment")!;
  const rows = await listRuns(env.id, {
    status: c.req.query("status") ?? undefined,
    taskId: c.req.query("taskId") ?? undefined,
  });
  return c.json({ runs: rows });
});

v1Routes.get("/runs/:runId", requireSecretKey, async (c) => {
  const env = c.get("environment")!;
  const detail = await getRunDetail(env.id, c.req.param("runId"));
  if (!detail) return c.json({ error: "Not found" }, 404);
  return c.json(detail);
});

v1Routes.post("/wait-tokens/:tokenId/complete", requireSecretKey, async (c) => {
  const env = c.get("environment")!;
  const body = await c.req.json().catch(() => ({} as { output?: unknown }));
  try {
    const result = await completeWaitToken(env, c.req.param("tokenId"), body.output);
    if (!result.ok) return c.json({ error: result.error }, 400);
    return c.json(result);
  } catch (err) {
    if (err instanceof ApiLimitError) {
      return c.json({ error: err.message, limit: err.limit }, 429);
    }
    throw err;
  }
});

v1Routes.post("/wait-tokens/:tokenId/fail", requireSecretKey, async (c) => {
  const env = c.get("environment")!;
  const body = await c.req.json().catch(() => ({} as { error?: string }));
  const result = await failWaitToken(env, c.req.param("tokenId"), body.error);
  if (!result.ok) return c.json({ error: result.error }, 400);
  return c.json(result);
});

// ——— Worker token ———

v1Routes.post("/worker/register", requireWorkerToken, async (c) => {
  const env = c.get("environment")!;
  const body = await c.req.json<{
    version: string;
    tasks: Array<{
      id: string;
      retry?: {
        maxAttempts?: number;
        minTimeoutMs?: number;
        maxTimeoutMs?: number;
        factor?: number;
      };
      concurrencyLimit?: number;
    }>;
  }>();
  try {
    const result = await registerWorker(env, body.version ?? "dev", body.tasks ?? []);
    return c.json(result);
  } catch (err) {
    if (err instanceof ApiLimitError) {
      return c.json({ error: err.message, limit: err.limit }, 429);
    }
    throw err;
  }
});

v1Routes.post("/worker/:workerId/heartbeat", requireWorkerToken, async (c) => {
  const env = c.get("environment")!;
  await heartbeatWorker(c.req.param("workerId"), env.id);
  return c.json({ ok: true });
});

v1Routes.post("/worker/claim", requireWorkerToken, async (c) => {
  const env = c.get("environment")!;
  const body = await c.req.json<{ workerId: string }>();
  const result = await claimRun(env, body.workerId);
  return c.json(result);
});

v1Routes.post("/worker/steps/checkpoint", requireWorkerToken, async (c) => {
  const env = c.get("environment")!;
  const workerId = c.req.header("X-Worker-Id");
  if (!workerId) return c.json({ error: "X-Worker-Id required" }, 400);
  const body = await c.req.json<{
    runId: string;
    stepId: string;
    type: "run" | "sleep" | "wait_token";
    durationMs?: number;
    timeoutMs?: number;
  }>();

  try {
    if (body.type === "run") {
      return c.json(await checkpointStep(env, workerId, { ...body, type: "run" }));
    }
    if (body.type === "sleep") {
      return c.json(
        await checkpointStep(env, workerId, {
          runId: body.runId,
          stepId: body.stepId,
          type: "sleep",
          durationMs: body.durationMs ?? 0,
        }),
      );
    }
    return c.json(
      await checkpointStep(env, workerId, {
        runId: body.runId,
        stepId: body.stepId,
        type: "wait_token",
        timeoutMs: body.timeoutMs,
      }),
    );
  } catch (err) {
    if (err instanceof ApiLimitError) {
      return c.json({ error: err.message, limit: err.limit }, 429);
    }
    throw err;
  }
});

v1Routes.post("/worker/steps/complete", requireWorkerToken, async (c) => {
  const env = c.get("environment")!;
  const workerId = c.req.header("X-Worker-Id");
  if (!workerId) return c.json({ error: "X-Worker-Id required" }, 400);
  const body = await c.req.json<{
    runId: string;
    stepId: string;
    output?: unknown;
    error?: { message: string; stack?: string };
  }>();
  try {
    await completeStep(env, workerId, body);
    return c.json({ ok: true });
  } catch (err) {
    if (err instanceof ApiLimitError) {
      return c.json({ error: err.message, limit: err.limit }, 429);
    }
    return c.json({ error: err instanceof Error ? err.message : "error" }, 400);
  }
});

v1Routes.post("/worker/runs/complete", requireWorkerToken, async (c) => {
  const env = c.get("environment")!;
  const workerId = c.req.header("X-Worker-Id");
  if (!workerId) return c.json({ error: "X-Worker-Id required" }, 400);
  const body = await c.req.json<{
    runId: string;
    output?: unknown;
    error?: { message: string; stack?: string; nonRetryable?: boolean };
  }>();
  try {
    await completeRun(env, workerId, body);
    return c.json({ ok: true });
  } catch (err) {
    return c.json({ error: err instanceof Error ? err.message : "error" }, 400);
  }
});
