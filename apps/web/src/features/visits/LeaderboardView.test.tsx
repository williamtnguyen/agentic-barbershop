import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { LeaderboardView } from "./LeaderboardView";
import { ShopStatsView } from "./ShopStatsView";
import { VisitsPanel } from "./VisitsPanel";

const board = (id: string, entries: unknown[], yourRank: number | null = null, yourValue: string | null = null) => ({
  board: id,
  entries,
  your_rank: yourRank,
  your_value: yourValue,
});

const PUBLIC = {
  signed_in: false,
  on_board: false,
  shown_as: null,
  boards: [
    board("visits", [
      { rank: 1, name: "Devon K.", value: "31 visits", you: false, visits: 31, streak: 2, since: "2024-05-01" },
      { rank: 2, name: "Sam O.", value: "27 visits", you: false, visits: 27, streak: 0, since: "2023-02-01" },
    ]),
    board("tenure", [
      { rank: 1, name: "Sam O.", value: "since Feb 2023", you: false, visits: 27, streak: 0, since: "2023-02-01" },
    ]),
    board("streak", []),
  ],
};

const SIGNED_IN = {
  ...PUBLIC,
  signed_in: true,
  shown_as: "Marcus T.",
  boards: [board("visits", PUBLIC.boards[0].entries, 3, "14 visits"), PUBLIC.boards[1], PUBLIC.boards[2]],
};

const JOINED = {
  ...SIGNED_IN,
  on_board: true,
  boards: [
    board(
      "visits",
      [
        ...PUBLIC.boards[0].entries,
        { rank: 3, name: "Marcus T.", value: "14 visits", you: true, visits: 14, streak: 1, since: "2025-01-01" },
      ],
      3,
      "14 visits",
    ),
    PUBLIC.boards[1],
    PUBLIC.boards[2],
  ],
};

const SESSION = { token: "tok", phone: "+14085550142", expiresAt: 9_999_999_999 };

