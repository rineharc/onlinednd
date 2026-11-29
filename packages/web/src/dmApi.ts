import type {
  CreateMapInput,
  CreateTokenInput,
  GameEvent,
  GameMap,
  Session,
  Token,
  UpdateMapInput,
  UpdateTokenInput,
} from "@onlinednd/shared";
import type { Credential } from "./auth.ts";

/** Map inputs as sent over the wire (server fills in defaults). */
export type NewMap = Partial<CreateMapInput> & Pick<CreateMapInput, "name" | "gridWidth" | "gridHeight">;
export type NewToken = Partial<CreateTokenInput> & Pick<CreateTokenInput, "mapId" | "name" | "x" | "y">;

export class ApiError extends Error {}

/** REST client for DM actions. The server checks that the credential is a DM's. */
export function dmApi(cred: Credential) {
  const base = `/api/sessions/${encodeURIComponent(cred.sessionId)}`;

  async function req<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await fetch(base + path, {
      method,
      headers: {
        authorization: `Bearer ${cred.token}`,
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (res.status === 204) return undefined as T;
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new ApiError(data.message ?? `request failed (${res.status})`);
    return data as T;
  }

  return {
    listMaps: () => req<GameMap[]>("GET", "/maps"),
    getMap: (id: string) => req<GameMap & { tokens: Token[] }>("GET", `/maps/${id}`),
    createMap: (input: NewMap) => req<GameMap>("POST", "/maps", input),
    updateMap: (id: string, input: UpdateMapInput) => req<GameMap>("PATCH", `/maps/${id}`, input),
    deleteMap: (id: string) => req<void>("DELETE", `/maps/${id}`),
    setActiveMap: (mapId: string | null) => req<Session>("PUT", "/active-map", { mapId }),

    createToken: (input: NewToken) => req<Token>("POST", "/tokens", input),
    updateToken: (id: string, input: UpdateTokenInput) => req<Token>("PATCH", `/tokens/${id}`, input),
    removeToken: (id: string) => req<void>("DELETE", `/tokens/${id}`),

    invite: () => req<{ inviteCode: string; url: string }>("GET", "/invite"),
    recentEvents: (count: number) =>
      req<{ events: GameEvent[]; cursor: number }>("GET", `/events?tail=${count}`),

    async upload(file: File): Promise<string> {
      const form = new FormData();
      form.append("file", file);
      const res = await fetch(`${base}/uploads`, {
        method: "POST",
        headers: { authorization: `Bearer ${cred.token}` },
        body: form,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new ApiError(data.message ?? `upload failed (${res.status})`);
      return (data as { url: string }).url;
    },
  };
}

export type DmApi = ReturnType<typeof dmApi>;
