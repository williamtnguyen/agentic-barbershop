import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { VisitsPanel as Panel } from "./VisitsPanel";

/** The Visits tab, on Your visits (it opens on the leaderboard). */
async function openYourVisits(props: Omit<Parameters<typeof Panel>[0], "onBookStyle">) {
  const result = render(<Panel onBookStyle={() => {}} {...props} />);
  await userEvent.click(screen.getByRole("tab", { name: "Your visits" }));
  return result;
}

const VISITS = {
  first_name: "Sam",
  client_since: "2025-03-01",
  visits_this_year: 3,
  upcoming: [
    {
      reference: "7KQ2XD",
      service_id: "SV_CLIPPER",
      service: "Clipper Cut",
      start: "2026-11-19T12:00",
      when: "Thursday, November 19 at 12:00 PM",
    },
  ],
  past: [
    {
      reference: "AB12CD",
      service_id: "SV_CLIPPER",
      service: "Clipper Cut",
      date: "2026-11-12",
      note: "low fade",
      paid: false,
    },
    { reference: "EF34GH", service_id: "SV_FULL", service: "Full Service", date: "2026-10-15", note: null, paid: true },
  ],
};

type Reply = { status?: number; body: unknown };

function mockApi(routes: Record<string, (init?: RequestInit) => Reply>) {
  const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
    const path = new URL(input, "http://test").pathname;
    const key = Object.keys(routes).find((p) => path.endsWith(p));
    if (!key) throw new Error(`unexpected ${path}`);
    const { status = 200, body } = routes[key](init);
    return new Response(JSON.stringify(body), { status });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const SESSION = { token: "+14085550123.9999999999.sig", phone: "(408) 555-0123", expiresAt: 9_999_999_999 };

describe("VisitsPanel", () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => vi.unstubAllGlobals());

  it("signs in with phone and booking reference, then lists visits and remembers the sign-in", async () => {
    const fetchMock = mockApi({
      "/visits/session": () => ({ body: { token: "tok", expires_in: 2_592_000, visits: VISITS } }),
    });
    await openYourVisits({ onBook: () => {}, onBookAgain: () => {} });
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Mobile number"), "(408) 555-0123");
    await user.type(screen.getByLabelText("Booking reference"), "ab12cd");
    await user.click(screen.getByRole("button", { name: "See my visits" }));

    expect(await screen.findByRole("heading", { name: "Hi Sam" })).toBeInTheDocument();
    expect(screen.getByText("Client since March 2025, 3 visits in the past year")).toBeInTheDocument();
    expect(screen.getByText("Thursday, November 19 at 12:00 PM")).toBeInTheDocument();
    const past = screen.getByRole("list", { name: "Past visits" });
    expect(within(past).getAllByRole("listitem")[0]).toHaveTextContent("Clipper CutNot paid yet");
    expect(within(past).getAllByRole("listitem")[0]).toHaveTextContent("“low fade”");
    expect(within(past).getAllByRole("listitem")[1]).toHaveTextContent("Full ServicePaid");

    const [, init] = fetchMock.mock.calls.find(([url]) => String(url).endsWith("/visits/session"))!;
    expect(JSON.parse(String(init?.body))).toEqual({ phone: "(408) 555-0123", reference: "ab12cd" });
    expect(JSON.parse(localStorage.getItem("visits-session")!)).toMatchObject({
      token: "tok",
      phone: "(408) 555-0123",
    });
  });

  it("says so when the phone number and reference don't match", async () => {
    mockApi({
      "/visits/session": () => ({ status: 401, body: { detail: "No booking from the past year matches that." } }),
    });
    await openYourVisits({ onBook: () => {}, onBookAgain: () => {} });
    const user = userEvent.setup();
    await user.type(screen.getByLabelText("Mobile number"), "4085550123");
    await user.type(screen.getByLabelText("Booking reference"), "ZZZZZZ");
    await user.click(screen.getByRole("button", { name: "See my visits" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("No booking from the past year matches that.");
  });

  it("reads the visits again with a saved sign-in, and asks to sign in once it ends", async () => {
    localStorage.setItem("visits-session", JSON.stringify(SESSION));
    const fetchMock = mockApi({ "/visits": () => ({ body: VISITS }) });
    const { unmount } = await openYourVisits({ onBook: () => {}, onBookAgain: () => {} });
    expect(await screen.findByRole("heading", { name: "Hi Sam" })).toBeInTheDocument();
    expect(
      new Headers(fetchMock.mock.calls.find(([url]) => String(url).endsWith("/visits"))![1]?.headers).get(
        "X-Visits-Session",
      ),
    ).toBe(SESSION.token);
    unmount();

    mockApi({ "/visits": () => ({ status: 401, body: { detail: "You're signed out." } }) });
    await openYourVisits({ onBook: () => {}, onBookAgain: () => {} });
    expect(await screen.findByRole("heading", { name: "See your visits" })).toBeInTheDocument();
    expect(localStorage.getItem("visits-session")).toBeNull();
  });

  it("changes or cancels an upcoming booking without asking for the reference again", async () => {
    localStorage.setItem("visits-session", JSON.stringify(SESSION));
    mockApi({
      "/visits": () => ({ body: VISITS }),
      "/bookings/cancel": () => ({
        body: { ...VISITS.upcoming[0], status: "cancelled" },
      }),
    });
    await openYourVisits({ onBook: () => {}, onBookAgain: () => {} });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Change or cancel" }));
    expect(screen.getByRole("button", { name: "Change time" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Cancel booking" }));
    await user.click(screen.getByRole("button", { name: "Yes, cancel" }));
    expect(await screen.findByRole("heading", { name: "Booking cancelled" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(await screen.findByRole("heading", { name: "Hi Sam" })).toBeInTheDocument();
  });

  it("signs in from a link the shop sent, and takes the token out of the address bar", async () => {
    const token = "+14085550123.9999999999.sig";
    window.history.replaceState(null, "", `/visits#signin=${encodeURIComponent(token)}`);
    const fetchMock = mockApi({ "/visits": () => ({ body: VISITS }) });
    render(<Panel onBookStyle={() => {}} onBook={() => {}} onBookAgain={() => {}} />);
    expect(await screen.findByRole("heading", { name: "Hi Sam" })).toBeInTheDocument();
    expect(
      new Headers(fetchMock.mock.calls.find(([url]) => String(url).endsWith("/visits"))![1]?.headers).get(
        "X-Visits-Session",
      ),
    ).toBe(token);
    expect(window.location.hash).toBe("");
    expect(window.location.pathname).toBe("/visits");
    expect(JSON.parse(localStorage.getItem("visits-session")!)).toMatchObject({ token, phone: "+14085550123" });
  });

  it("books a past visit again, books a first cut, and signs out", async () => {
    localStorage.setItem("visits-session", JSON.stringify(SESSION));
    mockApi({ "/visits": () => ({ body: { ...VISITS, upcoming: [] } }) });
    const onBook = vi.fn();
    const onBookAgain = vi.fn();
    await openYourVisits({ onBook, onBookAgain });
    const user = userEvent.setup();
    await user.click((await screen.findAllByRole("button", { name: "Book this again" }))[0]);
    expect(onBookAgain).toHaveBeenCalledWith(expect.objectContaining({ reference: "AB12CD", note: "low fade" }));

    expect(screen.getByText("Nothing booked yet.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Book a cut" }));
    expect(onBook).toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Sign out" }));
    expect(screen.getByRole("heading", { name: "See your visits" })).toBeInTheDocument();
    expect(localStorage.getItem("visits-session")).toBeNull();
  });
});
