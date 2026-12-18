import { RefreshCw, Trophy } from "lucide-react";
import { useEffect, useState } from "react";

import { Spinner } from "@/components/spinner";
import { Button } from "@/components/ui/button";
import { messageOf } from "@/features/booking/shared";
import { ApiError, getLeaderboardCounts, type LeaderboardCounts as Counts, rebuildLeaderboard } from "@/lib/api";

function monthBefore(day: string) {
  const [y, m] = day.split("-").map(Number);
  return new Date(y, m - 2, 1).toLocaleDateString("en-US", { month: "short", year: "numeric" });
}

/** How often to check whether a recount is done, and for how long. */
const POLL_MS = 3000;
const GIVE_UP_MS = 5 * 60_000;

const stamp = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/**
 * The leaderboard's saved counts: up to which month, when they were last updated, and a
 * button to recount everything from Square (after fixing old bookings there, say). While a
 * count runs (started here or anywhere, even before a reload) it shows the time so far,
 * checks every few seconds and says when it's done. Quiet if the counts can't be read.
 */
export function LeaderboardCounts({ token, onSignedOut }: { token: string; onSignedOut: () => void }) {
  const [counts, setCounts] = useState<Counts | null>(null);
  const [state, setState] = useState<"idle" | "starting" | "running" | "done" | "slow">("idle");
  /** When the running count started (ms), for the timer. */
  const [since, setSince] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    getLeaderboardCounts(token)
      .then((found) => {
        if (!live) return;
        setCounts(found);
        if (found.runningSince) {
          setSince(Date.parse(found.runningSince));
          setNow(Date.now());
          setState("running");
        }
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [token]);

  // While it runs: tick the timer, and check every few seconds until the saved counts change.
  const before = counts?.builtAt ?? null;
  useEffect(() => {
    if (state !== "running") return;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    const poll = setInterval(() => {
      if (Date.now() - since > GIVE_UP_MS) {
        setState("slow");
        return;
      }
      getLeaderboardCounts(token)
        .then((found) => {
          if (!found.runningSince && found.builtAt && found.builtAt !== before) {
            setCounts(found);
            setState("done");
          }
        })
        .catch(() => {}); // a missed check: the next one tries again
    }, POLL_MS);
    return () => {
      clearInterval(tick);
      clearInterval(poll);
    };
  }, [state, token, before, since]);

  async function rebuild() {
    setState("starting");
    setError(null);
    try {
      await rebuildLeaderboard(token);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) onSignedOut();
      // 409: one is already running, so show that one's progress instead.
      if (!(err instanceof ApiError && err.status === 409)) {
        setError(messageOf(err));
        setState("idle");
        return;
      }
    }
    setSince(Date.now());
    setNow(Date.now());
    setState("running");
  }

  if (!counts) return null;
  const saved = counts.until
    ? `Counts saved for ${counts.clients} clients and updated every night; months through ${monthBefore(counts.until)} are kept as they are.`
    : "Counts haven't been saved yet: the board shows recent months until tonight's run.";
  const seconds = Math.max(0, Math.round((now - since) / 1000));

  return (
    <section aria-label="Leaderboard counts" className="mx-4 mb-5 space-y-3 rounded-2xl border px-3 py-3 text-sm">
      <div className="flex items-start gap-2">
        <Trophy className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
        <div className="space-y-0.5 leading-relaxed text-muted-foreground">
          <p>
            <span className="font-medium text-foreground">Leaderboard. </span>
            {saved}
          </p>
          {counts.builtAt && <p className="text-xs">Last updated {stamp.format(new Date(counts.builtAt))}</p>}
        </div>
      </div>
      <div role="status" aria-live="polite">
        {state === "running" && (
          <p className="flex items-center gap-2 text-muted-foreground">
            <Spinner />
            Recounting from Square… {seconds}s. Usually under a minute.
          </p>
        )}
        {state === "done" && <p className="text-success">Done. The leaderboard shows the new counts.</p>}
        {state === "slow" && (
          <p className="text-muted-foreground">
            Still going. Check back in a few minutes; you'll get an email if it fails.
          </p>
        )}
      </div>
      {(state === "idle" || state === "starting" || state === "done") && (
        <Button variant="outline" size="sm" onClick={rebuild} disabled={state === "starting"}>
          {state === "starting" ? <Spinner /> : <RefreshCw />}
          Recount from Square
        </Button>
      )}
      {error && <p className="text-destructive">{error}</p>}
    </section>
  );
}
