/**
 * MCP endpoint for the AI DM: POST /mcp/sessions/:sid with a DM key as a
 * bearer token. Stateless: each request gets a fresh MCP server bound to the
 * calling DM, so nothing is held in memory between requests.
 *
 * Every tool calls the same Game methods as the REST API, so the AI DM and a
 * human DM using the web app can do exactly the same things.
 */
import type { FastifyInstance } from "fastify";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z, ZodError } from "zod";
import {
  CreateMapInput,
  CreateTokenInput,
  UpdateMapInput,
  UpdateTokenInput,
  type DmViewer,
} from "@onlinednd/shared";
import { GameError, type Game } from "../game.ts";
import { describeBoard, describeEvents, describeMap, describeToken, COORDS_NOTE } from "../format.ts";
import { bearer } from "./api.ts";

/**
 * Longest a wait_for_events call may block. Kept under Hermes's default
 * 300 s tool-call timeout; proxies in front of /mcp must allow it too.
 */
export const MAX_WAIT_SECONDS = 240;

const INSTRUCTIONS = `You are a dungeon master's assistant tool for an online D&D battle map.
Players see the active map and the tokens on it in their browsers, and can drag only their own tokens.
You can create maps, add, move, hide and remove any token, and assign tokens to players.
${COORDS_NOTE}
Typical loop: call get_board_state to see the battlefield, act with the token tools, then call
wait_for_events to block until a player (or another DM) does something, and react.
Other DMs may act too (e.g. "Human DM"); their actions appear in the event log like a player's.
IDs look like map_1a2b3c4d, tok_1a2b3c4d, plr_1a2b3c4d.`;

type Text = CallToolResult;

const text = (t: string): Text => ({ content: [{ type: "text", text: t }] });

/** Runs a tool body and turns game and validation errors into tool errors the model can read. */
async function run(fn: () => string | Promise<string>): Promise<Text> {
  try {
    return text(await fn());
  } catch (err) {
    if (err instanceof GameError) return { ...text(`Error: ${err.message}`), isError: true };
    if (err instanceof ZodError) {
      const msg = err.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ");
      return { ...text(`Error: ${msg}`), isError: true };
    }
    throw err;
  }
}

const cell = (axis: "x" | "y") =>
  z.number().int().min(0).describe(axis === "x" ? "Column, 0 = leftmost" : "Row, 0 = top");
const imageUrl = z
  .string()
  .describe("Image URL (http(s) or a /uploads/... path from an upload). Use null to remove.")
  .nullable();
const color = z.string().describe("Fill colour as #rrggbb");

