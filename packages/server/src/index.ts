import { join } from "node:path";
import { existsSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { openDb } from "./db.ts";
import { Game } from "./game.ts";
import { buildApp } from "./app.ts";

const PORT = Number(process.env.PORT ?? 3000);
const HOST = process.env.HOST ?? "127.0.0.1";
const DATA_DIR = process.env.DATA_DIR ?? join(process.cwd(), "data");
const SESSION_ID = process.env.SESSION_ID ?? "default";
const WEB_DIR = process.env.WEB_DIR ?? fileURLToPath(new URL("../../web/dist", import.meta.url));
const PUBLIC_URL = process.env.PUBLIC_URL ?? `http://${HOST === "0.0.0.0" ? "localhost" : HOST}:${PORT}`;

mkdirSync(DATA_DIR, { recursive: true });
const game = new Game(openDb(join(DATA_DIR, "game.db")));

// Proof of concept: one game, created on first start.
const { inviteCode } = game.ensureSession(SESSION_ID, "Default campaign");
// Two DM logins: the AI agent and a human who can assist. Keys come from the
// environment, or are generated once and kept in the database.
const human = game.ensureDm(SESSION_ID, "Human DM", process.env.DM_KEY || undefined);
const ai = game.ensureDm(SESSION_ID, "AI DM", process.env.AI_DM_KEY || undefined);

const app = await buildApp({
  game,
  dataDir: DATA_DIR,
  logger: true,
  webDir: WEB_DIR,
  publicUrl: PUBLIC_URL,
});
await app.listen({ port: PORT, host: HOST });

const q = (params: Record<string, string>) => new URLSearchParams(params).toString();
const webNote = existsSync(join(WEB_DIR, "index.html"))
  ? ""
  : "\n  (web app not served by this process: build it with `npm run build`, use\n   `npm run dev`, or run the separate web container)\n";

console.log(`
  onlinednd server listening on ${HOST}:${PORT}
  session:      ${SESSION_ID}
  Human DM key: ${human.key}
  AI DM key:    ${ai.key}
  invite code:  ${inviteCode}

  Player link:  ${PUBLIC_URL}/?${q({ session: SESSION_ID, invite: inviteCode })}
  DM view:      ${PUBLIC_URL}/?${q({ session: SESSION_ID, dm: human.key })}
${webNote}  MCP (AI DM):  ${PUBLIC_URL}/mcp/sessions/${SESSION_ID}  (Authorization: Bearer <AI DM key>)
  REST:         ${PUBLIC_URL}/api/sessions/${SESSION_ID}/...
  WebSocket:    ${PUBLIC_URL.replace(/^http/, "ws")}/ws/sessions/${SESSION_ID}?token=<key>
`);

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.once(sig, () => {
    void app.close().then(() => process.exit(0));
  });
}
