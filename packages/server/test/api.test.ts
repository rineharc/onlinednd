import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { AI_DM_KEY, setup, type Ctx } from "./helpers.ts";

let ctx: Ctx;
beforeEach(async () => {
  ctx = await setup();
});
afterEach(async () => {
  await ctx.app.close();
});

async function mapWithToken(owner: string | null, extra: object = {}) {
  const map = await ctx.call("POST", "/maps", {
    body: { name: "Cave", gridWidth: 10, gridHeight: 8 },
  });
  assert.equal(map.status, 201);
  await ctx.call("PUT", "/active-map", { body: { mapId: map.body.id } });
  const tok = await ctx.call("POST", "/tokens", {
    body: { mapId: map.body.id, name: "Thorin", x: 1, y: 1, ownerPlayerId: owner, ...extra },
  });
  assert.equal(tok.status, 201, JSON.stringify(tok.body));
  return { mapId: map.body.id as string, tokenId: tok.body.id as string };
}

test("requests need valid credentials", async () => {
  assert.equal((await ctx.call("GET", "/state", { token: "" })).status, 401);
  assert.equal((await ctx.call("GET", "/state", { token: "nope" })).status, 401);
  assert.equal((await ctx.call("GET", "/state")).status, 200);
});

test("joining needs the right invite code", async () => {
  const bad = await ctx.call("POST", "/join", {
    token: "",
    body: { name: "Ann", inviteCode: "wrong" },
  });
  assert.equal(bad.status, 403);
  const p = await ctx.join("Ann");
  const state = await ctx.call("GET", "/state", { token: p.token });
  assert.deepEqual(state.body.you, { kind: "player", player: { id: p.id, sessionId: "default", name: "Ann" } });
});

test("players cannot use DM endpoints", async () => {
  const p = await ctx.join("Ann");
  const res = await ctx.call("POST", "/maps", {
    token: p.token,
    body: { name: "X", gridWidth: 5, gridHeight: 5 },
  });
  assert.equal(res.status, 403);
});

test("a player can move their own token but not others'", async () => {
  const ann = await ctx.join("Ann");
  const bob = await ctx.join("Bob");
  const { tokenId } = await mapWithToken(ann.id);

  const ok = await ctx.call("PUT", `/tokens/${tokenId}/position`, {
    token: ann.token,
    body: { x: 3, y: 4 },
  });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.x, 3);
  assert.equal(ok.body.y, 4);

  const no = await ctx.call("PUT", `/tokens/${tokenId}/position`, {
    token: bob.token,
    body: { x: 5, y: 5 },
  });
  assert.equal(no.status, 403);
});

test("the DM can move any token", async () => {
  const ann = await ctx.join("Ann");
  const { tokenId } = await mapWithToken(ann.id);
  const res = await ctx.call("PUT", `/tokens/${tokenId}/position`, { body: { x: 9, y: 7 } });
  assert.equal(res.status, 200);
});

test("moves outside the grid are rejected, accounting for token size", async () => {
  const { tokenId } = await mapWithToken(null, { size: 2 });
  // 10x8 grid: a size-2 token at x=9 would hang off the edge.
  const res = await ctx.call("PUT", `/tokens/${tokenId}/position`, { body: { x: 9, y: 0 } });
  assert.equal(res.status, 400);
  assert.equal((await ctx.call("PUT", `/tokens/${tokenId}/position`, { body: { x: 8, y: 6 } })).status, 200);
});

test("players do not see hidden tokens and cannot move them", async () => {
  const ann = await ctx.join("Ann");
  const { tokenId } = await mapWithToken(ann.id, { hidden: true });
  const state = await ctx.call("GET", "/state", { token: ann.token });
  assert.equal(state.body.tokens.length, 0);
  const dmState = await ctx.call("GET", "/state");
  assert.equal(dmState.body.tokens.length, 1);
  const move = await ctx.call("PUT", `/tokens/${tokenId}/position`, {
    token: ann.token,
    body: { x: 2, y: 2 },
  });
  assert.equal(move.status, 403);
});

test("players cannot move tokens on a map that is not active", async () => {
  const ann = await ctx.join("Ann");
  const { tokenId } = await mapWithToken(ann.id);
  const other = await ctx.call("POST", "/maps", { body: { name: "Town", gridWidth: 5, gridHeight: 5 } });
  await ctx.call("PUT", "/active-map", { body: { mapId: other.body.id } });
  const move = await ctx.call("PUT", `/tokens/${tokenId}/position`, {
    token: ann.token,
    body: { x: 2, y: 2 },
  });
  assert.equal(move.status, 403);
});

