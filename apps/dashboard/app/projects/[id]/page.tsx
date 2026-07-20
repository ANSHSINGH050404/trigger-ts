"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { apiFetch } from "@/lib/api";
import {
  KeysPanel,
  LoadingScreen,
  Nav,
  Shell,
  StatusBadge,
} from "@/components/ui";

type Env = {
  id: string;
  name: string;
  secretKeyPrefix: string;
  workerTokenPrefix: string;
  maxConcurrent: number;
};

type Run = {
  id: string;
  taskId: string;
  status: string;
  attempt: number;
  createdAt: string;
  completedAt?: string | null;
};

export default function ProjectPage() {
  const params = useParams<{ id: string }>();
  const projectId = params.id;
  const [project, setProject] = useState<{ id: string; name: string; slug: string } | null>(
    null,
  );
  const [envs, setEnvs] = useState<Env[]>([]);
  const [envId, setEnvId] = useState<string>("");
  const [runs, setRuns] = useState<Run[]>([]);
  const [taskId, setTaskId] = useState("hello-world");
  const [payload, setPayload] = useState('{\n  "name": "Stepwise"\n}');
  const [error, setError] = useState<string | null>(null);
  const [rotated, setRotated] = useState<unknown>(null);
  const [triggering, setTriggering] = useState(false);

  async function loadProject() {
    const data = await apiFetch<{
      project: { id: string; name: string; slug: string };
      environments: Env[];
    }>(`/projects/${projectId}`);
    setProject(data.project);
    setEnvs(data.environments);
    setEnvId((prev) => {
      if (prev && data.environments.some((e) => e.id === prev)) return prev;
      const preferred =
        data.environments.find((e) => e.name === "dev") ?? data.environments[0];
      return preferred?.id ?? "";
    });
  }

  async function loadRuns(id: string) {
    if (!id) return;
    const data = await apiFetch<{ runs: Run[] }>(
      `/projects/${projectId}/environments/${id}/runs`,
    );
    setRuns(data.runs);
  }

  useEffect(() => {
    void loadProject().catch((e) => setError(String(e)));
  }, [projectId]);

  useEffect(() => {
    if (!envId) return;
    void loadRuns(envId).catch((e) => setError(String(e)));
    const t = setInterval(() => {
      void loadRuns(envId);
    }, 2000);
    return () => clearInterval(t);
  }, [envId, projectId]);

  async function trigger() {
    setError(null);
    setTriggering(true);
    try {
      const body = {
        payload: JSON.parse(payload || "{}"),
      };
      await apiFetch(
        `/projects/${projectId}/environments/${envId}/tasks/${encodeURIComponent(taskId)}/trigger`,
        { method: "POST", body: JSON.stringify(body) },
      );
      await loadRuns(envId);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Trigger failed");
    } finally {
      setTriggering(false);
    }
  }

  async function rotate(kind: "secret" | "worker" | "both") {
    setError(null);
    try {
      const res = await apiFetch<{ keys: unknown }>(
        `/projects/${projectId}/environments/${envId}/rotate-keys`,
        { method: "POST", body: JSON.stringify({ kind }) },
      );
      setRotated(res.keys);
      await loadProject();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Rotate failed");
    }
  }

  if (!project) {
    return <LoadingScreen label={error ?? "Loading project…"} />;
  }

  const currentEnv = envs.find((e) => e.id === envId);
  const liveCount = runs.filter((r) =>
    ["queued", "running", "waiting"].includes(r.status),
  ).length;

  return (
    <Shell>
      <Nav
        right={
          <>
            <Link href="/" className="link-quiet">
              All projects
            </Link>
            <span className="meta-pill">{project.slug}</span>
          </>
        }
      />

      <div className="stack">
        <div className="page-header">
          <div>
            <p className="page-kicker">Project</p>
            <h2>{project.name}</h2>
          </div>
          <div className="env-switch">
            {envs.map((e) => (
              <button
                key={e.id}
                type="button"
                className={e.id === envId ? "active" : ""}
                onClick={() => setEnvId(e.id)}
              >
                {e.name}
              </button>
            ))}
          </div>
        </div>

        {currentEnv && (
          <div className="card stack">
            <div className="card-title">
              <strong>Environment · {currentEnv.name}</strong>
              <span className="muted" style={{ fontSize: "0.85rem" }}>
                max concurrent {currentEnv.maxConcurrent}
              </span>
            </div>
            <div className="stat-row">
              <div className="stat">
                <div className="stat-label">Secret key</div>
                <div className="stat-value">{currentEnv.secretKeyPrefix}…</div>
              </div>
              <div className="stat">
                <div className="stat-label">Worker token</div>
                <div className="stat-value">{currentEnv.workerTokenPrefix}…</div>
              </div>
              <div className="stat">
                <div className="stat-label">Live runs</div>
                <div className="stat-value" style={{ fontFamily: "var(--font)", fontSize: "1.1rem" }}>
                  {liveCount}
                </div>
              </div>
            </div>
            <div className="row">
              <button type="button" className="ghost icon-btn" onClick={() => void rotate("secret")}>
                Rotate secret
              </button>
              <button type="button" className="ghost icon-btn" onClick={() => void rotate("worker")}>
                Rotate worker
              </button>
              <button type="button" className="ghost icon-btn" onClick={() => void rotate("both")}>
                Rotate both
              </button>
            </div>
            {rotated != null && (
              <KeysPanel
                title="New keys (shown once)"
                keys={rotated}
                onDismiss={() => setRotated(null)}
              />
            )}
          </div>
        )}

        <div className="panel-grid">
          <div className="card stack">
            <div className="card-title">
              <strong>Trigger run</strong>
            </div>
            <div>
              <div className="section-label">Task id</div>
              <input
                value={taskId}
                onChange={(e) => setTaskId(e.target.value)}
                placeholder="hello-world"
                style={{ width: "100%" }}
              />
            </div>
            <div>
              <div className="section-label">Payload (JSON)</div>
              <textarea
                value={payload}
                onChange={(e) => setPayload(e.target.value)}
                rows={8}
                style={{ width: "100%" }}
              />
            </div>
            <button
              className="primary"
              type="button"
              disabled={triggering}
              onClick={() => void trigger()}
            >
              {triggering ? "Triggering…" : "Trigger run"}
            </button>
          </div>

          <div className="card" style={{ minHeight: 280 }}>
            <div className="card-title">
              <strong>Runs</strong>
              <span className="muted" style={{ fontSize: "0.8rem" }}>
                live · 2s
              </span>
            </div>
            {runs.length === 0 ? (
              <div className="empty" style={{ marginTop: 8 }}>
                No runs yet. Start a worker with your{" "}
                <span className="mono">wk_{currentEnv?.name ?? "dev"}_…</span> token, then
                trigger.
              </div>
            ) : (
              <div className="runs-table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Status</th>
                      <th>Task</th>
                      <th>#</th>
                      <th>When</th>
                      <th></th>
                    </tr>
                  </thead>
                  <tbody>
                    {runs.map((r) => (
                      <tr key={r.id}>
                        <td>
                          <StatusBadge status={r.status} />
                        </td>
                        <td className="mono">{r.taskId}</td>
                        <td className="muted">{r.attempt}</td>
                        <td className="muted" style={{ whiteSpace: "nowrap" }}>
                          {new Date(r.createdAt).toLocaleString(undefined, {
                            month: "short",
                            day: "numeric",
                            hour: "2-digit",
                            minute: "2-digit",
                          })}
                        </td>
                        <td>
                          <Link
                            href={`/projects/${projectId}/runs/${r.id}?env=${envId}`}
                            className="btn ghost icon-btn"
                            style={{ display: "inline-block" }}
                          >
                            Open
                          </Link>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>

        {error && <div className="alert-error">{error}</div>}
      </div>
    </Shell>
  );
}
