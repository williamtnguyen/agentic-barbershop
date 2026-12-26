import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { App } from "./App";
import { GREETING } from "./features/chat/useChat";
import { preloadFaceTracking } from "./features/consult/faceTracking";

vi.mock("./features/consult/faceTracking", () => ({
  preloadFaceTracking: vi.fn(),
  loadFaceTracking: vi.fn(),
}));

type Reply = { status?: number; body?: unknown } | Error;

function mockApi(...replies: Reply[]) {
  const fetchMock = vi.fn(async (url: string, _init: RequestInit) => {
    // The Book tab loads services on start; only /chat calls get the scripted replies.
    if (!url.endsWith("/chat")) return new Response("[]", { status: 200 });
    const next = replies.shift();
    if (!next) throw new Error("no more scripted replies");
    if (next instanceof Error) throw next;
    return new Response(JSON.stringify(next.body ?? {}), { status: next.status ?? 200 });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function sentBodies(fetchMock: ReturnType<typeof mockApi>) {
  return fetchMock.mock.calls
    .filter(([url]) => url.endsWith("/chat"))
    .map(([, init]) => JSON.parse(init.body as string));
}

/** Render the app and open the Chat tab. */
async function renderChat() {
  window.history.replaceState(null, "", "/");
  render(<App />);
  await userEvent.setup().click(screen.getByRole("tab", { name: "Chat" }));
}

async function type(text: string) {
  const user = userEvent.setup();
  await user.type(screen.getByLabelText("Message"), text);
  await user.click(screen.getByRole("button", { name: "Send" }));
}

describe("Chat tab", () => {
  beforeEach(() => vi.unstubAllGlobals());
  afterEach(() => vi.unstubAllGlobals());

  it("opens with a greeting and quick replies", async () => {
    await renderChat();
    expect(screen.getByText(GREETING)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "What do you offer?" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
  });

  it("opens the consult from a pill instead of sending it", async () => {
    const fetchMock = mockApi();
    await renderChat();
    await userEvent.click(screen.getByRole("button", { name: "Help me pick a cut" }));
    expect(screen.getByRole("tab", { name: "Consultation" })).toHaveAttribute("aria-selected", "true");
    expect(sentBodies(fetchMock)).toEqual([]);
  });

  it("sends each message with the conversation before it and the last state", async () => {
    const fetchMock = mockApi(
      { body: { reply: "Saturday I have 10:00 or 11:30.", state: { pending: null, verified: null } } },
      { body: { reply: "Booked for 11:30.", state: { pending: null, verified: null } } },
    );
    await renderChat();

    await type("any openings saturday?");
    expect(await screen.findByText("Saturday I have 10:00 or 11:30.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Book a haircut" })).not.toBeInTheDocument();

    await type("11:30");
    expect(await screen.findByText("Booked for 11:30.")).toBeInTheDocument();

    expect(fetchMock.mock.calls.map(([url]) => url)).toContain("/api/chat");
    expect(sentBodies(fetchMock)).toEqual([
      { message: "any openings saturday?" },
      {
        message: "11:30",
        history: [
          { who: "client", text: "any openings saturday?" },
          { who: "desk", text: "Saturday I have 10:00 or 11:30." },
        ],
        state: { pending: null, verified: null },
      },
    ]);
  });

  it("shows open times as a card and books one with a tap", async () => {
    const fetchMock = mockApi(
      {
        body: {
          reply: "Thursday has a few. Noon or 2:30?",
          cards: [
            {
              type: "times",
              service: "Clipper Cut",
              days: [
                {
                  date: "2026-11-19",
                  label: "Thu, Nov 19",
                  slots: [
                    { start: "2026-11-19T12:00", label: "12:00 PM" },
                    { start: "2026-11-19T14:30", label: "2:30 PM" },
                  ],
                },
              ],
            },
          ],
        },
      },
      {
        body: {
          reply: "You're booked! Ref #7KQ2XD.",
          cards: [
            {
              type: "booking",
              status: "booked",
              service: "Clipper Cut",
              when: "Thu, Nov 19 at 2:30 PM",
              reference: "7KQ2XD",
            },
          ],
        },
      },
    );
    await renderChat();
    await type("clipper cut thursday?");

    const times = await screen.findByLabelText("Open times for Clipper Cut");
    expect(within(times).getByText("Thu, Nov 19")).toBeInTheDocument();
    await userEvent.click(within(times).getByRole("button", { name: "Thu, Nov 19 at 2:30 PM" }));

    expect(await screen.findByText("Thu, Nov 19 at 2:30 PM")).toBeInTheDocument();
    expect(screen.getByText("#7KQ2XD")).toBeInTheDocument();
    expect(sentBodies(fetchMock).at(-1)).toMatchObject({ message: "Thu, Nov 19 at 2:30 PM, please" });
    // Only the latest reply's card is live.
    expect(within(times).getByRole("button", { name: "Thu, Nov 19 at 12:00 PM" })).toBeDisabled();
  });

  it("sends a quick reply when tapped", async () => {
    const fetchMock = mockApi({ body: { reply: "Full Service, Clipper Cut, Beard Trim." } });
    await renderChat();

    await userEvent.setup().click(screen.getByRole("button", { name: "What do you offer?" }));

    expect(await screen.findByText("Full Service, Clipper Cut, Beard Trim.")).toBeInTheDocument();
    expect(sentBodies(fetchMock)).toEqual([{ message: "What do you offer?" }]);
  });

  it("says when chat is paused, in the server's words", async () => {
    mockApi({ status: 503, body: { detail: "Chat is paused right now. You can still book on the Book tab." } });
    await renderChat();
    await type("hi");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Chat is paused right now. You can still book on the Book tab.",
    );
  });

  it("shows a connection error and retries the same message", async () => {
    const fetchMock = mockApi(new TypeError("network down"), {
      body: { reply: "Hey! What can I do for you?" },
    });
    await renderChat();

    await type("hello");
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't reach the front desk");

    await userEvent.setup().click(screen.getByRole("button", { name: "Try again" }));

    expect(await screen.findByText("Hey! What can I do for you?")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    expect(sentBodies(fetchMock)).toEqual([{ message: "hello" }, { message: "hello" }]);
    expect(screen.getAllByText("hello")).toHaveLength(1);
  });

  it("explains a server failure", async () => {
    mockApi({ status: 502, body: { detail: "The assistant couldn't respond. Try again." } });
    await renderChat();

    await type("hi");

    expect(await screen.findByRole("alert")).toHaveTextContent("The front desk didn't answer");
  });
});

describe("Chat tab composer and new chat", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("sends on Enter and adds a line on Shift+Enter", async () => {
    const fetchMock = mockApi({ body: { reply: "Got it." } });
    await renderChat();
    const user = userEvent.setup();
    const box = screen.getByLabelText("Message");

    await user.type(box, "fade{Shift>}{Enter}{/Shift}low on the sides");
    expect(box).toHaveValue("fade\nlow on the sides");
    expect(sentBodies(fetchMock)).toEqual([]);

    await user.type(box, "{Enter}");
    expect(await screen.findByText("Got it.")).toBeInTheDocument();
    expect(sentBodies(fetchMock)).toEqual([{ message: "fade\nlow on the sides" }]);
    expect(box).toHaveValue("");
  });

  it("starts a fresh conversation with New chat", async () => {
    const fetchMock = mockApi({ body: { reply: "Sure, which day?" } }, { body: { reply: "Hey again!" } });
    await renderChat();
    const user = userEvent.setup();
    expect(screen.getByRole("button", { name: "New chat" })).toBeDisabled();

    await type("book me in");
    await screen.findByText("Sure, which day?");
    await user.click(screen.getByRole("button", { name: "New chat" }));

    expect(screen.queryByText("Sure, which day?")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Book a haircut" })).toBeInTheDocument();

    await type("hi");
    await screen.findByText("Hey again!");
    expect(sentBodies(fetchMock)).toEqual([{ message: "book me in" }, { message: "hi" }]);
  });

  it("starts loading face tracking when the client reaches for the Consult tab", () => {
    mockApi();
    window.history.replaceState(null, "", "/");
    render(<App />);
    expect(preloadFaceTracking).not.toHaveBeenCalled();
    fireEvent.pointerDown(screen.getByRole("tab", { name: "Consultation" }));
    expect(preloadFaceTracking).toHaveBeenCalled();
  });

  it("opens on Book, first of the tabs, and on another tab from its link", () => {
    mockApi();
    window.history.replaceState(null, "", "/");
    const { unmount } = render(<App />);
    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual([
      "Book",
      "Consultation",
      "Gallery",
      "Visits",
      "Chat",
    ]);
    expect(screen.getByRole("tab", { name: "Book" })).toHaveAttribute("aria-selected", "true");
    unmount();

    window.history.replaceState(null, "", "/chat");
    render(<App />);
    expect(screen.getByRole("tab", { name: "Chat" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText(GREETING)).toBeInTheDocument();
  });

  it("shows the tab's path in the address bar", async () => {
    mockApi();
    window.history.replaceState(null, "", "/");
    render(<App />);
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Consultation" }));
    expect(window.location.pathname).toBe("/consult");
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Book" }));
    expect(window.location.pathname).toBe("/");
    expect(window.location.hash).toBe("");
  });

  it("suggests next replies after each answer, and sends one when tapped", async () => {
    let suggestionsFor: unknown = null;
    let release: () => void = () => {};
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith("/chat/suggestions")) {
        suggestionsFor = JSON.parse(init.body as string);
        await new Promise<void>((resolve) => (release = resolve));
        return new Response(
          JSON.stringify({
            suggestions: [
              { text: "2:30 PM works", action: null },
              { text: "See open times", action: "book" },
            ],
          }),
        );
      }
      if (url.endsWith("/chat")) {
        return new Response(JSON.stringify({ reply: "Thursday has 12:00 and 2:30 PM." }));
      }
      return new Response("[]");
    });
    vi.stubGlobal("fetch", fetchMock);
    await renderChat();
    await type("Cut on Thursday?");

    expect(await screen.findByText("Thursday has 12:00 and 2:30 PM.")).toBeInTheDocument();
    // The reply shows straight away; the suggestions follow.
    expect(screen.queryByRole("button", { name: "2:30 PM works" })).not.toBeInTheDocument();
    release();
    const pill = await screen.findByRole("button", { name: "2:30 PM works" });
    expect(suggestionsFor).toEqual({
      turns: [
        { who: "client", text: "Cut on Thursday?" },
        { who: "desk", text: "Thursday has 12:00 and 2:30 PM." },
      ],
    });

    expect(screen.getByRole("button", { name: "See open times" })).toBeInTheDocument();
    await userEvent.click(pill);
    expect(screen.queryByRole("button", { name: "2:30 PM works" })).not.toBeInTheDocument();
    await waitFor(() =>
      expect(fetchMock.mock.calls.filter(([u]) => u.endsWith("/chat")).at(-1)?.[1].body).toContain("2:30 PM works"),
    );
  });

  it("drops suggestions that arrive after the client has moved on", async () => {
    let release: () => void = () => {};
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.endsWith("/chat/suggestions")) {
          await new Promise<void>((resolve) => (release = resolve));
          return new Response(JSON.stringify({ suggestions: [{ text: "Old idea" }] }));
        }
        if (url.endsWith("/chat")) return new Response(JSON.stringify({ reply: "Sure." }));
        return new Response("[]");
      }),
    );
    await renderChat();
    await type("First");
    await screen.findByText("Sure.");
    const first = release;
    await type("Second");
    first();
    await waitFor(() => expect(screen.getAllByText("Sure.")).toHaveLength(2));
    expect(screen.queryByRole("button", { name: "Old idea" })).not.toBeInTheDocument();
  });

  it("opens the booking calendar from a suggested action", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        if (url.endsWith("/chat/suggestions")) {
          return new Response(JSON.stringify({ suggestions: [{ text: "See open times", action: "book" }] }));
        }
        if (url.endsWith("/chat")) return new Response(JSON.stringify({ reply: "Sure." }));
        return new Response("[]");
      }),
    );
    await renderChat();
    await type("When are you open?");
    await userEvent.click(await screen.findByRole("button", { name: "See open times" }));
    expect(screen.getByRole("tab", { name: "Book" })).toHaveAttribute("aria-selected", "true");
  });
});

