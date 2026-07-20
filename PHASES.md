# Stepwise — phased build plan

Durable TypeScript workflows: **you run the worker; we remember every step.**

Locked decisions from the grill session are the source of truth. Do not expand scope mid-phase.

## Phase 0 — Foundation ✅

- Monorepo: `apps/control-api`, `apps/dashboard`, `packages/{protocol,db,sdk,worker}`, `examples/basic`
- Shared protocol types + beta limits
- Postgres schema (Drizzle)
- Domain: User, Project, Environment, Task, Run, Step, WaitToken, WorkerSession

## Phase 1 — Identity & tenancy ✅

- GitHub OAuth + **dev login** for local
- Create project → auto `dev` + `prod` environments
- Issue / rotate **secret key** + **worker token** (shown once)
- Key split enforced (`sk_` vs `wk_`)

## Phase 2 — Core execution loop ✅

- `POST /v1/tasks/:taskId/trigger` (+ idempotency key)
- Worker: register manifest + version, heartbeat, claim run
- SDK: `task({ id, run })`, `step.run(id, fn)`
- Replay-from-top + step memoization
- Run statuses: `queued → running → completed | failed`

## Phase 3 — Suspension ✅

- `step.sleep(id, duration)` → `waiting` + `next_wake_at`
- `step.waitForToken(id)` + complete/fail token HTTP API
- Scheduler loop wakes sleeps / expires tokens
- Worker ends attempt on wait; resume keeps **same attempt**

## Phase 4 — Reliability knobs ✅

- Task-level retry (`maxAttempts`, backoff) — run re-enters from top
- Env default concurrency + per-task `concurrencyLimit`
- Platform beta caps (429 with limit name)
- Stale lease recovery when worker dies mid-run

## Phase 5 — Dashboard ✅ (MVP)

- Next.js UI: dev/GitHub login, projects, key display once, runs list, step timeline
- Trigger from UI, env switcher, key rotation
- Auto-refresh runs

## Verified locally

- `bun scripts/smoke.ts` — trigger / claim / step / complete
- `bun scripts/e2e-hello.ts` — sleep + replay + memoized steps

## Explicitly deferred

Managed workers, cron, webhooks-in, child tasks / `triggerAndWait`, orgs, log search, self-hosted control plane, concurrency keys, CRiU freeze, full log ingestion.
