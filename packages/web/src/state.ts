import type { GameEvent, GameMap, Player, ServerMessage, Session, Token, Viewer } from "@onlinednd/shared";

export type ConnStatus = "connecting" | "open" | "reconnecting" | "closed";

export interface GameState {
  status: ConnStatus;
  /** Set when the connection was closed for good (bad credentials etc.). */
  fatal: string | null;
  session: Session | null;
  you: Viewer | null;
  map: GameMap | null;
  tokens: Record<string, Token>;
  players: Player[];
  /** Moves sent but not yet confirmed: requestId → tokenId. */
  pending: Record<string, string>;
  /** DM only: live game events (newest last), for the activity feed and previews. */
  events: GameEvent[];
  /** Most recent message to show the user, e.g. why a move was rejected. */
  notice: { id: number; text: string } | null;
}

export const initialState: GameState = {
  status: "connecting",
  fatal: null,
  session: null,
  you: null,
  map: null,
  tokens: {},
  players: [],
  pending: {},
  events: [],
  notice: null,
};

/** How many live events to keep in memory. */
const MAX_EVENTS = 300;

export type Action =
  | { type: "server"; msg: ServerMessage }
  | { type: "status"; status: ConnStatus; fatal?: string }
  | { type: "local_move"; requestId: string; tokenId: string; x: number; y: number }
  | { type: "notice"; text: string };

let noticeSeq = 0;
const notice = (text: string) => ({ id: ++noticeSeq, text });

function withoutPendingFor(pending: Record<string, string>, tokenId: string) {
  return Object.fromEntries(Object.entries(pending).filter(([, t]) => t !== tokenId));
}

export function reduce(state: GameState, action: Action): GameState {
  switch (action.type) {
    case "status":
      return { ...state, status: action.status, fatal: action.fatal ?? state.fatal };

    case "local_move": {
      // Optimistic: show the move now; the server confirms or rejects it.
      const token = state.tokens[action.tokenId];
      if (!token) return state;
      return {
        ...state,
        tokens: { ...state.tokens, [token.id]: { ...token, x: action.x, y: action.y } },
        pending: { ...state.pending, [action.requestId]: token.id },
      };
    }

    case "notice":
      return { ...state, notice: notice(action.text) };

    case "server":
      return applyServer(state, action.msg);
  }
}

function applyServer(state: GameState, msg: ServerMessage): GameState {
  switch (msg.type) {
    case "snapshot":
      return {
        ...state,
        session: msg.session,
        you: msg.you,
        map: msg.map,
        tokens: Object.fromEntries(msg.tokens.map((t) => [t.id, t])),
        players: msg.players,
        pending: {},
      };

    case "token_upsert":
      return {
        ...state,
        tokens: { ...state.tokens, [msg.token.id]: msg.token },
        pending: withoutPendingFor(state.pending, msg.token.id),
      };

    case "token_removed": {
      const { [msg.tokenId]: _removed, ...tokens } = state.tokens;
      return { ...state, tokens, pending: withoutPendingFor(state.pending, msg.tokenId) };
    }

    case "player_joined":
      if (state.players.some((p) => p.id === msg.player.id)) return state;
      return { ...state, players: [...state.players, msg.player] };

    case "move_rejected": {
      // Roll back to the server's position (or drop the token if it's gone).
      const tokens = { ...state.tokens };
      if (msg.token) tokens[msg.tokenId] = msg.token;
      else delete tokens[msg.tokenId];
      const pending = { ...state.pending };
      if (msg.requestId) delete pending[msg.requestId];
      return { ...state, tokens, pending, notice: notice(`Move rejected: ${msg.reason}`) };
    }

    case "event":
      return { ...state, events: [...state.events, msg.event].slice(-MAX_EVENTS) };

    case "error":
      return { ...state, notice: notice(msg.message) };

    case "pong":
      return state;
  }
}

/** Whether the current viewer may drag this token. */
export function canMove(you: Viewer | null, token: Token): boolean {
  if (!you) return false;
  if (you.kind === "dm") return true;
  return token.ownerPlayerId === you.player.id && !token.hidden;
}

/** Tokens in draw order: larger first so small tokens stay clickable on top. */
export function drawOrder(tokens: Record<string, Token>): Token[] {
  return Object.values(tokens).sort((a, b) => b.size - a.size || a.name.localeCompare(b.name));
}
