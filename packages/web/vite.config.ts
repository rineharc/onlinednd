import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const server = process.env.SERVER_URL ?? "http://127.0.0.1:3000";

// In development the Vite dev server serves the app and forwards API,
// WebSocket and upload requests to the game server.
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      "/api": server,
      "/uploads": server,
      "/ws": { target: server.replace(/^http/, "ws"), ws: true },
    },
  },
});
