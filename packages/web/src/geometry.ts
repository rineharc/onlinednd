import type { GameMap } from "@onlinednd/shared";

export interface Cell {
  x: number;
  y: number;
}

/** Top-left pixel of a grid cell, in map-image coordinates. */
export function cellToPx(map: GameMap, cell: Cell): { x: number; y: number } {
  return { x: map.offsetX + cell.x * map.cellPx, y: map.offsetY + cell.y * map.cellPx };
}

/** The cell containing a pixel, or null if the pixel is off the grid. */
export function pxToCell(map: GameMap, px: { x: number; y: number }): Cell | null {
  const x = Math.floor((px.x - map.offsetX) / map.cellPx);
  const y = Math.floor((px.y - map.offsetY) / map.cellPx);
  if (x < 0 || y < 0 || x >= map.gridWidth || y >= map.gridHeight) return null;
  return { x, y };
}

/**
 * Nearest legal top-left cell for a token of the given size whose top-left
 * corner was dropped at px. Rounds to the nearest cell and keeps the whole
 * token inside the grid.
 */
export function snapToCell(map: GameMap, px: { x: number; y: number }, size: number): Cell {
  const clamp = (v: number, max: number) => Math.min(Math.max(v, 0), max);
  return {
    x: clamp(Math.round((px.x - map.offsetX) / map.cellPx), map.gridWidth - size),
    y: clamp(Math.round((px.y - map.offsetY) / map.cellPx), map.gridHeight - size),
  };
}

/** Top-left cell for placing a token of this size at the clicked cell, kept on the grid. */
export function placementCell(map: GameMap, clicked: Cell, size: number): Cell {
  return {
    x: Math.min(Math.max(clicked.x, 0), map.gridWidth - size),
    y: Math.min(Math.max(clicked.y, 0), map.gridHeight - size),
  };
}

/** Pixel size of the area covered by the grid. */
export function gridPx(map: GameMap): { width: number; height: number } {
  return { width: map.gridWidth * map.cellPx, height: map.gridHeight * map.cellPx };
}

/** Scale and offset that fit a world rectangle inside a viewport, with padding. */
export function fitView(
  world: { width: number; height: number },
  view: { width: number; height: number },
  padding = 24,
): { scale: number; x: number; y: number } {
  const scale = Math.min(
    (view.width - padding * 2) / world.width,
    (view.height - padding * 2) / world.height,
  );
  const s = Math.max(scale, 0.05);
  return { scale: s, x: (view.width - world.width * s) / 2, y: (view.height - world.height * s) / 2 };
}

/** Up to two initials for a token label: "Goblin Archer" → "GA". */
export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  if (words.length === 1) return words[0]!.slice(0, 2).toUpperCase();
  return (words[0]![0]! + words[1]![0]!).toUpperCase();
}
