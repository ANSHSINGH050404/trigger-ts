import { Hono } from "hono";
import { eq } from "drizzle-orm";
import { environments } from "@stepwise/db";
import { requireSession, type AuthedEnv } from "../middleware/auth";
import {
  createProject,
  getProjectForUser,
  listEnvironments,
  listProjects,
  rotateKeys,
} from "../services/projects";
import { ApiLimitError } from "../services/limits";
import { listRuns, getRunDetail, triggerRun } from "../services/runs";
import { db } from "../db";

export const projectRoutes = new Hono<AuthedEnv>();

projectRoutes.use("*", requireSession);

projectRoutes.get("/", async (c) => {
  const user = c.get("user");
  const rows = await listProjects(user.id);
  return c.json({ projects: rows });
});

projectRoutes.post("/", async (c) => {
  const user = c.get("user");
  const body = await c.req.json<{ name?: string }>();
  if (!body.name?.trim()) return c.json({ error: "name required" }, 400);
  try {
    const result = await createProject(user.id, body.name.trim());
    return c.json(result, 201);
  } catch (err) {
    if (err instanceof ApiLimitError) {
      return c.json({ error: err.message, limit: err.limit }, 429);
    }
    throw err;
  }
});

projectRoutes.get("/:projectId", async (c) => {
  const user = c.get("user");
  const project = await getProjectForUser(c.req.param("projectId"), user.id);
  if (!project) return c.json({ error: "Not found" }, 404);
  const envs = await listEnvironments(project.id);
  return c.json({ project, environments: envs });
});

projectRoutes.post("/:projectId/environments/:envId/rotate-keys", async (c) => {
  const user = c.get("user");
  const project = await getProjectForUser(c.req.param("projectId"), user.id);
  if (!project) return c.json({ error: "Not found" }, 404);
  const body = await c.req.json<{ kind?: "secret" | "worker" | "both" }>();
  const issued = await rotateKeys(
    c.req.param("envId"),
    project.id,
    body.kind ?? "both",
  );
  if (!issued) return c.json({ error: "Environment not found" }, 404);
  return c.json({ keys: issued, warning: "Store these now; they will not be shown again." });
});

projectRoutes.get("/:projectId/environments/:envId/runs", async (c) => {
  const user = c.get("user");
  const project = await getProjectForUser(c.req.param("projectId"), user.id);
  if (!project) return c.json({ error: "Not found" }, 404);
  const envId = c.req.param("envId");
  const [env] = await db
    .select()
    .from(environments)
    .where(eq(environments.id, envId))
    .limit(1);
  if (!env || env.projectId !== project.id) return c.json({ error: "Not found" }, 404);

  const status = c.req.query("status") ?? undefined;
  const taskId = c.req.query("taskId") ?? undefined;
  const rows = await listRuns(env.id, { status, taskId });
  return c.json({ runs: rows });
});

projectRoutes.get("/:projectId/environments/:envId/runs/:runId", async (c) => {
  const user = c.get("user");
  const project = await getProjectForUser(c.req.param("projectId"), user.id);
  if (!project) return c.json({ error: "Not found" }, 404);
  const envId = c.req.param("envId");
  const [env] = await db
    .select()
    .from(environments)
    .where(eq(environments.id, envId))
    .limit(1);
  if (!env || env.projectId !== project.id) return c.json({ error: "Not found" }, 404);

  const detail = await getRunDetail(env.id, c.req.param("runId"));
  if (!detail) return c.json({ error: "Not found" }, 404);
  return c.json(detail);
});

projectRoutes.post("/:projectId/environments/:envId/tasks/:taskId/trigger", async (c) => {
  const user = c.get("user");
  const project = await getProjectForUser(c.req.param("projectId"), user.id);
  if (!project) return c.json({ error: "Not found" }, 404);
  const [env] = await db
    .select()
    .from(environments)
    .where(eq(environments.id, c.req.param("envId")))
    .limit(1);
  if (!env || env.projectId !== project.id) return c.json({ error: "Not found" }, 404);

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
        createdAt: run.createdAt,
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
