import { useCallback, useState } from "react";
import { clearCredential, loadCredential, readLinkParams, type Credential } from "./auth.ts";
import { Game } from "./Game.tsx";
import { JoinScreen } from "./JoinScreen.tsx";

const link = readLinkParams();

export function App() {
  const [cred, setCred] = useState<Credential | null>(() => loadCredential(link.sessionId));
  const [error, setError] = useState<string | null>(null);

  const leave = useCallback(() => {
    clearCredential(link.sessionId);
    setCred(null);
  }, []);

  const fatal = useCallback((reason: string) => {
    clearCredential(link.sessionId);
    setCred(null);
    setError(`Could not join: ${reason}`);
  }, []);

  if (!cred) {
    return (
      <JoinScreen
        sessionId={link.sessionId}
        initialInvite={link.invite}
        error={error}
        onJoined={(c) => {
          setError(null);
          setCred(c);
        }}
      />
    );
  }
  return <Game key={cred.token} cred={cred} onLeave={leave} onFatal={fatal} />;
}