test("the DM can update and remove tokens", async () => {
  const ann = await ctx.join("Ann");
  const { tokenId } = await mapWithToken(null);
  const upd = await ctx.call("PATCH", `/tokens/${tokenId}`, {
    body: { name: "Thorin Oakenshield", ownerPlayerId: ann.id, x: 4, y: 4 },
  });
  assert.equal(upd.status, 200);
  assert.equal(upd.body.name, "Thorin Oakenshield");
  assert.equal(upd.body.ownerPlayerId, ann.id);
  assert.equal(upd.body.x, 4);
  assert.equal((await ctx.call("DELETE", `/tokens/${tokenId}`)).status, 204);
  assert.equal((await ctx.call("GET", "/state")).body.tokens.length, 0);
});

test("invalid input returns 400 with a readable message", async () => {
  const res = await ctx.call("POST", "/maps", { body: { name: "", gridWidth: 0 } });
  assert.equal(res.status, 400);
  assert.match(res.body.message, /gridWidth/);
});

test("the event log records who did what, and can leave out DM actions", async () => {
  const ann = await ctx.join("Ann");
  const { tokenId } = await mapWithToken(ann.id);
  await ctx.call("PUT", `/tokens/${tokenId}/position`, { token: ann.token, body: { x: 2, y: 3 } });

  const all = await ctx.call("GET", "/events");
  assert.deepEqual(
    all.body.events.map((e: any) => e.type),
    ["player_joined", "map_created", "active_map_changed", "token_added", "token_moved"],
  );

  const playersOnly = await ctx.call("GET", "/events?excludeDm=true");
  assert.deepEqual(playersOnly.body.events.map((e: any) => e.type), ["player_joined", "token_moved"]);
  const moved = playersOnly.body.events[1];
  assert.deepEqual(all.body.events[1].actor.name, "Human DM");
  assert.deepEqual(moved.actor, { kind: "player", playerId: ann.id, name: "Ann" });
  assert.deepEqual(moved.from, { x: 1, y: 1 });
  assert.deepEqual(moved.to, { x: 2, y: 3 });

  const after = await ctx.call("GET", `/events?since=${all.body.cursor}`);
  assert.deepEqual(after.body.events, []);
  assert.equal(after.body.cursor, all.body.cursor);
});

test("long-polling returns as soon as a player acts", async () => {
  const ann = await ctx.join("Ann");
  const { tokenId } = await mapWithToken(ann.id);
  const cursor = (await ctx.call("GET", "/events")).body.cursor;

  const started = Date.now();
  const poll = ctx.call("GET", `/events?since=${cursor}&excludeDm=true&wait=10`);
  setTimeout(() => {
    // A DM move must not wake the poll; the player move must.
    void ctx.call("PUT", `/tokens/${tokenId}/position`, { body: { x: 5, y: 5 } });
    setTimeout(() => {
      void ctx.call("PUT", `/tokens/${tokenId}/position`, { token: ann.token, body: { x: 6, y: 5 } });
    }, 50);
  }, 50);
  const res = await poll;
  assert.ok(Date.now() - started < 2000, "poll should return quickly");
  assert.equal(res.body.events.length, 1);
  assert.equal(res.body.events[0].actor.kind, "player");
});

test("sessions are isolated", async () => {
  const other = ctx.game.ensureSession("other", "Other");
  ctx.game.ensureDm("other", "Human DM", "other-key");
  // The default session's DM key does not work on another session.
  const res = await ctx.app.inject({
    method: "GET",
    url: "/api/sessions/other/state",
    headers: { authorization: "Bearer dm-secret" },
  });
  assert.equal(res.statusCode, 401);
  assert.equal(other.session.id, "other");
});

