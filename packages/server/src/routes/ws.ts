import type { FastifyInstance } from "fastify";
import type { WebSocket } from "ws";
import {
  ClientMessage,
  type GameEvent,
  type ServerMessage,
  type Viewer,
} from "@onlinednd/shared";
import { GameError, type Game } from "../game.ts";

interface Client {
  sessionId: string;
  viewer: Viewer;
  socket: WebSocket;
}

/** Close codes in the 4000-4999 range are application-defined. */
const CLOSE_UNAUTHORIZED = 4001;
const CLOSE_NOT_FOUND = 4004;

function send(socket: WebSocket, msg: ServerMessage): void {
  if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(msg));
}

/**
 * Translates a game event into what one client should receive. Players never
 * learn about hidden tokens, and clients only hear about the active map.
 */
function messageFor(
  game: Game,
  client: Client,
  e: GameEvent,
  activeMapId: string | null,
): ServerMessage | null {
  const isDm = client.viewer.kind === "dm";
  switch (e.type) {
    case "player_joined":
      return { type: "player_joined", player: e.player };
    case "active_map_changed":
      return game.snapshot(client.sessionId, client.viewer);
    case "map_updated":
      // A change to the map on screen (e.g. grid alignment) redraws everything.
      return e.map.id === activeMapId ? game.snapshot(client.sessionId, client.viewer) : null;
    case "map_created":
    case "map_deleted":
      // Deleting the active map also records active_map_changed.
      return null;
    case "token_added":
    case "token_moved":
    case "token_updated": {
      if (e.token.mapId !== activeMapId) return null;
      if (!isDm && e.token.hidden) {
        // A token that was just hidden must disappear from player screens.
        return e.type === "token_updated" && e.changed.includes("hidden")
          ? { type: "token_removed", tokenId: e.token.id }
          : null;
      }
      return { type: "token_upsert", token: e.token };
    }
    case "token_removed":
      if (e.token.mapId !== activeMapId || (!isDm && e.token.hidden)) return null;
      return { type: "token_removed", tokenId: e.token.id };
  }
}

export function registerWs(app: FastifyInstance, game: Game): void {
  const clients = new Set<Client>();

  const unsubscribe = game.onEvent((e) => {
    let activeMapId: string | null;
    try {
      activeMapId = game.getSession(e.sessionId).activeMapId;
    } catch {
      return;
    }
    for (const client of clients) {
      if (client.sessionId !== e.sessionId) continue;
      if (client.viewer.kind === "dm") send(client.socket, { type: "event", event: e });
      const msg = messageFor(game, client, e, activeMapId);
      if (msg) send(client.socket, msg);
    }
  });
  app.addHook("onClose", async () => unsubscribe());

  app.get<{ Params: { sid: string }; Querystring: { token?: string } }>(
    "/ws/sessions/:sid",
    { websocket: true },
    (socket, req) => {
      const sessionId = req.params.sid;
      let viewer: Viewer;
      try {
        // Browsers can't set headers on WebSocket requests, so the
        // credential comes in the query string.
        viewer = game.authenticate(sessionId, req.query.token);
      } catch (err) {
        const notFound = err instanceof GameError && err.code === "not_found";
        socket.close(notFound ? CLOSE_NOT_FOUND : CLOSE_UNAUTHORIZED, (err as Error).message);
        return;
      }

      const client: Client = { sessionId, viewer, socket };
      clients.add(client);
      socket.on("close", () => clients.delete(client));
      send(socket, game.snapshot(sessionId, viewer));

      socket.on("message", (raw) => {
        let data: unknown;
        try {
          data = JSON.parse(raw.toString());
        } catch {
          send(socket, { type: "error", message: "invalid JSON" });
          return;
        }
        const parsed = ClientMessage.safeParse(data);
        if (!parsed.success) {
          send(socket, { type: "error", message: parsed.error.issues[0]?.message ?? "invalid message" });
          return;
        }
        const msg = parsed.data;
        switch (msg.type) {
          case "ping":
            send(socket, { type: "pong" });
            return;
          case "move_token":
            try {
              // Success is announced to everyone, including this client, as
              // a token_upsert via the event bus.
              game.moveToken(sessionId, viewer, msg.tokenId, msg.x, msg.y);
            } catch (err) {
              let token;
              try {
                token = game.getToken(sessionId, msg.tokenId);
                if (viewer.kind === "player" && token.hidden) token = undefined;
              } catch {
                token = undefined;
              }
              send(socket, {
                type: "move_rejected",
                requestId: msg.requestId,
                tokenId: msg.tokenId,
                reason: err instanceof GameError ? err.message : "internal error",
                ...(token ? { token } : {}),
              });
              if (!(err instanceof GameError)) req.log.error(err);
            }
            return;
        }
      });
    },
  );
}
