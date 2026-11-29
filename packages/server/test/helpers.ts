import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { openDb } from "../src/db.ts";
import { Game } from "../src/game.ts";
import { buildApp } from "../src/app.ts";

export const SID = "default";
export const DM_KEY = "dm-secret";
export const AI_DM_KEY = "ai-dm-secret";

export interface Ctx {
  app: FastifyInstance;
  game: Game;
  inviteCode: string;
  /** Sends an authenticated JSON request and returns status + parsed body. */
  call: (
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
    path: string,
    opts?: { token?: string; body?: unknown },
  ) => Promise<{ status: number; body: any }>;
  join: (name: string) => Promise<{ id: string; token: string }>;
}

export async function setup(): Promise<Ctx> {
  const game = new Game(openDb(":memory:"));
  const { inviteCode } = game.ensureSession(SID, "Test");
  game.ensureDm(SID, "Human DM", DM_KEY);
  game.ensureDm(SID, "AI DM", AI_DM_KEY);
  const dataDir = mkdtempSync(join(tmpdir(), "onlinednd-test-"));
  const app = await buildApp({ game, dataDir, publicUrl: "http://play.test" });

  const call: Ctx["call"] = async (method, path, opts = {}) => {
    const token = opts.token === undefined ? DM_KEY : opts.token;
    const res = await app.inject({
      method,
      url: `/api/sessions/${SID}${path}`,
      headers: token ? { authorization: `Bearer ${token}` } : {},
      ...(opts.body !== undefined ? { payload: opts.body as object } : {}),
    });
    return { status: res.statusCode, body: res.body ? res.json() : null };
  };

  const joinFn: Ctx["join"] = async (name) => {
    const res = await call("POST", "/join", { token: "", body: { name, inviteCode } });
    return { id: res.body.player.id, token: res.body.authToken };
  };

  return { app, game, inviteCode, call, join: joinFn };
}
