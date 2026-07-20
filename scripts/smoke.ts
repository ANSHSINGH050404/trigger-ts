/**
 * End-to-end smoke against a running control API (dev auth).
 * Usage: bun scripts/smoke.ts
 */
const API = process.env.STEPWISE_API_URL ?? "http://localhost:4100";

async function json<T>(path: string, init?: RequestInit & { cookie?: string }): Promise<{ data: T; cookie?: string }> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(init?.headers as Record<string, string>),
  };
  if (init?.cookie) headers.Cookie = init.cookie;
  const res = await fetch(`${API}${path}`, { ...init, headers });
  const setCookie = res.headers.get("set-cookie");
  const cookie = setCookie?.split(";")[0];
  if (!res.ok) throw new Error(`${path} ${res.status} ${await res.text()}`);
  return { data: (await res.json()) as T, cookie };
}

const login = await json<{ user: { id: string } }>("/auth/dev-login", {
  method: "POST",
  body: JSON.stringify({ login: `smoke-${Date.now()}` }),
});
const cookie = login.cookie!;
console.log("logged in");

const created = await json<{
  project: { id: string };
  keys: { dev: { secretKey: string; workerToken: string; environmentId: string } };
}>("/projects", {
  method: "POST",
  body: JSON.stringify({ name: `Smoke ${Date.now()}` }),
  cookie,
});
const { secretKey, workerToken, environmentId } = created.data.keys.dev;
const projectId = created.data.project.id;
console.log("project", projectId);

// register worker
const reg = await fetch(`${API}/v1/worker/register`, {
  method: "POST",
  headers: {
    Authorization: `Bearer ${workerToken}`,
    "Content-Type": "application/json",
  },
  body: JSON.stringify({
    version: "smoke-1",
    tasks: [{ id: "hello-world", retry: { maxAttempts: 2 } }],
  }),
});
if (!reg.ok) throw new Error(await reg.text());
const { workerId } = (await reg.json()) as { workerId: string };
console.log("worker", workerId);

// trigger
const trig = await fetch(`${API}/v1/tasks/hello-world/trigger`, {
  method: "POST",
  headers: {
    Authorization: `Bearer ${secretKey}`,
    "Content-Type": "application/json",
  },
  body: JSON.stringify({ payload: { name: "Smoke" } }),
});
if (!trig.ok) throw new Error(await trig.text());
const run = (await trig.json()) as { id: string };
console.log("run", run.id);

// claim
const claim = await fetch(`${API}/v1/worker/claim`, {
  method: "POST",
  headers: {
    Authorization: `Bearer ${workerToken}`,
    "Content-Type": "application/json",
  },
  body: JSON.stringify({ workerId }),
});
const claimed = (await claim.json()) as { run: { id: string; payload: { name: string } } | null };
if (!claimed.run) throw new Error("no claim");
console.log("claimed", claimed.run.id);

// step run
const cp = await fetch(`${API}/v1/worker/steps/checkpoint`, {
  method: "POST",
  headers: {
    Authorization: `Bearer ${workerToken}`,
    "Content-Type": "application/json",
    "X-Worker-Id": workerId,
  },
  body: JSON.stringify({
    runId: claimed.run.id,
    stepId: "greet",
    type: "run",
  }),
});
const cps = (await cp.json()) as { status: string };
if (cps.status !== "execute") throw new Error(JSON.stringify(cps));

await fetch(`${API}/v1/worker/steps/complete`, {
  method: "POST",
  headers: {
    Authorization: `Bearer ${workerToken}`,
    "Content-Type": "application/json",
    "X-Worker-Id": workerId,
  },
  body: JSON.stringify({
    runId: claimed.run.id,
    stepId: "greet",
    output: `Hello ${claimed.run.payload.name}`,
  }),
});

await fetch(`${API}/v1/worker/runs/complete`, {
  method: "POST",
  headers: {
    Authorization: `Bearer ${workerToken}`,
    "Content-Type": "application/json",
    "X-Worker-Id": workerId,
  },
  body: JSON.stringify({
    runId: claimed.run.id,
    output: { ok: true },
  }),
});

const detail = await json<{ run: { status: string } }>(
  `/projects/${projectId}/environments/${environmentId}/runs/${run.id}`,
  { cookie },
);
console.log("final status", detail.data.run.status);
if (detail.data.run.status !== "completed") {
  throw new Error("expected completed");
}
console.log("SMOKE OK");
