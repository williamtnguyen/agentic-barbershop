import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ManageBooking } from "./ManageBooking";

const BOOKING = {
  reference: "7KQ2XD",
  service_id: "SV_CLIPPER",
  service: "Clipper Cut",
  start: "2026-11-19T12:00",
  when: "Thursday, November 19 at 12:00 PM",
  status: "booked",
};

type Reply = { status?: number; body: unknown };

function mockApi(routes: Record<string, (body: Record<string, string>) => Reply>) {
  const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input, "http://test");
    const key = Object.keys(routes).find((path) => url.pathname.endsWith(path));
    if (!key) throw new Error(`unexpected ${url.pathname}`);
    const result = routes[key](init?.body ? JSON.parse(String(init.body)) : {});
    return new Response(JSON.stringify(result.body), { status: result.status ?? 200 });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

async function findBooking(reference = "7kq2xd") {
  const user = userEvent.setup();
  await user.type(screen.getByLabelText(/Mobile number/), "408 555 0123");
  await user.type(screen.getByLabelText("Booking reference"), reference);
  await user.click(screen.getByRole("button", { name: "Find booking" }));
  return user;
}

describe("ManageBooking", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 18, 12, 0)); // Wed Nov 18, 2026
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("finds a booking with phone and reference sent in the body, not the URL", async () => {
    const fetchMock = mockApi({ "/bookings/lookup": () => ({ body: BOOKING }) });
    render(<ManageBooking onDone={() => {}} />);

    await findBooking();

    expect(await screen.findByText("Thursday, November 19 at 12:00 PM")).toBeInTheDocument();
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).not.toContain("408");
    expect(JSON.parse(String(init?.body))).toEqual({ phone: "408 555 0123", reference: "7kq2xd" });
  });

  it("explains when nothing matches", async () => {
    mockApi({
      "/bookings/lookup": () => ({
        status: 404,
        body: { detail: "We couldn't find an upcoming booking with that phone number and reference." },
      }),
    });
    render(<ManageBooking onDone={() => {}} />);

    await findBooking("ZZZZZZ");

    expect(await screen.findByRole("alert")).toHaveTextContent("couldn't find an upcoming booking");
  });

  it("cancels only after a second confirmation", async () => {
    const cancel = vi.fn(() => ({ body: { ...BOOKING, status: "cancelled" } }));
    mockApi({ "/bookings/lookup": () => ({ body: BOOKING }), "/bookings/cancel": cancel });
    render(<ManageBooking onDone={() => {}} />);
    const user = await findBooking();

    await user.click(await screen.findByRole("button", { name: "Cancel booking" }));
    await user.click(screen.getByRole("button", { name: "Keep it" }));
    expect(cancel).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Cancel booking" }));
    await user.click(screen.getByRole("button", { name: "Yes, cancel" }));

    expect(await screen.findByRole("heading", { name: "Booking cancelled" })).toBeInTheDocument();
    expect(cancel).toHaveBeenCalledWith({ phone: "408 555 0123", reference: "7KQ2XD" });
  });

  it("moves a booking to a new open time", async () => {
    const reschedule = vi.fn((body: Record<string, string>) => ({
      body: { ...BOOKING, start: body.start, when: "Saturday, November 21 at 10:00 AM" },
    }));
    mockApi({
      "/bookings/lookup": () => ({ body: BOOKING }),
      "/availability/days": () => ({ body: { days: ["2026-11-21"] } }),
      "/availability": () => ({ body: { slots: [{ start: "2026-11-21T10:00", label: "10:00 AM" }] } }),
      "/bookings/reschedule": reschedule,
    });
    render(<ManageBooking onDone={() => {}} />);
    const user = await findBooking();

    await user.click(await screen.findByRole("button", { name: "Change time" }));
    await user.click(await screen.findByRole("button", { name: "Saturday, November 21" }));
    await user.click(await screen.findByRole("radio", { name: "10:00 AM" }));
    await user.click(screen.getByRole("button", { name: /^Move to/ }));

    expect(await screen.findByRole("heading", { name: "Booking moved" })).toBeInTheDocument();
    expect(screen.getByText("Saturday, November 21 at 10:00 AM")).toBeInTheDocument();
    // The old time stays, crossed out, so it's plain what changed.
    expect(screen.getByText("Thursday, November 19 at 12:00 PM")).toHaveClass("line-through");
    expect(screen.getByText("#7KQ2XD")).toBeInTheDocument();
    expect(reschedule).toHaveBeenCalledWith({
      phone: "408 555 0123",
      reference: "7KQ2XD",
      start: "2026-11-21T10:00",
    });
  });

  it("goes back to booking", async () => {
    mockApi({});
    const onDone = vi.fn();
    render(<ManageBooking onDone={onDone} />);
    await userEvent.setup().click(screen.getByRole("button", { name: "Book an appointment" }));
    expect(onDone).toHaveBeenCalled();
  });
});
