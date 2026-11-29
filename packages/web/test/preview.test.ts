import { test } from "node:test";
import assert from "node:assert/strict";
import type { GameEvent, GameEventData, GameMap, Token } from "@onlinednd/shared";
import { applyEvent, nextTokenName, type BoardData } from "../src/preview.ts";

const map: GameMap = {
  id: "map_1", sessionId: "s", name: "Prep", imageUrl: null, gridWidth: 10, gridHeight: 10, cellPx: 70, offsetX: 0, offsetY: 0,
};
const tok = (id: string, over: Partial<Token> = {}): Token => ({
  id, sessionId: "s", mapId: "map_1", name: id, imageUrl: null, color: "#000000", x: 0, y: 0, size: 1,
  ownerPlayerId: null, hidden: false, ...over,
});
let seq = 0;
const ev = (data: GameEventData): GameEvent => ({
  ...data, seq: ++seq, sessionId: "s", ts: "2026-01-01T00:00:00Z", actor: { kind: "dm", dmId: "dm_1", name: "AI DM" },
});
const board = (): BoardData => ({ map, tokens: { a: tok("a") } });

test("token events on the previewed map update it; other maps are ignored", () => {
  let b: BoardData | null = board();
  b = applyEvent(b, ev({ type: "token_added", token: tok("b", { x: 3 }) }));
  b = applyEvent(b!, ev({ type: "token_moved", token: tok("a", { x: 5, y: 5 }), from: { x: 0, y: 0 }, to: { x: 5, y: 5 } }));
  b = applyEvent(b!, ev({ type: "token_added", token: tok("c", { mapId: "map_2" }) }));
  assert.deepEqual(Object.keys(b!.tokens).sort(), ["a", "b"]);
  assert.equal(b!.tokens.a!.x, 5);
});

test("replaying an event is harmless", () => {
  const e = ev({ type: "token_moved", token: tok("a", { x: 2 }), from: { x: 0, y: 0 }, to: { x: 2, y: 0 } });
  const once = applyEvent(board(), e)!;
  assert.deepEqual(applyEvent(once, e), once);
  const rm = ev({ type: "token_removed", token: tok("a") });
  const removed = applyEvent(board(), rm)!;
  assert.deepEqual(applyEvent(removed, rm), removed);
});

test("map edits apply and deleting the map ends the preview", () => {
  const b = applyEvent(board(), ev({ type: "map_updated", map: { ...map, cellPx: 90 }, changed: ["cellPx"] }));
  assert.equal(b!.map.cellPx, 90);
  assert.equal(applyEvent(board(), ev({ type: "map_deleted", map })), null);
  assert.ok(applyEvent(board(), ev({ type: "map_deleted", map: { ...map, id: "map_2" } })));
});

test("nextTokenName numbers duplicates", () => {
  assert.equal(nextTokenName("Goblin", []), "Goblin");
  assert.equal(nextTokenName("Goblin", ["Goblin"]), "Goblin 2");
  assert.equal(nextTokenName(" Goblin ", ["Goblin", "Goblin 2", "Goblin 4"]), "Goblin 3");
});
