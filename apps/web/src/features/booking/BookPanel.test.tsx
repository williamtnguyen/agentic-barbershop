import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BookPanel } from "./BookPanel";

vi.mock("@/config", async (importOriginal) => {
  const { config } = await importOriginal<typeof import("@/config")>();
  return { config: { ...config, shop: { ...config.shop, instagram: "fadestudio" } } };
});

const SERVICES = [
  { id: "SV_FULL", name: "Full Service", minutes: 80, price: "$40.00", description: "Scissor cut." },
  { id: "SV_CLIPPER", name: "Clipper Cut", minutes: 55, price: "$30.00", description: null },
];
const SLOTS = [
  { start: "2026-11-19T12:00", label: "12:00 PM" },
  { start: "2026-11-19T12:30", label: "12:30 PM" },
];

type Handler = (url: URL, init?: RequestInit) => { status?: number; body: unknown } | Error;

const NEXT = [
  { service_id: "SV_FULL", start: "2026-11-19T13:30", label: "Tomorrow, 1:30 PM", openings_this_week: 9 },
  { service_id: "SV_CLIPPER", start: "2026-11-19T12:00", label: "Tomorrow, 12:00 PM", openings_this_week: 0 },
];

function mockApi(overrides: Partial<Record<"services" | "next" | "days" | "times" | "code" | "book", Handler>> = {}) {
  const routes: Record<string, Handler> = {
    services: () => ({ body: SERVICES }),
    // Texting off by default: no code needed.
    code: () => ({ body: { required: false, token: null } }),
    next: () => ({ body: NEXT }),
    days: () => ({ body: { days: ["2026-11-19", "2026-11-21"] } }),
    times: () => ({ body: { slots: SLOTS } }),
    book: () => ({
      status: 201,
      body: {
        booking_id: "bk1a2b3c7kq2xd",
        reference: "7KQ2XD",
        service: "Clipper Cut",
        start: "2026-11-19T12:00",
        when: "Thursday, November 19 at 12:00 PM",
        client: "Sam",
      },
    }),
    ...overrides,
  };
  const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input, "http://test");
    const route = url.pathname.endsWith("/services")
      ? "services"
      : url.pathname.endsWith("/bookings/code")
        ? "code"
        : url.pathname.endsWith("/availability/next")
          ? "next"
          : url.pathname.endsWith("/availability/days")
            ? "days"
            : url.pathname.endsWith("/availability")
              ? "times"
              : "book";
    const result = routes[route](url, init);
    if (result instanceof Error) throw result;
    return new Response(JSON.stringify(result.body), { status: result.status ?? 200 });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function calls(fetchMock: ReturnType<typeof mockApi>, path: string) {
  return fetchMock.mock.calls.filter(([input]) => new URL(input, "http://test").pathname.endsWith(path));
}

async function pickClipperThursdayNoon() {
  const user = userEvent.setup();
  await user.click(await screen.findByRole("radio", { name: /Clipper Cut/ }));
  await user.click(await screen.findByRole("button", { name: "Thursday, November 19" }));
  await user.click(await screen.findByRole("radio", { name: "12:00 PM" }));
  return user;
}

