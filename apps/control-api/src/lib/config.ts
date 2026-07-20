export const config = {
  // Default 4100 — avoid Windows Hyper-V excluded ranges (~3087–3186).
  port: Number(process.env.PORT ?? 4100),
  databaseUrl:
    process.env.DATABASE_URL ??
    "postgresql://postgres:postgres@localhost:5432/stepwise",
  appUrl: process.env.APP_URL ?? "http://localhost:4100",
  dashboardUrl: process.env.DASHBOARD_URL ?? "http://localhost:3200",
  sessionSecret: process.env.SESSION_SECRET ?? "dev-session-secret-change-me",
  github: {
    clientId: process.env.GITHUB_CLIENT_ID ?? "",
    clientSecret: process.env.GITHUB_CLIENT_SECRET ?? "",
    callbackUrl:
      process.env.GITHUB_CALLBACK_URL ??
      "http://localhost:3100/auth/github/callback",
  },
  /** Dev mode: skip GitHub OAuth and use a local user */
  devAuth: process.env.DEV_AUTH === "1" || process.env.NODE_ENV !== "production",
  leaseMs: 60_000,
  workerHeartbeatStaleMs: 90_000,
  schedulerIntervalMs: 2_000,
};
