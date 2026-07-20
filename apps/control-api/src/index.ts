import { Hono } from "hono";
import { cors } from "hono/cors";
import { logger } from "hono/logger";
import { config } from "./lib/config";
import { authRoutes } from "./routes/auth";
import { projectRoutes } from "./routes/projects";
import { v1Routes } from "./routes/v1";
import { schedulerTick } from "./services/runs";

const app = new Hono();

app.use("*", logger());
app.use(
  "*",
  cors({
    origin: [config.dashboardUrl, "http://localhost:3200", "http://127.0.0.1:3200"],
    credentials: true,
  }),
);

app.get("/health", (c) => c.json({ ok: true, service: "stepwise-control-api" }));

app.route("/auth", authRoutes);
app.route("/projects", projectRoutes);
app.route("/v1", v1Routes);

// Internal scheduler (sleep wake + stale workers)
setInterval(() => {
  schedulerTick().catch((err) => {
    console.error("[scheduler]", err);
  });
}, config.schedulerIntervalMs);

const server = Bun.serve({
  port: config.port,
  fetch: app.fetch,
});

console.log(`Stepwise control API listening on :${server.port}`);
console.log(`  dashboard: ${config.dashboardUrl}`);
console.log(`  devAuth: ${config.devAuth}`);
