import type { ShopNumbers } from "@/lib/api";

const RECENT = 12; // weeks of dots
// The charts take the shop's palette (--chart in index.css), so they match the band. A week
// in the past year: 1, 2, 3, then 4 or more cuts. Fixed counts, not shares of the busiest
// week, so a shade means the same thing every year.
const INK = "fill-[var(--chart)]";
const FADED = "fill-[color-mix(in_oklab,var(--chart)_45%,transparent)]";
const SHADES = [
  "fill-[color-mix(in_oklab,var(--chart)_30%,transparent)]",
  "fill-[color-mix(in_oklab,var(--chart)_55%,transparent)]",
  "fill-[color-mix(in_oklab,var(--chart)_80%,transparent)]",
  INK,
];

function day(iso: string): Date {
  return new Date(`${iso}T00:00:00`);
}

function shortDate(iso: string): string {
  return day(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function cutsLabel(n: number): string {
  return `${n} ${n === 1 ? "cut" : "cuts"}`;
}

/**
 * The shop's own numbers, open to everyone and with no names: cuts since the first one, the
 * last 12 weeks with a dot per cut, and the past year with a square per week. Built so small
 * numbers still fill it: six cuts is a column of six people, not a short bar.
 */
export function ShopStats({ shop }: { shop: ShopNumbers }) {
  if (shop.total === 0) return null;
  const since = shop.since && day(shop.since).toLocaleDateString("en-US", { month: "short", year: "numeric" });
  return (
    <section aria-label="Shop stats" className="space-y-5 border-b pb-6">
      <div>
        <p className="text-5xl font-semibold tracking-tight tabular-nums">{shop.total.toLocaleString("en-US")}</p>
        <p className="mt-1 text-sm text-muted-foreground">{since ? `cuts since ${since}` : "cuts"}</p>
      </div>
      <RecentWeeks weeks={shop.weeks.slice(-RECENT)} />
      <PastYear weeks={shop.weeks} />
    </section>
  );
}

function RecentWeeks({ weeks }: { weeks: ShopNumbers["weeks"] }) {
  const W = 300;
  // As tall as the busiest week needs (room for 4 at least), up to 8 dots' worth; past that
  // the dots get smaller rather than the chart taller.
  const rows = Math.max(4, ...weeks.map((w) => w.cuts));
  const pitch = Math.min(11, 88 / rows);
  const BASE = 14 + rows * pitch;
  const r = pitch * 0.42;
  const col = W / weeks.length;
  const last = weeks.length - 1;
  return (
    <figure>
      <svg
        viewBox={`0 0 ${W} ${BASE + 16}`}
        className="w-full"
        role="img"
        aria-label={`Cuts each week, oldest first: ${weeks.map((w) => w.cuts).join(", ")}`}
      >
        {weeks.map((w, i) => {
          const x = (i + 0.5) * col;
          return (
            <g key={w.start}>
              <title>{`Week of ${shortDate(w.start)}: ${cutsLabel(w.cuts)}`}</title>
              {w.cuts === 0 ? (
                <line x1={x - r} x2={x + r} y1={BASE - 1} y2={BASE - 1} strokeWidth={2} className="stroke-muted" />
              ) : (
                Array.from({ length: w.cuts }, (_, j) => (
                  <circle key={j} cx={x} cy={BASE - r - j * pitch} r={r} className={i === last ? INK : FADED} />
                ))
              )}
              {i === last && w.cuts > 0 && (
                <text
                  x={x}
                  y={BASE - w.cuts * pitch - 4}
                  textAnchor="middle"
                  className="fill-foreground text-[10px] font-medium tabular-nums"
                >
                  {w.cuts}
                </text>
              )}
              {i % 4 === 3 && (
                <text
                  x={i === last ? W : x}
                  y={BASE + 14}
                  textAnchor={i === last ? "end" : "middle"}
                  className="fill-muted-foreground text-[10px]"
                >
                  {shortDate(w.start)}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      <figcaption className="mt-1 text-xs text-muted-foreground">One dot per cut, last 12 weeks</figcaption>
    </figure>
  );
}

function PastYear({ weeks }: { weeks: ShopNumbers["weeks"] }) {
  // The last 12 months, a row each (in two columns of six), with a square per week. A week
  // belongs to the month of the Sunday it starts on.
  const byMonth = new Map<string, ShopNumbers["weeks"]>();
  for (const w of weeks) byMonth.set(w.start.slice(0, 7), [...(byMonth.get(w.start.slice(0, 7)) ?? []), w]);
  const months = [...byMonth.entries()].slice(-12);
  const shown = months.flatMap(([, ws]) => ws);
  const W = 300;
  const ROW = 20;
  const rows = Math.ceil(months.length / 2);
  return (
    <figure>
      <svg
        viewBox={`0 0 ${W} ${rows * ROW}`}
        className="w-full"
        role="img"
        aria-label={`Past 12 months: ${shown.filter((w) => w.cuts > 0).length} of ${shown.length} weeks with cuts`}
      >
        {months.map(([month, ws], m) => {
          const x = m < rows ? 0 : W / 2 + 6;
          const y = (m % rows) * ROW;
          const name = day(`${month}-01`).toLocaleDateString("en-US", { month: "short" });
          return (
            <g key={month}>
              <text x={x} y={y + 12} className="fill-muted-foreground text-[10px]">
                {name}
              </text>
              {ws.map((w, k) => (
                <rect
                  key={w.start}
                  x={x + 30 + k * 23}
                  y={y + 1}
                  width={19}
                  height={15}
                  rx={2.5}
                  className={w.cuts === 0 ? "fill-muted" : SHADES[Math.min(w.cuts, SHADES.length) - 1]}
                >
                  <title>{`Week of ${shortDate(w.start)}: ${cutsLabel(w.cuts)}`}</title>
                </rect>
              ))}
            </g>
          );
        })}
      </svg>
      <figcaption className="mt-1 text-xs text-muted-foreground">
        One square per week, more color for more cuts
      </figcaption>
    </figure>
  );
}
