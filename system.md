# Stepwise — system overview

**Stepwise** is a small **durable workflow platform** for TypeScript. You write background jobs as normal functions; the system remembers progress so work survives crashes, deploys, and long waits.

One-line product:

> **You run the worker; we remember every step.**

It is inspired by Trigger.dev / Inngest, but narrower: **not** “we host your containers forever,” **not** a full automation product. Core bet:

| Piece | Who owns it |
|--------|-------------|
| **Control plane** (API + DB + dashboard) | You (hosted product) |
| **Worker** (runs user code) | The customer, on their machine |
| **Durability** | Explicit `step.run` / `sleep` / `waitForToken`, not magic freezes |

---

## 1. What problem it solves

Modern apps need **background work** that can take a long time and must not fall over on crashes, deploys, or “wait three days for a human”:

- Multi-step AI / agent workflows
- Sync jobs, media, browser automation
- Anything that outlives a single HTTP request

Tools like **Trigger.dev** (managed workers, no timeouts) and **Inngest** (steps + control plane) solve this. **Stepwise** is a **narrow clone of the durable-workflow idea**, not a full Trigger competitor.

### Product sentence

> **Code-first durable TypeScript workflows: you run the worker; we remember every step, sleep, and wait token — with a clear run timeline.**

### Architecture bet (from design grill)

| Choice | Meaning |
|--------|---------|
| Hosted **control plane** | Your API + Postgres + dashboard hold run state |
| **Customer workers** | User code runs on *their* machines, not yours |
| Explicit `step.*` | No magic freezes; durability is opt-in per step |
| **Replay-from-top** | On resume/retry, `run()` starts again; done steps are skipped |
| Public-beta shape | Multi-tenant projects, keys, limits — not just a toy for yourself |

You are **not** building: managed containers, cron-as-product, child-task DAGs, orgs/SSO, or “pause any line of JS” (CRiU).

---

## 2. High-level architecture

```
┌──────────────────┐     trigger (sk_…)      ┌─────────────────────────┐
│  Your app / CLI  │ ───────────────────────►│  Control API (Hono)     │
│  Dashboard UI    │ ◄── session cookie ─────│  :4100                  │
└──────────────────┘                         │  + scheduler loop       │
                                             │  + Postgres (Drizzle)   │
┌──────────────────┐   register/claim/RPC    │                         │
│  Worker process  │ ◄─────────────────────► │  remembers runs/steps   │
│  (user machine)  │   (wk_…)                └─────────────────────────┘
│  runs task code  │
└──────────────────┘
```

**Three actors:**

1. **Control plane** (`apps/control-api`) — source of truth for queues, steps, waits, keys.
2. **Worker** (`packages/worker` + your task file) — executes TypeScript; talks to the plane over HTTP.
3. **Dashboard** (`apps/dashboard`) — login, projects, keys (once), runs + step timeline.

**Open vs closed (by design):**

- Open-ish: SDK + worker (code that runs on the user’s box).
- Closed for beta: control plane + dashboard (the product).

---

## 3. Repo map

| Path | Role |
|------|------|
| `apps/control-api` | Always-on API: auth, projects, trigger, worker protocol, scheduler |
| `apps/dashboard` | Next.js UI (dark “control plane” design) |
| `packages/protocol` | Shared types + `BETA_LIMITS` |
| `packages/db` | Drizzle schema + DB client |
| `packages/sdk` | `task()`, `step.run` / `sleep` / `waitForToken`, `StepwiseClient` |
| `packages/worker` | Poll, claim, execute, report |
| `examples/basic` | Sample `hello-world` + `needs-approval` tasks |
| `scripts/smoke.ts`, `e2e-hello.ts` | Automated happy-path checks |
| `docker-compose.yml` | Postgres 16 |
| `PHASES.md` | What shipped in each build phase |
| `system.md` | This document — system overview |

Local ports (Windows-friendly):

- API **4100** (avoids Hyper-V reserved ~3xxx ranges)
- Dashboard **3200**
- Postgres **5432**

---

## 4. Domain model (tenancy → execution)

### Users & access

