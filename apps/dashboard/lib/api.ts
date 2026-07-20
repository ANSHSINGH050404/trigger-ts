const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4100";

export function apiUrl(path: string) {
  return `${API_URL.replace(/\/$/, "")}${path}`;
}

export async function apiFetch<T>(
  path: string,
  init?: RequestInit,
): Promise<T> {
  const res = await fetch(apiUrl(path), {
    ...init,
    credentials: "include",
    headers: {
      "Content-Type": "application/json",
      ...init?.headers,
    },
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`${res.status}: ${text}`);
  }
  return res.json() as Promise<T>;
}

export { API_URL };
