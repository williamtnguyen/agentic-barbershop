import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { config } from "@/config";
import AdminApp, { OWNER_GREETING } from "./AdminApp";
import { toCents } from "./PaymentControl";
import { displayPhone } from "./SchedulePanel";

const SAM = {
  id: "BK_SAM",
  reference: "7KQ2XD",
  start: "2026-11-19T12:00",
  time: "12:00 PM – 12:55 PM",
  service: "Clipper Cut",
  client: "Sam",
  phone: "+14085550123",
  note: "low fade",
  price_cents: 3000,
  payment: null as null | { method: string; amount_cents: number; undoable: boolean },
};
// Already in the chair at 9 AM (the tests' clock).
const JO = {
  ...SAM,
  id: "BK_JO",
  reference: "J0J0J0",
  start: "2026-11-19T08:00",
  time: "8:00 AM – 8:55 AM",
  client: "Jo",
  note: null,
};

type Reply = { status?: number; body: unknown };

function mockApi(routes: Record<string, (url: URL, init?: RequestInit) => Reply>) {
  const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input, "http://test");
    const key = Object.keys(routes).find((path) => url.pathname.endsWith(path));
    if (!key) throw new Error(`unexpected ${url.pathname}`);
    const { status = 200, body } = routes[key](url, init);
    return new Response(status === 204 ? null : JSON.stringify(body), { status });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const session = () => ({ body: { token: "tok", expires_at: Date.now() / 1000 + 3600 } });

/** The Manage tab: the leaderboard and client tools, and Instagram. */
async function openManage(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("tab", { name: "Manage" }));
}

/** Instagram, not connected (the Manage tab asks on opening). */
const NO_INSTAGRAM = {
  "/admin/instagram": () => ({ body: { ready: true, connected: false, username: null } }),
  "/admin/payments-api-key": () => ({ body: { active: false, hint: null, created: null } }),
};

async function signIn(password = "correct horse battery") {
  const user = userEvent.setup();
  await user.type(screen.getByLabelText("Password"), password);
  await user.click(screen.getByRole("button", { name: "Sign in" }));
  return user;
}