describe("Visits tab", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it("books a past visit again on the Book tab, with its service and note", async () => {
    localStorage.setItem(
      "visits-session",
      JSON.stringify({ token: "tok", phone: "(408) 555-0123", expiresAt: 9_999_999_999 }),
    );
    const services = [
      { id: "SV_FULL", name: "Full Service", minutes: 80, price: "$40.00" },
      { id: "SV_CLIPPER", name: "Clipper Cut", minutes: 55, price: "$30.00" },
    ];
    const visits = {
      first_name: "Sam",
      client_since: null,
      visits_this_year: 1,
      upcoming: [],
      past: [
        {
          reference: "AB12CD",
          service_id: "SV_CLIPPER",
          service: "Clipper Cut",
          date: "2026-11-12",
          note: "low fade",
          paid: null,
        },
      ],
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        const path = new URL(url, "http://test").pathname;
        const body = path.endsWith("/services") ? services : path.endsWith("/visits") ? visits : [];
        return new Response(JSON.stringify(body), { status: 200 });
      }),
    );
    window.history.replaceState(null, "", "/visits");
    render(<App />);
    expect(screen.getByRole("tab", { name: "Visits" })).toHaveAttribute("aria-selected", "true");

    await userEvent.click(await screen.findByRole("tab", { name: "Your visits" }));
    await userEvent.click(await screen.findByRole("button", { name: "Book this again" }));
    expect(screen.getByRole("tab", { name: "Book" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("Clipper Cut, like your Nov 12 visit")).toBeInTheDocument();
    expect(await screen.findByRole("radio", { name: /Clipper Cut/ })).toHaveAttribute("aria-checked", "true");
    // The note field shows once a time is picked; the banner says the note is filled in.
    expect(screen.getByText("The cut details are in your note for the barber.")).toBeInTheDocument();
  });
});
