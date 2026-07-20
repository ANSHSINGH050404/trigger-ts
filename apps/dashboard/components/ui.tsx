import Link from "next/link";
import type { ReactNode } from "react";

export function Brand({ href = "/" }: { href?: string }) {
  return (
    <Link href={href} className="brand">
      <span className="brand-mark" aria-hidden>
        <svg viewBox="0 0 16 16" fill="none">
          <path
            d="M3 4.5h6.5a2.5 2.5 0 0 1 0 5H7"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
          <path
            d="M13 11.5H6.5a2.5 2.5 0 0 1 0-5H9"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            opacity="0.7"
          />
        </svg>
      </span>
      Stepwise
    </Link>
  );
}

export function Shell({ children }: { children: ReactNode }) {
  return <div className="shell">{children}</div>;
}

export function Nav({
  right,
  brandHref = "/",
}: {
  right?: ReactNode;
  brandHref?: string;
}) {
  return (
    <nav className="nav">
      <Brand href={brandHref} />
      <div className="row">{right}</div>
    </nav>
  );
}

export function StatusBadge({ status }: { status: string }) {
  return <span className={`badge ${status}`}>{status}</span>;
}

export function LoadingScreen({ label = "Loading…" }: { label?: string }) {
  return (
    <Shell>
      <div className="loading-screen">
        <div className="spinner" />
        <span>{label}</span>
      </div>
    </Shell>
  );
}

export function UserChip({
  login,
  avatarUrl,
}: {
  login: string;
  avatarUrl?: string | null;
}) {
  const initial = (login?.[0] ?? "?").toUpperCase();
  return (
    <span className="user-chip">
      {avatarUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={avatarUrl}
          alt=""
          width={26}
          height={26}
          style={{ borderRadius: "50%", objectFit: "cover" }}
        />
      ) : (
        <span className="avatar">{initial}</span>
      )}
      @{login}
    </span>
  );
}

export function KeysPanel({
  title,
  keys,
  onDismiss,
}: {
  title: string;
  keys: unknown;
  onDismiss: () => void;
}) {
  const text = JSON.stringify(keys, null, 2);

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      /* ignore */
    }
  }

  return (
    <div className="warn-box stack" style={{ gap: "0.85rem" }}>
      <div className="row" style={{ justifyContent: "space-between" }}>
        <div>
          <strong>{title}</strong>
          <div className="muted" style={{ color: "#fcd34d", marginTop: 4, fontSize: "0.85rem" }}>
            Copy these now — full secrets are never shown again. Use Rotate if you lose them.
          </div>
        </div>
        <div className="row">
          <button type="button" className="copy-btn" onClick={() => void copy()}>
            Copy JSON
          </button>
          <button type="button" className="copy-btn ghost" onClick={onDismiss}>
            Dismiss
          </button>
        </div>
      </div>
      <pre style={{ margin: 0, color: "#fde68a" }}>{text}</pre>
    </div>
  );
}
