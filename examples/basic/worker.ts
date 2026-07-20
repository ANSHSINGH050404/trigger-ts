/**
 * Example worker — set STEPWISE_API_URL and STEPWISE_WORKER_TOKEN
 */
import { task } from "@stepwise/sdk";
import { runWorker } from "@stepwise/worker";

const hello = task({
  id: "hello-world",
  retry: { maxAttempts: 3 },
  run: async (payload: { name?: string }, { step, ctx }) => {
    const name = payload?.name ?? "world";

    const greeting = await step.run("compose-greeting", async () => {
      return `Hello, ${name}! (attempt ${ctx.attempt})`;
    });

    await step.sleep("brief-pause", "2s");

    const upper = await step.run("uppercase", async () => {
      return greeting.toUpperCase();
    });

    return { greeting, upper, runId: ctx.runId };
  },
});

const approvalDemo = task({
  id: "needs-approval",
  run: async (payload: { orderId: string }, { step }) => {
    const order = await step.run("load-order", async () => {
      return { orderId: payload.orderId, total: 42 };
    });

    // Suspends until POST /v1/wait-tokens/:id/complete
    const decision = await step.waitForToken<{ approved: boolean }>("human-approval", {
      timeoutMs: 60 * 60 * 1000,
    });

    if (!decision.approved) {
      return { order, status: "rejected" as const };
    }

    await step.run("fulfill", async () => {
      return { shipped: true, orderId: order.orderId };
    });

    return { order, status: "approved" as const };
  },
});

const apiUrl = process.env.STEPWISE_API_URL ?? "http://localhost:4100";
const workerToken = process.env.STEPWISE_WORKER_TOKEN;

if (!workerToken) {
  console.error("Set STEPWISE_WORKER_TOKEN (wk_dev_… or wk_prod_…)");
  process.exit(1);
}

await runWorker({
  apiUrl,
  workerToken,
  version: process.env.STEPWISE_VERSION ?? "example-0.1.0",
  tasks: [hello, approvalDemo],
});