describe("BookPanel", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 18, 12, 0)); // Wed Nov 18, 2026
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("leads with the soonest opening and how full the week is", async () => {
    mockApi();
    render(<BookPanel />);
    const soonest = await screen.findByRole("region", { name: "Soonest opening" });
    expect(soonest).toHaveTextContent("Tomorrow, 1:30 PM");
    expect(soonest).toHaveTextContent("Full Service · 9 left this week");
    expect(screen.getByRole("radio", { name: /Clipper Cut/ })).toHaveTextContent("55 min · Booked up");

    // Following the chosen service.
    await userEvent.setup().click(screen.getByRole("radio", { name: /Clipper Cut/ }));
    expect(soonest).toHaveTextContent("Tomorrow, 12:00 PM");
  });

  it("books the soonest opening in one tap, starting the pickers on it", async () => {
    mockApi();
    const user = userEvent.setup();
    render(<BookPanel />);
    await user.click(await screen.findByRole("button", { name: "Book it" }));

    expect(screen.getByRole("radio", { name: /Full Service/ })).toHaveAttribute("aria-checked", "true");
    expect(await screen.findByRole("button", { name: /Book Thursday, Nov 19 at 1:30 PM/ })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Book it" })).not.toBeInTheDocument();
  });

  it("leaves the soonest opening out when it can't be loaded", async () => {
    mockApi({ next: () => ({ status: 502, body: { detail: "down" } }) });
    render(<BookPanel />);
    await screen.findByRole("radio", { name: /Clipper Cut/ });
    await waitFor(() => expect(screen.queryByText("Finding the soonest opening…")).not.toBeInTheDocument());
    expect(screen.queryByRole("region", { name: "Soonest opening" })).not.toBeInTheDocument();
  });

  it("asks before texting: unticked by default, sent when ticked", async () => {
    const fetchMock = mockApi();
    render(<BookPanel />);
    const user = await pickClipperThursdayNoon();
    const texts = screen.getByRole("checkbox", { name: /Text me updates and reminders/ });
    expect(texts).not.toBeChecked();
    expect(texts).toHaveAccessibleDescription(/Reply STOP to opt out/);
    expect(screen.getByRole("link", { name: "Terms" })).toHaveAttribute("href", "/terms.html");

    await user.type(screen.getByLabelText("First name"), "Sam");
    await user.type(screen.getByLabelText(/Mobile number/), "(408) 555-0123");
    await user.click(texts);
    await user.click(screen.getByRole("button", { name: "Book Thursday, Nov 19 at 12:00 PM" }));

    await screen.findByRole("heading", { name: "You're booked, Sam" });
    expect(JSON.parse(calls(fetchMock, "/bookings")[0][1]!.body as string).sms_consent).toBe(true);
  });

  it("confirms the number with a texted code while texting is on", async () => {
    const fetchMock = mockApi({ code: () => ({ body: { required: true, token: "1700000000.sig" } }) });
    render(<BookPanel />);
    const user = await pickClipperThursdayNoon();
    expect(screen.getByLabelText(/Mobile number/)).toHaveAccessibleDescription(/text a 6-digit code to this number/);

    await user.type(screen.getByLabelText("First name"), "Sam");
    await user.type(screen.getByLabelText(/Mobile number/), "(408) 555-0123");
    await user.click(screen.getByRole("button", { name: "Text me a code to book" }));

    const code = await screen.findByLabelText("6-digit code · required");
    expect(code).toHaveAttribute("autocomplete", "one-time-code");
    expect(calls(fetchMock, "/bookings")).toHaveLength(0);
    await user.type(code, "123456"); // a full code books right away

    await screen.findByRole("heading", { name: "You're booked, Sam" });
    expect(JSON.parse(calls(fetchMock, "/bookings")[0][1]!.body as string).verification).toEqual({
      code: "123456",
      token: "1700000000.sig",
    });
  });

  it("keeps the code step after a wrong code", async () => {
    mockApi({
      code: () => ({ body: { required: true, token: "t" } }),
      book: () => ({ status: 400, body: { detail: "That code didn't match or has expired." } }),
    });
    render(<BookPanel />);
    const user = await pickClipperThursdayNoon();
    await user.type(screen.getByLabelText("First name"), "Sam");
    await user.type(screen.getByLabelText(/Mobile number/), "(408) 555-0123");
    await user.click(screen.getByRole("button", { name: "Text me a code to book" }));
    await user.type(await screen.findByLabelText("6-digit code · required"), "000000");

    // Said by the code field (where the client is looking), and the field is cleared to retry.
    const code = screen.getByLabelText("6-digit code · required");
    expect(code).toHaveAccessibleDescription(/That code didn't match or has expired/);
    expect(code).toHaveValue("");
    expect(code).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("button", { name: "Send a new code" })).toBeInTheDocument();
  });

  it("starts the code step over when the number changes, dropping the old error", async () => {
    mockApi({
      code: () => ({ body: { required: true, token: "t" } }),
      book: () => ({ status: 422, body: { detail: "This number already has 2 upcoming bookings." } }),
    });
    render(<BookPanel />);
    const user = await pickClipperThursdayNoon();
    await user.type(screen.getByLabelText("First name"), "Sam");
    await user.type(screen.getByLabelText(/Mobile number/), "(408) 555-0123");
    await user.click(screen.getByRole("button", { name: "Text me a code to book" }));
    await user.type(await screen.findByLabelText("6-digit code · required"), "123456");

    // The limit shows next to the button, and the code step is gone.
    const details = screen.getByRole("button", { name: "Text me a code to book" }).closest("form")!;
    expect(await within(details).findByText("This number already has 2 upcoming bookings.")).toBeInTheDocument();
    expect(screen.queryByLabelText("6-digit code · required")).not.toBeInTheDocument();

    await user.clear(screen.getByLabelText(/Mobile number/));
    await user.type(screen.getByLabelText(/Mobile number/), "(408) 555-0199");
    expect(screen.queryByText("This number already has 2 upcoming bookings.")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Text me a code to book" })).toBeEnabled();
  });

  it("books a service, day and time", async () => {
    const fetchMock = mockApi();
    render(<BookPanel />);

    const user = await pickClipperThursdayNoon();
    expect(screen.getByRole("button", { name: "Friday, November 20, no openings" })).toBeDisabled();
    expect(calls(fetchMock, "/availability/days")[0][0]).toContain("service_id=SV_CLIPPER&month=2026-11");

    await user.type(screen.getByLabelText("First name"), "Sam");
    await user.type(screen.getByLabelText(/Mobile number/), "(408) 555-0123");
    await user.type(screen.getByLabelText(/Note for the barber/), "low fade");
    await user.click(screen.getByRole("button", { name: "Book Thursday, Nov 19 at 12:00 PM" }));

    expect(await screen.findByRole("heading", { name: "You're booked, Sam" })).toBeInTheDocument();
    expect(screen.getByText("Clipper Cut")).toBeInTheDocument();
    expect(screen.getByText("Thursday, November 19 at 12:00 PM")).toBeInTheDocument();
    expect(screen.getByText("#7KQ2XD")).toBeInTheDocument();
    const [, init] = calls(fetchMock, "/bookings")[0];
    expect(JSON.parse(init!.body as string)).toEqual({
      service_id: "SV_CLIPPER",
      start: "2026-11-19T12:00",
      phone: "(408) 555-0123",
      first_name: "Sam",
      note: "low fade",
    });
  });

  it("tells a client who still owes for a cut, with a way to DM the shop", async () => {
    const headsUp =
      "You're booked. Heads up: you still owe for your Sat, Nov 21 Beard Trim ($10.00). Please pay when you can. " +
      "Already paid? Text Alex or DM @fadestudio on Instagram to get it cleared.";
    mockApi({
      book: () => ({
        status: 201,
        body: {
          booking_id: "bk1",
          reference: "7KQ2XD",
          service: "Clipper Cut",
          start: "2026-11-19T12:00",
          when: "Thursday, November 19 at 12:00 PM",
          client: "Sam",
          heads_up: headsUp,
        },
      }),
    });
    render(<BookPanel />);
    const user = await pickClipperThursdayNoon();
    await user.type(screen.getByLabelText("First name"), "Sam");
    await user.type(screen.getByLabelText(/Mobile number/), "4085550123");
    await user.click(screen.getByRole("button", { name: /^Book Thursday/ }));

    expect(await screen.findByRole("status")).toHaveTextContent(headsUp);
    expect(screen.getByRole("link", { name: "DM @fadestudio" })).toHaveAttribute("href", "https://ig.me/m/fadestudio");
  });

  it("explains why a client who owes for too many cuts can't book, and keeps their details", async () => {
    const detail =
      "You can't book online yet: you still owe for 3 cuts: Thu, Nov 12 Clipper Cut ($30.00), Thu, Nov 19 Clipper " +
      "Cut ($30.00) and Sat, Nov 21 Beard Trim ($10.00). You can owe for up to 2 cuts at a time. Please pay, then " +
      "book. Already paid? Text Alex or DM @fadestudio on Instagram to get it cleared.";
    mockApi({ book: () => ({ status: 402, body: { detail } }) });
    render(<BookPanel />);
    const user = await pickClipperThursdayNoon();
    await user.type(screen.getByLabelText("First name"), "Sam");
    await user.type(screen.getByLabelText(/Mobile number/), "4085550123");
    await user.click(screen.getByRole("button", { name: /^Book Thursday/ }));

    expect(await screen.findByRole("alert")).toHaveTextContent(detail);
    expect(screen.getByRole("link", { name: "DM @fadestudio" })).toBeInTheDocument();
    expect(screen.getByLabelText("First name")).toHaveValue("Sam");
  });

  it("asks for a valid phone number before booking", async () => {
    const fetchMock = mockApi();
    render(<BookPanel />);
    const user = await pickClipperThursdayNoon();

    await user.type(screen.getByLabelText("First name"), "Sam");
    await user.type(screen.getByLabelText(/Mobile number/), "555");
    await user.click(screen.getByRole("button", { name: /^Book Thursday/ }));

    expect(screen.getByText("Enter a 10-digit US number.")).toBeInTheDocument();
    expect(calls(fetchMock, "/bookings")).toHaveLength(0);
  });

  it("refreshes the times when the chosen one was just taken", async () => {
    const fetchMock = mockApi({
      book: () => ({ status: 409, body: { detail: "That time was just taken. Pick another time." } }),
    });
    render(<BookPanel />);
    const user = await pickClipperThursdayNoon();

    await user.type(screen.getByLabelText("First name"), "Sam");
    await user.type(screen.getByLabelText(/Mobile number/), "4085550123");
    await user.click(screen.getByRole("button", { name: /^Book Thursday/ }));

    expect(await screen.findByRole("alert")).toHaveTextContent("That time was just taken");
    expect(screen.queryByLabelText("First name")).not.toBeInTheDocument();
    await waitFor(() => expect(calls(fetchMock, "/availability")).toHaveLength(2));
  });

  it("lets the client retry when services fail to load", async () => {
    let fail = true;
    mockApi({ services: () => (fail ? new TypeError("offline") : { body: SERVICES }) });
    render(<BookPanel />);

    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't reach the shop");
    fail = false;
    await userEvent.setup().click(screen.getByRole("button", { name: "Try again" }));

    expect(await screen.findByRole("radio", { name: /Full Service/ })).toBeInTheDocument();
  });

  it("starts over after booking", async () => {
    mockApi();
    render(<BookPanel />);
    const user = await pickClipperThursdayNoon();
    await user.type(screen.getByLabelText("First name"), "Sam");
    await user.type(screen.getByLabelText(/Mobile number/), "4085550123");
    await user.click(screen.getByRole("button", { name: /^Book Thursday/ }));

    expect(await screen.findByText("#7KQ2XD")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Book another appointment" }));

    expect(screen.getByRole("radio", { name: /Clipper Cut/ })).toHaveAttribute("aria-checked", "false");
    expect(screen.queryByText(/^Time on/)).not.toBeInTheDocument();
  });

  it("opens change or cancel, and comes back", async () => {
    mockApi();
    render(<BookPanel />);
    const user = userEvent.setup();

    await user.click(await screen.findByRole("button", { name: "Change or cancel" }));
    expect(screen.getByLabelText("Booking reference")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Book an appointment" }));
    expect(await screen.findByRole("radio", { name: /Clipper Cut/ })).toBeInTheDocument();
  });

  it("books a style picked in the consult, with its notes for the barber", async () => {
    const fetchMock = mockApi();
    const note = "Consult pick: French crop + Low fade\nTop: 1-2 in\nSides: skin to #3";
    const { rerender } = render(<BookPanel chosen={{ style: "French crop + Low fade", note, id: 1 }} />);
    expect(screen.getByText("French crop + Low fade")).toBeInTheDocument();

    const user = await pickClipperThursdayNoon();
    expect(screen.getByLabelText(/Note for the barber/)).toHaveValue(note);
    await user.type(screen.getByLabelText("First name"), "Sam");
    await user.type(screen.getByLabelText(/Mobile number/), "(408) 555-0123");
    await user.click(screen.getByRole("button", { name: "Book Thursday, Nov 19 at 12:00 PM" }));
    await screen.findByRole("heading", { name: "You're booked, Sam" });
    expect(JSON.parse(calls(fetchMock, "/bookings")[0][1]!.body as string).note).toBe(note);

    // Booking another clears the style; picking one again in the consult brings it back.
    await user.click(screen.getByRole("button", { name: "Book another appointment" }));
    expect(screen.queryByText("French crop + Low fade")).not.toBeInTheDocument();
    rerender(<BookPanel chosen={{ style: "Caesar cut + Low fade", note: "Consult pick: Caesar", id: 2 }} />);
    expect(screen.getByText("Caesar cut + Low fade")).toBeInTheDocument();
  });

  it("numbers the steps and shows what's been chosen at each", async () => {
    mockApi();
    render(<BookPanel />);
    expect(await screen.findByRole("heading", { name: "Service" })).toBeInTheDocument();
    await pickClipperThursdayNoon();
    const step = (name: string) => screen.getByRole("heading", { name }).parentElement!;
    expect(step("Service")).toHaveTextContent(/^1Service.*Clipper Cut/);
    expect(step("Day")).toHaveTextContent("2DayThursday, Nov 19");
    expect(step("Time")).toHaveTextContent("3Time12:00 PM");
    expect(step("Your details")).toHaveTextContent("4Your details");
  });

  it("shows a spinner while services load and while booking", async () => {
    let release: () => void = () => {};
    const fetchMock = mockApi();
    const original = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (input: string, init?: RequestInit) => {
      if (new URL(input, "http://test").pathname.endsWith("/bookings")) await new Promise<void>((r) => (release = r));
      return original(input, init);
    });
    render(<BookPanel />);
    expect(screen.getByText("Loading services…").closest("[aria-busy]")).toHaveAttribute("aria-busy", "true");
    const user = await pickClipperThursdayNoon();
    await user.type(screen.getByLabelText("First name"), "Sam");
    await user.type(screen.getByLabelText(/Mobile number/), "(408) 555-0123");
    await user.click(screen.getByRole("button", { name: /^Book Thursday/ }));
    const button = screen.getByRole("button", { name: "Booking…" });
    expect(button).toBeDisabled();
    expect(button.querySelector("svg")).not.toBeNull();
    release();
    await screen.findByRole("heading", { name: "You're booked, Sam" });
  });
});
