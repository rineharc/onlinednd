import { existsSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import multipart from "@fastify/multipart";
import fastifyStatic from "@fastify/static";
import websocket from "@fastify/websocket";
import { ZodError } from "zod";
import { GameError, type Game } from "./game.ts";
import { registerApi } from "./routes/api.ts";
import { registerWs } from "./routes/ws.ts";
import { registerMcp } from "./routes/mcp.ts";

const STATUS: Record<GameError["code"], number> = {
  invalid: 400,
  unauthorized: 401,
  forbidden: 403,
  not_found: 404,
};

export interface AppOptions {
  game: Game;
  dataDir: string;
  logger?: boolean;
  maxUploadBytes?: number;
  /** Base URL players use, for invite links. */
  publicUrl?: string;
  /** Built player web app (packages/web/dist). Served at / if it exists. */
  webDir?: string;
}

export async function buildApp(opts: AppOptions): Promise<FastifyInstance> {
  const app = Fastify({ logger: opts.logger ?? false });
  const uploadsDir = resolve(join(opts.dataDir, "uploads"));
  mkdirSync(uploadsDir, { recursive: true });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof GameError) {
      return reply.code(STATUS[err.code]).send({ error: err.code, message: err.message });
    }
    if (err instanceof ZodError) {
      return reply.code(400).send({
        error: "invalid",
        message: err.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "),
      });
    }
    const status = (err as { statusCode?: number }).statusCode ?? 500;
    if (status >= 500) req.log.error(err);
    return reply
      .code(status)
      .send({ error: "error", message: status >= 500 ? "internal error" : (err as Error).message });
  });

  await app.register(websocket);
  await app.register(multipart, {
    limits: { fileSize: opts.maxUploadBytes ?? 20 * 1024 * 1024, files: 1 },
  });
  await app.register(fastifyStatic, { root: uploadsDir, prefix: "/uploads/" });

  if (opts.webDir && existsSync(join(opts.webDir, "index.html"))) {
    await app.register(fastifyStatic, {
      root: resolve(opts.webDir),
      prefix: "/",
      decorateReply: false,
    });
  }

  const publicUrl = (opts.publicUrl ?? "").replace(/\/$/, "");
  const inviteInfo = (sessionId: string) => {
    const inviteCode = opts.game.inviteCode(sessionId);
    const query = new URLSearchParams({ session: sessionId, invite: inviteCode });
    return { inviteCode, url: `${publicUrl}/?${query}` };
  };

  registerApi(app, opts.game, uploadsDir, inviteInfo);
  registerMcp(app, opts.game, inviteInfo);
  registerWs(app, opts.game);
  return app;
}
