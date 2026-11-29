import { createWriteStream } from "node:fs";
import { unlink } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import {
  CreateMapInput,
  CreateTokenInput,
  JoinInput,
  SetActiveMapInput,
  UpdateMapInput,
  UpdateTokenInput,
  type DmViewer,
  type Viewer,
} from "@onlinednd/shared";
import { GameError, type Game } from "../game.ts";

type SessionParams = { sid: string };
type TokenParams = { sid: string; tid: string };
type MapParams = { sid: string; mid: string };

const Position = z.object({ x: z.number().int().min(0), y: z.number().int().min(0) });

const Bool = z
  .enum(["true", "false", "1", "0"])
  .default("false")
  .transform((v) => v === "true" || v === "1");

const EventsQuery = z.object({
  since: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(500).default(100),
  excludeDm: Bool,
  /** Leave out the caller's own actions (but keep other DMs' actions). */
  excludeSelf: Bool,
  /** Return the last N events instead (ignores the other options). */
  tail: z.coerce.number().int().min(1).max(500).optional(),
  /** Seconds to wait for a new event before returning an empty list. */
  wait: z.coerce.number().min(0).max(50).default(0),
});

const IMAGE_TYPES: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/svg+xml": "svg",
};

export function bearer(req: FastifyRequest): string | undefined {
  const h = req.headers.authorization;
  return h?.startsWith("Bearer ") ? h.slice(7).trim() : undefined;
}

export function registerApi(
  app: FastifyInstance,
  game: Game,
  uploadsDir: string,
  inviteInfo: (sessionId: string) => { inviteCode: string; url: string },
): void {
  const viewer = (req: FastifyRequest<{ Params: SessionParams }>): Viewer =>
    game.authenticate(req.params.sid, bearer(req));

  const dm = (req: FastifyRequest<{ Params: SessionParams }>): DmViewer => {
    const v = viewer(req);
    if (v.kind !== "dm") throw new GameError("forbidden", "DM only");
    return v;
  };

  app.get("/api/health", async () => ({ ok: true }));

  // --- Players --------------------------------------------------------------

  app.post<{ Params: SessionParams }>("/api/sessions/:sid/join", async (req, reply) => {
    const input = JoinInput.parse(req.body);
    const result = game.join(req.params.sid, input.name, input.inviteCode);
    return reply.code(201).send(result);
  });

  app.get<{ Params: SessionParams }>("/api/sessions/:sid/players", async (req) => {
    viewer(req);
    return game.listPlayers(req.params.sid);
  });

  app.get<{ Params: SessionParams }>("/api/sessions/:sid/invite", async (req) => {
    dm(req);
    return inviteInfo(req.params.sid);
  });

  // --- Board state (DM or player) --------------------------------------------

  app.get<{ Params: SessionParams }>("/api/sessions/:sid/state", async (req) => {
    return game.snapshot(req.params.sid, viewer(req));
  });

  app.put<{ Params: TokenParams }>("/api/sessions/:sid/tokens/:tid/position", async (req) => {
    const { x, y } = Position.parse(req.body);
    return game.moveToken(req.params.sid, viewer(req), req.params.tid, x, y);
  });

  // --- Maps (DM) ------------------------------------------------------------

  app.get<{ Params: SessionParams }>("/api/sessions/:sid/maps", async (req) => {
    dm(req);
    return game.listMaps(req.params.sid);
  });

  app.post<{ Params: SessionParams }>("/api/sessions/:sid/maps", async (req, reply) => {
    const map = game.createMap(req.params.sid, dm(req), CreateMapInput.parse(req.body));
    return reply.code(201).send(map);
  });

  app.get<{ Params: MapParams }>("/api/sessions/:sid/maps/:mid", async (req) => {
    dm(req);
    const map = game.getMap(req.params.sid, req.params.mid);
    return { ...map, tokens: game.listTokens(req.params.sid, map.id) };
  });

  app.patch<{ Params: MapParams }>("/api/sessions/:sid/maps/:mid", async (req) => {
    const by = dm(req);
    return game.updateMap(req.params.sid, by, req.params.mid, UpdateMapInput.parse(req.body));
  });

  app.delete<{ Params: MapParams }>("/api/sessions/:sid/maps/:mid", async (req, reply) => {
    game.deleteMap(req.params.sid, dm(req), req.params.mid);
    return reply.code(204).send();
  });

  app.put<{ Params: SessionParams }>("/api/sessions/:sid/active-map", async (req) => {
    const by = dm(req);
    const { mapId } = SetActiveMapInput.parse(req.body);
    return game.setActiveMap(req.params.sid, by, mapId);
  });

  // --- Tokens (DM) ----------------------------------------------------------

  app.get<{ Params: SessionParams; Querystring: { mapId?: string } }>(
    "/api/sessions/:sid/tokens",
    async (req) => {
      dm(req);
      return game.listTokens(req.params.sid, req.query.mapId);
    },
  );

  app.post<{ Params: SessionParams }>("/api/sessions/:sid/tokens", async (req, reply) => {
    const token = game.createToken(req.params.sid, dm(req), CreateTokenInput.parse(req.body));
    return reply.code(201).send(token);
  });

  app.patch<{ Params: TokenParams }>("/api/sessions/:sid/tokens/:tid", async (req) => {
    const by = dm(req);
    return game.updateToken(req.params.sid, by, req.params.tid, UpdateTokenInput.parse(req.body));
  });

  app.delete<{ Params: TokenParams }>("/api/sessions/:sid/tokens/:tid", async (req, reply) => {
    game.removeToken(req.params.sid, dm(req), req.params.tid);
    return reply.code(204).send();
  });

  // --- Event log (DM) -------------------------------------------------------

  app.get<{ Params: SessionParams }>("/api/sessions/:sid/events", async (req) => {
    const by = dm(req);
    const q = EventsQuery.parse(req.query);
    if (q.tail) {
      const events = game.recentEvents(req.params.sid, q.tail);
      return { events, cursor: events.at(-1)?.seq ?? 0 };
    }
    const query = {
      since: q.since,
      limit: q.limit,
      excludeDm: q.excludeDm,
      ...(q.excludeSelf ? { excludeActorId: by.dm.id } : {}),
    };
    const abort = new AbortController();
    req.raw.once("close", () => abort.abort());
    const events = await game.waitForEvents(req.params.sid, query, q.wait * 1000, abort.signal);
    const cursor = events.at(-1)?.seq ?? Math.max(q.since, 0);
    return { events, cursor };
  });

  // --- Uploads (DM) ---------------------------------------------------------

  app.post<{ Params: SessionParams }>("/api/sessions/:sid/uploads", async (req, reply) => {
    dm(req);
    const file = await req.file();
    if (!file) throw new GameError("invalid", "no file uploaded");
    const ext = IMAGE_TYPES[file.mimetype];
    if (!ext) throw new GameError("invalid", `unsupported image type ${file.mimetype}`);
    const name = `${randomBytes(8).toString("hex")}.${ext}`;
    const path = join(uploadsDir, name);
    await pipeline(file.file, createWriteStream(path));
    if (file.file.truncated) {
      await unlink(path);
      throw new GameError("invalid", "file too large");
    }
    return reply.code(201).send({ url: `/uploads/${name}` });
  });
}
