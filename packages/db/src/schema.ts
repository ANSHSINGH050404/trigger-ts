import {
  pgTable,
  text,
  timestamp,
  integer,
  jsonb,
  uniqueIndex,
  index,
  boolean,
} from "drizzle-orm/pg-core";

export const users = pgTable(
  "users",
  {
    id: text("id").primaryKey(),
    githubId: text("github_id").notNull(),
    githubLogin: text("github_login").notNull(),
    email: text("email"),
    name: text("name"),
    avatarUrl: text("avatar_url"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("users_github_id_idx").on(t.githubId)],
);

export const projects = pgTable(
  "projects",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    slug: text("slug").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("projects_user_slug_idx").on(t.userId, t.slug),
    index("projects_user_id_idx").on(t.userId),
  ],
);

export const environments = pgTable(
  "environments",
  {
    id: text("id").primaryKey(),
    projectId: text("project_id")
      .notNull()
      .references(() => projects.id, { onDelete: "cascade" }),
    name: text("name").notNull(), // dev | prod
    secretKeyHash: text("secret_key_hash").notNull(),
    secretKeyPrefix: text("secret_key_prefix").notNull(),
    workerTokenHash: text("worker_token_hash").notNull(),
    workerTokenPrefix: text("worker_token_prefix").notNull(),
    maxConcurrent: integer("max_concurrent").notNull().default(10),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("environments_project_name_idx").on(t.projectId, t.name),
    index("environments_secret_prefix_idx").on(t.secretKeyPrefix),
    index("environments_worker_prefix_idx").on(t.workerTokenPrefix),
  ],
);

export const tasks = pgTable(
  "tasks",
  {
    id: text("id").primaryKey(),
    environmentId: text("environment_id")
      .notNull()
      .references(() => environments.id, { onDelete: "cascade" }),
    taskId: text("task_id").notNull(),
    retryMaxAttempts: integer("retry_max_attempts").notNull().default(3),
    retryMinTimeoutMs: integer("retry_min_timeout_ms").notNull().default(1000),
    retryMaxTimeoutMs: integer("retry_max_timeout_ms").notNull().default(30000),
    retryFactor: integer("retry_factor").notNull().default(2),
    concurrencyLimit: integer("concurrency_limit"),
    lastVersion: text("last_version"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("tasks_env_task_id_idx").on(t.environmentId, t.taskId),
    index("tasks_environment_id_idx").on(t.environmentId),
  ],
);

export const runs = pgTable(
  "runs",
  {
    id: text("id").primaryKey(),
    environmentId: text("environment_id")
      .notNull()
      .references(() => environments.id, { onDelete: "cascade" }),
    taskId: text("task_id").notNull(),
    status: text("status").notNull().default("queued"),
    payload: jsonb("payload").notNull().default({}),
    output: jsonb("output"),
    error: jsonb("error"),
    attempt: integer("attempt").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(3),
    idempotencyKey: text("idempotency_key"),
    workerVersion: text("worker_version"),
    lockedByWorkerId: text("locked_by_worker_id"),
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
    nextWakeAt: timestamp("next_wake_at", { withTimezone: true }),
    nextRetryAt: timestamp("next_retry_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (t) => [
    index("runs_env_status_idx").on(t.environmentId, t.status),
    index("runs_env_task_idx").on(t.environmentId, t.taskId),
    index("runs_next_wake_idx").on(t.nextWakeAt),
    index("runs_next_retry_idx").on(t.nextRetryAt),
    uniqueIndex("runs_env_idempotency_idx").on(t.environmentId, t.idempotencyKey),
  ],
);

export const steps = pgTable(
  "steps",
  {
    id: text("id").primaryKey(),
    runId: text("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    stepId: text("step_id").notNull(),
    type: text("type").notNull(),
    status: text("status").notNull().default("pending"),
    attempt: integer("attempt").notNull().default(1),
    output: jsonb("output"),
    error: jsonb("error"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("steps_run_step_id_idx").on(t.runId, t.stepId),
    index("steps_run_id_idx").on(t.runId),
  ],
);

export const waitTokens = pgTable(
  "wait_tokens",
  {
    id: text("id").primaryKey(),
    runId: text("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    stepId: text("step_id").notNull(),
    status: text("status").notNull().default("pending"),
    timeoutAt: timestamp("timeout_at", { withTimezone: true }),
    result: jsonb("result"),
    error: text("error"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (t) => [
    index("wait_tokens_run_id_idx").on(t.runId),
    index("wait_tokens_status_idx").on(t.status),
  ],
);

export const workerSessions = pgTable(
  "worker_sessions",
  {
    id: text("id").primaryKey(),
    environmentId: text("environment_id")
      .notNull()
      .references(() => environments.id, { onDelete: "cascade" }),
    version: text("version").notNull(),
    tasksJson: jsonb("tasks_json").notNull().default([]),
    lastHeartbeatAt: timestamp("last_heartbeat_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    connectedAt: timestamp("connected_at", { withTimezone: true }).notNull().defaultNow(),
    active: boolean("active").notNull().default(true),
  },
  (t) => [index("worker_sessions_env_idx").on(t.environmentId, t.active)],
);

export const sessions = pgTable("sessions", {
  id: text("id").primaryKey(),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export type User = typeof users.$inferSelect;
export type Project = typeof projects.$inferSelect;
export type Environment = typeof environments.$inferSelect;
export type Task = typeof tasks.$inferSelect;
export type Run = typeof runs.$inferSelect;
export type Step = typeof steps.$inferSelect;
export type WaitToken = typeof waitTokens.$inferSelect;
export type WorkerSession = typeof workerSessions.$inferSelect;