```
User
 └── Project (max 3 in beta)
      ├── Environment: dev
      │    ├── secret key  sk_dev_…   → trigger from apps
      │    └── worker token wk_dev_… → worker only
      └── Environment: prod
           └── same pattern
```

- **User** — GitHub identity (or `dev-login` for local).
- **Session** — cookie `stepwise_session` for the dashboard.
- **Project** — owned by a user (beta: max 3).
- **Environment** — always **`dev`** and **`prod`** per project.

Each environment has **two** credentials (split on purpose):

| Credential | Prefix | Who uses it |
|------------|--------|-------------|
| **Secret key** | `sk_dev_…` / `sk_prod_…` | Apps: trigger runs, complete wait tokens |
| **Worker token** | `wk_dev_…` / `wk_prod_…` | Worker process only |

Secrets are **hashed** in Postgres; full value shown **once** at create/rotate (same idea as Stripe keys).

### Execution entities

| Entity | Meaning |
|--------|---------|
| **Task** | Named workflow (`hello-world`). Registered when a worker connects (manifest + version). Stores retry + concurrency config. |
| **Run** | One invocation of a task: payload, status, attempt, locks, wake/retry times. |
| **Step** | Named unit inside a run (`load-user`, `brief-pause`). Memoized by stable `stepId`. |
| **WaitToken** | External resume handle for `step.waitForToken`. |
| **WorkerSession** | Connected worker: version, announced tasks, heartbeats. |

### Run status machine

```
queued → running → completed
                 → failed
                 → waiting  (sleep or wait token)
waiting → queued  (wake / token complete)
failed (retryable) → queued (after backoff)
```

---

## 5. How durability works (the core idea)

### Explicit steps, not freezes

You write normal TypeScript, but **only work inside `step.run` is durable**:

```ts
const sync = task({
  id: "sync-user",
  retry: { maxAttempts: 3 },
  run: async (payload, { step, ctx }) => {
    const user = await step.run("load", () => db.user(payload.userId));
    await step.sleep("cooldown", "5s");
    await step.run("push", () => crm.push(user));
    return { ok: true };
  },
});
```

Rules users must learn:

1. **Step ids must be stable** for the same logical work.
2. **Side effects outside `step.run` may re-run** on retry/resume.
3. **Step outputs must be JSON-serializable** (size-capped).

### Replay-from-top

When a run starts, fails and retries, or resumes after sleep/token:

1. Worker claims the run and **calls `run()` from the beginning**.
2. Each `step.run("id", fn)` hits the control plane:
   - If that step already **completed** → return cached output (**do not** run `fn` again).
   - Else → execute `fn`, store output, continue.
3. `step.sleep` / `step.waitForToken` → control plane marks run **waiting**, worker **ends the attempt** (process need not stay up).
4. Later, plane re-queues the run; a worker claims again; replay skips completed steps.

That is why multi-day waits work **without** holding a Node process open for days.

### Attempts vs resume

- **First claim** → attempt becomes `1`.
- **Resume after sleep/wait** → same attempt number.
- **Retry after failure** → attempt increments (uses `nextRetryAt` as signal).

### Retries

- Configured per task (`maxAttempts`, backoff).
- On failure: re-queue with delay; **completed steps stay memoized**.
- Failed in-progress steps are cleared so they can re-execute.
- `NonRetryableError` can fail the run immediately.

### Concurrency

- Per-env max concurrent **running** runs (default 10, platform cap 50).
- Optional per-task `concurrencyLimit`.
- Worker also has local `maxConcurrent` for how many runs it pulls at once.

### Leases

While a worker runs a job, the run is **locked** (`lockedByWorkerId`, `lockedUntil`). If the worker dies and the lease expires, the run returns to **queued** so another worker can pick it up.

---

## 6. End-to-end flow (happy path)

1. **Login** (dashboard) → session cookie.
2. **Create project** → `dev` + `prod` keys shown once.
3. **Start worker** with `STEPWISE_WORKER_TOKEN` + task definitions.
   - Worker `POST /v1/worker/register` with task list + version.
