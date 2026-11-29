/**
 * Shared types and schemas for the game server, the player web app and the
 * AI DM tools. Positions are always in grid cells (0-indexed, x = column,
 * y = row), never pixels.
 */
import { z } from "zod";

export const Id = z.string().min(1).max(64);
const Name = z.string().trim().min(1).max(80);
const ImageUrl = z.string().max(2048).nullable();
const Color = z.string().regex(/^#[0-9a-fA-F]{6}$/, "color must be #rrggbb");
const Cell = z.number().int().min(0).max(999);

// ---------------------------------------------------------------------------
// Entities
// ---------------------------------------------------------------------------

export const SessionSchema = z.object({
  id: Id,
  name: z.string(),
  activeMapId: Id.nullable(),
});
export type Session = z.infer<typeof SessionSchema>;

export const PlayerSchema = z.object({
  id: Id,
  sessionId: Id,
  name: z.string(),
});
export type Player = z.infer<typeof PlayerSchema>;

/**
 * A dungeon master login. A game can have several, e.g. "AI DM" (the agent)
 * and "Human DM" (a person assisting). Each has its own key, and the event
 * log records which one acted.
 */
export const DungeonMasterSchema = z.object({
  id: Id,
  sessionId: Id,
  name: z.string(),
});
export type DungeonMaster = z.infer<typeof DungeonMasterSchema>;

export const MapSchema = z.object({
  id: Id,
  sessionId: Id,
  name: z.string(),
  /** Background image. Null means a plain grid. */
  imageUrl: ImageUrl,
  gridWidth: z.number().int(),
  gridHeight: z.number().int(),
  /** Size of one grid cell in image pixels. */
  cellPx: z.number().int(),
  /** Pixel offset of the grid's top-left corner on the image. */
  offsetX: z.number().int(),
  offsetY: z.number().int(),
});
export type GameMap = z.infer<typeof MapSchema>;

export const TokenSchema = z.object({
  id: Id,
  sessionId: Id,
  mapId: Id,
  name: z.string(),
  imageUrl: ImageUrl,
  color: z.string(),
  x: z.number().int(),
  y: z.number().int(),
  /** Footprint in cells (1 = medium, 2 = large, 3 = huge, ...). */
  size: z.number().int(),
  /** Player who may move this token. Null = DM-only. */
  ownerPlayerId: Id.nullable(),
  /** Hidden tokens are only visible to the DM. */
  hidden: z.boolean(),
});
export type Token = z.infer<typeof TokenSchema>;

// ---------------------------------------------------------------------------
// Inputs (REST / MCP)
// ---------------------------------------------------------------------------

export const CreateMapInput = z.object({
  name: Name,
  imageUrl: ImageUrl.optional().default(null),
  gridWidth: z.number().int().min(1).max(200),
  gridHeight: z.number().int().min(1).max(200),
  cellPx: z.number().int().min(8).max(512).default(70),
  offsetX: z.number().int().min(0).default(0),
  offsetY: z.number().int().min(0).default(0),
});
export type CreateMapInput = z.infer<typeof CreateMapInput>;

export const UpdateMapInput = z
  .object({
    name: Name,
    imageUrl: ImageUrl,
    gridWidth: z.number().int().min(1).max(200),
    gridHeight: z.number().int().min(1).max(200),
    cellPx: z.number().int().min(8).max(512),
    offsetX: z.number().int().min(0),
    offsetY: z.number().int().min(0),
  })
  .partial();
export type UpdateMapInput = z.infer<typeof UpdateMapInput>;

export const SetActiveMapInput = z.object({ mapId: Id.nullable() });

export const CreateTokenInput = z.object({
  mapId: Id,
  name: Name,
  x: Cell,
  y: Cell,
  size: z.number().int().min(1).max(10).default(1),
  imageUrl: ImageUrl.optional().default(null),
  color: Color.default("#c0392b"),
  ownerPlayerId: Id.nullable().optional().default(null),
  hidden: z.boolean().default(false),
});
export type CreateTokenInput = z.infer<typeof CreateTokenInput>;

export const UpdateTokenInput = z
  .object({
    name: Name,
    x: Cell,
    y: Cell,
    size: z.number().int().min(1).max(10),
    imageUrl: ImageUrl,
    color: Color,
    ownerPlayerId: Id.nullable(),
    hidden: z.boolean(),
  })
  .partial()
  .refine((v) => (v.x === undefined) === (v.y === undefined), {
    message: "x and y must be given together",
  });
export type UpdateTokenInput = z.infer<typeof UpdateTokenInput>;

export const JoinInput = z.object({
  name: Name,
  inviteCode: z.string().min(1).max(128),
});

// ---------------------------------------------------------------------------
// Event log (what the AI DM reads to learn what happened)
// ---------------------------------------------------------------------------

export type Actor =
  | { kind: "dm"; dmId: string; name: string }
  | { kind: "player"; playerId: string; name: string }
  | { kind: "system" };

export type GameEventData =
  | { type: "player_joined"; player: Player }
  | { type: "map_created"; map: GameMap }
  | { type: "map_updated"; map: GameMap; changed: string[] }
  | { type: "map_deleted"; map: GameMap }
  | { type: "active_map_changed"; mapId: string | null; mapName?: string | null }
  | { type: "token_added"; token: Token }
  | {
      type: "token_moved";
      token: Token;
      from: { x: number; y: number };
      to: { x: number; y: number };
    }
  | { type: "token_updated"; token: Token; changed: string[] }
  | { type: "token_removed"; token: Token };

export type GameEvent = GameEventData & {
  seq: number;
  sessionId: string;
  ts: string;
  actor: Actor;
};

// ---------------------------------------------------------------------------
// WebSocket protocol
// ---------------------------------------------------------------------------

export const ClientMessage = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("move_token"),
    tokenId: Id,
    x: Cell,
    y: Cell,
    /** Echoed back in move_rejected so the client can roll back. */
    requestId: z.string().max(64).optional(),
  }),
  z.object({ type: z.literal("ping") }),
]);
export type ClientMessage = z.infer<typeof ClientMessage>;

export type Viewer = { kind: "dm"; dm: DungeonMaster } | { kind: "player"; player: Player };
export type DmViewer = Extract<Viewer, { kind: "dm" }>;

export type ServerMessage =
  | {
      type: "snapshot";
      session: Session;
      you: Viewer;
      map: GameMap | null;
      tokens: Token[];
      players: Player[];
    }
  | { type: "token_upsert"; token: Token }
  | { type: "token_removed"; tokenId: string }
  | { type: "player_joined"; player: Player }
  /** DM clients only: every game event, for the activity feed. */
  | { type: "event"; event: GameEvent }
  | {
      type: "move_rejected";
      requestId?: string;
      tokenId: string;
      reason: string;
      /** Authoritative token state to roll back to, if it exists. */
      token?: Token;
    }
  | { type: "error"; message: string }
  | { type: "pong" };
