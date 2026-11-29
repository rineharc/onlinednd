/**
 * Human-readable descriptions of game events, shared by the AI DM's MCP tools
 * and the human DM's activity feed so both read the same wording.
 * Type-only imports: safe to bundle in the web app without zod.
 */
import type { GameEvent, GameMap, Token } from "./index.ts";

const pos = (x: number, y: number) => `(${x}, ${y})`;

export function describeMap(map: GameMap): string {
  return `"${map.name}" (${map.id}): ${map.gridWidth} columns × ${map.gridHeight} rows` +
    (map.imageUrl ? `, image ${map.imageUrl}` : ", plain grid (no image)");
}

export function who(e: GameEvent): string {
  switch (e.actor.kind) {
    case "dm":
      return `${e.actor.name} (DM)`;
    case "player":
      return `${e.actor.name} (player)`;
    case "system":
      return "system";
  }
}

/** One line per event, e.g. `#12 Ann (player) moved "Ann" (tok_1) from (2, 2) to (5, 4)`. */
export function describeEvent(e: GameEvent): string {
  const head = `#${e.seq} ${e.ts.slice(11, 19)} ${who(e)}`;
  const tok = (t: Token) => `"${t.name}" (${t.id})`;
  switch (e.type) {
    case "player_joined":
      return `${head} joined the game as player ${e.player.id}`;
    case "map_created":
      return `${head} created map ${describeMap(e.map)}`;
    case "map_updated":
      return `${head} changed ${e.changed.join(", ")} of map "${e.map.name}" (${e.map.id})`;
    case "map_deleted":
      return `${head} deleted map "${e.map.name}" (${e.map.id})`;
    case "active_map_changed":
      if (!e.mapId) return `${head} cleared the active map`;
      return e.mapName
        ? `${head} showed map "${e.mapName}" (${e.mapId}) to players`
        : `${head} made map ${e.mapId} active`;
    case "token_added":
      return `${head} added token ${tok(e.token)} at ${pos(e.token.x, e.token.y)} on map ${e.token.mapId}` +
        (e.token.hidden ? " (hidden)" : "");
    case "token_moved":
      return `${head} moved ${tok(e.token)} from ${pos(e.from.x, e.from.y)} to ${pos(e.to.x, e.to.y)}`;
    case "token_updated": {
      const details = e.changed.map((k) => {
        const v = (e.token as Record<string, unknown>)[k];
        return `${k}=${v === null ? "none" : String(v)}`;
      });
      return `${head} updated ${tok(e.token)}: ${details.join(", ")}`;
    }
    case "token_removed":
      return `${head} removed token ${tok(e.token)}`;
  }
}
