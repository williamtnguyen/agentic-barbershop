import { EyeOff } from "lucide-react";
import { useState } from "react";

import { Spinner } from "@/components/spinner";
import { Button } from "@/components/ui/button";
import { messageOf } from "@/features/booking/shared";
import { ApiError, type BoardClient, getBoardClients, setClientHidden } from "@/lib/api";
import { cn } from "@/lib/utils";

/**
 * Hide a client from the leaderboard by hand (someone who asked in person, say), or show
 * them again: the top 25 by visits and anyone hidden, each with a button. It's the same
 * switch clients have under Your visits, so they can change it back. Loads when opened.
 */
export function BoardClients({ token, onSignedOut }: { token: string; onSignedOut: () => void }) {
  const [clients, setClients] = useState<BoardClient[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null); // the phone being changed
  const [error, setError] = useState<string | null>(null);

  function failed(err: unknown) {
    if (err instanceof ApiError && err.status === 401) onSignedOut();
    setError(messageOf(err));
  }

  function load() {
    if (clients) return;
    getBoardClients(token).then(setClients).catch(failed);
  }

  async function toggle(client: BoardClient) {
    setBusy(client.phone);
    setError(null);
    try {
      setClients(await setClientHidden(token, client.phone, !client.hidden));
    } catch (err) {
      failed(err);
    } finally {
      setBusy(null);
    }
  }

  return (
    <details
      className="group mx-4 mb-5 rounded-2xl border px-3 py-3 text-sm"
      onToggle={(e) => (e.currentTarget.open ? load() : undefined)}
    >
      <summary className="flex cursor-pointer list-none items-center gap-2 pointer-coarse:min-h-11">
        <EyeOff className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <span className="font-medium">Hide someone from the leaderboard</span>
      </summary>
      <div className="mt-3 space-y-2">
        <p className="text-muted-foreground">
          The top 25 by visits, and anyone hidden. They can switch it back themselves under Your visits.
        </p>
        {!clients && !error && (
          <p className="flex items-center gap-2 text-muted-foreground">
            <Spinner /> Getting the board…
          </p>
        )}
        {clients && (
          <ul aria-label="Clients on the leaderboard" className="divide-y">
            {clients.map((c) => (
              <li key={c.phone} className="flex items-center gap-3 py-1.5">
                <span className={cn("min-w-0 flex-1 truncate", c.hidden && "text-muted-foreground line-through")}>
                  {c.name}
                </span>
                <span className="text-xs text-muted-foreground tabular-nums">{c.visits} visits</span>
                <Button
                  variant="outline"
                  size="sm"
                  className="w-16 pointer-coarse:h-11"
                  disabled={busy !== null}
                  onClick={() => toggle(c)}
                  aria-label={`${c.hidden ? "Show" : "Hide"} ${c.name}`}
                >
                  {busy === c.phone ? <Spinner /> : c.hidden ? "Show" : "Hide"}
                </Button>
              </li>
            ))}
          </ul>
        )}
        {error && <p className="text-destructive">{error}</p>}
      </div>
    </details>
  );
}
