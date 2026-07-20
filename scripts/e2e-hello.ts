/**
 * Full e2e: create project, start worker inline, trigger hello-world with sleep.
 */
import { task } from "../packages/sdk/src/index.ts";
import { Worker } from "../packages/worker/src/index.ts";

const API = process.env.STEPWISE_API_URL ?? "http://localhost:4100";

async function main() {
  const loginRes = await fetch(`${API}/auth/dev-login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ login: `e2e-${Date.now()}` }),
  });
  const cookie = loginRes.headers.get("set-cookie")?.split(";")[0];
  if (!cookie) throw new Error("no session cookie");

  const projRes = await fetch(`${API}/projects`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ name: `E2E ${Date.now()}` }),
  });
  if (!projRes.ok) throw new Error(await projRes.text());
  const created = (await projRes.json()) as {
    project: { id: string };
    keys: { dev: { secretKey: string; workerToken: string; environmentId: string } };
  };
  const { secretKey, workerToken, environmentId } = created.keys.dev;
  const projectId = created.project.id;
  console.log("project", projectId);

  const hello = task({
    id: "hello-world",
    run: async (payload: { name?: string }, { step, ctx }) => {
      const greeting = await step.run("compose-greeting", async () => {
        return `Hello, ${payload?.name ?? "world"}!`;
      });
      await step.sleep("brief-pause", "1s");
      const upper = await step.run("uppercase", async () => greeting.toUpperCase());
      return { greeting, upper, runId: ctx.runId };
    },
  });

  const worker = new Worker({
    apiUrl: API,
    workerToken,
    version: "e2e-1",
    tasks: [hello],
    pollIntervalMs: 300,
  });
  void worker.start();

  // wait for register
  await new Promise((r) => setTimeout(r, 500));

  const trig = await fetch(`${API}/v1/tasks/hello-world/trigger`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${secretKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ payload: { name: "Phase" } }),
  });
  if (!trig.ok) throw new Error(await trig.text());
  const run = (await trig.json()) as { id: string };
  console.log("triggered", run.id);

  // poll until completed (sleep is 1s + work)
  let status = "queued";
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 500));
    const detailRes = await fetch(
      `${API}/projects/${projectId}/environments/${environmentId}/runs/${run.id}`,
      { headers: { Cookie: cookie } },
    );
    const detail = (await detailRes.json()) as {
      run: { status: string; output?: unknown };
      steps: Array<{ stepId: string; status: string }>;
    };
    status = detail.run.status;
    console.log("status", status, "steps", detail.steps.map((s) => `${s.stepId}:${s.status}`).join(","));
    if (status === "completed" || status === "failed") {
      console.log("output", detail.run.output);
      worker.stop();
      if (status !== "completed") process.exit(1);
      console.log("E2E HELLO OK");
      process.exit(0);
    }
  }
  worker.stop();
  throw new Error(`timeout status=${status}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