test("each DM has its own identity in the event log", async () => {
  const human = (await ctx.call("GET", "/state")).body.you;
  const ai = (await ctx.call("GET", "/state", { token: AI_DM_KEY })).body.you;
  assert.equal(human.kind, "dm");
  assert.equal(human.dm.name, "Human DM");
  assert.equal(ai.dm.name, "AI DM");
  assert.notEqual(human.dm.id, ai.dm.id);

  await ctx.call("POST", "/maps", { body: { name: "A", gridWidth: 5, gridHeight: 5 } });
  await ctx.call("POST", "/maps", { token: AI_DM_KEY, body: { name: "B", gridWidth: 5, gridHeight: 5 } });
  const events = (await ctx.call("GET", "/events")).body.events;
  assert.deepEqual(
    events.map((e: any) => [e.actor.name, e.map.name]),
    [["Human DM", "A"], ["AI DM", "B"]],
  );
  assert.equal(events[0].actor.dmId, human.dm.id);
});

test("excludeSelf hides the caller's own actions but not the other DM's", async () => {
  const ann = await ctx.join("Ann");
  const { tokenId } = await mapWithToken(ann.id); // done by the human DM
  await ctx.call("PUT", `/tokens/${tokenId}/position`, { token: AI_DM_KEY, body: { x: 4, y: 4 } });
  await ctx.call("PUT", `/tokens/${tokenId}/position`, { token: ann.token, body: { x: 5, y: 4 } });

  const forAi = (await ctx.call("GET", "/events?excludeSelf=true", { token: AI_DM_KEY })).body.events;
  assert.deepEqual(
    forAi.map((e: any) => `${e.type}:${e.actor.name}`),
    [
      "player_joined:Ann",
      "map_created:Human DM",
      "active_map_changed:Human DM",
      "token_added:Human DM",
      "token_moved:Ann",
    ],
  );
  const forHuman = (await ctx.call("GET", "/events?excludeSelf=true")).body.events;
  assert.deepEqual(
    forHuman.map((e: any) => `${e.type}:${e.actor.name}`),
    ["player_joined:Ann", "token_moved:AI DM", "token_moved:Ann"],
  );
});

test("a waiting AI DM is woken by the human DM but not by itself", async () => {
  const { tokenId } = await mapWithToken(null);
  const cursor = (await ctx.call("GET", "/events")).body.cursor;
  const poll = ctx.call("GET", `/events?since=${cursor}&excludeSelf=true&wait=10`, { token: AI_DM_KEY });
  setTimeout(() => {
    void ctx.call("PUT", `/tokens/${tokenId}/position`, { token: AI_DM_KEY, body: { x: 3, y: 3 } });
    setTimeout(() => {
      void ctx.call("PUT", `/tokens/${tokenId}/position`, { body: { x: 4, y: 3 } });
    }, 50);
  }, 50);
  const res = await poll;
  assert.equal(res.body.events.length, 1);
  assert.equal(res.body.events[0].actor.name, "Human DM");
});

test("the DM can edit and delete maps and read the invite link", async () => {
  const { mapId } = await mapWithToken(null); // token at (1,1) on a 10x8 grid
  const upd = await ctx.call("PATCH", `/maps/${mapId}`, { body: { name: "Big Cave", cellPx: 100, offsetX: 5 } });
  assert.equal(upd.status, 200);
  assert.equal(upd.body.name, "Big Cave");
  assert.equal(upd.body.cellPx, 100);

  const shrink = await ctx.call("PATCH", `/maps/${mapId}`, { body: { gridWidth: 1 } });
  assert.equal(shrink.status, 400);

  const invite = await ctx.call("GET", "/invite");
  assert.equal(invite.body.inviteCode, ctx.inviteCode);
  assert.equal(invite.body.url, `http://play.test/?session=default&invite=${ctx.inviteCode}`);
  const ann = await ctx.join("Ann");
  assert.equal((await ctx.call("GET", "/invite", { token: ann.token })).status, 403);

  assert.equal((await ctx.call("DELETE", `/maps/${mapId}`)).status, 204);
  const state = await ctx.call("GET", "/state");
  assert.equal(state.body.map, null);
  assert.equal(state.body.session.activeMapId, null);
  const types = (await ctx.call("GET", "/events")).body.events.map((e: any) => e.type);
  assert.deepEqual(types.slice(-3), ["player_joined", "active_map_changed", "map_deleted"]);
});

test("tail returns the most recent events", async () => {
  for (let i = 0; i < 5; i++) {
    await ctx.call("POST", "/maps", { body: { name: `M${i}`, gridWidth: 3, gridHeight: 3 } });
  }
  const res = await ctx.call("GET", "/events?tail=2");
  assert.deepEqual(res.body.events.map((e: any) => e.map.name), ["M3", "M4"]);
});
