import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import { Waitlist } from "./Waitlist";

const DAYS = [
  { date: "2026-12-13", label: "Sun, Dec 13" },
  { date: "2026-12-20", label: "Sun, Dec 20" },
];

function mockApi(available = true) {
  const fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input, "http://test");
    if (url.pathname.endsWith("/waitlist/days")) {
      return new Response(JSON.stringify({ available, days: available ? DAYS : [] }));
    }
    if (url.pathname.endsWith("/bookings/code")) {
      return new Response(JSON.stringify({ required: true, token: "slip" }));
    }
    if (url.pathname.endsWith("/waitlist")) {
      const body = JSON.parse(String(init?.body));
      if (body.verification.code !== "123456") {
        return new Response(JSON.stringify({ detail: "That code doesn't match. Check the text and try again." }), {
          status: 400,
        });
      }
      return new Response(JSON.stringify({ date: body.day, label: "Sun, Dec 13" }), { status: 201 });
    }
    throw new Error(`unexpected ${url.pathname}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("Waitlist", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("shows nothing while texting is off", async () => {
    const fetchMock = mockApi(false);
    const { container } = render(<Waitlist serviceId="SV_CLIPPER" />);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it("joins a full day's waitlist after confirming the number with a code", async () => {
    const fetchMock = mockApi();
    const user = userEvent.setup();
    render(<Waitlist serviceId="SV_CLIPPER" />);

    await user.click(await screen.findByRole("radio", { name: "Sun, Dec 13" }));
    await user.type(screen.getByLabelText("First name"), "Sam");
    await user.type(screen.getByLabelText("Mobile number"), "4085550123");
    await user.click(screen.getByRole("button", { name: "Text me a code" }));

    await user.type(await screen.findByLabelText(/6-digit code/), "000000");
    await user.click(screen.getByRole("button", { name: "Join the waitlist for Sun, Dec 13" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("That code doesn't match");

    await user.clear(screen.getByLabelText(/6-digit code/));
    await user.type(screen.getByLabelText(/6-digit code/), "123456");
    await user.click(screen.getByRole("button", { name: "Join the waitlist for Sun, Dec 13" }));

    expect(await screen.findByRole("status")).toHaveTextContent("You're on the waitlist for Sun, Dec 13.");
    const join = fetchMock.mock.calls.filter(([input]) => String(input).endsWith("/waitlist")).at(-1)!;
    expect(JSON.parse(String(join[1]?.body))).toEqual({
      phone: "4085550123",
      day: "2026-12-13",
      first_name: "Sam",
      verification: { code: "123456", token: "slip" },
    });
  });

  it("asks for a new code when the number changes", async () => {
    mockApi();
    const user = userEvent.setup();
    render(<Waitlist serviceId="SV_CLIPPER" />);

    await user.click(await screen.findByRole("radio", { name: "Sun, Dec 20" }));
    await user.type(screen.getByLabelText("Mobile number"), "4085550123");
    await user.click(screen.getByRole("button", { name: "Text me a code" }));
    await screen.findByLabelText(/6-digit code/);

    await user.type(screen.getByLabelText("Mobile number"), "4");
    expect(screen.queryByLabelText(/6-digit code/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Text me a code" })).toBeEnabled();
  });
});