describe("AdminApp", () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem("admin-schedule-view-2", "day"); // most tests here are about a day
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 19, 9, 0)); // Thu Nov 19, 2026
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("rejects a wrong password", async () => {
    mockApi({ "/admin/session": () => ({ status: 401, body: { detail: "That password isn't right." } }) });
    render(<AdminApp />);
    await signIn("nope");
    expect(await screen.findByRole("alert")).toHaveTextContent("That password isn't right.");
  });

  it("shows today's bookings with the session token", async () => {
    const fetchMock = mockApi({
      "/admin/session": session,
      "/admin/schedule": () => ({ body: { days: [{ date: "2026-11-19", bookings: [SAM] }] } }),
    });
    render(<AdminApp />);
    await signIn();

    expect(await screen.findByText("Sam")).toBeInTheDocument();
    expect(screen.getByText("Today, Thursday, Nov 19")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "(408) 555-0123" })).toHaveAttribute("href", "tel:+14085550123");
    expect(screen.getByText("low fade")).toBeInTheDocument();
    const [url, init] = fetchMock.mock.calls[1];
    expect(url).toContain("start=2026-11-19&days=1");
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer tok");
  });

  it("lists clients with more than one Square profile, so the owner can merge them", async () => {
    mockApi({
      ...NO_INSTAGRAM,
      "/admin/session": session,
      "/admin/schedule": () => ({ body: { days: [{ date: "2026-11-19", bookings: [] }] } }),
      "/admin/clients/duplicates": () => ({
        body: {
          clients: [
            {
              phone: "+14085550123",
              profiles: [
                { id: "C2", name: "Sammy", email: "sam@home.example", created: "2025-03-01", main: true },
                { id: "C1", name: "Sam", email: "sam@work.example", created: null, main: false },
              ],
            },
          ],
        },
      }),
    });
    render(<AdminApp />);
    const user = await signIn();
    await openManage(user);

    await user.click(await screen.findByText("Sammy has 2 Square profiles"));
    const list = screen.getByRole("list", { name: "Clients with more than one profile" });
    expect(list).toHaveTextContent("(408) 555-0123");
    expect(list).toHaveTextContent("Sammysam@home.examplemade Mar 2025New bookings go here");
    expect(list).toHaveTextContent("Samsam@work.example");
    expect(screen.getByText(/merge them in Square/)).toHaveTextContent("A merge can't be undone.");
  });

  it("copies a Visits sign-in link for a client to DM them", async () => {
    const fetchMock = mockApi({
      "/admin/session": session,
      "/admin/schedule": () => ({ body: { days: [{ date: "2026-11-19", bookings: [SAM] }] } }),
      "/admin/clients/duplicates": () => ({ body: { clients: [] } }),
      "/admin/visits-link": () => ({ body: { token: "+14085550123.99.sig", expires_in: 2_592_000 } }),
    });
    render(<AdminApp />);
    const user = await signIn();
    await user.click(await screen.findByRole("button", { name: "Copy Visits link" }));

    expect(await screen.findByRole("button", { name: "Link copied: DM it to them" })).toBeInTheDocument();
    // user-event stands in for the clipboard.
    expect(await navigator.clipboard.readText()).toBe(`${window.location.origin}/visits#signin=%2B14085550123.99.sig`);
    const [, init] = fetchMock.mock.calls.find(([u]) => String(u).endsWith("/admin/visits-link"))!;
    expect(JSON.parse(String(init?.body))).toEqual({ phone: "+14085550123" });
  });

  it("shows what the leaderboard has saved, recounts it, and says when it's done", async () => {
    let rebuilt = false;
    const fetchMock = mockApi({
      ...NO_INSTAGRAM,
      "/admin/session": session,
      "/admin/schedule": () => ({ body: { days: [{ date: "2026-11-19", bookings: [] }] } }),
      "/admin/clients/duplicates": () => ({ body: { clients: [] } }),
      "/admin/leaderboard": () => ({
        body: rebuilt
          ? { until: "2026-10-01", built_at: "2026-11-19T17:00:05+00:00", clients: 45 }
          : { until: "2026-10-01", built_at: "2026-11-19T11:17:02+00:00", clients: 42 },
      }),
      "/admin/leaderboard/rebuild": () => ({ status: 202, body: { started: true } }),
    });
    render(<AdminApp />);
    const user = await signIn();
    await openManage(user);

    const card = await screen.findByRole("region", { name: "Leaderboard counts" });
    expect(card).toHaveTextContent(
      "Counts saved for 42 clients and updated every night; months through Sep 2026 are kept as they are.",
    );
    expect(card).toHaveTextContent(/Last updated Nov 19, \d+:17 [AP]M/);
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"], shouldAdvanceTime: true });
    await user.click(within(card).getByRole("button", { name: "Recount from Square" }));
    expect(await within(card).findByText(/Recounting from Square… 0s/)).toBeInTheDocument();
    expect(within(card).queryByRole("button", { name: "Recount from Square" })).toBeNull();
    const [, init] = fetchMock.mock.calls.find(([u]) => String(u).endsWith("/admin/leaderboard/rebuild"))!;
    expect(init?.method).toBe("POST");

    await act(async () => vi.advanceTimersByTimeAsync(3000)); // still the old counts
    expect(within(card).getByRole("status")).toHaveTextContent("Recounting from Square… 3s");
    rebuilt = true;
    await act(async () => vi.advanceTimersByTimeAsync(3000));
    expect(within(card).getByRole("status")).toHaveTextContent("Done. The leaderboard shows the new counts.");
    expect(card).toHaveTextContent("for 45 clients");
  });

  it("hides a client from the leaderboard and shows them again", async () => {
    let hidden = false;
    const fetchMock = mockApi({
      ...NO_INSTAGRAM,
      "/admin/session": session,
      "/admin/schedule": () => ({ body: { days: [{ date: "2026-11-19", bookings: [] }] } }),
      "/admin/clients/duplicates": () => ({ body: { clients: [] } }),
      "/admin/leaderboard": () => ({ body: { until: "2026-10-01", built_at: null, clients: 2 } }),
      "/admin/leaderboard/clients": () => ({ body: { clients: board() } }),
      "/admin/leaderboard/hidden": (_url, init) => {
        hidden = JSON.parse(String(init?.body)).hidden;
        return { body: { clients: board() } };
      },
    });
    const board = () => [
      { phone: "+14085550123", name: "Sam O.", visits: 27, hidden },
      { phone: "+14085550188", name: "Devon K.", visits: 9, hidden: false },
    ];
    render(<AdminApp />);
    const user = await signIn();
    await openManage(user);

    await user.click(await screen.findByText("Hide someone from the leaderboard"));
    const list = await screen.findByRole("list", { name: "Clients on the leaderboard" });
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toEqual(["Sam O.27 visitsHide", "Devon K.9 visitsHide"]);
    await user.click(within(list).getByRole("button", { name: "Hide Sam O." }));
    expect(await within(list).findByRole("button", { name: "Show Sam O." })).toBeInTheDocument();
    expect(within(list).getByText("Sam O.")).toHaveClass("line-through");
    const [, init] = fetchMock.mock.calls.find(([u]) => String(u).endsWith("/admin/leaderboard/hidden"))!;
    expect(init?.method).toBe("PUT");
    expect(JSON.parse(String(init?.body))).toEqual({ phone: "+14085550123", hidden: true });

    await user.click(within(list).getByRole("button", { name: "Show Sam O." }));
    expect(await within(list).findByRole("button", { name: "Hide Sam O." })).toBeInTheDocument();
  });

  it("adds cuts booked outside the app, changes them and takes them off", async () => {
    let added: { phone: string; name: string; booked: number; added: number; note: string }[] = [];
    const fetchMock = mockApi({
      ...NO_INSTAGRAM,
      "/admin/session": session,
      "/admin/schedule": () => ({ body: { days: [{ date: "2026-11-19", bookings: [] }] } }),
      "/admin/clients/duplicates": () => ({ body: { clients: [] } }),
      "/admin/leaderboard": () => ({ body: { until: "2026-10-01", built_at: null, clients: 2 } }),
      "/admin/leaderboard/added": (_url, init) => {
        if (init?.method === "PUT") {
          const { phone, cuts, note, name } = JSON.parse(String(init.body));
          if (phone === "4085550999" && !name)
            return { status: 404, body: { detail: "They haven't booked through the app. Add their name." } };
          added = cuts
            ? [
                phone === "4085550999"
                  ? { phone: "+14085550999", name: "Jamie R.", booked: 0, added: cuts, note }
                  : { phone: "+14085550188", name: "Ken L.", booked: 2, added: cuts, note },
              ]
            : [];
        }
        return { body: { clients: added } };
      },
    });
    render(<AdminApp />);
    const user = await signIn();
    await openManage(user);

    await user.click(await screen.findByText("Add cuts booked outside the app"));
    await user.type(screen.getByLabelText("Their mobile number"), "4085550999");
    await user.type(screen.getByLabelText("Cuts"), "20");
    await user.click(screen.getByRole("button", { name: "Add cuts" }));
    // Someone who never booked through the app: the form asks who they are.
    expect(await screen.findByText(/haven't booked through the app yet/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Add them and their cuts" }));
    expect(screen.getByText("Add their name: it's how the leaderboard shows them.")).toBeInTheDocument();
    await user.type(screen.getByLabelText("Their name"), "Jamie Rivera");
    await user.type(screen.getByLabelText("Since (year)"), "2019");
    await user.click(screen.getByRole("button", { name: "Add them and their cuts" }));
    expect(
      await within(await screen.findByRole("list", { name: "Added cuts" })).findByText("Jamie R."),
    ).toBeInTheDocument();
    const added_new = fetchMock.mock.calls.filter(([, i]) => i?.method === "PUT").at(-1)!;
    expect(JSON.parse(String(added_new[1]?.body))).toEqual({
      phone: "4085550999",
      cuts: 20,
      note: "",
      name: "Jamie Rivera",
      since_year: 2019,
    });
    expect(screen.queryByLabelText("Their name")).toBeNull(); // done: the form is back to plain

    await user.type(screen.getByLabelText("Cuts"), "20");
    await user.clear(screen.getByLabelText("Their mobile number"));
    await user.type(screen.getByLabelText("Their mobile number"), "4085550188");
    await user.type(screen.getByLabelText("Note (optional)"), "Books by text");
    await user.click(screen.getByRole("button", { name: "Add cuts" }));
    const list = await screen.findByRole("list", { name: "Added cuts" });
    expect(within(list).getByRole("listitem")).toHaveTextContent("Ken L.2 booked + 20 addedBooks by text");
    expect(screen.getByLabelText("Cuts")).toHaveValue(null); // cleared for the next one
    const put = fetchMock.mock.calls.filter(([, i]) => i?.method === "PUT").at(-1)!;
    expect(JSON.parse(String(put[1]?.body))).toEqual({ phone: "4085550188", cuts: 20, note: "Books by text" });

    await user.click(within(list).getByRole("button", { name: "Change Ken L." }));
    expect(screen.getByLabelText("Their mobile number")).toHaveValue("(408) 555-0188");
    expect(screen.getByLabelText("Cuts")).toHaveValue(20);

    await user.click(within(list).getByRole("button", { name: "Take off Ken L.'s added cuts" }));
    await vi.waitFor(() => expect(screen.queryByRole("list", { name: "Added cuts" })).toBeNull());
  });

  it("picks up a recount that's already running after a reload, and doesn't start another", async () => {
    vi.setSystemTime(new Date("2026-11-19T17:00:20Z"));
    const fetchMock = mockApi({
      ...NO_INSTAGRAM,
      "/admin/session": session,
      "/admin/schedule": () => ({ body: { days: [{ date: "2026-11-19", bookings: [] }] } }),
      "/admin/clients/duplicates": () => ({ body: { clients: [] } }),
      "/admin/leaderboard": () => ({
        body: {
          until: "2026-10-01",
          built_at: "2026-11-19T11:17:02Z",
          clients: 42,
          running_since: "2026-11-19T17:00:00Z",
        },
      }),
    });
    render(<AdminApp />);
    await openManage(await signIn());
    const card = await screen.findByRole("region", { name: "Leaderboard counts" });
    expect(await within(card).findByText(/Recounting from Square… 20s/)).toBeInTheDocument();
    expect(within(card).queryByRole("button", { name: "Recount from Square" })).toBeNull();
    expect(fetchMock.mock.calls.some(([u]) => String(u).endsWith("/rebuild"))).toBe(false);
  });

  it("shows nothing about profiles when every client has one", async () => {
    mockApi({
      ...NO_INSTAGRAM,
      "/admin/session": session,
      "/admin/schedule": () => ({ body: { days: [{ date: "2026-11-19", bookings: [SAM] }] } }),
      "/admin/clients/duplicates": () => ({ body: { clients: [] } }),
      "/admin/leaderboard": () => ({ body: { until: "2026-10-01", built_at: null, clients: 2 } }),
    });
    render(<AdminApp />);
    const user = await signIn();
    await screen.findByText("Sam");
    await openManage(user);
    expect(await screen.findByText(/Not connected/)).toBeInTheDocument();
    expect(screen.queryByText(/Square profile/)).toBeNull();
  });

  it("keeps the schedule on its own tab, the client tools under Manage, and the assistant last", async () => {
    mockApi({
      ...NO_INSTAGRAM,
      "/admin/session": session,
      "/admin/schedule": () => ({ body: { days: [{ date: "2026-11-19", bookings: [] }] } }),
      "/admin/clients/duplicates": () => ({ body: { clients: [] } }),
      "/admin/leaderboard": () => ({ body: { until: "2026-10-01", built_at: null, clients: 2 } }),
    });
    render(<AdminApp />);
    const user = await signIn();
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual(["Schedule", "Styles", "Manage", "Assistant"]);
    expect(screen.queryByText("Add cuts booked outside the app")).toBeNull();
    await openManage(user);
    expect(screen.getByText("Clients and connections")).toBeInTheDocument();
    expect(screen.getByText("Add cuts booked outside the app")).toBeInTheDocument();
  });

  it("makes the assistant's payments key, shows it once, and revokes it", async () => {
    let active = false;
    const KEY = "shop_pay_example-not-a-real-key-wxyz";
    const off = { active: false, hint: null, created: null };
    const on = { active: true, hint: "wxyz", created: "2026-11-19T09:00:00-08:00" };
    mockApi({
      ...NO_INSTAGRAM,
      "/admin/session": session,
      "/admin/schedule": () => ({ body: { days: [{ date: "2026-11-19", bookings: [] }] } }),
      "/admin/clients/duplicates": () => ({ body: { clients: [] } }),
      "/admin/leaderboard": () => ({ body: { until: "2026-10-01", built_at: null, clients: 2 } }),
      "/admin/payments-api-key": (_, init) => {
        if (init?.method === "POST") active = true;
        if (init?.method === "DELETE") active = false;
        return { body: init?.method === "POST" ? { ...on, key: KEY } : active ? on : off };
      },
    });
    render(<AdminApp />);
    const user = await signIn();
    await openManage(user);
    const card = screen.getByRole("region", { name: "Payments key" });
    expect(await within(card).findByText(/^Off\./)).toBeInTheDocument();

    await user.click(within(card).getByRole("button", { name: "Make a key" }));
    expect(await within(card).findByLabelText("New key")).toHaveTextContent(KEY);
    expect(within(card).getByText(/On: key ending wxyz, made Nov 19, 2026/)).toBeInTheDocument();
    await user.click(within(card).getByRole("button", { name: "Copy key" }));
    expect(await navigator.clipboard.readText()).toBe(KEY);

    await user.click(within(card).getByRole("button", { name: "Revoke" }));
    await user.click(within(card).getByRole("button", { name: "Tap again to revoke" }));
    expect(await within(card).findByText(/^Off\./)).toBeInTheDocument();
    expect(within(card).queryByLabelText("New key")).toBeNull();
  });

  it("shows whether the Instagram connection still works, and offers to connect again when it doesn't", async () => {
    let working = true;
    mockApi({
      "/admin/session": session,
      "/admin/schedule": () => ({ body: { days: [{ date: "2026-11-19", bookings: [] }] } }),
      "/admin/clients/duplicates": () => ({ body: { clients: [] } }),
      "/admin/leaderboard": () => ({ body: { until: "2026-10-01", built_at: null, clients: 2 } }),
      "/admin/instagram": () => ({ body: { ready: true, connected: true, username: "the.shop" } }),
      "/admin/instagram/check": () => ({
        body: working
          ? { connected: true, working: true, problem: null }
          : { connected: true, working: false, problem: "Error validating access token." },
      }),
    });
    render(<AdminApp />);
    const user = await signIn();
    await openManage(user);
    const card = screen.getByRole("region", { name: "Instagram" });
    expect(await within(card).findByText("Connected as @the.shop, and working.")).toBeInTheDocument();

    working = false;
    await user.click(within(card).getByRole("button", { name: "Check again" }));
    expect(await within(card).findByText(/turned the connection down/)).toBeInTheDocument();
    expect(within(card).getByText("Error validating access token.")).toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "Connect again" })).toBeInTheDocument();
  });

  it("moves between days", async () => {
    const fetchMock = mockApi({
      "/admin/session": session,
      "/admin/schedule": () => ({ body: { days: [{ date: "x", bookings: [] }] } }),
    });
    render(<AdminApp />);
    const user = await signIn();
    expect(await screen.findByText("No bookings this day.")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Next day" }));

    expect(await screen.findByText("Friday, Nov 20")).toBeInTheDocument();
    expect(fetchMock.mock.calls.at(-1)?.[0]).toContain("start=2026-11-20");
    await user.click(screen.getByRole("button", { name: "Today" }));
    expect(await screen.findByText("Today, Thursday, Nov 19")).toBeInTheDocument();
  });

  it("shows a week or a month, and opens a day from either", async () => {
    const fetchMock = mockApi({
      "/admin/session": session,
      "/admin/schedule": (url) => {
        const q = url.searchParams;
        const start = q.get("start")!;
        const count = Number(q.get("days"));
        const days = Array.from({ length: count }, (_, i) => {
          const d = new Date(`${start}T12:00:00`);
          d.setDate(d.getDate() + i);
          const date = d.toISOString().slice(0, 10);
          return { date, bookings: date === "2026-11-19" ? [SAM] : [] };
        });
        return { body: { days } };
      },
    });
    render(<AdminApp />);
    const user = await signIn();
    await screen.findByText("Sam");

    // Week: Sunday to Saturday around today (Thu Nov 19).
    await user.click(screen.getByRole("radio", { name: "Week" }));
    expect(await screen.findByText("Nov 15 – Nov 21")).toBeInTheDocument();
    expect(fetchMock.mock.calls.at(-1)?.[0]).toContain("start=2026-11-15&days=7");
    expect(await screen.findByText(/Sam/)).toBeInTheDocument();

    // Month: whole weeks covering November (Sun Nov 1 to Sat Dec 5).
    await user.click(screen.getByRole("radio", { name: "Month" }));
    expect(await screen.findByText("November 2026")).toBeInTheDocument();
    expect(fetchMock.mock.calls.at(-1)?.[0]).toContain("start=2026-11-01&days=35");
    await user.click(await screen.findByRole("button", { name: "Thursday, Nov 19: 1 booking" }));

    // A tapped day opens in the day view.
    expect(await screen.findByText("Today, Thursday, Nov 19")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Day" })).toHaveAttribute("aria-checked", "true");
  });

  it("opens on a list of the last 30 days, with who's paid, and the next 30", async () => {
    localStorage.removeItem("admin-schedule-view-2");
    const PAID = {
      ...SAM,
      id: "BK_KAI",
      reference: "KAI123",
      start: "2026-11-10T10:00",
      time: "10:00 AM – 10:55 AM",
      client: "Kai",
      payment: { method: "Venmo", amount_cents: 3000, undoable: true },
    };
    const LATER = {
      ...SAM,
      id: "BK_LEE",
      reference: "LEE123",
      start: "2026-11-25T15:00",
      time: "3:00 PM – 3:55 PM",
      client: "Lee",
    };
    const on: Record<string, unknown[]> = {
      "2026-11-10": [PAID],
      "2026-11-19": [JO, SAM],
      "2026-11-25": [LATER],
    };
    const fetchMock = mockApi({
      "/admin/session": session,
      "/admin/schedule": (url) => {
        const start = url.searchParams.get("start")!;
        const count = Number(url.searchParams.get("days"));
        const days = Array.from({ length: count }, (_, i) => {
          const d = new Date(`${start}T12:00:00`);
          d.setDate(d.getDate() + i);
          const date = d.toISOString().slice(0, 10);
          return { date, bookings: on[date] ?? [] };
        });
        return { body: { days, payments_tracked: true } };
      },
    });
    render(<AdminApp />);
    const user = await signIn();

    const ahead = await screen.findByRole("region", { name: "Coming up" });
    const urls = fetchMock.mock.calls.slice(1).map(([u]) => String(u));
    expect(urls.some((u) => u.includes("start=2026-10-20&days=30"))).toBe(true);
    expect(urls.some((u) => u.includes("start=2026-11-19&days=31"))).toBe(true);
    expect(screen.getByRole("radio", { name: "List" })).toHaveAttribute("aria-checked", "true");

    const stat = (label: string) => screen.getByText(label).nextElementSibling?.textContent;
    expect(stat("Cuts, last 30 days")).toBe("2");
    expect(stat("Paid")).toBe("$30.00");
    expect(stat("Not paid yet")).toBe("1");

    const names = (region: HTMLElement) =>
      within(region)
        .getAllByRole("button", { expanded: false })
        .map((b) => b.textContent);
    expect(names(ahead)).toEqual([expect.stringContaining("Sam"), expect.stringContaining("Lee")]);
    const past = screen.getByRole("region", { name: "Last 30 days" });
    expect(names(past)).toEqual([expect.stringMatching(/Jo.*Not paid/), expect.stringMatching(/Kai.*\$30\.00 Venmo/)]);

    await user.click(within(past).getByRole("button", { name: "Not paid only" }));
    expect(names(past)).toEqual([expect.stringContaining("Jo")]);

    await user.click(within(past).getByRole("button", { name: /Jo/ }));
    expect(within(past).getByRole("button", { name: /Mark paid/ })).toBeInTheDocument();
    await user.click(within(past).getByRole("button", { name: "Not paid only" }));
    // Further back: 90 days, in three pages of 30.
    await user.click(screen.getByRole("radio", { name: "90 days" }));
    const back = await screen.findByRole("region", { name: "Last 90 days" });
    const asked = fetchMock.mock.calls.map(([u]) => String(u));
    for (const start of ["2026-08-21", "2026-09-20", "2026-10-20"])
      expect(asked.some((u) => u.includes(`start=${start}&days=30`))).toBe(true);
    expect(screen.getByText("Cuts, last 90 days")).toBeInTheDocument();
    expect(within(back).getByRole("radio", { name: "90 days" })).toHaveAttribute("aria-checked", "true");
    await user.click(within(back).getByRole("radio", { name: "30 days" }));
    const recent = await screen.findByRole("region", { name: "Last 30 days" });

    await user.click(within(recent).getByRole("button", { name: /Jo/ }));
    await user.click(within(recent).getByRole("button", { name: "Open Thu, Nov 19" }));
    expect(await screen.findByText("Today, Thursday, Nov 19")).toBeInTheDocument();
  });

  it("returns to sign-in when the session has ended", async () => {
    mockApi({
      "/admin/session": session,
      "/admin/schedule": () => ({ status: 401, body: { detail: "Your admin session ended." } }),
    });
    render(<AdminApp />);
    await signIn();

    expect(await screen.findByText("Your session ended. Sign in again.")).toBeInTheDocument();
    expect(screen.getByLabelText("Password")).toBeInTheDocument();
    expect(localStorage.getItem("admin-session")).toBeNull();
  });

  it("chats with the owner's assistant", async () => {
    const fetchMock = mockApi({
      "/admin/session": session,
      "/admin/schedule": () => ({ body: { days: [{ date: "x", bookings: [] }] } }),
      "/admin/chat": () => ({ body: { reply: "Booked Marcus, Sat 10 AM, #ABC123." } }),
    });
    render(<AdminApp />);
    const user = await signIn();

    await user.click(await screen.findByRole("tab", { name: "Assistant" }));
    expect(screen.getByText(OWNER_GREETING)).toBeInTheDocument();
    await user.type(screen.getByLabelText("Message"), "Book Marcus 4085550142 beard trim Sat 10am{Enter}");

    expect(await screen.findByText("Booked Marcus, Sat 10 AM, #ABC123.")).toBeInTheDocument();
    const [, init] = fetchMock.mock.calls.find(([u]) => String(u).endsWith("/admin/chat"))!;
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer tok");
  });

  it("shows the assistant's schedule and bookings as cards", async () => {
    mockApi({
      "/admin/session": session,
      "/admin/schedule": () => ({ body: { days: [{ date: "x", bookings: [] }] } }),
      "/admin/chat": () => ({
        body: {
          reply: "Two on Thursday. Booked Marcus too.",
          cards: [
            {
              type: "schedule",
              days: [
                {
                  date: "2026-11-19",
                  label: "Thu, Nov 19",
                  bookings: [
                    { time: "12:00 PM", client: "Sam", service: "Clipper Cut", reference: "7KQ2XD" },
                    { time: "2:00 PM", client: "Marcus", service: "Beard Trim", reference: "ABC123" },
                  ],
                },
              ],
            },
            {
              type: "booking",
              status: "booked",
              service: "Beard Trim",
              when: "Thu, Nov 19 at 2:00 PM",
              reference: "ABC123",
              client: "Marcus",
            },
          ],
        },
      }),
    });
    render(<AdminApp />);
    const user = await signIn();
    await user.click(await screen.findByRole("tab", { name: "Assistant" }));
    await user.type(screen.getByLabelText("Message"), "who's on thursday{Enter}");

    const schedule = await screen.findByRole("list", { name: "Schedule" });
    expect(within(schedule).getByText("Thu, Nov 19")).toBeInTheDocument();
    expect(within(schedule).getByText("12:00 PM")).toBeInTheDocument();
    expect(screen.getByText("Marcus · Beard Trim")).toBeInTheDocument();
    expect(screen.getByText("#ABC123")).toBeInTheDocument();
  });

  it("marks a booking paid, and undoes it", async () => {
    const fetchMock = mockApi({
      "/admin/session": session,
      "/admin/schedule": () => ({ body: { days: [{ date: "2026-11-19", bookings: [JO] }], payments_tracked: true } }),
      "/admin/bookings/BK_JO/payment": (_, init) =>
        init?.method === "PUT"
          ? { body: { method: "Zelle", amount_cents: 3500, undoable: true } }
          : { status: 204, body: null },
    });
    render(<AdminApp />);
    const user = await signIn();

    expect(await screen.findByText("Not paid yet")).toBeInTheDocument();
    expect(screen.getByText("1 booking, 1 not paid yet")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Mark paid" }));
    await user.click(screen.getByRole("radio", { name: "Zelle" }));
    const amount = screen.getByLabelText("Amount");
    expect(amount).toHaveValue("30.00"); // the service's price
    await user.clear(amount);
    await user.type(amount, "35");
    await user.click(screen.getByRole("button", { name: "Mark paid" }));

    expect(await screen.findByText("Paid $35.00 by Zelle")).toBeInTheDocument();
    const [, put] = fetchMock.mock.calls.find(([, init]) => init?.method === "PUT")!;
    expect(JSON.parse(String(put?.body))).toEqual({ method: "Zelle", amount_cents: 3500 });
    expect(new Headers(put?.headers).get("authorization")).toBe("Bearer tok");

    await user.click(screen.getByRole("button", { name: "Undo" }));
    await user.click(screen.getByRole("button", { name: "Mark unpaid" }));
    expect(await screen.findByText("Not paid yet")).toBeInTheDocument();
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(true);
  });

  it("asks for an amount before marking paid", async () => {
    const fetchMock = mockApi({
      "/admin/session": session,
      "/admin/schedule": () => ({
        body: { days: [{ date: "2026-11-19", bookings: [{ ...JO, price_cents: null }] }], payments_tracked: true },
      }),
    });
    render(<AdminApp />);
    const user = await signIn();
    await user.click(await screen.findByRole("button", { name: "Mark paid" }));
    await user.click(screen.getByRole("button", { name: "Mark paid" }));
    expect(screen.getByRole("alert")).toHaveTextContent("Enter how much they paid");
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === "PUT")).toBe(false);
  });

  it("shows a card payment from the Square app without an undo", async () => {
    const card = { method: "Card", amount_cents: 3300, undoable: false };
    mockApi({
      "/admin/session": session,
      "/admin/schedule": () => ({
        body: { days: [{ date: "2026-11-19", bookings: [{ ...JO, payment: card }] }], payments_tracked: true },
      }),
    });
    render(<AdminApp />);
    await signIn();
    expect(await screen.findByText("Paid $33.00 by Card")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Undo" })).not.toBeInTheDocument();
  });

  it("says when payments can't be read, and offers no marking", async () => {
    mockApi({
      "/admin/session": session,
      "/admin/schedule": () => ({ body: { days: [{ date: "2026-11-19", bookings: [JO] }], payments_tracked: false } }),
    });
    render(<AdminApp />);
    await signIn();
    expect(await screen.findByText(/Payments aren't showing/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Mark paid" })).not.toBeInTheDocument();
  });

  it("opens on Styles when back from connecting Instagram, and tidies the address", async () => {
    window.history.replaceState(null, "", "/admin?instagram=connected");
    mockApi({
      "/admin/session": session,
      "/admin/schedule": () => ({ body: { days: [{ date: "x", bookings: [] }] } }),
      "/admin/styles": () => ({ body: { styles: [], deleted: [] } }),
    });
    render(<AdminApp />);
    await signIn();
    expect(await screen.findByRole("status")).toHaveTextContent("Instagram is connected.");
    expect(screen.getByRole("tab", { name: "Styles" })).toHaveAttribute("aria-selected", "true");
    expect(window.location.search).toBe("");
  });

  it("signs out", async () => {
    mockApi({
      "/admin/session": session,
      "/admin/schedule": () => ({ body: { days: [{ date: "x", bookings: [] }] } }),
    });
    render(<AdminApp />);
    const user = await signIn();
    await user.click(await screen.findByRole("button", { name: "Sign out" }));
    expect(screen.getByLabelText("Password")).toBeInTheDocument();
    expect(screen.queryByText("Your session ended. Sign in again.")).not.toBeInTheDocument();
    expect(localStorage.getItem("admin-session")).toBeNull();
  });

  it("stays signed in on this device, shows the time left, and links the name back to the shop", async () => {
    mockApi({
      "/admin/session": () => ({ body: { token: "tok", expires_at: Date.now() / 1000 + 30 * 60 } }),
      "/admin/schedule": () => ({ body: { days: [{ date: "x", bookings: [] }] } }),
    });
    const { unmount } = render(<AdminApp />);
    await signIn();
    expect(await screen.findByText(/30m left/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: config.businessName })).toHaveAttribute("href", "/");
    unmount();

    // Back from the shop: still signed in, no password asked.
    render(<AdminApp />);
    expect(screen.queryByLabelText("Password")).toBeNull();
    expect(await screen.findByText(/30m left/)).toBeInTheDocument();
  });

  it("drops a saved session once it has run out", () => {
    localStorage.setItem("admin-session", JSON.stringify({ token: "tok", expiresAt: Date.now() / 1000 - 1 }));
    render(<AdminApp />);
    expect(screen.getByLabelText("Password")).toBeInTheDocument();
    expect(localStorage.getItem("admin-session")).toBeNull();
  });
});

describe("toCents", () => {
  it("reads dollars the way people type them", () => {
    expect(toCents("30")).toBe(3000);
    expect(toCents("$30.5")).toBe(3050);
    expect(toCents(" 1,040.25 ")).toBe(104025);
    expect(toCents("0")).toBeNull();
    expect(toCents("30.505")).toBeNull();
    expect(toCents("thirty")).toBeNull();
  });
});

describe("displayPhone", () => {
  it("formats US numbers and leaves others alone", () => {
    expect(displayPhone("+14085550123")).toBe("(408) 555-0123");
    expect(displayPhone("+447700900123")).toBe("+447700900123");
  });
});
