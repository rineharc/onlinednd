import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { MIGRATIONS, openDb } from "../src/db.ts";
import { Game } from "../src/game.ts";

test("a database from before DM logins is upgraded in place", () => {
  const path = join(mkdtempSync(join(tmpdir(), "onlinednd-db-")), "game.db");

  // Build a version-1 database with a session key, a player and an event.
  const old = new DatabaseSync(path);
  old.exec(MIGRATIONS[0]!);
  old.exec("PRAGMA user_version = 1");
  old.exec(`
    INSERT INTO sessions (id, name, dm_key, invite_code, created_at)
      VALUES ('default', 'Old game', 'old-dm-key', 'abcd', '2026-01-01');
    INSERT INTO players (id, session_id, name, auth_token, created_at)
      VALUES ('plr_1', 'default', 'Ann', 'ann-token', '2026-01-01');
    INSERT INTO events (session_id, ts, actor_kind, actor, type, data)
      VALUES ('default', '2026-01-01', 'player', '{"kind":"player","playerId":"plr_1","name":"Ann"}',
              'player_joined', '{"type":"player_joined","player":{"id":"plr_1","sessionId":"default","name":"Ann"}}');
  `);
  old.close();

  const game = new Game(openDb(path));
  const v = game.authenticate("default", "old-dm-key");
  assert.equal(v.kind, "dm");
  assert.equal(v.kind === "dm" && v.dm.name, "Human DM");
  assert.equal(game.authenticate("default", "ann-token").kind, "player");

  // The old player event keeps its actor, so excludeActorId works on it.
  assert.equal(game.getEvents("default", { since: 0, excludeActorId: "plr_1" }).length, 0);
  assert.equal(game.getEvents("default", { since: 0 }).length, 1);

  // Opening again is a no-op.
  game.db.close();
  const again = new Game(openDb(path));
  assert.equal(again.listDms("default").length, 1);
});

test("ensureDm keeps a generated key and replaces it when one is given", () => {
  const game = new Game(openDb(":memory:"));
  game.ensureSession("s", "S");
  const first = game.ensureDm("s", "AI DM");
  assert.equal(game.ensureDm("s", "AI DM").key, first.key);
  const set = game.ensureDm("s", "AI DM", "fixed");
  assert.equal(set.key, "fixed");
  assert.equal(set.dm.id, first.dm.id);
  assert.throws(() => game.authenticate("s", first.key));
});
