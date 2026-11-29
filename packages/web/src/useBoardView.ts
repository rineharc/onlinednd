import { useEffect, useRef, useState } from "react";
import type { GameMap, Token } from "@onlinednd/shared";
import type { DmApi } from "./dmApi.ts";
import type { GameState } from "./state.ts";
import { applyEvent, type BoardData } from "./preview.ts";

export interface BoardView {
  map: GameMap | null;
  tokens: Record<string, Token>;
  /** False while a DM previews a map players can't see. */
  isActive: boolean;
  loading: boolean;
}

/**
 * Which map this client's board shows. Players always see the active map. A
 * DM can preview any other map (viewMapId) to set it up privately; the
 * preview is fetched once and then kept current from live events.
 */
export function useBoardView(
  api: DmApi | null,
  state: GameState,
  viewMapId: string | null,
  onPreviewGone: () => void,
): BoardView {
  const activeId = state.session?.activeMapId ?? null;
  const previewId = api && viewMapId && viewMapId !== activeId ? viewMapId : null;
  const [preview, setPreview] = useState<BoardData | null>(null);
  const appliedSeq = useRef(0);
  const latestSeq = useRef(0);
  latestSeq.current = state.events.at(-1)?.seq ?? 0;
  const gone = useRef(onPreviewGone);
  gone.current = onPreviewGone;

  // Load the previewed map.
  useEffect(() => {
    setPreview(null);
    if (!api || !previewId) return;
    let cancelled = false;
    // Events from now on are replayed onto the fetched copy (replays are harmless).
    const startSeq = latestSeq.current;
    api
      .getMap(previewId)
      .then(({ tokens, ...map }) => {
        if (cancelled) return;
        appliedSeq.current = startSeq;
        setPreview({ map, tokens: Object.fromEntries(tokens.map((t) => [t.id, t])) });
      })
      .catch(() => {
        if (!cancelled) gone.current();
      });
    return () => {
      cancelled = true;
    };
  }, [api, previewId]);

  // Keep it current.
  useEffect(() => {
    if (!preview) return;
    const fresh = state.events.filter((e) => e.seq > appliedSeq.current);
    if (fresh.length === 0) return;
    appliedSeq.current = fresh.at(-1)!.seq;
    let next: BoardData | null = preview;
    for (const e of fresh) if (next) next = applyEvent(next, e);
    if (next) setPreview(next);
    else gone.current();
  }, [state.events, preview]);

  if (!previewId) return { map: state.map, tokens: state.tokens, isActive: true, loading: false };
  return preview
    ? { map: preview.map, tokens: preview.tokens, isActive: false, loading: false }
    : { map: null, tokens: {}, isActive: false, loading: true };
}
