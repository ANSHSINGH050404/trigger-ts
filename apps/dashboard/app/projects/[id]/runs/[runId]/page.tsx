"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { apiFetch } from "@/lib/api";
import { LoadingScreen, Nav, Shell, StatusBadge } from "@/components/ui";

type Step = {
  id: string;
  stepId: string;
  type: string;
  status: string;
  output?: unknown;
  error?: { message?: string } | null;
  startedAt?: string | null;
  completedAt?: string | null;
};

type WaitToken = {
  id: string;
  stepId: string;
  status: string;
  result?: unknown;
  error?: string | null;
};

type Detail = {
  run: {
    id: string;
    taskId: string;
    status: string;
    attempt: number;
    maxAttempts: number;
    payload: unknown;
    output?: unknown;
    error?: { message?: string } | null;
    workerVersion?: string | null;
    createdAt: string;
    completedAt?: string | null;
  };
  steps: Step[];
  waitTokens: WaitToken[];
};

export default function RunDetailPage() {
  const params = useParams<{ id: string; runId: string }>();
  const search = useSearchParams();
  const envId = search.get("env") ?? "";
  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!envId) {
      setError("Missing env query param");
      return;
    }
    async function load() {
      try {
        const data = await apiFetch<Detail>(
          `/projects/${params.id}/environments/${envId}/runs/${params.runId}`,
        );
        setDetail(data);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Failed to load");
      }
    }
    void load();
    const t = setInterval(() => void load(), 1500);
    return () => clearInterval(t);
  }, [params.id, params.runId, envId]);

  if (error && !detail) {
    return (
      <Shell>
        <Nav />
        <div className="alert-error">{error}</div>
        <p style={{ marginTop: "1rem" }}>
          <Link href={`/projects/${params.id}`}>← Back to project</Link>
        </p>
      </Shell>
    );
  }

  if (!detail) {
    return <LoadingScreen label="Loading run…" />;
  }

  const { run, steps, waitTokens } = detail;

  return (
    <Shell>
      <Nav
        brandHref={`/projects/${params.id}`}
        right={
          <>
            <Link href={`/projects/${params.id}`} className="link-quiet">
              ← Project
            </Link>
            <StatusBadge status={run.status} />
          </>
        }
      />

      <div className="stack">
        <div className="page-header">
          <div>
            <p className="page-kicker">Run</p>
            <h2 style={{ fontFamily: "var(--mono)", fontSize: "1.25rem", fontWeight: 500 }}>
              {run.taskId}
            </h2>
          </div>
          <div className="meta-pills">
            <span className="meta-pill">{run.id}</span>
            <span className="meta-pill">
              attempt {run.attempt}/{run.maxAttempts}
            </span>
            {run.workerVersion && (
              <span className="meta-pill">worker {run.workerVersion}</span>
            )}
          </div>
        </div>

        <div className="panel-grid">
          <div className="card stack">
            <div className="card-title">
              <strong>Payload</strong>
            </div>
            <pre style={{ margin: 0 }}>{JSON.stringify(run.payload, null, 2)}</pre>
            {run.output != null && (
              <>
                <div className="section-label" style={{ marginTop: 4 }}>
                  Output
                </div>
                <pre style={{ margin: 0 }}>{JSON.stringify(run.output, null, 2)}</pre>
              </>
            )}
            {run.error != null && (
              <>
                <div className="section-label" style={{ marginTop: 4, color: "var(--err)" }}>
                  Error
                </div>
                <pre style={{ margin: 0, borderColor: "rgba(251,113,133,0.3)" }}>
                  {JSON.stringify(run.error, null, 2)}
                </pre>
              </>
            )}
          </div>

          <div className="card stack">
            <div className="card-title">
              <strong>Step timeline</strong>
              <span className="muted" style={{ fontSize: "0.8rem" }}>
                {steps.length} step{steps.length === 1 ? "" : "s"}
              </span>
            </div>
            {steps.length === 0 ? (
              <div className="empty">Waiting for worker…</div>
            ) : (
              <div className="timeline">
                {steps.map((s) => (
                  <div key={s.id} className={`timeline-item ${s.status}`}>
                    <div className="row" style={{ marginBottom: 6 }}>
                      <span className="mono" style={{ fontWeight: 500, color: "var(--text)" }}>
                        {s.stepId}
                      </span>
                      <span className="meta-pill">{s.type}</span>
                      <StatusBadge status={s.status} />
                    </div>
                    {s.output != null && (
                      <pre style={{ margin: "0.35rem 0 0" }}>
                        {JSON.stringify(s.output, null, 2)}
                      </pre>
                    )}
                    {s.error != null && (
                      <pre
                        style={{
                          margin: "0.35rem 0 0",
                          borderColor: "rgba(251,113,133,0.35)",
                          color: "#fecdd3",
                        }}
                      >
                        {JSON.stringify(s.error, null, 2)}
                      </pre>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {waitTokens.length > 0 && (
          <div className="card stack">
            <div className="card-title">
              <strong>Wait tokens</strong>
            </div>
            {waitTokens.map((t) => (
              <div
                key={t.id}
                className="stat"
                style={{ display: "flex", flexDirection: "column", gap: 8 }}
              >
                <div className="row">
                  <span className="mono" style={{ color: "var(--text)" }}>
                    {t.id}
                  </span>
                  <span className="meta-pill">{t.stepId}</span>
                  <StatusBadge status={t.status} />
                </div>
                {t.status === "pending" && (
                  <p className="muted" style={{ margin: 0, fontSize: "0.88rem" }}>
                    Complete with secret key:{" "}
                    <code className="mono" style={{ color: "var(--accent)" }}>
                      POST /v1/wait-tokens/{t.id}/complete
                    </code>
                  </p>
                )}
                {t.result != null && (
                  <pre style={{ margin: 0 }}>{JSON.stringify(t.result, null, 2)}</pre>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </Shell>
  );
}
