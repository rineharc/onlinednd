import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import WebSocket from "ws";
import type { ServerMessage } from "@onlinednd/shared";
import { setup, DM_KEY, SID, type Ctx } from "./helpers.ts";

let ctx: Ctx;
let base: string;
const sockets: WebSocket[] = [];

beforeEach(async () => {
  ctx = await setup();
  await ctx.app.listen({ port: 0, host: "127.0.0.1" });
  const addr = ctx.app.server.address();
  if (!addr || typeof addr === "string") throw new Error("no address");
  base = `ws://127.0.0.1:${addr.port}`;
});
afterEach(async () => {
  for (const s of sockets.splice(0)) s.terminate();
  await ctx.app.close();
});

/** Opens a socket and collects every message it receives. */
function connect(token: string) {
  const ws = new WebSocket(`${base}/ws/sessions/${SID}?token=${encodeURIComponent(token)}`);
  sockets.push(ws);
  const inbox: ServerMessage[] = [];
  const waiters: Array<() => void> = [];
  ws.on("message", (raw) => {
    inbox.push(JSON.parse(raw.toString()));
    waiters.splice(0).forEach((w) => w());
  });
  /** Resolves with the first not-yet-consumed message matching the predicate. */
  async function next<T extends ServerMessage["type"]>(type: T, timeoutMs = 2000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const i = inbox.findIndex((m) => m.type === type);
      if (i >= 0) return inbox.splice(i, 1)[0] as Extract<ServerMessage, { type: T }>;
      const left = deadline - Date.now();
      if (left <= 0) throw new Error(`timed out waiting for ${type}`);
      await new Promise<void>((r) => {
        waiters.push(r);
        setTimeout(r, left);
      });
    }
  }
  const closed = new Promise<number>((r) => ws.on("close", (code) => r(code)));
  return { ws, inbox, next, closed, send: (m: object) => ws.send(JSON.stringify(m)) };
}

async function board(ownerId: string) {
  const map = await ctx.call("POST", "/maps", { body: { name: "Cave", gridWidth: 10, gridHeight: 10 } });
  await ctx.call("PUT", "/active-map", { body: { mapId: map.body.id } });
  const mine = await ctx.call("POST", "/tokens", {
    body: { mapId: map.body.id, name: "Ann's PC", x: 0, y: 0, ownerPlayerId: ownerId },
  });
  const goblin = await ctx.call("POST", "/tokens", {
    body: { mapId: map.body.id, name: "Goblin", x: 5, y: 5 },
  });
  return { mapId: map.body.id as string, mine: mine.body.id as string, goblin: goblin.body.id as string };
}

test("bad credentials close the socket with 4001", async () => {
  const c = connect("nope");
  assert.equal(await c.closed, 4001);
});

test("a client gets a snapshot on connect", async () => {
  const ann = await ctx.join("Ann");
  const { mine } = await board(ann.id);
  const c = connect(ann.token);
  const snap = await c.next("snapshot");
  assert.equal(snap.you.kind, "player");
  assert.deepEqual(snap.tokens.map((t) => t.id).sort(), [mine, (snap.tokens.find((t) => t.name === "Goblin"))!.id].sort());
});

test("a player's move is broadcast to everyone", async () => {
  const ann = await ctx.join("Ann");
  const bob = await ctx.join("Bob");
  const { mine } = await board(ann.id);
  const a = connect(ann.token);
  const b = connect(bob.token);
  const d = connect(DM_KEY);
  await Promise.all([a.next("snapshot"), b.next("snapshot"), d.next("snapshot")]);

  a.send({ type: "move_token", tokenId: mine, x: 2, y: 3, requestId: "r1" });
  for (const c of [a, b, d]) {
    const up = await c.next("token_upsert");
    assert.equal(up.token.id, mine);
    assert.deepEqual([up.token.x, up.token.y], [2, 3]);
  }
});

test("an illegal move is rejected with the authoritative position", async () => {
  const ann = await ctx.join("Ann");
  const { goblin } = await board(ann.id);
  const a = connect(ann.token);
  await a.next("snapshot");
  a.send({ type: "move_token", tokenId: goblin, x: 1, y: 1, requestId: "r2" });
  const rej = await a.next("move_rejected");
  assert.equal(rej.requestId, "r2");
  assert.equal(rej.tokenId, goblin);
  assert.deepEqual([rej.token?.x, rej.token?.y], [5, 5]);
});

test("DM REST moves reach player sockets", async () => {
  const ann = await ctx.join("Ann");
  const { goblin } = await board(ann.id);
  const a = connect(ann.token);
  await a.next("snapshot");
  await ctx.call("PUT", `/tokens/${goblin}/position`, { body: { x: 4, y: 4 } });
  const up = await a.next("token_upsert");
  assert.equal(up.token.id, goblin);
});

test("hiding a token removes it from player screens but not the DM's", async () => {
  const ann = await ctx.join("Ann");
  const { goblin } = await board(ann.id);
  const a = connect(ann.token);
  const d = connect(DM_KEY);
  await Promise.all([a.next("snapshot"), d.next("snapshot")]);

  await ctx.call("PATCH", `/tokens/${goblin}`, { body: { hidden: true } });
  assert.equal((await a.next("token_removed")).tokenId, goblin);
  assert.equal((await d.next("token_upsert")).token.hidden, true);

  // Moving a hidden token tells the DM but not players.
  await ctx.call("PUT", `/tokens/${goblin}/position`, { body: { x: 6, y: 6 } });
  await d.next("token_upsert");
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(a.inbox.filter((m) => m.type === "token_upsert").length, 0);

  // Revealing it shows it to players again.
  await ctx.call("PATCH", `/tokens/${goblin}`, { body: { hidden: false } });
  assert.equal((await a.next("token_upsert")).token.id, goblin);
});

test("changing the active map sends everyone a new snapshot", async () => {
  const ann = await ctx.join("Ann");
  await board(ann.id);
  const a = connect(ann.token);
  await a.next("snapshot");
  const town = await ctx.call("POST", "/maps", { body: { name: "Town", gridWidth: 4, gridHeight: 4 } });
  await ctx.call("PUT", "/active-map", { body: { mapId: town.body.id } });
  const snap = await a.next("snapshot");
  assert.equal(snap.map?.name, "Town");
  assert.equal(snap.tokens.length, 0);
});

test("editing the active map sends a new snapshot; deleting it clears the board", async () => {
  const ann = await ctx.join("Ann");
  const { mapId } = await board(ann.id);
  const a = connect(ann.token);
  await a.next("snapshot");
  await ctx.call("PATCH", `/maps/${mapId}`, { body: { cellPx: 90 } });
  assert.equal((await a.next("snapshot")).map?.cellPx, 90);
  await ctx.call("DELETE", `/maps/${mapId}`);
  const snap = await a.next("snapshot");
  assert.equal(snap.map, null);
  assert.equal(snap.tokens.length, 0);
});

test("DM sockets receive every event; player sockets do not", async () => {
  const ann = await ctx.join("Ann");
  const { goblin } = await board(ann.id);
  const a = connect(ann.token);
  const d = connect(DM_KEY);
  await Promise.all([a.next("snapshot"), d.next("snapshot")]);
  await ctx.call("PATCH", `/tokens/${goblin}`, { body: { hidden: true } });
  const ev = await d.next("event");
  assert.equal(ev.event.type, "token_updated");
  assert.equal(ev.event.actor.kind, "dm");
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(a.inbox.filter((m) => m.type === "event").length, 0);
});
