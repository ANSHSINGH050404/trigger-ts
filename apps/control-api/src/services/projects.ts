import { and, eq } from "drizzle-orm";
import { environments, projects } from "@stepwise/db";
import { BETA_LIMITS } from "@stepwise/protocol";
import { db } from "../db";
import { id } from "../lib/ids";
import { issueSecretKey, issueWorkerToken } from "../lib/keys";
import { assertProjectLimit } from "./limits";

function slugify(name: string) {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 48) || "project"
  );
}

export async function createProject(userId: string, name: string) {
  await assertProjectLimit(userId);
  const base = slugify(name);
  let slug = base;
  for (let i = 0; i < 5; i++) {
    const existing = await db
      .select()
      .from(projects)
      .where(and(eq(projects.userId, userId), eq(projects.slug, slug)))
      .limit(1);
    if (existing.length === 0) break;
    slug = `${base}-${i + 2}`;
  }

  const projectId = id("proj");
  await db.insert(projects).values({
    id: projectId,
    userId,
    name,
    slug,
  });

  const secrets: Record<
    "dev" | "prod",
    { secretKey: string; workerToken: string; environmentId: string }
  > = {} as never;

  for (const envName of ["dev", "prod"] as const) {
    const sk = issueSecretKey(envName);
    const wk = issueWorkerToken(envName);
    const environmentId = id("env");
    await db.insert(environments).values({
      id: environmentId,
      projectId,
      name: envName,
      secretKeyHash: sk.hash,
      secretKeyPrefix: sk.prefix,
      workerTokenHash: wk.hash,
      workerTokenPrefix: wk.prefix,
      maxConcurrent: Math.min(
        BETA_LIMITS.defaultEnvConcurrent,
        BETA_LIMITS.platformMaxConcurrentPerEnv,
      ),
    });
    secrets[envName] = {
      secretKey: sk.token,
      workerToken: wk.token,
      environmentId,
    };
  }

  return {
    project: { id: projectId, name, slug },
    /** Shown once — store securely */
    keys: secrets,
  };
}

export async function listProjects(userId: string) {
  return db.select().from(projects).where(eq(projects.userId, userId));
}

export async function getProjectForUser(projectId: string, userId: string) {
  const [row] = await db
    .select()
    .from(projects)
    .where(and(eq(projects.id, projectId), eq(projects.userId, userId)))
    .limit(1);
  return row ?? null;
}

export async function listEnvironments(projectId: string) {
  return db
    .select({
      id: environments.id,
      name: environments.name,
      secretKeyPrefix: environments.secretKeyPrefix,
      workerTokenPrefix: environments.workerTokenPrefix,
      maxConcurrent: environments.maxConcurrent,
      createdAt: environments.createdAt,
    })
    .from(environments)
    .where(eq(environments.projectId, projectId));
}

export async function rotateKeys(
  environmentId: string,
  projectId: string,
  kind: "secret" | "worker" | "both",
) {
  const [env] = await db
    .select()
    .from(environments)
    .where(
      and(eq(environments.id, environmentId), eq(environments.projectId, projectId)),
    )
    .limit(1);
  if (!env) return null;

  const envName = env.name as "dev" | "prod";
  const patch: Partial<typeof environments.$inferInsert> = {};
  const issued: { secretKey?: string; workerToken?: string } = {};

  if (kind === "secret" || kind === "both") {
    const sk = issueSecretKey(envName);
    patch.secretKeyHash = sk.hash;
    patch.secretKeyPrefix = sk.prefix;
    issued.secretKey = sk.token;
  }
  if (kind === "worker" || kind === "both") {
    const wk = issueWorkerToken(envName);
    patch.workerTokenHash = wk.hash;
    patch.workerTokenPrefix = wk.prefix;
    issued.workerToken = wk.token;
  }

  await db.update(environments).set(patch).where(eq(environments.id, environmentId));
  return issued;
}
