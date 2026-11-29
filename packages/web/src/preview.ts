import type { GameEvent, GameMap, Token } from "@onlinednd/shared";

/** A map and its tokens, as shown on a DM's board while previewing it. */
export interface BoardData {
  map: GameMap;
  tokens: Record<string, Token>;
}

/**
 * Applies a live event to a previewed (not active) map. Every case sets
 * state rather than changing it relative to the old state, so applying an
 * event twice is harmless. Returns null if the map was deleted.
 */
export function applyEvent(board: BoardData, e: GameEvent): BoardData | null {
  switch (e.type) {
    case "map_updated":
      return e.map.id === board.map.id ? { ...board, map: e.map } : board;
    case "map_deleted":
      return e.map.id === board.map.id ? null : board;
    case "token_added":
    case "token_moved":
    case "token_updated":
      if (e.token.mapId !== board.map.id) return board;
      return { ...board, tokens: { ...board.tokens, [e.token.id]: e.token } };
    case "token_removed": {
      if (!(e.token.id in board.tokens)) return board;
      const { [e.token.id]: _gone, ...tokens } = board.tokens;
      return { ...board, tokens };
    }
    default:
      return board;
  }
}

/**
 * "Goblin" → "Goblin" if unused on the map, else "Goblin 2", "Goblin 3", ...
 * so placing several of the same creature gives them distinct names.
 */
export function nextTokenName(base: string, existing: Iterable<string>): string {
  const names = new Set(existing);
  const name = base.trim();
  if (!names.has(name)) return name;
  for (let i = 2; ; i++) if (!names.has(`${name} ${i}`)) return `${name} ${i}`;
}
