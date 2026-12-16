import type { CSSProperties } from "react";

import type { LeaderboardEntry, LeaderboardId } from "@/lib/api";
import { cn } from "@/lib/utils";

// The charts take the shop's palette (--chart in index.css), like Shop stats.
const INK = "bg-[var(--chart)]";
const SOFT = "bg-[color-mix(in_oklab,var(--chart)_45%,transparent)]";
const PIPS = 12; // months of streak shown

function initials(name: string): string {
  return name
    .split(/\s+/)
    .map((w) => w[0])
    .join("")
    .replace(/[^\p{L}]/gu, "")
    .slice(0, 2)
    .toUpperCase();
}

const shownName = (e: LeaderboardEntry) => (e.you ? "You" : e.name);

/**
 * One board as a chart, still a ranked list underneath (`ol`, rank first in each row):
 * most visits as a podium for the top three and bars for the rest, longest client as a line
 * from each first visit to now, and months in a row as a pip per month.
 */
export function BoardList({
  board,
  label,
  entries,
}: {
  board: LeaderboardId;
  label: string;
  entries: LeaderboardEntry[];
}) {
  if (board === "visits") return <MostVisits label={label} entries={entries} />;
  if (board === "tenure") return <Longest label={label} entries={entries} />;
  return <Streaks label={label} entries={entries} />;
}

// Podium places left to right: second, first, third.
const PLACES = [
  { order: "order-2", height: "h-20", avatar: cn(INK, "text-white") },
  { order: "order-1", height: "h-14", avatar: SOFT },
  { order: "order-3", height: "h-10", avatar: SOFT },
];

function MostVisits({ label, entries }: { label: string; entries: LeaderboardEntry[] }) {
  const most = Math.max(1, ...entries.map((e) => e.visits));
  return (
    <ol aria-label={label} className="grid grid-cols-3 items-end gap-x-2 gap-y-0.5">
      {entries.slice(0, 3).map((e, i) => (
        <li key={`${e.rank}-${e.name}`} className={cn("flex min-w-0 flex-col items-center", PLACES[i].order)}>
          <span
            aria-hidden="true"
            className={cn(
              "grid size-11 place-items-center rounded-full text-sm font-semibold",
              PLACES[i].avatar,
              e.you && "ring-2 ring-foreground ring-offset-2 ring-offset-background",
            )}
          >
            {initials(e.name)}
          </span>
          <span className={cn("mt-1.5 max-w-full truncate text-sm", e.you ? "font-semibold" : "font-medium")}>
            {shownName(e)}
          </span>
          <span className="text-xs text-muted-foreground tabular-nums">{e.value}</span>
          <span
            className={cn(
              "mt-2 flex w-full justify-center rounded-t-xl bg-muted pt-1.5 text-sm font-semibold tabular-nums",
              PLACES[i].height,
            )}
          >
            #{e.rank}
          </span>
        </li>
      ))}
      {entries.slice(3).map((e) => (
        <li
          key={`${e.rank}-${e.name}`}
          className={cn(
            "order-4 col-span-3 grid grid-cols-[1.75rem_6.5rem_1fr_auto] items-center gap-2 rounded-xl px-2.5 py-2",
            e.you && "bg-muted",
          )}
        >
          <span className="text-sm text-muted-foreground tabular-nums">{e.rank}</span>
          <span className={cn("truncate", e.you && "font-semibold")}>{shownName(e)}</span>
          <span aria-hidden="true" className="h-2.5">
            <span className={cn("block h-full rounded-full", SOFT)} style={{ width: `${(e.visits / most) * 100}%` }} />
          </span>
          <span className="text-sm text-muted-foreground tabular-nums">{e.value}</span>
        </li>
      ))}
    </ol>
  );
}

function monthsSince(iso: string, now: Date): number {
  const d = new Date(`${iso}T00:00:00`);
  return (now.getFullYear() - d.getFullYear()) * 12 + (now.getMonth() - d.getMonth());
}

function Longest({ label, entries }: { label: string; entries: LeaderboardEntry[] }) {
  const now = new Date();
  const firstYear = Math.min(...entries.map((e) => Number(e.since.slice(0, 4))));
  const span = Math.max(1, monthsSince(`${firstYear}-01-01`, now) + 1); // months on the axis
  const at = (iso: string) => (monthsSince(`${firstYear}-01-01`, now) - monthsSince(iso, now)) / span;
  const years = Array.from({ length: now.getFullYear() - firstYear + 1 }, (_, i) => firstYear + i);
  const step = years.length > 5 ? 2 : 1;
  // Every year (or every other), but none crowding the right edge.
  const ticks = years.filter((y, i) => i % step === 0 && at(`${y}-01-01`) < 0.88);
  const row = "grid grid-cols-[1.75rem_6.5rem_1fr] items-center gap-2 px-2.5";
  return (
    <div>
      <ol aria-label={label} className="space-y-0.5">
        {entries.map((e, i) => (
          <li key={`${e.rank}-${e.name}`} className={cn(row, "rounded-xl py-2", e.you && "bg-muted")}>
            <span className={cn("text-sm tabular-nums", e.rank > 3 && "text-muted-foreground")}>{e.rank}</span>
            <span className="min-w-0">
              <span className={cn("block truncate", e.you && "font-semibold")}>{shownName(e)}</span>
              <span className="block text-xs text-muted-foreground">{e.value}</span>
            </span>
            <span aria-hidden="true" className="relative h-2.5">
              <span
                className={cn("absolute inset-y-0 right-0 rounded-full", i === 0 ? INK : SOFT)}
                style={{ left: `${at(e.since) * 100}%` } as CSSProperties}
              />
            </span>
          </li>
        ))}
      </ol>
      <div aria-hidden="true" className={row}>
        <span />
        <span />
        <span className="relative h-4 text-[11px] text-muted-foreground">
          {ticks.map((y) => (
            <span key={y} className="absolute -translate-x-1/2" style={{ left: `${at(`${y}-01-01`) * 100}%` }}>
              {y}
            </span>
          ))}
        </span>
      </div>
    </div>
  );
}

function Streaks({ label, entries }: { label: string; entries: LeaderboardEntry[] }) {
  return (
    <ol aria-label={label} className="space-y-0.5">
      {entries.map((e, i) => (
        <li
          key={`${e.rank}-${e.name}`}
          className={cn(
            "grid grid-cols-[1.75rem_5.5rem_1fr_auto] items-center gap-2 rounded-xl px-2.5 py-2.5",
            e.you && "bg-muted",
          )}
        >
          <span className={cn("text-sm tabular-nums", e.rank > 3 && "text-muted-foreground")}>{e.rank}</span>
          <span className={cn("truncate", e.you && "font-semibold")}>{shownName(e)}</span>
          <span aria-hidden="true" className="flex justify-between">
            {Array.from({ length: PIPS }, (_, k) => (
              <span
                key={k}
                className={cn(
                  "size-[7px] rounded-full",
                  k >= PIPS - e.streak
                    ? i === 0
                      ? INK
                      : "bg-[color-mix(in_oklab,var(--chart)_55%,transparent)]"
                    : "bg-muted",
                )}
              />
            ))}
          </span>
          <span className="text-xs text-muted-foreground tabular-nums">{e.value}</span>
        </li>
      ))}
    </ol>
  );
}
