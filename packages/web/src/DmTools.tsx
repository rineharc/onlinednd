/**
 * Tools for a human DM: everything the AI DM can do through MCP, done by
 * hand. Loaded only for DM logins (see Game.tsx). All changes go through the
 * same REST endpoints, and come back to every screen as live updates.
 */
import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { GameEvent, GameMap, Token } from "@onlinednd/shared";
import { describeEvent } from "@onlinednd/shared/describe";
import type { DmApi, NewMap, NewToken } from "./dmApi.ts";
import type { GameState } from "./state.ts";
import type { BoardView } from "./useBoardView.ts";

/** A token waiting to be placed: everything except where. */
export type TokenTemplate = Omit<NewToken, "mapId" | "x" | "y"> & { size: number };

export interface DmToolsProps {
  api: DmApi;
  state: GameState;
  view: BoardView;
  viewMapId: string | null;
  setViewMapId: (id: string | null) => void;
  selectedId: string | null;
  setSelectedId: (id: string | null) => void;
  placing: TokenTemplate | null;
  setPlacing: (t: TokenTemplate | null) => void;
  notify: (text: string) => void;
}

type Tab = "tokens" | "maps" | "players" | "log";

const SIZES: [number, string][] = [
  [1, "Small / Medium (1×1)"],
  [2, "Large (2×2)"],
  [3, "Huge (3×3)"],
  [4, "Gargantuan (4×4)"],
];

export default function DmTools(props: DmToolsProps) {
  const [tab, setTab] = useState<Tab>("tokens");

  // Esc stops placing tokens.
  const { placing, setPlacing } = props;
  useEffect(() => {
    if (!placing) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setPlacing(null);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [placing, setPlacing]);

  return (
    <div className="dm-tools">
      <nav className="tabs" role="tablist">
        {(["tokens", "maps", "players", "log"] as const).map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={tab === t}
            className={tab === t ? "tab active" : "tab"}
            onClick={() => setTab(t)}
          >
            {t[0]!.toUpperCase() + t.slice(1)}
          </button>
        ))}
      </nav>
      {tab === "tokens" && <TokensTab {...props} />}
      {tab === "maps" && <MapsTab {...props} />}
      {tab === "players" && <PlayersTab {...props} />}
      {tab === "log" && <LogTab {...props} />}
    </div>
  );
}

/** Runs an API call, reporting failures as a notice. Returns false on failure. */
async function attempt(notify: (t: string) => void, fn: () => Promise<unknown>): Promise<boolean> {
  try {
    await fn();
    return true;
  } catch (err) {
    notify((err as Error).message);
    return false;
  }
}

// ---------------------------------------------------------------------------
// Tokens
// ---------------------------------------------------------------------------

