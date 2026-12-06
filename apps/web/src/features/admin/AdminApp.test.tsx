import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import AdminApp, { OWNER_GREETING } from "./AdminApp";
import { displayPhone } from "./SchedulePanel";

const SAM = {
  reference: "7KQ2XD",
  start: "2026-11-19T12:00",
  time: "12:00 PM – 12:55 PM",
  service: "Clipper Cut",
  client: "Sam",
  phone: "+14085550123",
  note: "low fade",
};

type Reply = { status?: number; body: unknown };

function mockApi(routes: Record<string, (url: URL, init?: RequestInit) => Reply>) {
  const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input, "http://test");
    const key = Object.keys(routes).find((path) => url.pathname.endsWith(path));
    if (!key) throw new Error(`unexpected ${url.pathname}`);
    const { status = 200, body } = routes[key](url, init);
    return new Response(JSON.stringify(body), { status });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const session = () => ({ body: { token: "tok", expires_at: Date.now() / 1000 + 3600 } });

async function signIn(password = "correct horse battery") {
  const user = userEvent.setup();
  await user.type(screen.getByLabelText("Password"), password);
  await user.click(screen.getByRole("button", { name: "Sign in" }));
  return user;
}

describe("AdminApp", () => {
  beforeEach(() => {
    sessionStorage.clear();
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

  it("returns to sign-in when the session has ended", async () => {
    mockApi({
      "/admin/session": session,
      "/admin/schedule": () => ({ status: 401, body: { detail: "Your admin session ended." } }),
    });
    render(<AdminApp />);
    await signIn();

    expect(await screen.findByText("Your session ended. Sign in again.")).toBeInTheDocument();
    expect(screen.getByLabelText("Password")).toBeInTheDocument();
    expect(sessionStorage.getItem("admin-session")).toBeNull();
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
  });
});

describe("displayPhone", () => {
  it("formats US numbers and leaves others alone", () => {
    expect(displayPhone("+14085550123")).toBe("(408) 555-0123");
    expect(displayPhone("+447700900123")).toBe("+447700900123");
  });
});
