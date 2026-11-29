import { test } from "node:test";
import assert from "node:assert/strict";
import type { GameMap, Token } from "@onlinednd/shared";
import { asciiGrid, describeBoard } from "../src/format.ts";

const map = (w: number, h: number): GameMap => ({
  id: "map_1", sessionId: "s", name: "M", imageUrl: null, gridWidth: w, gridHeight: h, cellPx: 70, offsetX: 0, offsetY: 0,
});
const tok = (id: string, x: number, y: number, size = 1): Token => ({
  id, sessionId: "s", mapId: "map_1", name: id, imageUrl: null, color: "#000000", x, y, size, ownerPlayerId: null, hidden: false,
});

test("ascii grid labels tokens, marks overlaps and numbers wide maps", () => {
  const t = [tok("a", 0, 0, 2), tok("b", 1, 1), tok("c", 11, 2)];
  const grid = asciiGrid(map(12, 3), t, new Map([["a", "A"], ["b", "B"], ["c", "C"]]));
  assert.equal(
    grid,
    [
      "                       1 1",
      "   0 1 2 3 4 5 6 7 8 9 0 1",
      "0  A A . . . . . . . . . .",
      "1  A * . . . . . . . . . .",
      "2  . . . . . . . . . . . C",
    ].join("\n"),
  );
});

test("large maps skip the picture", () => {
  const out = describeBoard({ map: map(80, 80), isActive: true, tokens: [], players: [], otherMaps: [] }, true);
  assert.match(out, /Grid picture omitted/);
});
