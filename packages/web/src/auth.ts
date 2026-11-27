import type { Player } from "@onlinednd/shared";

export interface Credential {
  sessionId: string;
  kind: "player" | "dm";
  token: string;
}

const key = (sessionId: string) => `onlinednd:cred:${sessionId}`;

export function loadCredential(sessionId: string): Credential | null {
  try {
    const raw = localStorage.getItem(key(sessionId));
    return raw ? (JSON.parse(raw) as Credential) : null;
  } catch {
    return null;
  }
}

export function saveCredential(cred: Credential): void {
  localStorage.setItem(key(cred.sessionId), JSON.stringify(cred));
}

export function clearCredential(sessionId: string): void {
  localStorage.removeItem(key(sessionId));
}

/**
 * Reads link parameters: ?session=<id>&invite=<code> for players, or
 * &dm=<key> to open the DM view. Secrets are removed from the address bar.
 */
export function readLinkParams(): { sessionId: string; invite: string | null } {
  const url = new URL(window.location.href);
  const sessionId = url.searchParams.get("session") || "default";
  const invite = url.searchParams.get("invite");
  const dmKey = url.searchParams.get("dm");
  if (dmKey) {
    saveCredential({ sessionId, kind: "dm", token: dmKey });
    url.searchParams.delete("dm");
    window.history.replaceState(null, "", url);
  }
  return { sessionId, invite };
}

export async function join(
  sessionId: string,
  name: string,
  inviteCode: string,
): Promise<{ player: Player; authToken: string }> {
  const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}/join`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ name, inviteCode }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.message ?? `join failed (${res.status})`);
  return body;
}
