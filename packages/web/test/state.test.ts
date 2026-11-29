import { test } from "node:test";
import assert from "node:assert/strict";
import type { Token, Viewer } from "@onlinednd/shared";
import { canMove, drawOrder, initialState, reduce, type GameState } from "../src/state.ts";

const tok = (over: Partial<Token> = {}): Token => ({
  id: "t1",
  sessionId: "s",
  mapId: "m",
  name: "Thorin",
  imageUrl: null,
  color: "#c0392b",
  x: 1,
  y: 1,
  size: 1,
  ownerPlayerId: "p1",
  hidden: false,
  ...over,
});

const ann: Viewer = { kind: "player", player: { id: "p1", sessionId: "s", name: "Ann" } };

function withSnapshot(tokens: Token[]): GameState {
  return reduce(initialState, {
    type: "server",
    msg: {
      type: "snapshot",
      session: { id: "s", name: "Game", activeMapId: "m" },
      you: ann,
      map: null,
      tokens,
      players: [],
    },
  });
}

test("a local move shows immediately and is confirmed by token_upsert", () => {
  let s = withSnapshot([tok()]);
  s = reduce(s, { type: "local_move", requestId: "r1", tokenId: "t1", x: 4, y: 5 });
  assert.deepEqual([s.tokens.t1!.x, s.tokens.t1!.y], [4, 5]);
  assert.deepEqual(s.pending, { r1: "t1" });

  s = reduce(s, { type: "server", msg: { type: "token_upsert", token: tok({ x: 4, y: 5 }) } });
  assert.deepEqual(s.pending, {});
});

test("a rejected move rolls back to the server position and shows why", () => {
  let s = withSnapshot([tok()]);
  s = reduce(s, { type: "local_move", requestId: "r1", tokenId: "t1", x: 4, y: 5 });
  s = reduce(s, {
    type: "server",
    msg: { type: "move_rejected", requestId: "r1", tokenId: "t1", reason: "nope", token: tok() },
  });
  assert.deepEqual([s.tokens.t1!.x, s.tokens.t1!.y], [1, 1]);
  assert.deepEqual(s.pending, {});
  assert.match(s.notice!.text, /nope/);
});

test("a rejection without a token removes it locally", () => {
  let s = withSnapshot([tok()]);
  s = reduce(s, {
    type: "server",
    msg: { type: "move_rejected", tokenId: "t1", reason: "token t1 not found" },
  });
  assert.equal(s.tokens.t1, undefined);
});

test("a snapshot replaces the board", () => {
  let s = withSnapshot([tok(), tok({ id: "t2" })]);
  s = reduce(s, { type: "local_move", requestId: "r1", tokenId: "t1", x: 4, y: 5 });
  s = withSnapshotFrom(s, [tok({ id: "t3" })]);
  assert.deepEqual(Object.keys(s.tokens), ["t3"]);
  assert.deepEqual(s.pending, {});
});

function withSnapshotFrom(prev: GameState, tokens: Token[]): GameState {
  return reduce(prev, {
    type: "server",
    msg: { type: "snapshot", session: prev.session!, you: ann, map: null, tokens, players: [] },
  });
}

test("token_removed and player_joined", () => {
  let s = withSnapshot([tok()]);
  s = reduce(s, { type: "server", msg: { type: "token_removed", tokenId: "t1" } });
  assert.deepEqual(s.tokens, {});
  const player = { id: "p2", sessionId: "s", name: "Bob" };
  s = reduce(s, { type: "server", msg: { type: "player_joined", player } });
  s = reduce(s, { type: "server", msg: { type: "player_joined", player } });
  assert.equal(s.players.length, 1);
});

test("canMove: players move only their own visible tokens; the DM moves anything", () => {
  assert.equal(canMove(ann, tok()), true);
  assert.equal(canMove(ann, tok({ ownerPlayerId: "p2" })), false);
  assert.equal(canMove(ann, tok({ ownerPlayerId: null })), false);
  assert.equal(canMove(ann, tok({ hidden: true })), false);
  const dm: Viewer = { kind: "dm", dm: { id: "dm_1", sessionId: "s", name: "Human DM" } };
  assert.equal(canMove(dm, tok({ ownerPlayerId: null, hidden: true })), true);
  assert.equal(canMove(null, tok()), false);
});

test("drawOrder puts larger tokens underneath", () => {
  const order = drawOrder({
    a: tok({ id: "a", name: "Rat", size: 1 }),
    b: tok({ id: "b", name: "Ogre", size: 2 }),
  });
  assert.deepEqual(order.map((t) => t.id), ["b", "a"]);
});
