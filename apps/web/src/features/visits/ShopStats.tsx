import type { ReactNode } from "react";

import type { ShopNumbers } from "@/lib/api";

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
 * The shop's own numbers, open to everyone and with no names. Built so a small shop still
 * looks busy: totals that only grow (cuts, hours, the next milestone), a dot for every cut
 * since the first, the past 12 months as a square per week, and the busiest months by shape
 * alone, without numbers.
 */
export function ShopStats({ shop }: { shop: ShopNumbers }) {
  if (shop.total === 0) return null;
  const since = shop.since && day(shop.since).toLocaleDateString("en-US", { month: "long", year: "numeric" });
  const hours = shop.hours && shop.hours > 0 ? `About ${shop.hours.toLocaleString("en-US")} hours in the chair` : null;
  return (
    <section aria-label="Shop stats" className="space-y-7">
      <div>
        <p className="text-5xl font-semibold tracking-tight tabular-nums">{shop.total.toLocaleString("en-US")}</p>
        <p className="mt-1 text-sm text-muted-foreground">{since ? `cuts since ${since}` : "cuts"}</p>
        {hours && <p className="text-sm text-muted-foreground">{hours}</p>}
        <NextMilestone total={shop.total} />
      </div>
      <EveryCut years={shop.years} />
      <Part title="Past 12 months">
        <PastYear weeks={shop.weeks} />
      </Part>
      <BusiestMonths months={shop.months} />
    </section>
  );
}

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div>
      <h3 className="mb-2 text-sm font-medium">{title}</h3>
      {children}
    </div>
  );
}

/** The next round number of cuts: every 100 up to 1,000, then every 250, then every 1,000. */
function nextMilestone(total: number): number {
  const step = total < 1000 ? 100 : total < 5000 ? 250 : 1000;
  return (Math.floor(total / step) + 1) * step;
}

function NextMilestone({ total }: { total: number }) {
  const next = nextMilestone(total);
  return (
    <div className="mt-4">
      <div className="flex justify-between text-xs text-muted-foreground">
        <span>Next up: cut #{next.toLocaleString("en-US")}</span>
        <span className="tabular-nums">{(next - total).toLocaleString("en-US")} to go</span>
      </div>
      <div
        role="progressbar"
        aria-label={`Cuts toward #${next}`}
        aria-valuemin={0}
        aria-valuemax={next}
        aria-valuenow={total}
        className="mt-1.5 h-1.5 rounded-full bg-muted"
      >
        <div className="h-full rounded-full bg-[var(--chart)]" style={{ width: `${(total / next) * 100}%` }} />
      </div>
    </div>
  );
}

// How many cuts a dot stands for, so even a busy shop's wall stays a phone screen tall.
const UNITS = [1, 2, 5, 10, 25, 50, 100];
const MOST_DOTS = 1200;

function EveryCut({ years }: { years: ShopNumbers["years"] }) {
  const total = years.reduce((n, y) => n + y.cuts, 0);
  const unit = UNITS.find((u) => Math.ceil(total / u) <= MOST_DOTS) ?? UNITS[UNITS.length - 1];
  const W = 300;
  const LEFT = 40;
  const PER_ROW = 36;
  const pitch = (W - LEFT) / PER_ROW;
  const r = pitch * 0.36;
  let y = 0;
  const rows = years.map((yr, i) => {
    const dots = Math.ceil(yr.cuts / unit);
    const top = y;
    y += Math.max(1, Math.ceil(dots / PER_ROW)) * pitch + 6;
    return { ...yr, dots, top, latest: i === years.length - 1 };
  });
  return (
    <Part title={`Every cut since ${years[0]?.year ?? ""}`}>
      <figure>
        <svg
          viewBox={`0 0 ${W} ${Math.max(y - 6, 1)}`}
          className="w-full"
          role="img"
          aria-label={`Cuts each year: ${years.map((yr) => `${yr.year}, ${yr.cuts}`).join("; ")}`}
        >
          {rows.map((row) => (
            <g key={row.year}>
              <text x={0} y={row.top + pitch / 2 + 3.5} className="fill-muted-foreground text-[10px] tabular-nums">
                {row.year}
              </text>
              {Array.from({ length: row.dots }, (_, k) => (
                <circle
                  key={k}
                  cx={LEFT + (k % PER_ROW) * pitch + pitch / 2}
                  cy={row.top + Math.floor(k / PER_ROW) * pitch + pitch / 2}
                  r={r}
                  className={row.latest ? INK : FADED}
                />
              ))}
            </g>
          ))}
        </svg>
        <figcaption className="mt-1 text-xs text-muted-foreground">
          {unit === 1 ? "One dot per cut" : `One dot per ${unit} cuts`}
        </figcaption>
      </figure>
    </Part>
  );
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function BusiestMonths({ months }: { months: number[] }) {
  const most = Math.max(...months);
  if (most === 0) return null;
  const least = Math.min(...months);
  // Shape only, no numbers: the gaps between months show, from a stub for the quietest.
  const height = (v: number) => 8 + ((v - least) / Math.max(1, most - least)) * 40;
  const W = 300;
  const col = W / 12;
  return (
    <Part title="Busiest months">
      <figure>
        <svg
          viewBox={`0 0 ${W} 64`}
          className="w-full"
          role="img"
          aria-label={`Busiest month: ${MONTHS[months.indexOf(most)]}`}
        >
          {months.map((v, i) => (
            <g key={MONTHS[i]}>
              <rect
                x={i * col + col * 0.18}
                y={50 - height(v)}
                width={col * 0.64}
                height={height(v)}
                rx={3}
                className={v === most ? INK : FADED}
              />
              <text x={i * col + col / 2} y={62} textAnchor="middle" className="fill-muted-foreground text-[10px]">
                {MONTHS[i][0]}
              </text>
            </g>
          ))}
        </svg>
        <figcaption className="mt-1 text-xs text-muted-foreground">All years together</figcaption>
      </figure>
    </Part>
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
