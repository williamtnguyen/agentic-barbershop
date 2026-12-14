import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { LeaderboardView } from "./LeaderboardView";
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
      { rank: 1, name: "Devon K.", value: "31 visits", you: false },
      { rank: 2, name: "Sam O.", value: "27 visits", you: false },
    ]),
    board("tenure", [{ rank: 1, name: "Sam O.", value: "since Feb 2023", you: false }]),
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
      [...PUBLIC.boards[0].entries, { rank: 3, name: "Marcus T.", value: "14 visits", you: true }],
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
    ).toEqual(["1Devon K.31 visits", "2Sam O.27 visits"]);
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
    expect(mine).toHaveTextContent("3You14 visits");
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

  it("is what the Visits tab opens on", async () => {
    mockApi(() => PUBLIC);
    render(<VisitsPanel onBook={() => {}} onBookAgain={() => {}} />);
    const user = userEvent.setup();
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual(["Leaderboard", "Your visits"]);
    expect(screen.getByRole("tab", { name: "Leaderboard" })).toHaveAttribute("aria-selected", "true");
    expect(await screen.findByRole("heading", { name: "Shop leaderboard" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(screen.getByRole("heading", { name: "See your visits" })).toBeInTheDocument();
  });
});
