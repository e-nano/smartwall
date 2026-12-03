let csrfToken: string | undefined;
export function setCsrfToken(token: string | undefined) { csrfToken = token; }

async function responseFor(path: string, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers);
  if (csrfToken && !['GET', 'HEAD'].includes((init?.method ?? 'GET').toUpperCase())) headers.set('X-CSRF-Token', csrfToken);
  const response = await fetch(path, { ...init, headers, credentials: 'same-origin' });
  if (!response.ok) {
    const body = await response.json().catch(() => ({}));
    if (response.status === 401 && !path.startsWith("/api/auth/")) window.dispatchEvent(new Event("smartwall-session-expired"));
    throw new Error((body as { error?: string }).error ?? `Request failed (${response.status})`);
  }
  return response;
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await responseFor(path, init);
  return await response.json().catch(() => ({})) as T;
}

export async function downloadBackup(recoveryKey: string): Promise<void> {
  const response = await responseFor("/api/settings/backup", jsonRequest("POST", { recoveryKey }));
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  const filename = /filename="([^"]+)"/.exec(response.headers.get("content-disposition") ?? "")?.[1];
  link.href = url;
  link.download = filename ?? "e-wall-full-backup.sqlite.aes256gcm";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export function jsonRequest(method: string, body?: unknown): RequestInit {
  return {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body)
  };
}
