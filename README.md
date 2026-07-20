# Stepwise

**Code-first durable TypeScript workflows.**  
You run the worker; we remember every step, sleep, and wait token.

Public-beta shape (from design grill):

- Hosted **control plane** + **customer workers**
- Explicit `step.run` / `step.sleep` / `step.waitForToken`
- Replay-from-top + step memoization
- Project → `dev` / `prod` environments
- GitHub OAuth (or dev login) + secret / worker keys
- Runs dashboard with step timeline

See [PHASES.md](./PHASES.md) for the build plan.

## Repo layout

```
apps/control-api   # Hono API + scheduler (always-on)
apps/dashboard     # Next.js UI
packages/protocol  # Shared types + beta limits
packages/db        # Drizzle schema
packages/sdk       # task(), step tools, StepwiseClient
packages/worker    # Worker process
examples/basic     # Sample tasks
```

## Quick start (local)

### 1. Postgres

```bash
docker compose up -d
```

### 2. Install & env

```bash
bun install
cp .env.example .env
# DEV_AUTH is on by default for local (no GitHub required)
```

### 3. Push schema

```bash
bun run db:push
```

### 4. Run control API + dashboard

```bash
bun run dev:api
# other terminal
bun run dev:dashboard
```

- API: http://localhost:4100  
- Dashboard: http://localhost:3200  

### 5. Create project & copy keys

1. Open dashboard → **Dev login**
2. Create a project
3. Copy `dev.secretKey` (`sk_dev_…`) and `dev.workerToken` (`wk_dev_…`)

### 6. Worker + trigger

```bash
export STEPWISE_API_URL=http://localhost:4100
export STEPWISE_WORKER_TOKEN=wk_dev_...
export STEPWISE_SECRET_KEY=sk_dev_...

bun run --filter @stepwise/example-worker dev
# other terminal
bun run --filter @stepwise/example-worker trigger
```

Watch the run timeline in the dashboard.

## SDK sketch

```ts
import { task } from "@stepwise/sdk";
import { runWorker } from "@stepwise/worker";

const sync = task({
  id: "sync-user",
  retry: { maxAttempts: 3 },
  run: async (payload: { userId: string }, { step }) => {
    const user = await step.run("load", () => db.user(payload.userId));
    await step.sleep("cooldown", "5s");
    await step.run("push", () => crm.push(user));
    return { ok: true };
  },
});

await runWorker({
  apiUrl: process.env.STEPWISE_API_URL!,
  workerToken: process.env.STEPWISE_WORKER_TOKEN!,
  tasks: [sync],
});
```

Trigger from your app:

```ts
import { StepwiseClient } from "@stepwise/sdk";

const client = new StepwiseClient({
  apiUrl: process.env.STEPWISE_API_URL!,
  secretKey: process.env.STEPWISE_SECRET_KEY!,
});

await client.trigger("sync-user", { payload: { userId: "u_1" } });
```

## Explicitly out of v0

Managed workers, cron, child tasks, orgs, log search, self-hosted control plane support.

## License

Control plane is proprietary for beta. SDK + worker intended open source (Apache-2.0 forthcoming).
