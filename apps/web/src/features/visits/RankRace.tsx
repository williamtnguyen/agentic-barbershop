import type { RankRace as Race } from "@/lib/api";

const TICKS = [1, 2, 5, 10, 20, 50, 100, 200, 500];
const INK = "stroke-[var(--chart)]";
const FADED = "stroke-[color-mix(in_oklab,var(--chart)_40%,transparent)]";

function monthName(key: string): string {
  return new Date(`${key}-01T00:00:00`).toLocaleDateString("en-US", { month: "short" });
}

/**
 * The biggest climbers on the visits board: up to 5 clients who rose the most places this
 * year, as each one's rank at the end of each of the last 12 months. Ranks run on a log scale,
 * so a climb from #40 to #12 and the jostling near the top both show. The biggest climber's
 * line (or yours, if you're in it) is drawn strongest.
 */
export function RankRace({ race }: { race: Race }) {
  const ranks = race.people.flatMap((p) => p.ranks.filter((r): r is number => r !== null));
  const best = Math.min(...ranks);
  const lowest = Math.max(best + 4, ...ranks);
  const W = 300;
  const LEFT = 22;
  const RIGHT = 64;
  const TOP = 8;
  const PLOT = 120;
  const n = race.months.length;
  const x = (i: number) => LEFT + 4 + (i * (W - LEFT - RIGHT - 8)) / Math.max(1, n - 1);
  const span = Math.log(lowest) - Math.log(best);
  const y = (r: number) => TOP + ((Math.log(r) - Math.log(best)) / span) * PLOT;
  const H = TOP + PLOT + 26;
  const ticks = TICKS.filter((t) => t >= best && t <= lowest);
  if (!ticks.includes(best)) ticks.unshift(best);
  const strong = race.people.find((p) => p.you) ?? race.people[0];
  // Draw the faded lines first, so the strong one sits on top.
  const order = [...race.people.filter((p) => p !== strong), strong];
  // Names at the end of each line, kept a line apart where ranks sit close together.
  const labelAt = new Map<string, number>();
  let floor = -Infinity;
  for (const p of [...race.people].sort((a, b) => (a.ranks[n - 1] ?? 0) - (b.ranks[n - 1] ?? 0))) {
    const at = Math.max(y(p.ranks[n - 1] ?? best), floor + 11);
    labelAt.set(p.name, at);
    floor = at;
  }

  return (
    <div>
      <h3 className="mb-2 text-sm font-medium">Biggest climbers, last 12 months</h3>
      <figure>
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="w-full"
          role="img"
          aria-label={`Biggest climbers: ${race.people
            .map((p) => {
              const from = p.ranks.find((r) => r !== null);
              return `${p.you ? "you" : p.name}, from #${from} to #${p.ranks[n - 1]}`;
            })
            .join("; ")}`}
        >
          {ticks.map((t) => (
            <text key={t} x={0} y={y(t) + 3.5} className="fill-muted-foreground text-[10px] tabular-nums">
              #{t}
            </text>
          ))}
          {race.months.map((m, i) =>
            i % 3 === (n - 1) % 3 ? (
              <text key={m} x={x(i)} y={H - 4} textAnchor="middle" className="fill-muted-foreground text-[10px]">
                {monthName(m)}
              </text>
            ) : null,
          )}
          {order.map((p) => {
            const isStrong = p === strong;
            // Split the line where they weren't on the board yet.
            const segments: string[] = [];
            let current = "";
            p.ranks.forEach((r, i) => {
              if (r === null) {
                if (current) segments.push(current);
                current = "";
                return;
              }
              current += `${current ? "L" : "M"}${x(i).toFixed(1)} ${y(r)} `;
            });
            if (current) segments.push(current);
            const last = p.ranks[n - 1];
            return (
              <g key={p.name}>
                {segments.map((d) => (
                  <path
                    key={d}
                    d={d}
                    fill="none"
                    strokeWidth={isStrong ? 2.5 : 1.5}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                    className={isStrong ? INK : FADED}
                  />
                ))}
                {last !== null && (
                  <>
                    <circle
                      cx={x(n - 1)}
                      cy={y(last)}
                      r={3.5}
                      strokeWidth={1.5}
                      className={isStrong ? "fill-[var(--chart)] stroke-[var(--chart)]" : `fill-background ${FADED}`}
                    />
                    <text
                      x={x(n - 1) + 8}
                      y={labelAt.get(p.name)! + 3.5}
                      className={
                        isStrong ? "fill-foreground text-[10px] font-medium" : "fill-muted-foreground text-[10px]"
                      }
                    >
                      {p.you ? "You" : p.name}
                    </text>
                  </>
                )}
              </g>
            );
          })}
        </svg>
        <figcaption className="mt-1 text-xs text-muted-foreground">
          Rank on most visits at the end of each month
        </figcaption>
      </figure>
    </div>
  );
}
