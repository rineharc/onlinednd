import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import type { Credential } from "./auth.ts";
import { Board } from "./Board.tsx";
import { Sidebar } from "./Sidebar.tsx";
import { drawOrder } from "./state.ts";
import { useGame } from "./useGame.ts";
import { useBoardView } from "./useBoardView.ts";
import { dmApi } from "./dmApi.ts";
import { nextTokenName } from "./preview.ts";
import type { Cell } from "./geometry.ts";
import type { TokenTemplate } from "./DmTools.tsx";

// Only DMs download the DM tools.
const DmTools = lazy(() => import("./DmTools.tsx"));

interface Props {
  cred: Credential;
  onLeave: () => void;
  onFatal: (reason: string) => void;
}

export function Game({ cred, onLeave, onFatal }: Props) {
  const { state, moveToken, notify } = useGame(cred);
  const isDm = state.you?.kind === "dm";
  const api = useMemo(() => (cred.kind === "dm" ? dmApi(cred) : null), [cred]);

  const [hover, setHover] = useState<Cell | null>(null);
  const [viewMapId, setViewMapId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [placing, setPlacing] = useState<TokenTemplate | null>(null);
  const backToLive = useCallback(() => setViewMapId(null), []);
  const view = useBoardView(isDm ? api : null, state, viewMapId, backToLive);
  const tokens = useMemo(() => drawOrder(view.tokens), [view.tokens]);
  const notice = useAutoHide(state.notice, 4000);

  useEffect(() => {
    if (state.fatal) onFatal(state.fatal);
  }, [state.fatal, onFatal]);

  // Drop the selection if the token disappears (removed, or another map shown).
  useEffect(() => {
    if (selectedId && !view.tokens[selectedId]) setSelectedId(null);
  }, [selectedId, view.tokens]);

  const place = (cell: Cell) => {
    if (!api || !view.map || !placing) return;
    const name = nextTokenName(placing.name, Object.values(view.tokens).map((t) => t.name));
    api
      .createToken({ ...placing, name, mapId: view.map.id, x: cell.x, y: cell.y })
      .catch((err: Error) => notify(err.message));
  };

  return (
    <div className={isDm ? "game dm" : "game"}>
      <Sidebar state={state} map={view.map} hover={hover} onLeave={onLeave}>
        {isDm && api && (
          <Suspense fallback={<p className="muted">Loading DM tools…</p>}>
            <DmTools
              api={api}
              state={state}
              view={view}
              viewMapId={viewMapId}
              setViewMapId={setViewMapId}
              selectedId={selectedId}
              setSelectedId={setSelectedId}
              placing={placing}
              setPlacing={setPlacing}
              notify={notify}
            />
          </Suspense>
        )}
      </Sidebar>
      <main className="board-wrap">
        {view.map ? (
          <Board
            map={view.map}
            tokens={tokens}
            you={state.you}
            onMove={moveToken}
            onHover={setHover}
            {...(isDm ? { selectedId, onSelect: setSelectedId, placing, onPlace: place } : {})}
          />
        ) : (
          <div className="empty">
            {view.loading
              ? "Loading map…"
              : state.status !== "open"
                ? "Connecting…"
                : isDm
                  ? "No map is shown to players. Create or pick one in the Maps tab."
                  : "Waiting for the DM to set up a map…"}
          </div>
        )}
        {isDm && view.map && !view.isActive && api && (
          <div className="preview-banner">
            <span>
              Previewing <strong>{view.map.name}</strong>. Players can’t see this map.
            </span>
            <button
              type="button"
              onClick={() =>
                api
                  .setActiveMap(view.map!.id)
                  .then(backToLive)
                  .catch((err: Error) => notify(err.message))
              }
            >
              Show to players
            </button>
            <button type="button" className="secondary" onClick={backToLive}>
              Back to live map
            </button>
          </div>
        )}
        {notice && (
          <div className="toast" role="status">
            {notice}
          </div>
        )}
      </main>
    </div>
  );
}

/** Shows each new notice for a few seconds. */
function useAutoHide(notice: { id: number; text: string } | null, ms: number): string | null {
  const [visible, setVisible] = useState<string | null>(null);
  useEffect(() => {
    if (!notice) return;
    setVisible(notice.text);
    const t = setTimeout(() => setVisible(null), ms);
    return () => clearTimeout(t);
  }, [notice, ms]);
  return visible;
}
