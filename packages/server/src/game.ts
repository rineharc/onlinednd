import { EventEmitter } from "node:events";
import { randomBytes, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type {
  Actor,
  CreateMapInput,
  CreateTokenInput,
  DmViewer,
  DungeonMaster,
  GameEvent,
  GameEventData,
  GameMap,
  Player,
  ServerMessage,
  Session,
  Token,
  UpdateMapInput,
  UpdateTokenInput,
  Viewer,
} from "@onlinednd/shared";
import { tx } from "./db.ts";

export type GameErrorCode = "not_found" | "forbidden" | "invalid" | "unauthorized";

export class GameError extends Error {
  readonly code: GameErrorCode;
  constructor(code: GameErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

type Row = Record<string, unknown>;

/** Short, readable IDs ("tok_3f9a1c2b"): easier for an LLM to copy than UUIDs. */
function newId(prefix: string): string {
  return `${prefix}_${randomBytes(4).toString("hex")}`;
}

function secret(): string {
  return randomBytes(18).toString("base64url");
}

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

const now = () => new Date().toISOString();

const toSession = (r: Row): Session => ({
  id: r.id as string,
  name: r.name as string,
  activeMapId: (r.active_map_id as string | null) ?? null,
});

const toDm = (r: Row): DungeonMaster => ({
  id: r.id as string,
  sessionId: r.session_id as string,
  name: r.name as string,
});

const toPlayer = (r: Row): Player => ({
  id: r.id as string,
  sessionId: r.session_id as string,
  name: r.name as string,
});

const toMap = (r: Row): GameMap => ({
  id: r.id as string,
  sessionId: r.session_id as string,
  name: r.name as string,
  imageUrl: (r.image_url as string | null) ?? null,
  gridWidth: Number(r.grid_width),
  gridHeight: Number(r.grid_height),
  cellPx: Number(r.cell_px),
  offsetX: Number(r.offset_x),
  offsetY: Number(r.offset_y),
});

const toToken = (r: Row): Token => ({
  id: r.id as string,
  sessionId: r.session_id as string,
  mapId: r.map_id as string,
  name: r.name as string,
  imageUrl: (r.image_url as string | null) ?? null,
  color: r.color as string,
  x: Number(r.x),
  y: Number(r.y),
  size: Number(r.size),
  ownerPlayerId: (r.owner_player_id as string | null) ?? null,
  hidden: Number(r.hidden) === 1,
});

const toEvent = (r: Row): GameEvent =>
  ({
    ...(JSON.parse(r.data as string) as GameEventData),
    seq: Number(r.seq),
    sessionId: r.session_id as string,
    ts: r.ts as string,
    actor: JSON.parse(r.actor as string) as Actor,
  }) as GameEvent;

function actorOf(viewer: Viewer): Actor {
  return viewer.kind === "dm"
    ? { kind: "dm", dmId: viewer.dm.id, name: viewer.dm.name }
    : { kind: "player", playerId: viewer.player.id, name: viewer.player.name };
}

function actorId(actor: Actor): string | null {
  return actor.kind === "dm" ? actor.dmId : actor.kind === "player" ? actor.playerId : null;
}

export interface EventQuery {
  /** Return events with seq greater than this. */
  since: number;
  limit?: number;
  /** Leave out events caused by any DM. */
  excludeDm?: boolean;
  /**
   * Leave out events caused by this DM or player, typically the caller, so an
   * agent isn't woken by its own actions but still sees other DMs' actions.
   */
  excludeActorId?: string;
}

/** Whether an event passes the query's actor filters. */
function matchesActor(e: GameEvent, q: EventQuery): boolean {
  if (q.excludeDm && e.actor.kind === "dm") return false;
  if (q.excludeActorId && actorId(e.actor) === q.excludeActorId) return false;
  return true;
}

/**
 * All game state changes go through this class. Each change is written to the
 * database together with an event-log entry, then emitted as "event" so
 * WebSocket clients and long-polling DM requests are notified.
 */
export class Game {
  readonly db: DatabaseSync;
  private readonly bus = new EventEmitter();

  constructor(db: DatabaseSync) {
    this.db = db;
    this.bus.setMaxListeners(0);
  }

  onEvent(fn: (e: GameEvent) => void): () => void {
    this.bus.on("event", fn);
    return () => this.bus.off("event", fn);
  }

  // -------------------------------------------------------------------------
  // Sessions & auth
  // -------------------------------------------------------------------------

  /** Creates the session if missing. Returns its invite code for display at startup. */
  ensureSession(id: string, name: string): { session: Session; inviteCode: string } {
    let row = this.db.prepare("SELECT * FROM sessions WHERE id = ?").get(id) as Row | undefined;
    if (!row) {
      this.db
        .prepare("INSERT INTO sessions (id, name, invite_code, created_at) VALUES (?, ?, ?, ?)")
        .run(id, name, randomBytes(4).toString("hex"), now());
      row = this.db.prepare("SELECT * FROM sessions WHERE id = ?").get(id) as Row;
    }
    return { session: toSession(row), inviteCode: row.invite_code as string };
  }

  /**
   * Creates a named DM login for the session if missing. If key is given, the
   * DM's key is set to it; otherwise a new DM gets a random key. Returns the
   * DM and its current key.
   */
  ensureDm(sessionId: string, name: string, key?: string): { dm: DungeonMaster; key: string } {
    this.getSession(sessionId);
    const find = () =>
      this.db.prepare("SELECT * FROM dms WHERE session_id = ? AND name = ?").get(sessionId, name) as
        | Row
        | undefined;
    const row = find();
    if (!row) {
      this.db
        .prepare(
          "INSERT INTO dms (id, session_id, name, auth_key, created_at) VALUES (?, ?, ?, ?, ?)",
        )
        .run(newId("dm"), sessionId, name, key ?? secret(), now());
    } else if (key && key !== row.auth_key) {
      this.db.prepare("UPDATE dms SET auth_key = ? WHERE id = ?").run(key, row.id as string);
    }
    const final = find()!;
    return { dm: toDm(final), key: final.auth_key as string };
  }

  listDms(sessionId: string): DungeonMaster[] {
    return (
      this.db
        .prepare("SELECT * FROM dms WHERE session_id = ? ORDER BY created_at")
        .all(sessionId) as Row[]
    ).map(toDm);
  }

  inviteCode(sessionId: string): string {
    const row = this.db.prepare("SELECT invite_code FROM sessions WHERE id = ?").get(sessionId) as
      | Row
      | undefined;
    if (!row) throw new GameError("not_found", `session ${sessionId} not found`);
    return row.invite_code as string;
  }

  /** The DM's saved read position in the event log. */
  dmCursor(dmId: string): number {
    const row = this.db.prepare("SELECT event_cursor FROM dms WHERE id = ?").get(dmId) as
      | Row
      | undefined;
    return row ? Number(row.event_cursor) : 0;
  }

  setDmCursor(dmId: string, seq: number): void {
    this.db.prepare("UPDATE dms SET event_cursor = ? WHERE id = ?").run(seq, dmId);
  }

  getSession(sessionId: string): Session {
    const row = this.db.prepare("SELECT * FROM sessions WHERE id = ?").get(sessionId) as
      | Row
      | undefined;
    if (!row) throw new GameError("not_found", `session ${sessionId} not found`);
    return toSession(row);
  }

  /** Resolves a bearer credential (a DM key or player token) for a session. */
  authenticate(sessionId: string, credential: string | undefined): Viewer {
    if (!credential) throw new GameError("unauthorized", "missing credentials");
    this.getSession(sessionId);
    const d = this.db
      .prepare("SELECT * FROM dms WHERE session_id = ? AND auth_key = ?")
      .get(sessionId, credential) as Row | undefined;
    if (d) return { kind: "dm", dm: toDm(d) };
    const p = this.db
      .prepare("SELECT * FROM players WHERE session_id = ? AND auth_token = ?")
      .get(sessionId, credential) as Row | undefined;
    if (p) return { kind: "player", player: toPlayer(p) };
    throw new GameError("unauthorized", "invalid credentials");
  }

  join(sessionId: string, name: string, inviteCode: string): { player: Player; authToken: string } {
    const s = this.db.prepare("SELECT invite_code FROM sessions WHERE id = ?").get(sessionId) as
      | Row
      | undefined;
    if (!s) throw new GameError("not_found", `session ${sessionId} not found`);
    if (!safeEqual(inviteCode, s.invite_code as string)) {
      throw new GameError("forbidden", "invalid invite code");
    }
    const player: Player = { id: newId("plr"), sessionId, name };
    const authToken = secret();
    this.mutate(() => {
      this.db
        .prepare(
          "INSERT INTO players (id, session_id, name, auth_token, created_at) VALUES (?, ?, ?, ?, ?)",
        )
        .run(player.id, sessionId, name, authToken, now());
      this.record(sessionId, { kind: "player", playerId: player.id, name }, {
        type: "player_joined",
        player,
      });
    });
    return { player, authToken };
  }

  listPlayers(sessionId: string): Player[] {
    return (
      this.db
        .prepare("SELECT * FROM players WHERE session_id = ? ORDER BY created_at")
        .all(sessionId) as Row[]
    ).map(toPlayer);
  }

  // -------------------------------------------------------------------------
  // Maps
  // -------------------------------------------------------------------------

  createMap(sessionId: string, by: DmViewer, input: CreateMapInput): GameMap {
    this.getSession(sessionId);
    const map: GameMap = { id: newId("map"), sessionId, ...input };
    this.mutate(() => {
      this.db
        .prepare(
          `INSERT INTO maps (id, session_id, name, image_url, grid_width, grid_height,
             cell_px, offset_x, offset_y, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          map.id,
          sessionId,
          map.name,
          map.imageUrl,
          map.gridWidth,
          map.gridHeight,
          map.cellPx,
          map.offsetX,
          map.offsetY,
          now(),
        );
      this.record(sessionId, actorOf(by), { type: "map_created", map });
    });
    return map;
  }

  listMaps(sessionId: string): GameMap[] {
    return (
      this.db
        .prepare("SELECT * FROM maps WHERE session_id = ? ORDER BY created_at")
        .all(sessionId) as Row[]
    ).map(toMap);
  }

  getMap(sessionId: string, mapId: string): GameMap {
    const row = this.db
      .prepare("SELECT * FROM maps WHERE session_id = ? AND id = ?")
      .get(sessionId, mapId) as Row | undefined;
    if (!row) throw new GameError("not_found", `map ${mapId} not found`);
    return toMap(row);
  }

  setActiveMap(sessionId: string, by: DmViewer, mapId: string | null): Session {
    const session = this.getSession(sessionId);
    const mapName = mapId !== null ? this.getMap(sessionId, mapId).name : null;
    if (session.activeMapId === mapId) return session;
    this.mutate(() => {
      this.db.prepare("UPDATE sessions SET active_map_id = ? WHERE id = ?").run(mapId, sessionId);
      this.record(sessionId, actorOf(by), { type: "active_map_changed", mapId, mapName });
    });
    return { ...session, activeMapId: mapId };
  }

  /**
   * Changes a map's name, image or grid. Shrinking the grid is refused if a
   * token would end up outside it.
   */
  updateMap(sessionId: string, by: DmViewer, mapId: string, input: UpdateMapInput): GameMap {
    const map = this.getMap(sessionId, mapId);
    const changed = (Object.keys(input) as (keyof UpdateMapInput)[]).filter(
      (k) => input[k] !== undefined && input[k] !== map[k],
    );
    if (changed.length === 0) return map;
    const next: GameMap = { ...map };
    for (const k of changed) (next as Record<string, unknown>)[k] = input[k];
    if (changed.includes("gridWidth") || changed.includes("gridHeight")) {
      const outside = this.listTokens(sessionId, mapId).filter(
        (t) => t.x + t.size > next.gridWidth || t.y + t.size > next.gridHeight,
      );
      if (outside.length > 0) {
        throw new GameError(
          "invalid",
          `grid ${next.gridWidth}x${next.gridHeight} would leave tokens outside it: ` +
            outside.map((t) => `${t.name} (${t.id}) at (${t.x},${t.y})`).join(", "),
        );
      }
    }
    this.mutate(() => {
      this.db
        .prepare(
          `UPDATE maps SET name = ?, image_url = ?, grid_width = ?, grid_height = ?,
             cell_px = ?, offset_x = ?, offset_y = ? WHERE id = ?`,
        )
        .run(
          next.name,
          next.imageUrl,
          next.gridWidth,
          next.gridHeight,
          next.cellPx,
          next.offsetX,
          next.offsetY,
          mapId,
        );
      this.record(sessionId, actorOf(by), { type: "map_updated", map: next, changed });
    });
    return next;
  }

  /** Deletes a map and its tokens. If it was the active map, no map is active afterwards. */
  deleteMap(sessionId: string, by: DmViewer, mapId: string): void {
    const map = this.getMap(sessionId, mapId);
    const wasActive = this.getSession(sessionId).activeMapId === mapId;
    this.mutate(() => {
      if (wasActive) {
        this.db.prepare("UPDATE sessions SET active_map_id = NULL WHERE id = ?").run(sessionId);
        this.record(sessionId, actorOf(by), { type: "active_map_changed", mapId: null });
      }
      this.db.prepare("DELETE FROM maps WHERE id = ?").run(mapId);
      this.record(sessionId, actorOf(by), { type: "map_deleted", map });
    });
  }

  // -------------------------------------------------------------------------
  // Tokens
  // -------------------------------------------------------------------------

  listTokens(sessionId: string, mapId?: string): Token[] {
    const rows = mapId
      ? this.db
          .prepare("SELECT * FROM tokens WHERE session_id = ? AND map_id = ? ORDER BY created_at")
          .all(sessionId, mapId)
      : this.db
          .prepare("SELECT * FROM tokens WHERE session_id = ? ORDER BY created_at")
          .all(sessionId);
    return (rows as Row[]).map(toToken);
  }

  getToken(sessionId: string, tokenId: string): Token {
    const row = this.db
      .prepare("SELECT * FROM tokens WHERE session_id = ? AND id = ?")
      .get(sessionId, tokenId) as Row | undefined;
    if (!row) throw new GameError("not_found", `token ${tokenId} not found`);
    return toToken(row);
  }

  createToken(sessionId: string, by: DmViewer, input: CreateTokenInput): Token {
    const map = this.getMap(sessionId, input.mapId);
    if (input.ownerPlayerId) this.requirePlayer(sessionId, input.ownerPlayerId);
    this.checkBounds(map, input.x, input.y, input.size);
    const token: Token = { id: newId("tok"), sessionId, ...input };
    this.mutate(() => {
      this.db
        .prepare(
          `INSERT INTO tokens (id, session_id, map_id, name, image_url, color, x, y, size,
             owner_player_id, hidden, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          token.id,
          sessionId,
          token.mapId,
          token.name,
          token.imageUrl,
          token.color,
          token.x,
          token.y,
          token.size,
          token.ownerPlayerId,
          token.hidden ? 1 : 0,
          now(),
        );
      this.record(sessionId, actorOf(by), { type: "token_added", token });
    });
    return token;
  }

  /**
   * Moves a token. The DM may move any token. A player may only move a token
   * they own that is visible and on the active map.
   */
  moveToken(sessionId: string, viewer: Viewer, tokenId: string, x: number, y: number): Token {
    const token = this.getToken(sessionId, tokenId);
    if (viewer.kind === "player") {
      if (token.ownerPlayerId !== viewer.player.id) {
        throw new GameError("forbidden", "you can only move your own tokens");
      }
      if (token.hidden) throw new GameError("forbidden", "token is hidden");
      if (this.getSession(sessionId).activeMapId !== token.mapId) {
        throw new GameError("forbidden", "token is not on the active map");
      }
    }
    const map = this.getMap(sessionId, token.mapId);
    this.checkBounds(map, x, y, token.size);
    if (token.x === x && token.y === y) return token;

    const moved: Token = { ...token, x, y };
    this.mutate(() => {
      this.db.prepare("UPDATE tokens SET x = ?, y = ? WHERE id = ?").run(x, y, tokenId);
      this.record(sessionId, actorOf(viewer), {
        type: "token_moved",
        token: moved,
        from: { x: token.x, y: token.y },
        to: { x, y },
      });
    });
    return moved;
  }

  /** DM-only: change any token property, including position. */
  updateToken(sessionId: string, by: DmViewer, tokenId: string, input: UpdateTokenInput): Token {
    let token = this.getToken(sessionId, tokenId);
    const { x, y, ...rest } = input;
    if (x !== undefined && y !== undefined) {
      // Check the move against the new size if the size is changing too.
      const map = this.getMap(sessionId, token.mapId);
      this.checkBounds(map, x, y, rest.size ?? token.size);
    }
    if (rest.ownerPlayerId) this.requirePlayer(sessionId, rest.ownerPlayerId);

    const changed = (Object.keys(rest) as (keyof typeof rest)[]).filter(
      (k) => rest[k] !== undefined && rest[k] !== token[k],
    );
    if (changed.length > 0) {
      const next: Token = { ...token };
      for (const k of changed) (next as Record<string, unknown>)[k] = rest[k];
      if (x === undefined) {
        this.checkBounds(this.getMap(sessionId, token.mapId), next.x, next.y, next.size);
      }
      this.mutate(() => {
        this.db
          .prepare(
            `UPDATE tokens SET name = ?, image_url = ?, color = ?, size = ?,
               owner_player_id = ?, hidden = ? WHERE id = ?`,
          )
          .run(
            next.name,
            next.imageUrl,
            next.color,
            next.size,
            next.ownerPlayerId,
            next.hidden ? 1 : 0,
            tokenId,
          );
        this.record(sessionId, actorOf(by), { type: "token_updated", token: next, changed });
      });
      token = next;
    }
    if (x !== undefined && y !== undefined) {
      token = this.moveToken(sessionId, by, tokenId, x, y);
    }
    return token;
  }

  removeToken(sessionId: string, by: DmViewer, tokenId: string): void {
    const token = this.getToken(sessionId, tokenId);
    this.mutate(() => {
      this.db.prepare("DELETE FROM tokens WHERE id = ?").run(tokenId);
      this.record(sessionId, actorOf(by), { type: "token_removed", token });
    });
  }

  // -------------------------------------------------------------------------
  // Views
  // -------------------------------------------------------------------------

  /** What a client should render: the active map and the tokens it may see. */
  snapshot(sessionId: string, viewer: Viewer): Extract<ServerMessage, { type: "snapshot" }> {
    const session = this.getSession(sessionId);
    const map = session.activeMapId ? this.getMap(sessionId, session.activeMapId) : null;
    const tokens = map
      ? this.listTokens(sessionId, map.id).filter((t) => viewer.kind === "dm" || !t.hidden)
      : [];
    return {
      type: "snapshot",
      session,
      you: viewer,
      map,
      tokens,
      players: this.listPlayers(sessionId),
    };
  }

  // -------------------------------------------------------------------------
  // Event log
  // -------------------------------------------------------------------------

  getEvents(sessionId: string, q: EventQuery): GameEvent[] {
    const limit = Math.min(Math.max(q.limit ?? 100, 1), 500);
    const where = ["session_id = ?", "seq > ?"];
    const params: (string | number)[] = [sessionId, q.since];
    if (q.excludeDm) where.push("actor_kind != 'dm'");
    if (q.excludeActorId) {
      where.push("(actor_id IS NULL OR actor_id != ?)");
      params.push(q.excludeActorId);
    }
    const sql = `SELECT * FROM events WHERE ${where.join(" AND ")} ORDER BY seq LIMIT ?`;
    return (this.db.prepare(sql).all(...params, limit) as Row[]).map(toEvent);
  }

  /** The most recent events, oldest first. */
  recentEvents(sessionId: string, count: number): GameEvent[] {
    const n = Math.min(Math.max(count, 1), 500);
    const rows = this.db
      .prepare("SELECT * FROM events WHERE session_id = ? ORDER BY seq DESC LIMIT ?")
      .all(sessionId, n) as Row[];
    return rows.reverse().map(toEvent);
  }

  /** Latest event seq for the session (0 if none). Use as a starting cursor. */
  latestSeq(sessionId: string): number {
    const row = this.db
      .prepare("SELECT COALESCE(MAX(seq), 0) AS seq FROM events WHERE session_id = ?")
      .get(sessionId) as Row;
    return Number(row.seq);
  }

  /**
   * Like getEvents, but if nothing matches yet, waits up to timeoutMs for a
   * matching event. Returns [] on timeout or abort.
   */
  async waitForEvents(
    sessionId: string,
    q: EventQuery,
    timeoutMs: number,
    signal?: AbortSignal,
  ): Promise<GameEvent[]> {
    const ready = this.getEvents(sessionId, q);
    if (ready.length > 0 || timeoutMs <= 0) return ready;

    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        off();
        signal?.removeEventListener("abort", done);
        resolve();
      };
      const timer = setTimeout(done, timeoutMs);
      const off = this.onEvent((e) => {
        if (e.sessionId !== sessionId || e.seq <= q.since || !matchesActor(e, q)) return;
        done();
      });
      signal?.addEventListener("abort", done, { once: true });
    });
    return this.getEvents(sessionId, q);
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  private pending: GameEvent[] = [];

  /** Runs writes in a transaction, then emits the events they recorded. */
  private mutate(fn: () => void): void {
    try {
      tx(this.db, fn);
    } catch (err) {
      this.pending = [];
      throw err;
    }
    this.flush();
  }

  /** Writes an event row. Must be called inside mutate(). */
  private record(sessionId: string, actor: Actor, data: GameEventData): void {
    const ts = now();
    const actorJson = JSON.stringify(actor);
    const res = this.db
      .prepare(
        "INSERT INTO events (session_id, ts, actor_kind, actor_id, actor, type, data) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(sessionId, ts, actor.kind, actorId(actor), actorJson, data.type, JSON.stringify(data));
    this.pending.push({ ...data, seq: Number(res.lastInsertRowid), sessionId, ts, actor });
  }

  /** Emits events recorded by a committed transaction. */
  private flush(): void {
    const events = this.pending;
    this.pending = [];
    for (const e of events) this.bus.emit("event", e);
  }

  private requirePlayer(sessionId: string, playerId: string): void {
    const row = this.db
      .prepare("SELECT 1 FROM players WHERE session_id = ? AND id = ?")
      .get(sessionId, playerId);
    if (!row) throw new GameError("not_found", `player ${playerId} not found`);
  }

  private checkBounds(map: GameMap, x: number, y: number, size: number): void {
    if (x < 0 || y < 0 || x + size > map.gridWidth || y + size > map.gridHeight) {
      throw new GameError(
        "invalid",
        `position (${x},${y}) with size ${size} is outside the ${map.gridWidth}x${map.gridHeight} grid`,
      );
    }
  }
}
