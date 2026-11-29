import type { ReactNode } from "react";
import type { GameMap } from "@onlinednd/shared";
import type { GameState } from "./state.ts";
import type { Cell } from "./geometry.ts";

interface Props {
  state: GameState;
  /** The map on this client's board (a DM may be previewing a non-active one). */
  map: GameMap | null;
  hover: Cell | null;
  onLeave: () => void;
  /** Extra panels, e.g. DM tools. */
  children?: ReactNode;
}

const STATUS_LABEL = {
  connecting: "Connecting…",
  open: "Connected",
  reconnecting: "Reconnecting…",
  closed: "Disconnected",
} as const;

export function Sidebar({ state, map, hover, onLeave, children }: Props) {
  const { you, players, session } = state;
  const myId = you?.kind === "player" ? you.player.id : null;
  const tokens = Object.values(state.tokens);
  const mine = myId ? tokens.filter((t) => t.ownerPlayerId === myId) : [];

  return (
    <aside className="sidebar">
      <header>
        <h1>{session?.name ?? "onlinednd"}</h1>
        <span className={`status status-${state.status}`}>{STATUS_LABEL[state.status]}</span>
      </header>

      <section>
        <h2>You</h2>
        <p>{you ? (you.kind === "dm" ? `${you.dm.name} (DM)` : you.player.name) : "…"}</p>
      </section>

      {map && (
        <section>
          <h2>Map</h2>
          <p>
            {map.name} <span className="muted">({map.gridWidth}×{map.gridHeight})</span>
          </p>
          <p className="muted coords">
            {hover ? `Cell (${hover.x}, ${hover.y})` : "Hover the map to see cell coordinates"}
          </p>
        </section>
      )}

      {you?.kind === "player" && (
        <section>
          <h2>Your tokens</h2>
          {mine.length === 0 ? (
            <p className="muted">None yet. The DM will place your token.</p>
          ) : (
            <ul>
              {mine.map((t) => (
                <li key={t.id}>
                  <span className="swatch" style={{ background: t.color }} />
                  {t.name} <span className="muted">({t.x}, {t.y})</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {children}

      {you?.kind !== "dm" && (
        <section>
          <h2>Players</h2>
          {players.length === 0 ? (
            <p className="muted">No players yet</p>
          ) : (
            <ul>
              {players.map((p) => (
                <li key={p.id}>
                  {p.name}
                  {p.id === myId && <span className="muted"> (you)</span>}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      <footer>
        <button type="button" className="link" onClick={onLeave}>
          Leave game
        </button>
      </footer>
    </aside>
  );
}
