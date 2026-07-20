"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { apiFetch, API_URL } from "@/lib/api";
import {
  KeysPanel,
  LoadingScreen,
  Nav,
  Shell,
  UserChip,
} from "@/components/ui";

type User = {
  id: string;
  githubLogin: string;
  name?: string | null;
  avatarUrl?: string | null;
};

type Project = {
  id: string;
  name: string;
  slug: string;
  createdAt: string;
};

export default function HomePage() {
  const [user, setUser] = useState<User | null>(null);
  const [projects, setProjects] = useState<Project[]>([]);
  const [loading, setLoading] = useState(true);
  const [name, setName] = useState("");
  const [createdKeys, setCreatedKeys] = useState<unknown>(null);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      const me = await apiFetch<User>("/auth/me");
      setUser(me);
      const { projects: p } = await apiFetch<{ projects: Project[] }>("/projects");
      setProjects(p);
    } catch {
      setUser(null);
      setProjects([]);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function devLogin() {
    setError(null);
    try {
      await apiFetch("/auth/dev-login", {
        method: "POST",
        body: JSON.stringify({ login: "dev-user" }),
      });
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Login failed");
    }
  }

  async function logout() {
    await apiFetch("/auth/logout", { method: "POST" });
    setUser(null);
    setProjects([]);
  }

  async function createProject(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setCreating(true);
    try {
      const res = await apiFetch<{
        project: Project;
        keys: unknown;
      }>("/projects", {
        method: "POST",
        body: JSON.stringify({ name }),
      });
      setCreatedKeys(res.keys);
      setName("");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Create failed");
    } finally {
      setCreating(false);
    }
  }

  if (loading) {
    return <LoadingScreen label="Connecting…" />;
  }

  if (!user) {
    return (
      <Shell>
        <div className="hero-wrap">
          <div className="hero">
            <div className="hero-pill">
              <span style={{ width: 6, height: 6, borderRadius: "50%", background: "var(--ok)" }} />
              Durable TypeScript workflows
            </div>
            <h1>You run the worker. We remember every step.</h1>
            <p className="hero-lead">
              Code-first tasks with retries, sleeps, and wait tokens — a clear run
              timeline instead of infrastructure theater.
            </p>
            <div className="hero-actions">
              <a className="btn primary" href={`${API_URL}/auth/github`}>
                Continue with GitHub
              </a>
              <button type="button" className="ghost" onClick={() => void devLogin()}>
                Dev login
              </button>
            </div>
            {error && (
              <p className="alert-error" style={{ marginTop: "1.25rem", textAlign: "left" }}>
                {error}
              </p>
            )}
            <div className="hero-features">
              <div className="feature">
                <div className="feature-icon">01</div>
                <strong>Explicit steps</strong>
                <span>step.run, sleep, wait tokens — memoized and replay-safe.</span>
              </div>
              <div className="feature">
                <div className="feature-icon">02</div>
                <strong>Your workers</strong>
                <span>Code stays on your machines. Control plane tracks state.</span>
              </div>
              <div className="feature">
                <div className="feature-icon">03</div>
                <strong>Real timeline</strong>
                <span>See every step, attempt, and wait without digging logs.</span>
              </div>
            </div>
          </div>
        </div>
      </Shell>
    );
  }

  return (
    <Shell>
      <Nav
        right={
          <>
            <UserChip login={user.githubLogin} avatarUrl={user.avatarUrl} />
            <button type="button" className="ghost icon-btn" onClick={() => void logout()}>
              Log out
            </button>
          </>
        }
      />

      <div className="stack">
        <div className="page-header">
          <div>
            <p className="page-kicker">Workspace</p>
            <h2>Projects</h2>
          </div>
          <span className="muted" style={{ fontSize: "0.9rem" }}>
            {projects.length} / 3 beta limit
          </span>
        </div>

        <form className="card row" onSubmit={(e) => void createProject(e)}>
          <input
            placeholder="Name your project…"
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            style={{ flex: 1, minWidth: 200 }}
          />
          <button className="primary" type="submit" disabled={creating}>
            {creating ? "Creating…" : "Create project"}
          </button>
        </form>

        {error && <div className="alert-error">{error}</div>}

        {createdKeys != null && (
          <KeysPanel
            title="Save these keys now"
            keys={createdKeys}
            onDismiss={() => setCreatedKeys(null)}
          />
        )}

        {projects.length === 0 ? (
          <div className="empty">
            <strong style={{ color: "var(--text)", display: "block", marginBottom: 6 }}>
              No projects yet
            </strong>
            Create one to get <span className="mono">dev</span> and{" "}
            <span className="mono">prod</span> keys for your worker.
          </div>
        ) : (
          <div className="grid-projects">
            {projects.map((p) => (
              <Link
                key={p.id}
                href={`/projects/${p.id}`}
                className="card card-hover project-card"
              >
                <div className="row" style={{ justifyContent: "space-between" }}>
                  <strong style={{ fontSize: "1.05rem", letterSpacing: "-0.02em" }}>
                    {p.name}
                  </strong>
                  <span className="arrow">→</span>
                </div>
                <div className="muted mono" style={{ marginTop: 6 }}>
                  {p.slug}
                </div>
                <div className="faint" style={{ marginTop: 12, fontSize: "0.8rem" }}>
                  {new Date(p.createdAt).toLocaleDateString(undefined, {
                    month: "short",
                    day: "numeric",
                    year: "numeric",
                  })}
                </div>
              </Link>
            ))}
          </div>
        )}
      </div>
    </Shell>
  );
}
