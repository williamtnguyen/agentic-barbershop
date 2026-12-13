import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/config", async (importOriginal) => {
  const { config } = await importOriginal<typeof import("@/config")>();
  return { config: { ...config, turnstileSiteKey: "site-key" } };
});

import { createBooking, sendChat } from "./api";
import { resetHumanPass } from "./human";

const BOOKED = {
  booking_id: "bk1",
  reference: "7KQ2XD",
  service: "Clipper Cut",
  start: "2026-11-19T12:00",
  when: "Thursday, November 19 at 12:00 PM",
  client: "Sam",
};

/** Turnstile that solves at once, counting how often it was asked. */
function fakeTurnstile() {
  const solved = { count: 0 };
  window.turnstile = {
    render: (_el: HTMLElement, options: Record<string, unknown>) => {
      solved.count += 1;
      (options.callback as (token: string) => void)(`token-${solved.count}`);
      return `w${solved.count}`;
    },
    remove: () => {},
  };
  return solved;
}

type Handler = (url: string, init: RequestInit) => { status?: number; body: unknown };

function mockFetch(handler: Handler) {
  const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
    const { status = 200, body } = handler(url, init);
    return new Response(JSON.stringify(body), { status });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const passOf = (init: RequestInit) => new Headers(init.headers).get("X-Human-Pass");

beforeEach(() => resetHumanPass());
afterEach(() => {
  vi.unstubAllGlobals();
  delete window.turnstile;
});

describe("the bot check", () => {
  it("solves once and sends the pass with each protected request", async () => {
    const solved = fakeTurnstile();
    const fetchMock = mockFetch((url) =>
      url.endsWith("/human")
        ? { body: { required: true, pass: "pass-1", expires_in: 1800 } }
        : url.endsWith("/chat")
          ? { body: { reply: "Hi!", state: {}, cards: [] } }
          : { status: 201, body: BOOKED },
    );

    await sendChat("hi");
    await createBooking({ serviceId: "SV_CLIPPER", start: "2026-11-19T12:00", phone: "4085550123", firstName: "Sam" });

    expect(solved.count).toBe(1);
    const [human, chat, booking] = fetchMock.mock.calls;
    expect(JSON.parse(String(human[1].body))).toEqual({ token: "token-1" });
    expect(passOf(chat[1])).toBe("pass-1");
    expect(passOf(booking[1])).toBe("pass-1");
  });

  it("gets a new pass and retries once when the server says it ran out", async () => {
    const solved = fakeTurnstile();
    let chats = 0;
    mockFetch((url) => {
      if (url.endsWith("/human")) return { body: { required: true, pass: `pass-${solved.count}`, expires_in: 1800 } };
      chats += 1;
      return chats === 1
        ? { status: 428, body: { detail: "Please confirm you're a person: reload the page and try again." } }
        : { body: { reply: "Hi!", state: {}, cards: [] } };
    });

    expect((await sendChat("hi")).reply).toBe("Hi!");
    expect(solved.count).toBe(2);
  });

  it("sends no pass when the server says none is needed", async () => {
    fakeTurnstile();
    const fetchMock = mockFetch((url) =>
      url.endsWith("/human")
        ? { body: { required: false, pass: null } }
        : { body: { reply: "Hi!", state: {}, cards: [] } },
    );
    await sendChat("hi");
    expect(passOf(fetchMock.mock.calls[1][1])).toBeNull();
  });

  it("says so when the check fails", async () => {
    fakeTurnstile();
    mockFetch(() => ({
      status: 403,
      body: { detail: "Couldn't confirm you're a person. Reload the page and try again." },
    }));
    await expect(sendChat("hi")).rejects.toThrow("Couldn't confirm you're a person");
  });
});
