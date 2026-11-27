import { test } from "node:test";
import assert from "node:assert/strict";
import type { GameMap } from "@onlinednd/shared";
import { cellToPx, fitView, initials, pxToCell, snapToCell } from "../src/geometry.ts";

const map: GameMap = {
  id: "m",
  sessionId: "s",
  name: "Cave",
  imageUrl: null,
  gridWidth: 10,
  gridHeight: 8,
  cellPx: 50,
  offsetX: 20,
  offsetY: 10,
};

test("cell and pixel conversion respects the grid offset", () => {
  assert.deepEqual(cellToPx(map, { x: 2, y: 3 }), { x: 120, y: 160 });
  assert.deepEqual(pxToCell(map, { x: 120, y: 160 }), { x: 2, y: 3 });
  assert.deepEqual(pxToCell(map, { x: 169, y: 209 }), { x: 2, y: 3 });
  assert.equal(pxToCell(map, { x: 19, y: 50 }), null);
  assert.equal(pxToCell(map, { x: 20 + 500, y: 50 }), null);
});

test("snapping rounds to the nearest cell", () => {
  assert.deepEqual(snapToCell(map, { x: 120 + 24, y: 160 + 26 }, 1), { x: 2, y: 4 });
});

test("snapping keeps the whole token on the grid", () => {
  assert.deepEqual(snapToCell(map, { x: -300, y: -300 }, 1), { x: 0, y: 0 });
  assert.deepEqual(snapToCell(map, { x: 5000, y: 5000 }, 1), { x: 9, y: 7 });
  assert.deepEqual(snapToCell(map, { x: 5000, y: 5000 }, 3), { x: 7, y: 5 });
});

test("fitView centres the world inside the viewport", () => {
  const v = fitView({ width: 1000, height: 500 }, { width: 548, height: 548 }, 24);
  assert.equal(v.scale, 0.5);
  assert.equal(v.x, 24);
  assert.equal(v.y, 149);
});

test("initials", () => {
  assert.equal(initials("Goblin Archer"), "GA");
  assert.equal(initials("thorin"), "TH");
  assert.equal(initials("  "), "?");
});
