import { render, screen } from "@testing-library/react";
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
      "/admin/chat": () => ({ body: { conversation_id: "c1", reply: "Booked Marcus, Sat 10 AM, #ABC123." } }),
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
