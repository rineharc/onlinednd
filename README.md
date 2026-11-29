# onlinednd

A battle-map server for D&D campaigns run by an AI dungeon master. The server
holds the game state (maps and tokens). Players move their own tokens from a
browser; the AI DM (a Hermes agent) can create maps and tokens and move
anything.

**Status:** proof of concept complete: game server, player web app, MCP
endpoint for the AI DM, and DM tools in the web app for a human DM.

## Layout

```
packages/shared   zod schemas + types shared by server, web app and DM tools
packages/server   Fastify server: REST API, WebSocket hub, SQLite storage
packages/web      Player web app: React + react-konva battle map
```

## Running

Requires Node 26+ (uses built-in `node:sqlite` and runs TypeScript directly; no build step).

```sh
npm install
npm run dev        # server + Vite dev server; open http://localhost:5173
npm start          # build the web app, then serve everything from :3000
npm test
npm run typecheck
```

On startup the server prints the **human and AI DM keys**, the **invite
code**, a **player link** (`/?session=default&invite=<code>`) and a **DM view
link** (`/?session=default&dm=<key>`). Send players the player link; they
enter a name and join. The DM view link opens the web app as the human DM, with the
DM tools described below.

## AI DM (Hermes) via MCP

The server exposes an MCP endpoint (Streamable HTTP, stateless):

```
POST /mcp/sessions/<session>      Authorization: Bearer <AI DM key>
```

Add it to Hermes in `~/.hermes/config.yaml`, then run `/reload-mcp` in a
Hermes session (or `hermes mcp test onlinednd`):

```yaml
mcp_servers:
  onlinednd:
    url: "http://localhost:3000/mcp/sessions/default"   # :8080 via the web container also works
    headers:
      Authorization: "Bearer ${ONLINEDND_AI_DM_KEY}"     # put the key in ~/.hermes/.env
    timeout: 300   # Hermes default; wait_for_events never blocks longer than 240 s
```

| Tool              | What it does                                                                 |
|-------------------|-------------------------------------------------------------------------------|
| `get_board_state` | Text description of a map (default: active): tokens with positions, owners, visibility, an ASCII grid, players, other maps |
| `list_maps`       | All maps, marking the active one                                             |
| `list_players`    | Joined players and the invite link                                            |
| `get_events`      | What happened since the AI last looked (remembers its position; skips its own actions unless `include_own`) |
| `wait_for_events` | Blocks until a player or another DM acts, or `timeout_seconds` (≤ 240) passes |
| `create_map`      | New map, optionally over an image, optionally made active                     |
| `update_map`      | Change name, image, grid size, cell size or grid offset                       |
| `delete_map`      | Delete a map and its tokens                                                   |
| `set_active_map`  | Choose which map players see                                                  |
| `add_token`       | Place a token (size, colour, image, owner, hidden)                            |
| `move_token`      | Move any token                                                                |
| `update_token`    | Rename, resize, recolour, change image, assign owner, hide or reveal          |
| `remove_token`    | Remove a token                                                                |

