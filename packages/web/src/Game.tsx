import { useEffect, useMemo, useState } from "react";
import type { Credential } from "./auth.ts";
import { Board } from "./Board.tsx";
import { Sidebar } from "./Sidebar.tsx";
import { drawOrder } from "./state.ts";
import { useGame } from "./useGame.ts";
import type { Cell } from "./geometry.ts";

interface Props {
  cred: Credential;
  onLeave: () => void;
  onFatal: (reason: string) => void;
}

export function Game({ cred, onLeave, onFatal }: Props) {
  const { state, moveToken } = useGame(cred);
  const [hover, setHover] = useState<Cell | null>(null);
  const tokens = useMemo(() => drawOrder(state.tokens), [state.tokens]);
  const notice = useAutoHide(state.notice, 4000);

  useEffect(() => {
    if (state.fatal) onFatal(state.fatal);
  }, [state.fatal, onFatal]);

  return (
    <div className="game">
      <Sidebar state={state} hover={hover} onLeave={onLeave} />
      <main className="board-wrap">
        {state.map ? (
          <Board map={state.map} tokens={tokens} you={state.you} onMove={moveToken} onHover={setHover} />
        ) : (
          <div className="empty">
            {state.status === "open" ? "Waiting for the DM to set up a map…" : "Connecting…"}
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
