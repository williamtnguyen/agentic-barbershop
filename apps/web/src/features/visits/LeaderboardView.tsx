import { useCallback, useEffect, useState } from "react";

import { Loading } from "@/components/loading";
import { Button } from "@/components/ui/button";
import { messageOf, Notice } from "@/features/booking/shared";
import {
  ApiError,
  chooseLeaderboard,
  getLeaderboard,
  type Leaderboard,
  type LeaderboardId,
  type VisitsSession,
} from "@/lib/api";
import { cn } from "@/lib/utils";

import { ShopStats } from "./ShopStats";

const BOARDS: { id: LeaderboardId; label: string }[] = [
  { id: "visits", label: "Most visits" },
  { id: "tenure", label: "Longest client" },
  { id: "streak", label: "Streak" },
];

/**
 * Shop stats: the shop's own numbers (ShopStats), then the leaderboard. Both are open to
 * everyone. The leaderboard shows every client as first name and last initial
 * unless they've hidden themselves. Signed in, the client sees their spot and can hide.
 */
export function LeaderboardView({
  session,
  onSignIn,
  onSignedOut,
}: {
  session: VisitsSession | null;
  onSignIn: () => void;
  onSignedOut: () => void;
}) {
  const [board, setBoard] = useState<LeaderboardId>("visits");
  const [data, setData] = useState<Leaderboard | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const token = session?.token ?? null;

  const failed = useCallback(
    (err: unknown) => {
      if (err instanceof ApiError && err.status === 401) onSignedOut();
      else setError(messageOf(err));
    },
    [onSignedOut],
  );

  const load = useCallback(() => {
    setError(null);
    getLeaderboard(token).then(setData).catch(failed);
  }, [token, failed]);
  useEffect(load, [load]);

  async function choose(on: boolean) {
    if (!token) return;
    setSaving(true);
    setError(null);
    try {
      setData(await chooseLeaderboard(token, on));
    } catch (err) {
      failed(err);
    } finally {
      setSaving(false);
    }
  }

  if (!data) {
    return error ? (
      <Notice
        action={
          <Button variant="outline" size="sm" onClick={load}>
            Try again
          </Button>
        }
      >
        {error}
      </Notice>
    ) : (
      <Loading>Getting the shop stats…</Loading>
    );
  }

  const shown = data.boards.find((b) => b.board === board);
  const entries = shown?.entries ?? [];
  const youListed = entries.some((e) => e.you);
  // Signed in with no cuts yet: there's no spot to show or hide.
  const hasVisits = data.boards.some((b) => b.yourRank !== null);

  return (
    <div className="space-y-5">
      {data.shop && <ShopStats shop={data.shop} />}
      <div>
        <h2 className="text-xl font-semibold tracking-tight">Shop leaderboard</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Our regulars, by first name and last initial. Counts update every hour.
        </p>
      </div>

      <div role="radiogroup" aria-label="Rank by" className="flex flex-wrap gap-2">
        {BOARDS.map((b) => (
          <button
            key={b.id}
            type="button"
            role="radio"
            aria-checked={board === b.id}
            onClick={() => setBoard(b.id)}
            className={cn(
              "h-9 rounded-full border px-3.5 text-sm transition-colors pointer-coarse:h-11",
              board === b.id
                ? "border-foreground bg-foreground text-background"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {b.label}
          </button>
        ))}
      </div>

      {entries.length === 0 ? (
        <p className="rounded-2xl border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
          No one's on it yet.
        </p>
      ) : (
        <ol aria-label={BOARDS.find((b) => b.id === board)?.label} className="space-y-0.5">
          {entries.map((e) => (
            <li
              key={`${e.rank}-${e.name}`}
              className={cn(
                "grid grid-cols-[1.75rem_1fr_auto] items-center gap-2 rounded-xl px-2.5 py-2.5",
                e.you && "bg-muted",
              )}
            >
              <span
                className={cn("text-sm font-semibold tabular-nums", e.rank > 3 && "font-normal text-muted-foreground")}
              >
                {e.rank}
              </span>
              <span className={cn("truncate", e.you && "font-semibold")}>{e.you ? "You" : e.name}</span>
              <span className="text-sm text-muted-foreground tabular-nums">{e.value}</span>
            </li>
          ))}
        </ol>
      )}

      {data.signedIn && shown?.yourRank && !youListed && (
        <p className="text-sm">
          {data.onBoard ? "Your spot" : "You'd be"} <span className="font-semibold">#{shown.yourRank}</span>
          <span className="text-muted-foreground">, {shown.yourValue}</span>
        </p>
      )}

      {error && <Notice>{error}</Notice>}

      {data.signedIn && !hasVisits ? (
        <p className="border-t pt-4 text-sm text-muted-foreground">You'll show up here after your first cut.</p>
      ) : data.signedIn ? (
        <label className="flex items-center justify-between gap-4 border-t pt-4 text-sm">
          <span>
            Show me on the leaderboard
            <span className="block text-xs text-muted-foreground">
              As “{data.shownAs ?? "your first name"}”. Turn off to hide.
            </span>
          </span>
          <input
            type="checkbox"
            role="switch"
            checked={data.onBoard}
            disabled={saving}
            onChange={(e) => void choose(e.target.checked)}
            className="peer relative h-6 w-11 shrink-0 cursor-pointer appearance-none rounded-full bg-muted-foreground/35 transition-colors before:absolute before:top-0.5 before:left-0.5 before:size-5 before:rounded-full before:bg-background before:shadow-sm before:transition-transform checked:bg-primary checked:before:translate-x-5 focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none disabled:opacity-50 motion-reduce:before:transition-none"
          />
        </label>
      ) : (
        <div className="flex items-center justify-between gap-3 border-t pt-4">
          <p className="text-sm text-muted-foreground">See your spot, or hide yourself.</p>
          <Button variant="outline" size="sm" onClick={onSignIn}>
            Sign in
          </Button>
        </div>
      )}
    </div>
  );
}
