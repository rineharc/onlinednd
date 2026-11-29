# onlinednd

A battle-map server for D&D campaigns run by an AI dungeon master. The server
holds the game state (maps and tokens). Players move their own tokens from a
browser; the AI DM (a Hermes agent) can create maps and tokens and move
anything.

**Status:** steps 1–2 of 4 done: game server and player web app. Still to
come: MCP endpoint for the AI DM, end-to-end test with Hermes.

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
enter a name and join. The DM view shows hidden tokens and can drag anything.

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
| `web`    | `docker/web.Dockerfile`     | 8080 | nginx: serves the app, forwards `/api`, `/ws`, `/uploads` to `SERVER_URL` |

Both run as non-root and have health checks (`/api/health`, `/healthz`).
Port 3000 is also published so an AI DM on the host can call the API directly.

### Notes for Kubernetes

- **The server must run as a single replica.** State is in SQLite and live
  updates go through an in-process event bus. Use a PersistentVolumeClaim for
  `/data` and `strategy: Recreate` so two pods never share the database.
- The web pods are stateless and can scale freely.
- Put `DM_KEY` and `AI_DM_KEY` in a Secret, and set `PUBLIC_URL` to the public address.
- Either keep nginx forwarding (point `SERVER_URL` at the server Service), or
  route `/api`, `/ws` and `/uploads` to the server in the Ingress. Raise the
  Ingress read timeout above 60 s for WebSockets and the 50 s event long-poll.

## Web app

- Pan by dragging the background, zoom with the mouse wheel.
- Drag your own tokens (gold ring); they snap to the grid. Moves show at once
  and roll back with a message if the server rejects them.
- The sidebar shows the cell under the cursor, so players can tell the DM
  things like "I move to (5, 3)".
- The login is kept in `localStorage`; "Leave game" clears it.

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
| PUT    | `/active-map`            | DM     | `{mapId}` (or `null`)                                                         |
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