function buildServer(
  game: Game,
  sid: string,
  by: DmViewer,
  inviteInfo: (sessionId: string) => { inviteCode: string; url: string },
): McpServer {
  const server = new McpServer(
    { name: "onlinednd", version: "0.1.0" },
    { instructions: INSTRUCTIONS },
  );
  const playersById = () => new Map(game.listPlayers(sid).map((p) => [p.id, p]));

  const activeMapId = (): string => {
    const id = game.getSession(sid).activeMapId;
    if (!id) throw new GameError("invalid", "no map is active; pass map_id or call set_active_map first");
    return id;
  };

  // --- Reading the game ------------------------------------------------------

  server.registerTool(
    "get_board_state",
    {
      title: "Get board state",
      description:
        "Describe a map (default: the active one): its grid, every token with position, size, owner " +
        "and visibility, an ASCII picture of the grid, the players, and other maps.",
      inputSchema: {
        map_id: z.string().optional().describe("Map to describe; defaults to the active map"),
        include_grid: z.boolean().optional().describe("Include the ASCII grid picture (default true)"),
      },
      annotations: { readOnlyHint: true },
    },
    ({ map_id, include_grid }) =>
      run(() => {
        const session = game.getSession(sid);
        const mapId = map_id ?? session.activeMapId;
        const map = mapId ? game.getMap(sid, mapId) : null;
        return describeBoard(
          {
            map,
            isActive: map !== null && map.id === session.activeMapId,
            tokens: map ? game.listTokens(sid, map.id) : [],
            players: game.listPlayers(sid),
            otherMaps: game.listMaps(sid).filter((m) => m.id !== map?.id),
          },
          include_grid ?? true,
        );
      }),
  );

  server.registerTool(
    "list_maps",
    {
      title: "List maps",
      description: "List all maps in this game and which one is active.",
      annotations: { readOnlyHint: true },
    },
    () =>
      run(() => {
        const active = game.getSession(sid).activeMapId;
        const maps = game.listMaps(sid);
        if (maps.length === 0) return "No maps yet. Use create_map.";
        return maps.map((m) => `${m.id === active ? "* " : "  "}${describeMap(m)}`).join("\n") +
          "\n(* = active)";
      }),
  );

  server.registerTool(
    "list_players",
    {
      title: "List players",
      description: "List the players who have joined, plus the invite link to send new players.",
      annotations: { readOnlyHint: true },
    },
    () =>
      run(() => {
        const players = game.listPlayers(sid);
        const invite = inviteInfo(sid);
        const lines = players.length
          ? players.map((p) => `${p.name} (${p.id})`)
          : ["No players have joined yet."];
        return [...lines, "", `Invite link: ${invite.url}`, `Invite code: ${invite.inviteCode}`].join("\n");
      }),
  );

  const eventArgs = {
    include_own: z
      .boolean()
      .optional()
      .describe("Also return your own actions (default false: only players' and other DMs' actions)"),
  };

  server.registerTool(
    "get_events",
    {
      title: "Get events",
      description:
        "Return what happened since you last checked: player joins and moves, other DMs' changes. " +
        "Remembers your position, so repeated calls return only new events. Pass since to re-read from a point.",
      inputSchema: {
        since: z.number().int().min(0).optional().describe("Read events after this number instead of your saved position"),
        limit: z.number().int().min(1).max(200).optional().describe("Most events to return (default 50)"),
        ...eventArgs,
      },
    },
    ({ since, limit, include_own }) =>
      run(() => {
        const from = since ?? game.dmCursor(by.dm.id);
        const max = limit ?? 50;
        const found = game.getEvents(sid, {
          since: from,
          limit: max + 1,
          ...(include_own ? {} : { excludeActorId: by.dm.id }),
        });
        const events = found.slice(0, max);
        const cursor = events.at(-1)?.seq ?? from;
        if (since === undefined) game.setDmCursor(by.dm.id, cursor);
        return describeEvents(events, cursor, found.length > max);
      }),
  );

  server.registerTool(
    "wait_for_events",
    {
      title: "Wait for events",
      description:
        "Block until something happens (a player moves or joins, another DM acts) or the timeout passes, " +
        "then return the new events. Use this to wait for players' turns instead of polling.",
      inputSchema: {
        timeout_seconds: z
          .number()
          .int()
          .min(1)
          .max(MAX_WAIT_SECONDS)
          .optional()
          .describe(`How long to wait (default 30, max ${MAX_WAIT_SECONDS})`),
        ...eventArgs,
      },
      annotations: { readOnlyHint: true },
    },
    ({ timeout_seconds, include_own }, extra) =>
      run(async () => {
        const from = game.dmCursor(by.dm.id);
        const max = 50;
        const found = await game.waitForEvents(
          sid,
          { since: from, limit: max + 1, ...(include_own ? {} : { excludeActorId: by.dm.id }) },
          (timeout_seconds ?? 30) * 1000,
          extra.signal,
        );
        const events = found.slice(0, max);
        const cursor = events.at(-1)?.seq ?? from;
        game.setDmCursor(by.dm.id, cursor);
        return describeEvents(events, cursor, found.length > max);
      }),
  );

  // --- Maps -------------------------------------------------------------------

  server.registerTool(
    "create_map",
    {
      title: "Create map",
      description:
        "Create a battle map: a grid, optionally over a background image. For an image, set cell_px to the " +
        "size of one grid square in image pixels and offset_x/offset_y to where the grid starts.",
      inputSchema: {
        name: z.string().describe("Map name shown to players"),
        grid_width: z.number().int().min(1).max(200).describe("Number of columns"),
        grid_height: z.number().int().min(1).max(200).describe("Number of rows"),
        image_url: imageUrl.optional(),
        cell_px: z.number().int().min(8).max(512).optional().describe("Pixels per grid cell on the image (default 70)"),
        offset_x: z.number().int().min(0).optional().describe("Pixel x where the grid starts on the image (default 0)"),
        offset_y: z.number().int().min(0).optional().describe("Pixel y where the grid starts on the image (default 0)"),
        make_active: z.boolean().optional().describe("Show it to players right away (default false)"),
      },
    },
    (a) =>
      run(() => {
        const map = game.createMap(
          sid,
          by,
          CreateMapInput.parse({
            name: a.name,
            gridWidth: a.grid_width,
            gridHeight: a.grid_height,
            imageUrl: a.image_url,
            cellPx: a.cell_px,
            offsetX: a.offset_x,
            offsetY: a.offset_y,
          }),
        );
        if (a.make_active) game.setActiveMap(sid, by, map.id);
        return `Created map ${describeMap(map)}${a.make_active ? ". It is now active." : ". It is not active yet."}`;
      }),
  );

  server.registerTool(
    "update_map",
    {
      title: "Update map",
      description: "Change a map's name, image or grid (size, cell size, offset). Only the fields you pass change.",
      inputSchema: {
        map_id: z.string(),
        name: z.string().optional(),
        image_url: imageUrl.optional(),
        grid_width: z.number().int().min(1).max(200).optional(),
        grid_height: z.number().int().min(1).max(200).optional(),
        cell_px: z.number().int().min(8).max(512).optional(),
        offset_x: z.number().int().min(0).optional(),
        offset_y: z.number().int().min(0).optional(),
      },
    },
    (a) =>
      run(() => {
        const map = game.updateMap(
          sid,
          by,
          a.map_id,
          UpdateMapInput.parse({
            name: a.name,
            imageUrl: a.image_url,
            gridWidth: a.grid_width,
            gridHeight: a.grid_height,
            cellPx: a.cell_px,
            offsetX: a.offset_x,
            offsetY: a.offset_y,
          }),
        );
        return `Map is now ${describeMap(map)} (cell ${map.cellPx}px, offset ${map.offsetX},${map.offsetY})`;
      }),
  );

  server.registerTool(
    "delete_map",
    {
      title: "Delete map",
      description: "Delete a map and all its tokens. If it is the active map, players will see no map.",
      inputSchema: { map_id: z.string() },
      annotations: { destructiveHint: true },
    },
    ({ map_id }) =>
      run(() => {
        const map = game.getMap(sid, map_id);
        game.deleteMap(sid, by, map_id);
        return `Deleted map "${map.name}" (${map.id}) and its tokens.`;
      }),
  );

  server.registerTool(
    "set_active_map",
    {
      title: "Set active map",
      description: "Choose which map players see. Pass null to show no map.",
      inputSchema: { map_id: z.string().nullable() },
    },
    ({ map_id }) =>
      run(() => {
        game.setActiveMap(sid, by, map_id);
        return map_id ? `Players now see map ${describeMap(game.getMap(sid, map_id))}` : "No map is active now.";
      }),
  );

  // --- Tokens -----------------------------------------------------------------

  server.registerTool(
    "add_token",
    {
      title: "Add token",
      description:
        "Place a token (a creature or object) on a map. Give it an owner_player_id to let that player move it. " +
        "Hidden tokens are visible only to DMs until revealed with update_token.",
      inputSchema: {
        name: z.string(),
        x: cell("x"),
        y: cell("y"),
        map_id: z.string().optional().describe("Defaults to the active map"),
        size: z.number().int().min(1).max(10).optional().describe("Cells per side: 1 medium, 2 large, 3 huge, 4 gargantuan (default 1)"),
        color: color.optional(),
        image_url: imageUrl.optional(),
        owner_player_id: z.string().nullable().optional().describe("Player who may move it (default: DM only)"),
        hidden: z.boolean().optional().describe("Hide from players (default false)"),
      },
    },
    (a) =>
      run(() => {
        const token = game.createToken(
          sid,
          by,
          CreateTokenInput.parse({
            mapId: a.map_id ?? activeMapId(),
            name: a.name,
            x: a.x,
            y: a.y,
            size: a.size,
            color: a.color,
            imageUrl: a.image_url,
            ownerPlayerId: a.owner_player_id,
            hidden: a.hidden,
          }),
        );
        return `Added ${describeToken(token, playersById())}`;
      }),
  );

  server.registerTool(
    "move_token",
    {
      title: "Move token",
      description: "Move any token to a cell. The whole token must stay on the grid.",
      inputSchema: { token_id: z.string(), x: cell("x"), y: cell("y") },
    },
    ({ token_id, x, y }) =>
      run(() => {
        const before = game.getToken(sid, token_id);
        const token = game.moveToken(sid, by, token_id, x, y);
        return `Moved "${token.name}" (${token.id}) from (${before.x}, ${before.y}) to (${token.x}, ${token.y})`;
      }),
  );

  server.registerTool(
    "update_token",
    {
      title: "Update token",
      description:
        "Change a token: rename, resize, recolour, change image, assign or clear its owner, hide or reveal it. " +
        "Only the fields you pass change.",
      inputSchema: {
        token_id: z.string(),
        name: z.string().optional(),
        size: z.number().int().min(1).max(10).optional(),
        color: color.optional(),
        image_url: imageUrl.optional(),
        owner_player_id: z.string().nullable().optional().describe("Player who may move it; null = DM only"),
        hidden: z.boolean().optional(),
      },
    },
    (a) =>
      run(() => {
        const token = game.updateToken(
          sid,
          by,
          a.token_id,
          UpdateTokenInput.parse({
            name: a.name,
            size: a.size,
            color: a.color,
            imageUrl: a.image_url,
            ownerPlayerId: a.owner_player_id,
            hidden: a.hidden,
          }),
        );
        return `Token is now ${describeToken(token, playersById())}`;
      }),
  );

  server.registerTool(
    "remove_token",
    {
      title: "Remove token",
      description: "Remove a token from its map.",
      inputSchema: { token_id: z.string() },
      annotations: { destructiveHint: true },
    },
    ({ token_id }) =>
      run(() => {
        const token = game.getToken(sid, token_id);
        game.removeToken(sid, by, token_id);
        return `Removed "${token.name}" (${token.id})`;
      }),
  );

  return server;
}

export function registerMcp(
  app: FastifyInstance,
  game: Game,
  inviteInfo: (sessionId: string) => { inviteCode: string; url: string },
): void {
  app.post<{ Params: { sid: string } }>("/mcp/sessions/:sid", async (req, reply) => {
    const viewer = game.authenticate(req.params.sid, bearer(req));
    if (viewer.kind !== "dm") throw new GameError("forbidden", "MCP access needs a DM key");

    const server = buildServer(game, req.params.sid, viewer, inviteInfo);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined, // stateless
      enableJsonResponse: true,
    });
    reply.hijack();
    reply.raw.on("close", () => {
      void transport.close();
      void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req.raw, reply.raw, req.body);
  });

  // Stateless server: no server-initiated streams or sessions to end.
  app.route({
    method: ["GET", "DELETE"],
    url: "/mcp/sessions/:sid",
    handler: async (_req, reply) =>
      reply.code(405).send({
        jsonrpc: "2.0",
        error: { code: -32000, message: "Method not allowed" },
        id: null,
      }),
  });
}