4. **Trigger** via dashboard or `StepwiseClient` + `sk_…`:
   - `POST /v1/tasks/:taskId/trigger` → run row `queued`.
5. Worker **polls claim** → run becomes `running`, attempt set.
6. Code hits `step.run` → checkpoint/complete RPCs → steps appear in timeline.
7. Optional sleep/wait → `waiting`; scheduler or token API brings it back to `queued`.
8. Run finishes → `completed` + output (or `failed`).
9. Dashboard auto-refreshes runs / run detail.

Idempotency: optional `idempotencyKey` on trigger returns the same run if replayed with the same key.

---

## 7. Control API surface (mental map)

### Auth

- `POST /auth/dev-login` — local
- `GET /auth/github` + callback — real OAuth when configured
- `GET /auth/me`, `POST /auth/logout`

### Dashboard (session)

- List/create projects, list envs, rotate keys
- List/get runs, trigger from UI

### Machine API (`/v1`, secret key)

- Trigger, list/get runs
- Complete/fail wait tokens

### Worker API (`/v1`, worker token)

- Register, heartbeat, claim
- Step checkpoint / complete
- Run complete

### Background

- Interval **scheduler**: wake sleeps, expire wait tokens, deactivate stale workers.

---

## 8. Packages in more detail

### `@stepwise/sdk`

- `task({ id, retry?, concurrencyLimit?, run })`
- `createStepTools` → `step.run` / `sleep` / `waitForToken` (throws `SuspendedError` on wait)
- `StepwiseClient` for app-side trigger + token completion

### `@stepwise/worker`

- Registers tasks, heartbeats, claims runs
- Invokes task `run()`, maps suspend vs success vs failure to API calls

### `@stepwise/protocol`

- Wire types + `BETA_LIMITS` (projects/user, runs/month, payload size, retention intent, workers/env, etc.)

### `@stepwise/db`

- Postgres tables via Drizzle for everything above

### Dashboard

- Marketing/login hero, projects grid, env switcher, trigger form, run table, step timeline
- Talks to control API with `credentials: "include"`

---

## 9. What is intentionally missing (v0)

So the project stays a **wedge**, not a Trigger clone:

- Managed workers / “we run your containers”
- Cron / schedules product
- Inbound webhooks as first-class triggers
- `triggerAndWait` / child runs / fan-out
- Orgs, roles, invites
- Full log search / alerts product
- Self-host support for the control plane
- Concurrency keys (per-user serial queues)
- True mid-function freeze (CRiU-style)

---

## 10. How this relates to Trigger.dev / Inngest

| | Trigger.dev | Inngest | **Stepwise** |
|--|-------------|---------|--------------|
| Who runs code | Often their cloud | Your or their | **Your workers only** |
| Durability style | Long-running + checkpoint story | Explicit steps / replay | **Explicit steps + replay** |
| DX | Rich platform | Events + functions | **Small: task + step + timeline** |
| Goal of this repo | — | — | Learn + ship a narrow durable runtime |

Closest cousin: **Inngest-like engine**, **Trigger-like marketing problem**, **self-run workers**.

---

## 11. Mental model for builders

Think of Stepwise as three layers:

1. **Product shell** — users, projects, envs, keys, dashboard, beta limits.
2. **Orchestration engine** — queue, lease, step memoization, sleep, wait tokens, retry.
3. **Edge runtime** — open SDK + worker that re-executes your functions safely against the engine.

If something feels broken, debug in this order:

1. Is the **worker registered** for that env token?
2. Is the run **queued** and is concurrency allowing claim?
3. Did **step ids** stay stable across replay?
4. Is the run **waiting** on sleep/token with no wake?

---

## 12. Summary

**Stepwise** is a monorepo durable-workflow platform: a hosted control plane stores runs and memoized steps in Postgres; customer-run workers execute TypeScript tasks; the SDK forces durability through explicit `step.run` / `sleep` / `waitForToken` with replay-from-top semantics; a Next.js dashboard lets you manage projects, keys, and inspect step timelines. It is intentionally smaller than Trigger.dev, designed as a public-beta-shaped wedge you can understand and extend.
