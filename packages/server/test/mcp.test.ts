import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { AI_DM_KEY, SID, setup, type Ctx } from "./helpers.ts";

let ctx: Ctx;
let base: string;
const clients: Client[] = [];

beforeEach(async () => {
  ctx = await setup();
  await ctx.app.listen({ port: 0, host: "127.0.0.1" });
  const addr = ctx.app.server.address();
  if (!addr || typeof addr === "string") throw new Error("no address");
  base = `http://127.0.0.1:${addr.port}`;
});
afterEach(async () => {
  for (const c of clients.splice(0)) await c.close();
  await ctx.app.close();
});

async function connect(key = AI_DM_KEY) {
  const client = new Client({ name: "test", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(`${base}/mcp/sessions/${SID}`), {
    requestInit: { headers: { authorization: `Bearer ${key}` } },
  });
  await client.connect(transport);
  clients.push(client);
  /** Calls a tool and returns its text, failing the test on a tool error unless allowError. */
  const call = async (name: string, args: Record<string, unknown> = {}, allowError = false) => {
    const res = await client.callTool({ name, arguments: args });
    const content = res.content as { type: string; text: string }[];
    const txt = content.map((c) => c.text).join("\n");
    if (res.isError && !allowError) assert.fail(`${name} failed: ${txt}`);
    return { text: txt, isError: Boolean(res.isError) };
  };
  return { client, call };
}

const idIn = (text: string, prefix: string) => text.match(new RegExp(`${prefix}_[0-9a-f]{8}`))![0];

test("lists the DM tools and gives instructions", async () => {
  const { client } = await connect();
  const tools = (await client.listTools()).tools.map((t) => t.name).sort();
  assert.deepEqual(tools, [
    "add_token",
    "create_map",
    "delete_map",
    "get_board_state",
    "get_events",
    "list_maps",
    "list_players",
    "move_token",
    "remove_token",
    "set_active_map",
    "update_map",
    "update_token",
    "wait_for_events",
  ]);
  assert.match(client.getInstructions() ?? "", /wait_for_events/);
});

test("rejects missing, wrong and player credentials", async () => {
  for (const auth of [undefined, "Bearer nope"]) {
    const res = await fetch(`${base}/mcp/sessions/${SID}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...(auth ? { authorization: auth } : {}) },
      body: "{}",
    });
    assert.equal(res.status, 401);
  }
  const ann = await ctx.join("Ann");
  const res = await fetch(`${base}/mcp/sessions/${SID}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${ann.token}` },
    body: "{}",
  });
  assert.equal(res.status, 403);
});

test("sets up a battle and describes it as text", async () => {
  const { call } = await connect();
  const ann = await ctx.join("Ann");

  const created = await call("create_map", { name: "Goblin Cave", grid_width: 12, grid_height: 8, make_active: true });
  assert.match(created.text, /It is now active/);
  await call("add_token", { name: "Ann the Bold", x: 2, y: 2, owner_player_id: ann.id, color: "#1565c0" });
  await call("add_token", { name: "Ogre", x: 9, y: 5, size: 2 });
  await call("add_token", { name: "Lurker", x: 0, y: 7, hidden: true });

  const board = (await call("get_board_state")).text;
  assert.match(board, /Active map: "Goblin Cave" \(map_[0-9a-f]{8}\): 12 columns × 8 rows/);
  assert.match(board, /\[A\] "Ann the Bold" \(tok_[0-9a-f]{8}\) at \(2, 2\), owner Ann \(plr_/);
  assert.match(board, /"Ogre" .* at \(9, 5\), size 2 \(covers \(9, 5\)\.\.\(10, 6\)\), DM-controlled/);
  assert.match(board, /"Lurker" .* HIDDEN from players/);
  // ASCII grid: row 2 has Ann at x=2, rows 5-6 have the 2x2 ogre at x=9..10.
  assert.match(board, /\n2  \. \. A \. \. \. \. \. \. \. \. \.\n/);
  assert.match(board, /\n5  \. \. \. \. \. \. \. \. \. B B \.\n6  \. \. \. \. \. \. \. \. \. B B \.\n/);
  assert.match(board, /Players \(1\): Ann/);

  // Players see it live through the REST/WS path too.
  const playerView = await ctx.call("GET", "/state", { token: ann.token });
  assert.equal(playerView.body.map.name, "Goblin Cave");
  assert.equal(playerView.body.tokens.length, 2, "hidden Lurker is not sent to players");
});

test("moves, updates and removes tokens; errors are readable tool errors", async () => {
  const { call } = await connect();
  await call("create_map", { name: "Cave", grid_width: 10, grid_height: 10, make_active: true });
  const tokenId = idIn((await call("add_token", { name: "Goblin", x: 1, y: 1 })).text, "tok");

  assert.match((await call("move_token", { token_id: tokenId, x: 4, y: 5 })).text, /from \(1, 1\) to \(4, 5\)/);
  const off = await call("move_token", { token_id: tokenId, x: 10, y: 0 }, true);
  assert.equal(off.isError, true);
  assert.match(off.text, /outside the 10x10 grid/);

  const upd = (await call("update_token", { token_id: tokenId, name: "Goblin Boss", hidden: true })).text;
  assert.match(upd, /"Goblin Boss" .* HIDDEN from players/);

  assert.match((await call("remove_token", { token_id: tokenId })).text, /Removed "Goblin Boss"/);
  const gone = await call("move_token", { token_id: tokenId, x: 1, y: 1 }, true);
  assert.match(gone.text, /not found/);
});

test("add_token needs a map when none is active", async () => {
  const { call } = await connect();
  const res = await call("add_token", { name: "Goblin", x: 0, y: 0 }, true);
  assert.equal(res.isError, true);
  assert.match(res.text, /no map is active/);
});

test("update_map and delete_map", async () => {
  const { call } = await connect();
  const mapId = idIn((await call("create_map", { name: "Cave", grid_width: 10, grid_height: 10, make_active: true })).text, "map");
  await call("add_token", { name: "Rat", x: 8, y: 8 });

  const shrink = await call("update_map", { map_id: mapId, grid_width: 5 }, true);
  assert.match(shrink.text, /would leave tokens outside it: Rat/);
  assert.match((await call("update_map", { map_id: mapId, cell_px: 100, offset_x: 12 })).text, /cell 100px, offset 12,0/);

  await call("delete_map", { map_id: mapId });
  assert.match((await call("get_board_state")).text, /No map is active/);
  assert.match((await call("list_maps")).text, /No maps yet/);
});

test("list_players includes the invite link", async () => {
  const { call } = await connect();
  await ctx.join("Ann");
  const out = (await call("list_players")).text;
  assert.match(out, /Ann \(plr_/);
  assert.ok(out.includes(`Invite link: http://play.test/?session=default&invite=${ctx.inviteCode}`));
});

test("get_events remembers where the AI left off and skips its own actions", async () => {
  const { call } = await connect();
  await call("create_map", { name: "Cave", grid_width: 10, grid_height: 10, make_active: true });
  const ann = await ctx.join("Ann");

  const first = (await call("get_events")).text;
  assert.match(first, /Ann \(player\) joined the game/);
  assert.doesNotMatch(first, /created map/, "own actions are skipped by default");
  assert.match((await call("get_events")).text, /No new events/);

  const tokenId = idIn((await call("add_token", { name: "Ann", x: 0, y: 0, owner_player_id: ann.id })).text, "tok");
  await ctx.call("PUT", `/tokens/${tokenId}/position`, { token: ann.token, body: { x: 1, y: 0 } });
  await ctx.call("PATCH", `/tokens/${tokenId}`, { body: { hidden: true } }); // human DM
  const next = (await call("get_events")).text.split("\n");
  assert.match(next[0]!, /Ann \(player\) moved "Ann" \(tok_[0-9a-f]{8}\) from \(0, 0\) to \(1, 0\)/);
  assert.match(next[1]!, /Human DM \(DM\) updated "Ann" .*: hidden=true/);

  const all = (await call("get_events", { since: 0, include_own: true })).text;
  assert.match(all, /AI DM \(DM\) created map/);
});

test("wait_for_events blocks until a player acts", async () => {
  const { call } = await connect();
  await call("create_map", { name: "Cave", grid_width: 10, grid_height: 10, make_active: true });
  const ann = await ctx.join("Ann");
  const tokenId = idIn((await call("add_token", { name: "Ann", x: 0, y: 0, owner_player_id: ann.id })).text, "tok");
  await call("get_events"); // catch up

  const started = Date.now();
  const waiting = call("wait_for_events", { timeout_seconds: 10 });
  setTimeout(() => {
    void ctx.call("PUT", `/tokens/${tokenId}/position`, { token: ann.token, body: { x: 3, y: 3 } });
  }, 100);
  const out = (await waiting).text;
  assert.ok(Date.now() - started < 3000);
  assert.match(out, /Ann \(player\) moved "Ann" .* to \(3, 3\)/);

  const quiet = await call("wait_for_events", { timeout_seconds: 1 });
  assert.match(quiet.text, /No new events/);
});
