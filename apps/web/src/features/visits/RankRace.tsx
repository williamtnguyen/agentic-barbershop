import type { RankRace as Race } from "@/lib/api";

const MOST_RANKS = 10; // ranks drawn; a line below that leaves the chart until it climbs back
const INK = "stroke-[var(--chart)]";
const FADED = "stroke-[color-mix(in_oklab,var(--chart)_40%,transparent)]";

function monthName(key: string): string {
  return new Date(`${key}-01T00:00:00`).toLocaleDateString("en-US", { month: "short" });
}

/**
 * The rank race: how today's top 5 on the visits board got there, as each one's rank at the
 * end of each of the last 12 months. The leader's line (or yours, if you're in it) is drawn
 * strongest.
 */
export function RankRace({ race }: { race: Race }) {
  const ranks = race.people.flatMap((p) => p.ranks.filter((r): r is number => r !== null));
  const rows = Math.min(MOST_RANKS, Math.max(5, ...ranks));
  const W = 300;
  const LEFT = 18;
  const RIGHT = 64;
  const TOP = 8;
  const GAP = 20;
  const n = race.months.length;
  const x = (i: number) => LEFT + 4 + (i * (W - LEFT - RIGHT - 8)) / Math.max(1, n - 1);
  const y = (r: number) => TOP + (r - 1) * GAP;
  const H = y(rows) + 26;
  const strong = race.people.find((p) => p.you) ?? race.people[0];
  // Draw the faded lines first, so the strong one sits on top.
  const order = [...race.people.filter((p) => p !== strong), strong];
  const labelled = new Set<number>();
  const labelY = (r: number) => {
    let at = y(r);
    while (labelled.has(at)) at += 11; // a tie: stack the names
    labelled.add(at);
    return at;
  };

  return (
    <div>
      <h3 className="mb-2 text-sm font-medium">Rank race, last 12 months</h3>
      <figure>
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="w-full"
          role="img"
          aria-label={`Rank race: ${race.people
            .map((p) => {
              const seen = p.ranks.filter((r): r is number => r !== null);
              const best = Math.min(...seen);
              const worst = Math.max(...seen);
              const now = p.ranks[n - 1];
              const how = best === worst ? `#${now} all year` : `#${now} now, between #${best} and #${worst} this year`;
              return `${p.you ? "you" : p.name}, ${how}`;
            })
            .join("; ")}`}
        >
          {Array.from({ length: rows }, (_, i) => (
            <text key={i} x={0} y={y(i + 1) + 3.5} className="fill-muted-foreground text-[10px] tabular-nums">
              {i + 1}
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
            // Split the line where they're off the chart (not yet in, or below the shown ranks).
            const segments: string[] = [];
            let current = "";
            p.ranks.forEach((r, i) => {
              if (r === null || r > rows) {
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
                {last !== null && last <= rows && (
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
                      y={labelY(last) + 3.5}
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
          Top 5 by visits, ranked at the end of each month
        </figcaption>
      </figure>
    </div>
  );
}
