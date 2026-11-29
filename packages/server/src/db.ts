import { DatabaseSync } from "node:sqlite";

/**
 * Schema migrations, applied in order. PRAGMA user_version records how many
 * have run. Never edit a released migration; add a new one.
 */
export const MIGRATIONS: string[] = [
  // 1: initial schema
  `
  CREATE TABLE IF NOT EXISTS sessions (
    id            TEXT PRIMARY KEY,
    name          TEXT NOT NULL,
    dm_key        TEXT NOT NULL,
    invite_code   TEXT NOT NULL,
    active_map_id TEXT,
    created_at    TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS players (
    id         TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    name       TEXT NOT NULL,
    auth_token TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS maps (
    id          TEXT PRIMARY KEY,
    session_id  TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    name        TEXT NOT NULL,
    image_url   TEXT,
    grid_width  INTEGER NOT NULL,
    grid_height INTEGER NOT NULL,
    cell_px     INTEGER NOT NULL,
    offset_x    INTEGER NOT NULL,
    offset_y    INTEGER NOT NULL,
    created_at  TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS tokens (
    id              TEXT PRIMARY KEY,
    session_id      TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    map_id          TEXT NOT NULL REFERENCES maps(id) ON DELETE CASCADE,
    name            TEXT NOT NULL,
    image_url       TEXT,
    color           TEXT NOT NULL,
    x               INTEGER NOT NULL,
    y               INTEGER NOT NULL,
    size            INTEGER NOT NULL,
    owner_player_id TEXT REFERENCES players(id) ON DELETE SET NULL,
    hidden          INTEGER NOT NULL DEFAULT 0,
    created_at      TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS tokens_map ON tokens(map_id);

  CREATE TABLE IF NOT EXISTS events (
    seq        INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    ts         TEXT NOT NULL,
    actor_kind TEXT NOT NULL,
    actor      TEXT NOT NULL,
    type       TEXT NOT NULL,
    data       TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS events_session_seq ON events(session_id, seq);
  `,

  // 2: several named DM logins per game instead of one shared key, and the
  //    acting DM or player recorded on each event.
  `
  CREATE TABLE dms (
    id         TEXT PRIMARY KEY,
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    name       TEXT NOT NULL,
    auth_key   TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    UNIQUE (session_id, name)
  );
  INSERT INTO dms (id, session_id, name, auth_key, created_at)
    SELECT 'dm_' || lower(hex(randomblob(4))), id, 'Human DM', dm_key, created_at FROM sessions;
  ALTER TABLE sessions DROP COLUMN dm_key;

  ALTER TABLE events ADD COLUMN actor_id TEXT;
  UPDATE events SET actor_id = json_extract(actor, '$.playerId') WHERE actor_kind = 'player';
  CREATE INDEX events_session_actor ON events(session_id, actor_id);
  `,

  // 3: each DM's read position in the event log, so an agent can ask for
  //    "what happened since I last looked" without tracking a cursor itself.
  `
  ALTER TABLE dms ADD COLUMN event_cursor INTEGER NOT NULL DEFAULT 0;
  `,
];

/** Opens the database and applies any pending migrations. Use ":memory:" for tests. */
export function openDb(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
  const version = Number((db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version);
  for (let i = version; i < MIGRATIONS.length; i++) {
    tx(db, () => {
      db.exec(MIGRATIONS[i]!);
      db.exec(`PRAGMA user_version = ${i + 1}`);
    });
  }
  return db;
}

/** Runs fn inside a transaction. node:sqlite is synchronous, so this is safe. */
export function tx<T>(db: DatabaseSync, fn: () => T): T {
  db.exec("BEGIN");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (err) {
    db.exec("ROLLBACK");
    throw err;
  }
}