function mockApi(reply: (init?: RequestInit) => unknown) {
  const fetchMock = vi.fn(
    async (_input: string, init?: RequestInit) => new Response(JSON.stringify(reply(init)), { status: 200 }),
  );
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("LeaderboardView", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it("shows who chose to be on it, by board, and offers a sign-in for your spot", async () => {
    const fetchMock = mockApi(() => PUBLIC);
    const onSignIn = vi.fn();
    render(<LeaderboardView session={null} onSignIn={onSignIn} onSignedOut={() => {}} />);
    const user = userEvent.setup();

    const list = await screen.findByRole("list", { name: "Most visits" });
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toEqual(["DKDevon K.31 visits#1", "SOSam O.27 visits#2"]); // the podium: initials, name, visits, place
    expect(new Headers(fetchMock.mock.calls[0][1]?.headers).has("X-Visits-Session")).toBe(false);

    await user.click(screen.getByRole("radio", { name: "Longest client" }));
    expect(screen.getByRole("list", { name: "Longest client" })).toHaveTextContent("Sam O.since Feb 2023");
    await user.click(screen.getByRole("radio", { name: "Streak" }));
    expect(screen.getByText("No one's on it yet.")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(onSignIn).toHaveBeenCalled();
  });

  it("signed in and hidden, shows where you'd be and lets you show again", async () => {
    const fetchMock = mockApi((init) => (init?.method === "PUT" ? JOINED : SIGNED_IN));
    render(<LeaderboardView session={SESSION} onSignIn={() => {}} onSignedOut={() => {}} />);
    const user = userEvent.setup();

    expect(await screen.findByText(/You'd be/)).toHaveTextContent("You'd be #3, 14 visits");
    const toggle = screen.getByRole("switch", { name: /Show me on the leaderboard/ });
    expect(toggle).not.toBeChecked();
    expect(screen.getByText("As “Marcus T.”. Turn off to hide.")).toBeInTheDocument();

    await user.click(toggle);
    expect(await screen.findByRole("switch", { name: /Show me/ })).toBeChecked();
    const mine = within(screen.getByRole("list", { name: "Most visits" })).getAllByRole("listitem")[2];
    expect(mine).toHaveTextContent("You14 visits#3");
    expect(screen.queryByText(/You'd be/)).toBeNull();

    const put = fetchMock.mock.calls.find(([, init]) => init?.method === "PUT")!;
    expect(JSON.parse(String(put[1]?.body))).toEqual({ on: true });
    expect(new Headers(put[1]?.headers).get("X-Visits-Session")).toBe("tok");
  });

  it("tells a signed-in client with no cuts yet that they'll show up after one", async () => {
    mockApi(() => ({ ...SIGNED_IN, boards: PUBLIC.boards }));
    render(<LeaderboardView session={SESSION} onSignIn={() => {}} onSignedOut={() => {}} />);
    expect(await screen.findByText("You'll show up here after your first cut.")).toBeInTheDocument();
    expect(screen.queryByRole("switch")).toBeNull();
  });

  it("draws the biggest climbers under most visits, on a log scale, your line strongest", async () => {
    const months = [
      "2025-12",
      "2026-01",
      "2026-02",
      "2026-03",
      "2026-04",
      "2026-05",
      "2026-06",
      "2026-07",
      "2026-08",
      "2026-09",
      "2026-10",
      "2026-11",
    ];
    const race = {
      months,
      people: [
        { name: "Ana R.", you: false, ranks: [40, 38, 33, 30, 26, 22, 19, 17, 15, 13, 12, 12] },
        { name: "Marcus T.", you: true, ranks: [null, null, 31, 28, 24, 21, 18, 16, 15, 14, 13, 13] },
        { name: "Bo L.", you: false, ranks: [9, 9, 9, 9, 9, 8, 8, 8, 8, 8, 8, 7] },
      ],
    };
    mockApi(() => ({ ...PUBLIC, race }));
    render(<LeaderboardView session={null} onSignIn={() => {}} onSignedOut={() => {}} />);
    const user = userEvent.setup();

    expect(await screen.findByRole("heading", { name: "Biggest climbers, last 12 months" })).toBeInTheDocument();
    const chart = screen.getByRole("img", { name: /^Biggest climbers:/ });
    expect(chart).toHaveAccessibleName(
      "Biggest climbers: Ana R., from #40 to #12; you, from #31 to #13; Bo L., from #9 to #7",
    );
    expect(within(chart).getByText("You")).toHaveClass("font-medium"); // yours is the strong line
    const yours = [...chart.querySelectorAll("path")].filter((p) => p.getAttribute("stroke-width") === "2.5");
    expect(yours[0].getAttribute("d")!.match(/[ML]/g)).toHaveLength(10); // from March, when you came in
    expect(
      within(chart)
        .getAllByText(/^#\d+$/)
        .map((t) => t.textContent),
    ).toEqual(["#7", "#10", "#20"]);
    // Close ranks at the end (#12, #13) still get their names a line apart.
    const at = (name: string) => Number(within(chart).getByText(name).getAttribute("y"));
    expect(at("You") - at("Ana R.")).toBeGreaterThanOrEqual(11);

    await user.click(screen.getByRole("radio", { name: "Longest client" }));
    expect(screen.queryByRole("img", { name: /^Biggest climbers:/ })).toBeNull(); // only with most visits
  });

  it("opens the Visits tab on the Leaderboard, with Shop stats, Styles and Your visits beside it", async () => {
    mockApi(() => PUBLIC);
    render(<VisitsPanel onBook={() => {}} onBookAgain={() => {}} onBookStyle={() => {}} />);
    const user = userEvent.setup();
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual([
      "Leaderboard",
      "Shop stats",
      "Styles",
      "Your visits",
    ]);
    expect(screen.getByRole("tab", { name: "Leaderboard" })).toHaveAttribute("aria-selected", "true");
    expect(await screen.findByRole("heading", { name: "Shop leaderboard" })).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "Shop stats" }));
    expect(await screen.findByText("Shop stats show up after the next daily update.")).toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: "Leaderboard" }));
    await user.click(await screen.findByRole("button", { name: "Sign in" }));
    expect(screen.getByRole("heading", { name: "See your visits" })).toBeInTheDocument();
  });

  it("draws each board: bars past the podium, a line from each first visit, a pip per month", async () => {
    const entry = (rank: number, name: string, visits: number, streak: number, since: string) => ({
      rank,
      name,
      value: `${visits} visits`,
      you: false,
      visits,
      streak,
      since,
    });
    const people = [
      entry(1, "Ana R.", 40, 14, "2021-03-01"),
      entry(2, "Bo L.", 30, 6, "2022-01-01"),
      entry(3, "Cy M.", 20, 3, "2023-06-01"),
      entry(4, "Di N.", 10, 1, "2025-01-01"),
    ];
    mockApi(() => ({
      ...PUBLIC,
      boards: [board("visits", people), board("tenure", people), board("streak", people)],
    }));
    render(<LeaderboardView session={null} onSignIn={() => {}} onSignedOut={() => {}} />);
    const user = userEvent.setup();

    const visits = within(await screen.findByRole("list", { name: "Most visits" })).getAllByRole("listitem");
    expect(visits[3].querySelector<HTMLElement>("[style]")!.style.width).toBe("25%"); // 10 of the top 40

    await user.click(screen.getByRole("radio", { name: "Longest client" }));
    const longest = within(screen.getByRole("list", { name: "Longest client" })).getAllByRole("listitem");
    expect(longest[0].querySelector<HTMLElement>("[style]")!.style.left).toMatch(/^(1[0-9]|[2-9])(\.\d+)?%$/);
    expect(screen.getByText("2021")).toBeInTheDocument();

    await user.click(screen.getByRole("radio", { name: "Streak" }));
    const streaks = within(screen.getByRole("list", { name: "Streak" })).getAllByRole("listitem");
    const filled = (li: HTMLElement) =>
      [...li.querySelectorAll("[aria-hidden] > span")].filter((p) => !p.className.includes("bg-muted")).length;
    expect(streaks.map(filled)).toEqual([12, 6, 3, 1]); // 14 months shows as all 12
  });

  it("leads with what only grows: cuts, hours, the next milestone, a dot for every cut", async () => {
    const weeks = Array.from({ length: 52 }, (_, i) => ({
      start: new Date(Date.UTC(2025, 11, 21) + i * 7 * 86_400_000).toISOString().slice(0, 10),
      cuts: i === 50 ? 0 : (i % 5) + 4,
    }));
    const years = [
      { year: 2021, cuts: 38 },
      { year: 2022, cuts: 92 },
      { year: 2023, cuts: 0 },
      { year: 2024, cuts: 134 },
    ];
    const months = [48, 41, 50, 47, 52, 58, 55, 61, 49, 53, 57, 71];
    mockApi(() => ({ ...PUBLIC, shop: { total: 622, since: "2021-03-07", weeks, years, months, hours: 466 } }));
    render(<ShopStatsView />);

    const stats = await screen.findByRole("region", { name: "Shop stats" });
    expect(screen.getByRole("heading", { name: "Shop by the numbers" })).toBeInTheDocument();
    expect(within(stats).getByText("622")).toBeInTheDocument();
    expect(within(stats).getByText("cuts since March 2021")).toBeInTheDocument();
    expect(within(stats).getByText("About 466 hours in the chair")).toBeInTheDocument();
    expect(within(stats).getByText("Next up: cut #700")).toBeInTheDocument();
    expect(within(stats).getByText("78 to go")).toBeInTheDocument();
    expect(within(stats).getByRole("progressbar")).toHaveAttribute("aria-valuenow", "622");

    const [wall, year, busiest] = within(stats).getAllByRole("img");
    expect(within(stats).getByRole("heading", { name: "Every cut since 2021" })).toBeInTheDocument();
    expect(wall.querySelectorAll("circle")).toHaveLength(38 + 92 + 134); // a year with none keeps its row
    expect(wall).toHaveAccessibleName("Cuts each year: 2021, 38; 2022, 92; 2023, 0; 2024, 134");
    expect(within(stats).getByText("One dot per cut")).toBeInTheDocument();

    // The last 12 months, Jan to Dec 2026: last December's two weeks fall outside.
    expect(year.querySelectorAll("rect")).toHaveLength(50);
    expect(year).toHaveAccessibleName("Past 12 months: 49 of 50 weeks with cuts");
    expect([...year.querySelectorAll("text")].map((t) => t.textContent)).toEqual([
      "Jan",
      "Feb",
      "Mar",
      "Apr",
      "May",
      "Jun",
      "Jul",
      "Aug",
      "Sep",
      "Oct",
      "Nov",
      "Dec",
    ]);
    expect(within(year).getByText("Week of Dec 6: 0 cuts")).toBeInTheDocument();

    expect(busiest).toHaveAccessibleName("Busiest month: Dec");
    expect(busiest).not.toHaveTextContent(/\d/); // shape only, no numbers
  });

  it("shades a week by its cuts, and lets a dot stand for more cuts in a busy shop", async () => {
    const weeks = Array.from({ length: 52 }, (_, i) => ({
      start: `2026-01-${String((i % 28) + 1).padStart(2, "0")}`,
      cuts: i % 3,
    }));
    const years = [
      { year: 2025, cuts: 1500 },
      { year: 2026, cuts: 1300 },
    ];
    mockApi(() => ({
      ...PUBLIC,
      shop: { total: 2800, since: "2025-01-04", weeks, years, months: Array(12).fill(0), hours: null },
    }));
    render(<ShopStatsView />);
    const stats = await screen.findByRole("region", { name: "Shop stats" });
    expect(within(stats).getByText("cuts since January 2025")).toBeInTheDocument();
    expect(within(stats).queryByText(/hours in the chair/)).toBeNull(); // not saved yet
    expect(within(stats).getByText("Next up: cut #3,000")).toBeInTheDocument();
    const [wall, year] = within(stats).getAllByRole("img"); // no busiest months without cuts
    expect(within(stats).getAllByRole("img")).toHaveLength(2);
    expect(wall.querySelectorAll("circle")).toHaveLength(300 + 260);
    expect(within(stats).getByText("One dot per 5 cuts")).toBeInTheDocument();
    const twos = [...year.querySelectorAll("rect")].filter((r) => r.textContent?.endsWith(": 2 cuts"));
    expect(twos[0].getAttribute("class")).toContain("55%"); // the second shade, though 2 is the most
  });

  it("says when Shop stats will show, until the shop's numbers are saved", async () => {
    mockApi(() => ({ ...PUBLIC, shop: null }));
    render(<ShopStatsView />);
    expect(await screen.findByText("Shop stats show up after the next daily update.")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Shop stats" })).toBeNull();
  });
});
