import { useCallback, useEffect, useReducer, useRef } from "react";
import type { ClientMessage, ServerMessage } from "@onlinednd/shared";
import type { Credential } from "./auth.ts";
import { initialState, reduce, type GameState } from "./state.ts";

const CLOSE_UNAUTHORIZED = 4001;
const CLOSE_NOT_FOUND = 4004;

/**
 * Connects to the game server over WebSocket, keeps the board state, and
 * reconnects with backoff. Returns the state and a moveToken function.
 */
export function useGame(cred: Credential): {
  state: GameState;
  moveToken: (tokenId: string, x: number, y: number) => void;
  notify: (text: string) => void;
} {
  const [state, dispatch] = useReducer(reduce, initialState);
  const socketRef = useRef<WebSocket | null>(null);

  useEffect(() => {
    let stopped = false;
    let attempt = 0;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let pingTimer: ReturnType<typeof setInterval> | undefined;

    const connect = () => {
      const proto = window.location.protocol === "https:" ? "wss" : "ws";
      const url = `${proto}://${window.location.host}/ws/sessions/${encodeURIComponent(cred.sessionId)}?token=${encodeURIComponent(cred.token)}`;
      const ws = new WebSocket(url);
      socketRef.current = ws;

      ws.onopen = () => {
        attempt = 0;
        dispatch({ type: "status", status: "open" });
        pingTimer = setInterval(() => send(ws, { type: "ping" }), 25_000);
      };
      ws.onmessage = (ev) => {
        dispatch({ type: "server", msg: JSON.parse(ev.data as string) as ServerMessage });
      };
      ws.onclose = (ev) => {
        clearInterval(pingTimer);
        if (socketRef.current === ws) socketRef.current = null;
        if (stopped) return;
        if (ev.code === CLOSE_UNAUTHORIZED || ev.code === CLOSE_NOT_FOUND) {
          dispatch({ type: "status", status: "closed", fatal: ev.reason || "access denied" });
          return;
        }
        dispatch({ type: "status", status: "reconnecting" });
        const delay = Math.min(1000 * 2 ** attempt, 10_000);
        attempt++;
        retryTimer = setTimeout(connect, delay);
      };
    };

    connect();
    return () => {
      stopped = true;
      clearTimeout(retryTimer);
      clearInterval(pingTimer);
      socketRef.current?.close();
    };
  }, [cred.sessionId, cred.token]);

  const moveToken = useCallback((tokenId: string, x: number, y: number) => {
    const ws = socketRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    const requestId = Math.random().toString(36).slice(2, 10);
    dispatch({ type: "local_move", requestId, tokenId, x, y });
    send(ws, { type: "move_token", tokenId, x, y, requestId });
  }, []);

  const notify = useCallback((text: string) => dispatch({ type: "notice", text }), []);

  return { state, moveToken, notify };
}

function send(ws: WebSocket, msg: ClientMessage): void {
  if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
}