function TokensTab({ api, state, view, selectedId, setSelectedId, placing, setPlacing, notify }: DmToolsProps) {
  const tokens = Object.values(view.tokens).sort((a, b) => a.name.localeCompare(b.name));
  const selected = selectedId ? view.tokens[selectedId] : undefined;
  const players = state.players;

  if (!view.map) return <p className="muted">Create or choose a map first (Maps tab).</p>;

  return (
    <div className="tab-body">
      {selected && (
        <TokenEditor
          key={selected.id}
          token={selected}
          api={api}
          players={players}
          notify={notify}
          onClose={() => setSelectedId(null)}
        />
      )}

      {placing ? (
        <div className="callout">
          <p>
            Click the map to place <strong>{placing.name}</strong>. Click again to place more (they get numbered).
          </p>
          <button type="button" onClick={() => setPlacing(null)}>
            Done placing
          </button>
        </div>
      ) : (
        <Section title="New token">
          <TokenForm
            players={players}
            api={api}
            notify={notify}
            submitLabel="Place on map"
            onSubmit={(t) => {
              setSelectedId(null);
              setPlacing(t);
            }}
          />
        </Section>
      )}

      <Section title={`On this map (${tokens.length})`}>
        {tokens.length === 0 ? (
          <p className="muted">No tokens yet.</p>
        ) : (
          <ul className="token-list">
            {tokens.map((t) => (
              <li key={t.id}>
                <button
                  type="button"
                  className={t.id === selectedId ? "row selected" : "row"}
                  onClick={() => setSelectedId(t.id === selectedId ? null : t.id)}
                >
                  <span className="swatch" style={{ background: t.color }} />
                  <span className="grow">{t.name}</span>
                  <span className="muted">
                    ({t.x}, {t.y})
                    {t.hidden ? " · hidden" : ""}
                    {t.ownerPlayerId ? ` · ${players.find((p) => p.id === t.ownerPlayerId)?.name ?? "player"}` : ""}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </div>
  );
}

interface TokenFormValues {
  name: string;
  size: number;
  color: string;
  imageUrl: string;
  ownerPlayerId: string;
  hidden: boolean;
}

function TokenForm({
  initial,
  players,
  api,
  notify,
  submitLabel,
  onSubmit,
}: {
  initial?: Partial<TokenFormValues>;
  players: GameState["players"];
  api: DmApi;
  notify: (t: string) => void;
  submitLabel: string;
  onSubmit: (t: TokenTemplate) => void;
}) {
  const [v, setV] = useState<TokenFormValues>({
    name: "",
    size: 1,
    color: "#c0392b",
    imageUrl: "",
    ownerPlayerId: "",
    hidden: false,
    ...initial,
  });
  const set = <K extends keyof TokenFormValues>(k: K, value: TokenFormValues[K]) =>
    setV((old) => ({ ...old, [k]: value }));

  const submit = (e: FormEvent) => {
    e.preventDefault();
    onSubmit({
      name: v.name.trim(),
      size: v.size,
      color: v.color,
      imageUrl: v.imageUrl.trim() || null,
      ownerPlayerId: v.ownerPlayerId || null,
      hidden: v.hidden,
    });
  };

  return (
    <form className="form" onSubmit={submit}>
      <label>
        Name
        <input value={v.name} onChange={(e) => set("name", e.target.value)} required maxLength={80} />
      </label>
      <div className="row2">
        <label>
          Size
          <select value={v.size} onChange={(e) => set("size", Number(e.target.value))}>
            {SIZES.map(([n, label]) => (
              <option key={n} value={n}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="narrow">
          Colour
          <input type="color" value={v.color} onChange={(e) => set("color", e.target.value)} />
        </label>
      </div>
      <label>
        Controlled by
        <select value={v.ownerPlayerId} onChange={(e) => set("ownerPlayerId", e.target.value)}>
          <option value="">DM only</option>
          {players.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      <ImageField label="Image (optional)" value={v.imageUrl} onChange={(u) => set("imageUrl", u)} api={api} notify={notify} />
      <label className="check">
        <input type="checkbox" checked={v.hidden} onChange={(e) => set("hidden", e.target.checked)} />
        Hidden from players
      </label>
      <button type="submit">{submitLabel}</button>
    </form>
  );
}

function TokenEditor({
  token,
  api,
  players,
  notify,
  onClose,
}: {
  token: Token;
  api: DmApi;
  players: GameState["players"];
  notify: (t: string) => void;
  onClose: () => void;
}) {
  return (
    <Section
      title={`Selected: ${token.name}`}
      action={
        <button type="button" className="link" onClick={onClose}>
          Close
        </button>
      }
    >
      <p className="muted">
        At ({token.x}, {token.y}). Drag it on the map to move it.
      </p>
      <div className="button-row">
        <button
          type="button"
          className="secondary"
          onClick={() => void attempt(notify, () => api.updateToken(token.id, { hidden: !token.hidden }))}
        >
          {token.hidden ? "Reveal to players" : "Hide from players"}
        </button>
        <button
          type="button"
          className="danger"
          onClick={() => {
            if (confirm(`Remove ${token.name}?`)) void attempt(notify, () => api.removeToken(token.id));
          }}
        >
          Remove
        </button>
      </div>
      <TokenForm
        // Re-initialise when the token changes elsewhere (e.g. the AI DM edits it).
        key={`${token.name}|${token.size}|${token.color}|${token.imageUrl}|${token.ownerPlayerId}|${token.hidden}`}
        initial={{
          name: token.name,
          size: token.size,
          color: token.color,
          imageUrl: token.imageUrl ?? "",
          ownerPlayerId: token.ownerPlayerId ?? "",
          hidden: token.hidden,
        }}
        players={players}
        api={api}
        notify={notify}
        submitLabel="Save changes"
        onSubmit={(t) =>
          void attempt(notify, () =>
            api.updateToken(token.id, {
              name: t.name,
              size: t.size,
              color: t.color,
              imageUrl: t.imageUrl ?? null,
              ownerPlayerId: t.ownerPlayerId ?? null,
              hidden: t.hidden,
            }),
          )
        }
      />
    </Section>
  );
}

// ---------------------------------------------------------------------------
// Maps
// ---------------------------------------------------------------------------

function MapsTab({ api, state, viewMapId, setViewMapId, setSelectedId, setPlacing, notify }: DmToolsProps) {
  const [maps, setMaps] = useState<GameMap[] | null>(null);
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const activeId = state.session?.activeMapId ?? null;
  const shownId = viewMapId ?? activeId;

  // Reload the list on start and whenever a map is created, changed or deleted.
  const mapEvents = state.events.filter((e) => e.type.startsWith("map_")).length;
  useEffect(() => {
    let cancelled = false;
    api
      .listMaps()
      .then((m) => !cancelled && setMaps(m))
      .catch((err: Error) => notify(err.message));
    return () => {
      cancelled = true;
    };
  }, [api, mapEvents, notify]);

  const view = (id: string | null) => {
    setSelectedId(null);
    setPlacing(null);
    setViewMapId(id === activeId ? null : id);
  };

  return (
    <div className="tab-body">
      {editing === "new" ? (
        <Section title="New map">
          <MapForm
            api={api}
            notify={notify}
            submitLabel="Create map"
            showActivate
            onCancel={() => setEditing(null)}
            onSubmit={async (input, activate) => {
              let created: GameMap | undefined;
              const ok = await attempt(notify, async () => {
                created = await api.createMap(input);
                if (activate) await api.setActiveMap(created.id);
              });
              if (ok && created) {
                setEditing(null);
                // Open it on the DM's board so it can be set up straight away.
                view(activate ? null : created.id);
              }
            }}
          />
        </Section>
      ) : (
        <button type="button" onClick={() => setEditing("new")}>
          New map
        </button>
      )}

      <Section title="Maps">
        {maps === null ? (
          <p className="muted">Loading…</p>
        ) : maps.length === 0 ? (
          <p className="muted">No maps yet.</p>
        ) : (
          <ul className="map-list">
            {maps.map((m) => (
              <li key={m.id} className={m.id === shownId ? "map-item viewing" : "map-item"}>
                <div className="map-head">
                  <strong>{m.name}</strong>
                  <span className="muted">
                    {m.gridWidth}×{m.gridHeight}
                  </span>
                  {m.id === activeId && <span className="badge">Players see this</span>}
                  {m.id === shownId && m.id !== activeId && <span className="badge alt">Previewing</span>}
                </div>
                <div className="button-row">
                  {m.id !== shownId && (
                    <button type="button" className="secondary" onClick={() => view(m.id)}>
                      {m.id === activeId ? "Back to live map" : "Preview"}
                    </button>
                  )}
                  {m.id !== activeId && (
                    <button
                      type="button"
                      className="secondary"
                      onClick={() =>
                        void attempt(notify, async () => {
                          await api.setActiveMap(m.id);
                          view(null);
                        })
                      }
                    >
                      Show to players
                    </button>
                  )}
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => setEditing(editing === m.id ? null : m.id)}
                  >
                    {editing === m.id ? "Cancel edit" : "Edit"}
                  </button>
                  <button
                    type="button"
                    className="danger"
                    onClick={() => {
                      if (!confirm(`Delete map "${m.name}" and all its tokens?`)) return;
                      void attempt(notify, async () => {
                        await api.deleteMap(m.id);
                        if (viewMapId === m.id) view(null);
                      });
                    }}
                  >
                    Delete
                  </button>
                </div>
                {editing === m.id && (
                  <MapForm
                    initial={m}
                    api={api}
                    notify={notify}
                    submitLabel="Save map"
                    onCancel={() => setEditing(null)}
                    onSubmit={async (input) => {
                      if (await attempt(notify, () => api.updateMap(m.id, input))) setEditing(null);
                    }}
                  />
                )}
              </li>
            ))}
          </ul>
        )}
        {activeId && (
          <button
            type="button"
            className="link"
            onClick={() => {
              if (confirm("Hide the map from players? They will see an empty screen.")) {
                void attempt(notify, () => api.setActiveMap(null));
              }
            }}
          >
            Hide map from players
          </button>
        )}
      </Section>
    </div>
  );
}

function MapForm({
  initial,
  api,
  notify,
  submitLabel,
  showActivate,
  onSubmit,
  onCancel,
}: {
  initial?: GameMap;
  api: DmApi;
  notify: (t: string) => void;
  submitLabel: string;
  showActivate?: boolean;
  onSubmit: (input: NewMap, activate: boolean) => void | Promise<void>;
  onCancel: () => void;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [imageUrl, setImageUrl] = useState(initial?.imageUrl ?? "");
  const [gridWidth, setGridWidth] = useState(initial?.gridWidth ?? 20);
  const [gridHeight, setGridHeight] = useState(initial?.gridHeight ?? 15);
  const [cellPx, setCellPx] = useState(initial?.cellPx ?? 70);
  const [offsetX, setOffsetX] = useState(initial?.offsetX ?? 0);
  const [offsetY, setOffsetY] = useState(initial?.offsetY ?? 0);
  const [activate, setActivate] = useState(false);
  const [busy, setBusy] = useState(false);

  // Work out columns and rows from the image size, cell size and offset.
  const fitToImage = () => {
    const img = new Image();
    img.onload = () => {
      setGridWidth(Math.max(1, Math.min(200, Math.floor((img.naturalWidth - offsetX) / cellPx))));
      setGridHeight(Math.max(1, Math.min(200, Math.floor((img.naturalHeight - offsetY) / cellPx))));
    };
    img.onerror = () => notify("Could not load that image");
    img.src = imageUrl;
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await onSubmit(
        { name: name.trim(), imageUrl: imageUrl.trim() || null, gridWidth, gridHeight, cellPx, offsetX, offsetY },
        activate,
      );
    } finally {
      setBusy(false);
    }
  };

  const num = (set: (n: number) => void) => (e: React.ChangeEvent<HTMLInputElement>) =>
    set(Math.trunc(Number(e.target.value) || 0));

  return (
    <form className="form" onSubmit={submit}>
      <label>
        Name
        <input value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} />
      </label>
      <ImageField label="Background image (optional)" value={imageUrl} onChange={setImageUrl} api={api} notify={notify} />
      <div className="row2">
        <label>
          Columns
          <input type="number" min={1} max={200} value={gridWidth} onChange={num(setGridWidth)} required />
        </label>
        <label>
          Rows
          <input type="number" min={1} max={200} value={gridHeight} onChange={num(setGridHeight)} required />
        </label>
      </div>
      {imageUrl && (
        <>
          <p className="muted small">Line the grid up with the image: size of one square in image pixels, and where the grid starts.</p>
          <div className="row3">
            <label>
              Cell px
              <input type="number" min={8} max={512} value={cellPx} onChange={num(setCellPx)} required />
            </label>
            <label>
              Offset x
              <input type="number" min={0} value={offsetX} onChange={num(setOffsetX)} />
            </label>
            <label>
              Offset y
              <input type="number" min={0} value={offsetY} onChange={num(setOffsetY)} />
            </label>
          </div>
          <button type="button" className="secondary" onClick={fitToImage}>
            Fit columns and rows to image
          </button>
        </>
      )}
      {showActivate && (
        <label className="check">
          <input type="checkbox" checked={activate} onChange={(e) => setActivate(e.target.checked)} />
          Show to players now
        </label>
      )}
      <div className="button-row">
        <button type="submit" disabled={busy}>
          {submitLabel}
        </button>
        <button type="button" className="link" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------------------
// Players
// ---------------------------------------------------------------------------

function PlayersTab({ api, state, view, notify }: DmToolsProps) {
  const [invite, setInvite] = useState<{ url: string; inviteCode: string } | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    api.invite().then(setInvite, (err: Error) => notify(err.message));
  }, [api, notify]);

  const tokensByOwner = useMemo(() => {
    const m = new Map<string, Token[]>();
    for (const t of Object.values(view.tokens)) {
      if (!t.ownerPlayerId) continue;
      m.set(t.ownerPlayerId, [...(m.get(t.ownerPlayerId) ?? []), t]);
    }
    return m;
  }, [view.tokens]);

  return (
    <div className="tab-body">
      <Section title="Invite players">
        {invite ? (
          <>
            <input className="mono" readOnly value={invite.url} onFocus={(e) => e.target.select()} />
            <div className="button-row">
              <button
                type="button"
                className="secondary"
                onClick={() =>
                  void navigator.clipboard.writeText(invite.url).then(
                    () => {
                      setCopied(true);
                      setTimeout(() => setCopied(false), 1500);
                    },
                    () => notify("Copy failed; select the link and copy it"),
                  )
                }
              >
                {copied ? "Copied" : "Copy link"}
              </button>
              <span className="muted">Code: {invite.inviteCode}</span>
            </div>
          </>
        ) : (
          <p className="muted">Loading…</p>
        )}
      </Section>
      <Section title={`Players (${state.players.length})`}>
        {state.players.length === 0 ? (
          <p className="muted">Nobody has joined yet.</p>
        ) : (
          <ul className="plain">
            {state.players.map((p) => {
              const owned = tokensByOwner.get(p.id) ?? [];
              return (
                <li key={p.id}>
                  <strong>{p.name}</strong>{" "}
                  <span className="muted">
                    {owned.length
                      ? owned.map((t) => `${t.name} (${t.x}, ${t.y})`).join(", ")
                      : "no token on this map. Add one in Tokens and set “Controlled by”."}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
      </Section>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Activity log
// ---------------------------------------------------------------------------

function LogTab({ api, state, notify }: DmToolsProps) {
  const [history, setHistory] = useState<GameEvent[]>([]);
  const loaded = useRef(false);
  useEffect(() => {
    if (loaded.current) return;
    loaded.current = true;
    api.recentEvents(100).then((r) => setHistory(r.events), (err: Error) => notify(err.message));
  }, [api, notify]);

  // History from the server plus live events, newest first, without duplicates.
  const events = useMemo(() => {
    const bySeq = new Map<number, GameEvent>();
    for (const e of [...history, ...state.events]) bySeq.set(e.seq, e);
    return [...bySeq.values()].sort((a, b) => b.seq - a.seq);
  }, [history, state.events]);

  return (
    <div className="tab-body">
      <p className="muted small">Everything players and DMs (including the AI) have done, newest first.</p>
      {events.length === 0 ? (
        <p className="muted">Nothing yet.</p>
      ) : (
        <ol className="log">
          {events.map((e) => (
            <li key={e.seq} className={`log-${e.actor.kind}`}>
              {describeEvent(e)}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Shared bits
// ---------------------------------------------------------------------------

function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="dm-section">
      <div className="section-head">
        <h2>{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

function ImageField({
  label,
  value,
  onChange,
  api,
  notify,
}: {
  label: string;
  value: string;
  onChange: (url: string) => void;
  api: DmApi;
  notify: (t: string) => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  return (
    <div className="image-field">
      <label>
        {label}
        <input
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder="https://… or upload"
          maxLength={2048}
        />
      </label>
      <div className="button-row">
        <button type="button" className="secondary" disabled={uploading} onClick={() => fileRef.current?.click()}>
          {uploading ? "Uploading…" : "Upload image"}
        </button>
        {value && <img className="thumb" src={value} alt="" />}
      </div>
      <input
        ref={fileRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml"
        hidden
        onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (!file) return;
          setUploading(true);
          try {
            onChange(await api.upload(file));
          } catch (err) {
            notify((err as Error).message);
          } finally {
            setUploading(false);
          }
        }}
      />
    </div>
  );
}
