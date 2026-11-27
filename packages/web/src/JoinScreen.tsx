import { useState, type FormEvent } from "react";
import { join, saveCredential, type Credential } from "./auth.ts";

interface Props {
  sessionId: string;
  initialInvite: string | null;
  error: string | null;
  onJoined: (cred: Credential) => void;
}

export function JoinScreen({ sessionId, initialInvite, error, onJoined }: Props) {
  const [mode, setMode] = useState<"player" | "dm">("player");
  const [name, setName] = useState("");
  const [invite, setInvite] = useState(initialInvite ?? "");
  const [dmKey, setDmKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(error);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setMessage(null);
    if (mode === "dm") {
      const cred: Credential = { sessionId, kind: "dm", token: dmKey.trim() };
      saveCredential(cred);
      onJoined(cred);
      return;
    }
    setBusy(true);
    try {
      const { authToken } = await join(sessionId, name.trim(), invite.trim());
      const cred: Credential = { sessionId, kind: "player", token: authToken };
      saveCredential(cred);
      onJoined(cred);
    } catch (err) {
      setMessage((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="join">
      <form className="join-card" onSubmit={submit}>
        <h1>Join the table</h1>
        <p className="muted">Game: {sessionId}</p>

        {mode === "player" ? (
          <>
            <label>
              Character or player name
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={80}
                required
                autoFocus
              />
            </label>
            <label>
              Invite code
              <input value={invite} onChange={(e) => setInvite(e.target.value)} required />
            </label>
          </>
        ) : (
          <label>
            DM key
            <input
              type="password"
              value={dmKey}
              onChange={(e) => setDmKey(e.target.value)}
              required
              autoFocus
            />
          </label>
        )}

        {message && <p className="error">{message}</p>}

        <button type="submit" disabled={busy}>
          {busy ? "Joining…" : mode === "player" ? "Join" : "Open DM view"}
        </button>
        <button
          type="button"
          className="link"
          onClick={() => {
            setMode(mode === "player" ? "dm" : "player");
            setMessage(null);
          }}
        >
          {mode === "player" ? "I have a DM key" : "Join as a player instead"}
        </button>
      </form>
    </main>
  );
}
