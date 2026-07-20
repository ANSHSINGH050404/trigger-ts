import { createMiddleware } from "hono/factory";
import { eq, and } from "drizzle-orm";
import { environments, sessions, users, type Environment, type User } from "@stepwise/db";
import { db } from "../db";
import { hashToken, safeEqual } from "../lib/crypto";
import { getCookie } from "hono/cookie";

export type AuthedEnv = {
  Variables: {
    user: User;
    environment?: Environment;
    authKind: "session" | "secret" | "worker";
  };
};

export const requireSession = createMiddleware<AuthedEnv>(async (c, next) => {
  const sessionId = getCookie(c, "stepwise_session");
  if (!sessionId) {
    return c.json({ error: "Unauthorized" }, 401);
  }
  const row = await db
    .select({ session: sessions, user: users })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(eq(sessions.id, sessionId))
    .limit(1)
    .then((r) => r[0]);

  if (!row || row.session.expiresAt < new Date()) {
    return c.json({ error: "Unauthorized" }, 401);
  }
  c.set("user", row.user);
  c.set("authKind", "session");
  await next();
});

export const requireSecretKey = createMiddleware<AuthedEnv>(async (c, next) => {
  const env = await resolveBearerEnv(c.req.header("Authorization"), "secret");
  if (!env) return c.json({ error: "Invalid secret key" }, 401);
  c.set("environment", env);
  c.set("authKind", "secret");
  await next();
});

export const requireWorkerToken = createMiddleware<AuthedEnv>(async (c, next) => {
  const env = await resolveBearerEnv(c.req.header("Authorization"), "worker");
  if (!env) return c.json({ error: "Invalid worker token" }, 401);
  c.set("environment", env);
  c.set("authKind", "worker");
  await next();
});

async function resolveBearerEnv(
  header: string | undefined,
  kind: "secret" | "worker",
): Promise<Environment | null> {
  if (!header?.startsWith("Bearer ")) return null;
  const token = header.slice("Bearer ".length).trim();
  if (!token) return null;

  if (kind === "secret" && !token.startsWith("sk_")) return null;
  if (kind === "worker" && !token.startsWith("wk_")) return null;

  const hash = hashToken(token);
  const prefix = token.slice(0, 12);

  const rows = await db
    .select()
    .from(environments)
    .where(
      kind === "secret"
        ? eq(environments.secretKeyPrefix, prefix)
        : eq(environments.workerTokenPrefix, prefix),
    )
    .limit(5);

  for (const row of rows) {
    const stored = kind === "secret" ? row.secretKeyHash : row.workerTokenHash;
    if (safeEqual(stored, hash)) return row;
  }
  return null;
}

/** Secret key OR session (session needs project access checks in handlers). */
export const requireSecretOrSession = createMiddleware<AuthedEnv>(async (c, next) => {
  const auth = c.req.header("Authorization");
  if (auth?.startsWith("Bearer sk_")) {
    return requireSecretKey(c, next);
  }
  return requireSession(c, next);
});
