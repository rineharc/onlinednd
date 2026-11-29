/**
 * Plain-text views of the game for the AI DM. Models reason more reliably over
 * a compact text description than over JSON or a picture, so the MCP tools
 * return these.
 */
import type { GameEvent, GameMap, Player, Token } from "@onlinednd/shared";
import { describeEvent, describeMap } from "@onlinednd/shared/describe";

export { describeEvent, describeMap };

export const COORDS_NOTE =
  "Coordinates are (x, y) grid cells: x = column from the left, y = row from the top, both starting at 0. " +
  "A token's position is its top-left cell; a size-2 token at (3, 4) covers (3..4, 4..5). " +
  "One cell is 5 ft; 5e distance between cells is max(|dx|, |dy|) × 5 ft.";

/** Largest grid drawn as ASCII; bigger maps get the token list only. */
export const MAX_ASCII_CELLS = 60;

const LABELS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

const pos = (x: number, y: number) => `(${x}, ${y})`;

export function describeToken(t: Token, players: Map<string, Player>): string {
  const owner = t.ownerPlayerId
    ? `owner ${players.get(t.ownerPlayerId)?.name ?? "?"} (${t.ownerPlayerId})`
    : "DM-controlled";
  const covers =
    t.size > 1 ? `, size ${t.size} (covers ${pos(t.x, t.y)}..${pos(t.x + t.size - 1, t.y + t.size - 1)})` : "";
  return `"${t.name}" (${t.id}) at ${pos(t.x, t.y)}${covers}, ${owner}` +
    (t.hidden ? ", HIDDEN from players" : "");
}

/**
 * ASCII picture of the grid with a letter per token. Each row starts with its
 * y; the header gives x (tens digit on the first line when wider than 10).
 */
export function asciiGrid(map: GameMap, tokens: Token[], labels: Map<string, string>): string {
  const cells: string[][] = Array.from({ length: map.gridHeight }, () =>
    Array.from({ length: map.gridWidth }, () => "."),
  );
  for (const t of tokens) {
    const label = labels.get(t.id) ?? "#";
    for (let dy = 0; dy < t.size; dy++) {
      for (let dx = 0; dx < t.size; dx++) {
        const row = cells[t.y + dy];
        if (!row || t.x + dx >= map.gridWidth) continue;
        row[t.x + dx] = row[t.x + dx] === "." ? label : "*";
      }
    }
  }
  const pad = String(map.gridHeight - 1).length;
  const lines: string[] = [];
  if (map.gridWidth > 10) {
    const tens = Array.from({ length: map.gridWidth }, (_, x) => (x >= 10 ? String(Math.floor(x / 10) % 10) : " "));
    lines.push(`${" ".repeat(pad)}  ${tens.join(" ")}`);
  }
  lines.push(`${" ".repeat(pad)}  ${Array.from({ length: map.gridWidth }, (_, x) => x % 10).join(" ")}`);
  cells.forEach((row, y) => lines.push(`${String(y).padStart(pad)}  ${row.join(" ")}`));
  return lines.join("\n");
}

export interface BoardView {
  map: GameMap | null;
  isActive: boolean;
  tokens: Token[];
  players: Player[];
  otherMaps: GameMap[];
}

export function describeBoard(view: BoardView, includeGrid: boolean): string {
  const players = new Map(view.players.map((p) => [p.id, p]));
  const out: string[] = [];

  if (!view.map) {
    out.push("No map is active. Players see an empty screen until you create one or set one active.");
  } else {
    out.push(`${view.isActive ? "Active map" : "Map (not active)"}: ${describeMap(view.map)}`);
    out.push(COORDS_NOTE);
    out.push("");
    const labels = new Map(view.tokens.map((t, i) => [t.id, LABELS[i] ?? "#"]));
    if (view.tokens.length === 0) {
      out.push("Tokens: none");
    } else {
      out.push(`Tokens (${view.tokens.length}):`);
      for (const t of view.tokens) out.push(`  [${labels.get(t.id)}] ${describeToken(t, players)}`);
    }
    const big = view.map.gridWidth > MAX_ASCII_CELLS || view.map.gridHeight > MAX_ASCII_CELLS;
    if (includeGrid && !big) {
      out.push("");
      out.push("Grid (letters are tokens from the list above, * = overlapping tokens):");
      out.push(asciiGrid(view.map, view.tokens, labels));
    } else if (includeGrid && big) {
      out.push("");
      out.push(`(Grid picture omitted: maps larger than ${MAX_ASCII_CELLS} cells per side are listed only.)`);
    }
  }

  out.push("");
  out.push(
    view.players.length === 0
      ? "Players: none have joined yet"
      : `Players (${view.players.length}): ${view.players.map((p) => `${p.name} (${p.id})`).join(", ")}`,
  );
  if (view.otherMaps.length > 0) {
    out.push(`Other maps: ${view.otherMaps.map((m) => `"${m.name}" (${m.id})`).join(", ")}`);
  }
  return out.join("\n");
}

export function describeEvents(events: GameEvent[], cursor: number, more: boolean): string {
  if (events.length === 0) return `No new events. (cursor ${cursor})`;
  return [
    ...events.map(describeEvent),
    more ? `(more events remain: call again to continue; cursor ${cursor})` : `(cursor ${cursor})`,
  ].join("\n");
}
