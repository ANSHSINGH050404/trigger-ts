import { Hono } from "hono";
import { setCookie, deleteCookie } from "hono/cookie";
import { eq } from "drizzle-orm";
import { sessions, users } from "@stepwise/db";
import { db } from "../db";
import { config } from "../lib/config";
import { id } from "../lib/ids";
import { requireSession, type AuthedEnv } from "../middleware/auth";

export const authRoutes = new Hono<AuthedEnv>();

authRoutes.get("/me", requireSession, async (c) => {
  const user = c.get("user");
  return c.json({
    id: user.id,
    githubLogin: user.githubLogin,
    email: user.email,
    name: user.name,
    avatarUrl: user.avatarUrl,
  });
});

authRoutes.post("/logout", async (c) => {
  const sessionId = c.req.header("cookie")?.match(/stepwise_session=([^;]+)/)?.[1];
  if (sessionId) {
    await db.delete(sessions).where(eq(sessions.id, sessionId));
  }
  deleteCookie(c, "stepwise_session", { path: "/" });
  return c.json({ ok: true });
});

/** Dev-only login without GitHub */
authRoutes.post("/dev-login", async (c) => {
  if (!config.devAuth) {
    return c.json({ error: "Dev auth disabled" }, 403);
  }
  const body = await c.req.json().catch(() => ({} as { login?: string }));
  const login = body.login ?? "dev-user";

  let [user] = await db
    .select()
    .from(users)
    .where(eq(users.githubId, `dev:${login}`))
    .limit(1);

  if (!user) {
    user = (
      await db
        .insert(users)
        .values({
          id: id("usr"),
          githubId: `dev:${login}`,
          githubLogin: login,
          email: `${login}@localhost`,
          name: login,
          avatarUrl: null,
        })
        .returning()
    )[0];
  }

  const sessionId = id("ses");
  const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
  await db.insert(sessions).values({
    id: sessionId,
    userId: user.id,
    expiresAt,
  });

  setCookie(c, "stepwise_session", sessionId, {
    httpOnly: true,
    sameSite: "Lax",
    path: "/",
    expires: expiresAt,
  });

  return c.json({ user, sessionId });
});

authRoutes.get("/github", async (c) => {
  if (!config.github.clientId) {
    return c.json(
      {
        error: "GitHub OAuth not configured",
        hint: "Set GITHUB_CLIENT_ID/SECRET or use POST /auth/dev-login with DEV_AUTH=1",
      },
      400,
    );
  }
  const url = new URL("https://github.com/login/oauth/authorize");
  url.searchParams.set("client_id", config.github.clientId);
  url.searchParams.set("redirect_uri", config.github.callbackUrl);
  url.searchParams.set("scope", "read:user user:email");
  return c.redirect(url.toString());
});

authRoutes.get("/github/callback", async (c) => {
  const code = c.req.query("code");
  if (!code) return c.json({ error: "Missing code" }, 400);

  const tokenRes = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      client_id: config.github.clientId,
      client_secret: config.github.clientSecret,
      code,
      redirect_uri: config.github.callbackUrl,
    }),
  });
  const tokenJson = (await tokenRes.json()) as { access_token?: string; error?: string };
  if (!tokenJson.access_token) {
    return c.json({ error: tokenJson.error ?? "OAuth failed" }, 400);
  }

  const ghUserRes = await fetch("https://api.github.com/user", {
    headers: {
      Authorization: `Bearer ${tokenJson.access_token}`,
      Accept: "application/vnd.github+json",
      "User-Agent": "stepwise",
    },
  });
  const ghUser = (await ghUserRes.json()) as {
    id: number;
    login: string;
    email: string | null;
    name: string | null;
    avatar_url: string;
  };

  let [user] = await db
    .select()
    .from(users)
    .where(eq(users.githubId, String(ghUser.id)))
    .limit(1);

  if (!user) {
    user = (
      await db
        .insert(users)
        .values({
          id: id("usr"),
          githubId: String(ghUser.id),
          githubLogin: ghUser.login,
          email: ghUser.email,
          name: ghUser.name,
          avatarUrl: ghUser.avatar_url,
        })
        .returning()
    )[0];
  } else {
    await db
      .update(users)
      .set({
        githubLogin: ghUser.login,
        email: ghUser.email ?? user.email,
        name: ghUser.name ?? user.name,
        avatarUrl: ghUser.avatar_url,
      })
      .where(eq(users.id, user.id));
  }

  const sessionId = id("ses");
  const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
  await db.insert(sessions).values({
    id: sessionId,
    userId: user.id,
    expiresAt,
  });

  setCookie(c, "stepwise_session", sessionId, {
    httpOnly: true,
    sameSite: "Lax",
    path: "/",
    expires: expiresAt,
  });

  return c.redirect(`${config.dashboardUrl}/`);
});