Tools return plain text with IDs (`map_…`, `tok_…`, `plr_…`) because models
read that more reliably than JSON. Errors come back as tool errors with a
readable message (e.g. "position (10,0) with size 1 is outside the 10x10
grid"). The server also sends MCP `instructions` explaining coordinates and
the get_board_state → act → wait_for_events loop.

Every tool calls the same server code as the REST API, so a human DM (via
the web app or REST) can do everything the AI DM can, and vice versa.

## Docker

```sh
docker compose up --build
docker compose logs server   # shows the DM key, invite code and links
```

Then open the player link (http://localhost:8080/?session=default&invite=…).
The DM keys default to `dev-dm-key` (human) and `dev-ai-dm-key` (AI); set
`DM_KEY` / `AI_DM_KEY` in your shell or a `.env` file to change them. Game data is kept in the `server-data` volume
(`docker compose down -v` wipes it).

| Image    | Dockerfile                  | Port | What it does                                              |
|----------|-----------------------------|------|-----------------------------------------------------------|
| `server` | `docker/server.Dockerfile`  | 3000 | API, WebSocket, SQLite + uploads in `/data`                |
| `web`    | `docker/web.Dockerfile`     | 8080 | nginx: serves the app, forwards `/api`, `/ws`, `/mcp`, `/uploads` to `SERVER_URL` |

Both run as non-root and have health checks (`/api/health`, `/healthz`).
Port 3000 is also published so an AI DM on the host can call the API directly.

### Notes for Kubernetes

- **The server must run as a single replica.** State is in SQLite and live
  updates go through an in-process event bus. Use a PersistentVolumeClaim for
  `/data` and `strategy: Recreate` so two pods never share the database.
- The web pods are stateless and can scale freely.
- Put `DM_KEY` and `AI_DM_KEY` in a Secret, and set `PUBLIC_URL` to the public address.
- Either keep nginx forwarding (point `SERVER_URL` at the server Service), or
  route `/api`, `/ws`, `/mcp` and `/uploads` to the server in the Ingress.
  Raise the Ingress read timeout for WebSockets, the 50 s event long-poll and
  MCP `wait_for_events` (up to 240 s), e.g. to 270 s.

## Web app

- Pan by dragging the background, zoom with the mouse wheel.
- Drag your own tokens (gold ring); they snap to the grid. Moves show at once
  and roll back with a message if the server rejects them.
- The sidebar shows the cell under the cursor, so players can tell the DM
  things like "I move to (5, 3)".
- The login is kept in `localStorage`; "Leave game" clears it.

### DM tools (human DM)

Logging in with a DM key adds a DM panel (loaded only for DMs). It can do
everything the AI DM's MCP tools can, through the same server code:

- **Tokens:** fill in a token (name, size, colour, image, controlling player,
  hidden) and click the map to place it; click again to place more, numbered
  "Goblin 2", "Goblin 3"… Click a token on the map or in the list to select
  it, then hide/reveal, edit or remove it. DMs can drag any token.
- **Maps:** create maps (upload or link an image, set the grid, or "fit
  columns and rows to image"), edit, delete, and choose which map players see.
  **Preview** opens any map on your own screen only, so you can set it up
  before showing it; changes from the AI DM appear on it live.
- **Players:** invite link with a copy button, and who controls which token.
- **Log:** live feed of everything players and DMs (including the AI) do,
  in the same wording the AI DM reads.

| Env var      | Default       | Purpose                                        |
|--------------|---------------|------------------------------------------------|
| `PORT`       | `3000`        |                                                |
| `HOST`       | `127.0.0.1`   | Use `0.0.0.0` to allow other machines to join  |
| `DATA_DIR`   | `./data`      | SQLite database and uploaded images            |
| `DM_KEY`     | random        | Key for the "Human DM" login                   |
| `AI_DM_KEY`  | random        | Key for the "AI DM" login                      |
| `SESSION_ID` | `default`     | The game created on first start                |
| `PUBLIC_URL` | from host/port| Base URL for the links in the startup banner   |
| `WEB_DIR`    | `packages/web/dist` | Built web app served at `/`              |

## Concepts

- **Session** = one game. Everything is scoped by session ID in the URL. The
  proof of concept creates a single `default` session.
- **Positions are grid cells**, 0-indexed, `x` = column, `y` = row. A token's
  `size` is its footprint in cells (1 = medium, 2 = large, …).
- **Permissions:** the DM can do anything. A player can only move tokens they
  own that are visible and on the active map. Players never see hidden tokens.
- **DM logins:** a game has several named DMs, by default "AI DM" (the agent)
  and "Human DM" (a person assisting). Both can do everything; each has its
  own key. Random keys are generated on first start and kept in the database;
  set `DM_KEY` / `AI_DM_KEY` to choose them.
- **Event log:** every change is recorded with who made it (player or which
  DM). The AI DM reads it to learn what players and the human DM did.

## Auth

Send `Authorization: Bearer <credential>`, where the credential is a DM key
or a player's `authToken` (from joining). WebSockets take it as `?token=`.

## REST API

All paths are under `/api/sessions/:sid`.

| Method | Path                     | Who    | Body / query                                                                 |
|--------|--------------------------|--------|-------------------------------------------------------------------------------|
| POST   | `/join`                  | anyone | `{name, inviteCode}` → `{player, authToken}`                                  |
| GET    | `/state`                 | any    | Active map + visible tokens + players                                        |
| PUT    | `/tokens/:tid/position`  | any    | `{x, y}`                                                                      |
| GET    | `/players`               | any    |                                                                               |
| GET    | `/maps`                  | DM     |                                                                               |
| POST   | `/maps`                  | DM     | `{name, gridWidth, gridHeight, imageUrl?, cellPx?, offsetX?, offsetY?}`       |
| GET    | `/maps/:mid`             | DM     | Map with all its tokens                                                      |
| PATCH  | `/maps/:mid`             | DM     | Any of `name, imageUrl, gridWidth, gridHeight, cellPx, offsetX, offsetY`      |
| DELETE | `/maps/:mid`             | DM     | Deletes the map and its tokens                                                |
| PUT    | `/active-map`            | DM     | `{mapId}` (or `null`)                                                         |
| GET    | `/invite`                | DM     | `{inviteCode, url}`                                                           |
| GET    | `/tokens?mapId=`         | DM     |                                                                               |
| POST   | `/tokens`                | DM     | `{mapId, name, x, y, size?, color?, imageUrl?, ownerPlayerId?, hidden?}`      |
| PATCH  | `/tokens/:tid`           | DM     | Any of `name, x, y, size, color, imageUrl, ownerPlayerId, hidden`             |
| DELETE | `/tokens/:tid`           | DM     |                                                                               |
| GET    | `/events`                | DM     | `?since=<seq>&excludeSelf=true&excludeDm=true&wait=<seconds ≤50>` → `{events, cursor}` |
| POST   | `/uploads`               | DM     | multipart image (≤20 MB) → `{url}`, served from `/uploads/…`                 |

`GET /events?wait=30` is a long poll: it returns as soon as a matching event
exists, or an empty list after 30 seconds. `excludeSelf=true` leaves out the
caller's own actions (so the AI isn't woken by its own moves but still sees
the human DM's); `excludeDm=true` leaves out every DM's actions.

Example:

```sh
KEY=...; S=http://localhost:3000/api/sessions/default
curl -s -H "Authorization: Bearer $KEY" -H 'content-type: application/json' \
  -d '{"name":"Goblin cave","gridWidth":20,"gridHeight":15}' $S/maps
```

## WebSocket

`ws://host/ws/sessions/:sid?token=<credential>`

Server → client: `snapshot` (on connect and when the active map changes),
`token_upsert`, `token_removed`, `player_joined`, `move_rejected`, `error`, `pong`.

Client → server: `{type:"move_token", tokenId, x, y, requestId?}`, `{type:"ping"}`.

A successful move arrives as a `token_upsert` for every client, including the
mover. A failed move gets `move_rejected` with the token's real position, so
the client can put it back. Bad credentials close the socket with code 4001.
See `packages/shared/src/index.ts` for the exact message types.
