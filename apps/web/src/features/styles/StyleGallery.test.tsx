import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Scan } from "@/features/consult/request";
import type { GalleryStyle, PersonalFit } from "@/lib/api";
import { hapticTick } from "@/lib/haptics";

import {
  CARD_MS,
  cardSize,
  notched,
  ringSpot,
  shrunkBy,
  SMALLEST,
  StyleGallery,
  stripFor,
  swipeBy,
} from "./StyleGallery";

const photo = (cut: string, n: number) => ({
  kind: "photo" as const,
  url: `/style-photos/${cut}/${n}.jpg`,
  poster: null,
});
const FACTS = {
  fit: {},
  textures: ["straight", "wavy", "curly"],
  min_top_inches: 1,
  needs_density: false,
  weeks_between_cuts: [3, 5],
} satisfies Partial<GalleryStyle>;
const style = (s: Pick<GalleryStyle, "cut_id" | "cut" | "ask_for" | "media"> & Partial<GalleryStyle>): GalleryStyle =>
  ({ ...FACTS, ...s }) as GalleryStyle;
const STYLES: GalleryStyle[] = [
  style({
    cut_id: "quiff",
    cut: "Quiff",
    ask_for: "Up and back at the front.",
    media: [photo("quiff", 1), photo("quiff", 2)],
    fit: {
      oval: "great",
      round: "great",
      square: "good",
      oblong: "avoid",
      heart: "neutral",
      diamond: "avoid",
      triangle: "good",
    },
    textures: ["straight", "wavy"],
    min_top_inches: 3,
    needs_density: true,
    weeks_between_cuts: [2, 5],
  }),
  style({
    cut_id: "caesar", // no sketch: starts on its video
    cut: "Caesar cut",
    ask_for: "Short, forward, lined up.",
    media: [{ kind: "video", url: "/style-photos/caesar/v.mp4", poster: "/style-photos/caesar/v.jpg" }],
  }),
  style({ cut_id: "edgar", cut: "Edgar cut", ask_for: "Blunt fringe.", media: [] }), // a sketch, no photos yet
  style({ cut_id: "flat_top", cut: "Flat top", ask_for: "Flat and square.", media: [] }), // nothing to show
];

function mockGallery(styles: GalleryStyle[] | "fail" = STYLES, fits: PersonalFit[] = []) {
  const fetchMock = vi.fn(async (input: string, _init?: RequestInit) => {
    if (/\/consult\/fit$/.test(input)) return new Response(JSON.stringify(fits), { status: 200 });
    expect(input).toMatch(/\/consult\/gallery$/);
    return styles === "fail"
      ? new Response(JSON.stringify({ detail: "Down for a moment." }), { status: 503 })
      : new Response(JSON.stringify(styles), { status: 200 });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const cards = async () => within(await screen.findByRole("list", { name: "Styles" })).getAllByRole("listitem");
/** The picture showing on a card. */
const showing = (card: HTMLElement) => {
  const layer = Array.from(card.querySelectorAll("span.absolute.inset-0")).find((l) =>
    l.classList.contains("opacity-100"),
  );
  return layer?.querySelector("img, video")?.getAttribute("src");
};

vi.mock("@/lib/haptics", () => ({ hapticTick: vi.fn() }));

describe("StyleGallery", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.mocked(hapticTick).mockClear();
  });

  it("shows each style with something to show as a card, the first in front", async () => {
    mockGallery();
    render(<StyleGallery onBook={() => {}} />);
    const all = await cards();
    expect(all.map((c) => c.querySelector("p")?.textContent)).toEqual(["Quiff", "Caesar cut", "Edgar cut"]); // no Flat top
    expect(all[0]).toHaveAttribute("aria-current", "true");
    expect(showing(all[0])).toBe("/style-art/quiff.webp"); // its sketch first
    expect(all[0].querySelector("img")).toHaveClass("sketch-paper");
    expect(screen.getByText("1 of 3")).toBeInTheDocument();
  });

  it("plays through the front card's pictures, and leaves the others on their first", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    mockGallery();
    render(<StyleGallery onBook={() => {}} />);
    const [quiff, crop] = await cards();
    await act(() => vi.advanceTimersByTimeAsync(CARD_MS - 100));
    expect(showing(quiff)).toBe("/style-art/quiff.webp");
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(showing(quiff)).toBe("/style-photos/quiff/1.jpg");
    await act(() => vi.advanceTimersByTimeAsync(CARD_MS));
    expect(showing(quiff)).toBe("/style-photos/quiff/2.jpg");
    expect(showing(crop)).toBe("/style-photos/caesar/v.jpg"); // not in front: the video's still
    expect(crop.querySelector("svg.lucide-play")).toBeNull(); // with no play button: nothing plays there
  });

  it("plays a video in the front card to its end, muted, then moves on", async () => {
    mockGallery([{ ...STYLES[1], media: [...STYLES[1].media, photo("caesar", 1)] }, STYLES[0]]);
    render(<StyleGallery onBook={() => {}} />);
    const [crop] = await cards();
    const video = crop.querySelector("video")!;
    expect(video).toHaveAttribute("src", "/style-photos/caesar/v.mp4");
    expect(video.muted).toBe(true);
    expect(video.autoplay).toBe(true);
    fireEvent.ended(video);
    expect(showing(crop)).toBe("/style-photos/caesar/1.jpg");
  });

  it("moves on from a video the browser won't play as soon as a picture would", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.spyOn(HTMLMediaElement.prototype, "play").mockRejectedValue(
      new DOMException("Low Power Mode", "NotAllowedError"),
    );
    mockGallery([{ ...STYLES[1], media: [...STYLES[1].media, photo("caesar", 1)] }, STYLES[0]]);
    render(<StyleGallery onBook={() => {}} />);
    const [crop] = await cards();
    await vi.waitFor(() => expect(HTMLMediaElement.prototype.play).toHaveBeenCalled());
    await act(async () => {}); // the refusal lands
    // Well before a video's 15 seconds are up.
    await act(() => vi.advanceTimersByTimeAsync(2 * CARD_MS));
    expect(showing(crop)).toBe("/style-photos/caesar/1.jpg");
  });

  it("stays still when the person asked for less motion", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.stubGlobal("matchMedia", (q: string) => ({
      matches: q.includes("reduce"),
      addEventListener() {},
      removeEventListener() {},
    }));
    mockGallery();
    render(<StyleGallery onBook={() => {}} />);
    const [quiff] = await cards();
    await act(() => vi.advanceTimersByTimeAsync(CARD_MS * 3));
    expect(showing(quiff)).toBe("/style-art/quiff.webp");
  });

  it("turns to the next and previous style with the arrows, round and round", async () => {
    mockGallery();
    const user = userEvent.setup();
    render(<StyleGallery onBook={() => {}} />);
    await cards();
    await user.click(screen.getByRole("button", { name: "Next style" }));
    expect((await cards())[1]).toHaveAttribute("aria-current", "true");
    expect(screen.getByText("2 of 3")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Previous style" }));
    await user.click(screen.getByRole("button", { name: "Previous style" }));
    expect((await cards())[2]).toHaveAttribute("aria-current", "true"); // back round to the last
  });

  it("brings a style round when its card on the side is tapped, and opens it from the front", async () => {
    mockGallery();
    const user = userEvent.setup();
    render(<StyleGallery onBook={() => {}} />);
    const [, crop] = await cards();
    await user.click(crop.querySelector<HTMLElement>("[data-picture]")!); // the card's picture
    expect((await cards())[1]).toHaveAttribute("aria-current", "true");
    expect(document.getElementById("gallery-style")).toBeNull(); // still on the carousel
    await user.click((await cards())[1].querySelector<HTMLElement>("[data-picture]")!);
    expect(document.getElementById("gallery-style")).toHaveTextContent("Caesar cut");
  });

  it("turns a few styles at most for one swipe, however hard", async () => {
    const many = ["quiff", "curtains", "edgar", "pompadour", "mod_cut", "wolf_cut", "brush_back"].map((id) =>
      style({ cut_id: id, cut: id, ask_for: "", media: [] }),
    );
    mockGallery(many);
    render(<StyleGallery onBook={() => {}} />);
    const ring = await screen.findByRole("list", { name: "Styles" });
    fireEvent.pointerDown(ring, { button: 0, clientX: 300, pointerId: 1 });
    for (let x = 280; x > -6000; x -= 400) fireEvent.pointerMove(ring, { clientX: x, pointerId: 1 });
    fireEvent.pointerUp(ring, { pointerId: 1 });
    expect(screen.getByText("5 of 7")).toBeInTheDocument(); // four on, not all of them
  });

  it("springs back from a short drag, moves on past halfway, and ticks as a style comes to the front", async () => {
    mockGallery([STYLES[0], STYLES[1], STYLES[0]].map((s, i) => ({ ...s, cut_id: `${s.cut_id}${i}` })));
    render(<StyleGallery onBook={() => {}} />);
    const ring = await screen.findByRole("list", { name: "Styles" });
    // A drag in five even steps, 40 ms apart, held a moment before letting go.
    const drag = async (to: number) => {
      fireEvent.pointerDown(ring, { button: 0, clientX: 300, pointerId: 1 });
      for (let k = 1; k <= 5; k++) {
        await new Promise((resolve) => setTimeout(resolve, 40));
        fireEvent.pointerMove(ring, { clientX: 300 + ((to - 300) * k) / 5, pointerId: 1 });
      }
      await new Promise((resolve) => setTimeout(resolve, 150));
      fireEvent.pointerUp(ring, { pointerId: 1 });
    };
    await drag(250); // a fifth of a card or so
    expect(screen.getByText("1 of 3")).toBeInTheDocument();
    expect(hapticTick).not.toHaveBeenCalled();
    await new Promise((resolve) => setTimeout(resolve, 600)); // settled back
    await drag(60); // most of a card
    expect(screen.getByText("2 of 3")).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 800)); // settled, without a wobble back
    expect(hapticTick).toHaveBeenCalledTimes(1);
  });

  it("shrinks the ring to a strip pinned at the top as the page scrolls, and back", async () => {
    mockGallery(STYLES);
    render(
      <div role="tabpanel" style={{ height: 700, overflowY: "auto" }}>
        <StyleGallery onBook={() => {}} />
      </div>,
    );
    const ring = await screen.findByRole("list", { name: "Styles" });
    const strip = ring.closest<HTMLElement>(".sticky")!;
    const panel = screen.getByRole("tabpanel");
    expect(strip.style.transform).toBe("scale(1)");

    const scrollTo = async (top: number) => {
      panel.scrollTop = top;
      fireEvent.scroll(panel);
      await act(() => new Promise((resolve) => requestAnimationFrame(() => resolve(undefined))));
    };
    // Snapping to the top or shrunk, nothing in between, with the facts' top as the second stop.
    await vi.waitFor(() => expect(panel.style.scrollSnapType).toBe("y mandatory"));
    expect(screen.getByText("Ask for:").closest(".snap-start")).not.toBeNull();
    await scrollTo(2000);
    expect(strip.style.transform).toBe(`scale(${SMALLEST})`); // jsdom has no heights: as small as it goes
    expect(screen.getByRole("button", { name: "Show the styles bigger" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Next style" }).parentElement!.style.transform).toBe(
      "scale(var(--spread, 1))", // the arrows keep their size
    );
    await scrollTo(0);
    expect(strip.style.transform).toBe("scale(1)");
  });

  it("has a grip under the ring that shrinks it to see more, and grows it back", async () => {
    mockGallery(STYLES);
    render(
      <div role="tabpanel" style={{ height: 700, overflowY: "auto" }}>
        <StyleGallery onBook={() => {}} />
      </div>,
    );
    const panel = screen.getByRole("tabpanel");
    const scrollTo = vi.fn();
    panel.scrollTo = scrollTo as typeof panel.scrollTo;
    await userEvent.setup().click(await screen.findByRole("button", { name: "Shrink the styles to see more" }));
    expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ top: expect.any(Number) }));
    expect(scrollTo.mock.calls[0][0].top).toBeGreaterThan(0);
  });

  it("shrinks the ring just enough for the facts to show in full, and as fast as the page scrolls", () => {
    // A 700 px screen, a 320 px ring: facts 480 px tall leave it 220 px.
    expect(stripFor(700, 320, 480)).toEqual({ height: 220, scale: 220 / 320 });
    expect(stripFor(700, 320, 300).scale).toBe(1); // they fit already: no shrinking
    expect(stripFor(700, 320, 690).scale).toBe(SMALLEST); // never smaller than this
    // Scrolled 60 of the 100 px it shrinks over: the ring is 60 px shorter, its bottom where
    // the facts now start.
    const { scale } = stripFor(700, 320, 480);
    expect(320 * (1 - (1 - scale) * shrunkBy(60, 100))).toBeCloseTo(320 - 60);
    expect(shrunkBy(5000, 100)).toBe(1);
    expect(shrunkBy(50, 0)).toBe(0);
  });

  it("holds each style at the front a little while dragging, like a notch", () => {
    expect(notched(0)).toBe(0);
    expect(notched(1)).toBeCloseTo(1);
    expect(notched(0.5)).toBeCloseTo(0.5);
    // Slower than the finger near a style, faster between two.
    expect(notched(0.1)).toBeLessThan(0.1);
    expect(notched(0.4) - notched(0.3)).toBeGreaterThan(0.1);
  });

  it("moves on for a drag past halfway or a real flick, and carries a hard flick through a few", () => {
    expect(swipeBy(0.3, 0)).toBe(0); // a short drag springs back
    expect(swipeBy(0.3, 0.8)).toBe(0); // so does a gentle push
    expect(swipeBy(0.55, 0)).toBe(1);
    expect(swipeBy(0.2, 2)).toBe(1); // a flick
    expect(swipeBy(-0.2, -2)).toBe(-1);
    expect(swipeBy(0.3, -3)).toBe(0); // flicked back the other way: stays
    expect(swipeBy(1, 12)).toBe(4); // a hard flick: a few, not all
    expect(swipeBy(0.6, 6)).toBe(2);
  });

  it("makes the cards pictures to tap, not buttons or links to focus", async () => {
    mockGallery();
    render(<StyleGallery onBook={() => {}} />);
    const [quiff] = await cards();
    expect(within(quiff).queryAllByRole("button")).toEqual([]);
    expect(quiff.querySelector("[tabindex], a, button")).toBeNull();
    for (const img of quiff.querySelectorAll("img")) expect(img).toHaveAttribute("draggable", "false");
  });

  it("shows the front style's facts under the ring, and follows it round", async () => {
    mockGallery();
    const user = userEvent.setup();
    render(<StyleGallery onBook={() => {}} />);
    const facts = await screen.findByRole("region", { name: "Quiff" });
    expect(within(facts).getByText("Up and back at the front.")).toBeInTheDocument();
    const shapes = within(facts)
      .getAllByRole("listitem", { name: /: / })
      .map((li) => li.getAttribute("aria-label"));
    expect(shapes).toEqual(
      expect.arrayContaining([
        "Oval: great",
        "Round: great",
        "Long: not ideal",
        "Heart: okay",
        "Straight: works",
        "Curly: doesn't hold",
      ]),
    );
    expect(within(facts).getByText("3 in or more")).toBeInTheDocument();
    expect(within(facts).getByText("Thick is best")).toBeInTheDocument();
    expect(within(facts).getByText("2–5 weeks")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Next style" }));
    const next = await screen.findByRole("region", { name: "Caesar cut" });
    expect(within(next).queryByText("Face shapes it suits")).toBeNull(); // no ratings sent: none shown
    expect(within(next).getByText("3–5 weeks")).toBeInTheDocument();
  });

  it("offers a scan to make the ratings personal", async () => {
    mockGallery();
    const onScan = vi.fn();
    const user = userEvent.setup();
    const { unmount } = render(<StyleGallery onBook={() => {}} onScan={onScan} />);
    await user.click(await screen.findByRole("button", { name: /Scan your face to personalise these ratings/ }));
    expect(onScan).toHaveBeenCalled();
    unmount();
    render(<StyleGallery onBook={() => {}} />);
    await screen.findByRole("region", { name: "Quiff" });
    expect(screen.queryByRole("button", { name: /Scan your face/ })).toBeNull();
  });

  it("sizes the cards to the ring's share of the space", () => {
    const tall = cardSize(380, 390);
    expect(tall.h).toBeGreaterThan(cardSize(320, 390).h); // less room, smaller cards
    expect(cardSize(200, 375).h).toBe(170); // never smaller than this
    expect(cardSize(900, 320).w).toBeLessThanOrEqual(320 * 0.62 + 1); // never wider than most of the screen
    expect(tall.w / tall.h).toBeCloseTo(0.75, 1);
  });

  it("lays the cards round a wide loop that runs off the screen's sides, the front one standing out", () => {
    expect(ringSpot(0, 6)).toMatchObject({ x: 0, y: 0, scale: 1, turn: 0, shade: 0, shown: true });
    const right = ringSpot(1, 6);
    const left = ringSpot(-1, 6);
    expect(right.x).toBeGreaterThan(0);
    expect(left.x).toBeCloseTo(-right.x);
    // The next one out is at once clearly smaller and in shade.
    expect(right.scale).toBeLessThan(0.75);
    expect(right.shade).toBeGreaterThan(0.3);
    expect(ringSpot(0.5, 6).scale).toBeLessThan(1);
    // Further round: off the screen's side, then out of sight.
    expect(ringSpot(3, 12).x).toBeCloseTo(150);
    expect(ringSpot(3, 12).shown).toBe(true);
    expect(ringSpot(4, 12).shown).toBe(false);
    expect(ringSpot(3, 6).shown).toBe(true); // a few styles stand as close as ten would
    expect(ringSpot(1, 3).x).toBeCloseTo(ringSpot(1, 10).x);
  });

  it("brings a dozen styles round, and any more in turn", () => {
    const placed = (n: number) => Array.from({ length: n }, (_, i) => ringSpot(i > n / 2 ? i - n : i, n));
    expect(placed(12).filter((spot) => spot.shown)).toHaveLength(7); // the front and three each side
    expect(ringSpot(1, 12).x).toBeCloseTo(75);
    expect(placed(16).filter((spot) => spot.shown)).toHaveLength(7);
  });

  it("opens a style's photos, up close on a tap, and goes back to the same style", async () => {
    mockGallery();
    const user = userEvent.setup();
    render(<StyleGallery onBook={() => {}} />);
    await screen.findByRole("region", { name: "Quiff" });
    await user.click(screen.getByRole("button", { name: "Photos (2)" }));
    expect(screen.getByRole("heading", { name: "Quiff" })).toBeInTheDocument();
    const grid = screen.getByRole("list", { name: "Cuts of Quiff" });
    expect(Array.from(grid.querySelectorAll("img")).map((i) => i.getAttribute("src"))).toEqual([
      "/style-photos/quiff/1.jpg",
      "/style-photos/quiff/2.jpg",
    ]);
    await user.click(within(grid).getByRole("button", { name: "See photo 2 of 2 up close" }));
    expect(within(screen.getByRole("dialog")).getByText("2 of 2")).toBeInTheDocument();
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Close" }));
    expect(screen.getByRole("button", { name: "Book this style" })).toBeInTheDocument(); // here too
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(await screen.findByRole("region", { name: "Quiff" })).toBeInTheDocument();
  });

  it("comes back from a style's photos with that style still in front", async () => {
    mockGallery();
    const user = userEvent.setup();
    render(<StyleGallery onBook={() => {}} />);
    await screen.findByRole("region", { name: "Quiff" });
    await user.click(screen.getByRole("button", { name: "Next style" }));
    await user.click(await screen.findByRole("button", { name: "Photos (1)" }));
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect((await cards())[1]).toHaveAttribute("aria-current", "true");
    expect(screen.getByRole("region", { name: "Caesar cut" })).toBeInTheDocument();
  });

  it("puts Photos and Book under the style's name, in the facts that scroll, not pinned", async () => {
    mockGallery();
    render(<StyleGallery onBook={() => {}} />);
    const facts = await screen.findByRole("region", { name: "Quiff" });
    const book = within(facts).getByRole("button", { name: "Book this style" });
    expect(within(facts).getByRole("button", { name: "Photos (2)" })).toBeInTheDocument();
    expect(book).toHaveClass("h-9", "tap"); // slim to look at, 44px to tap on a phone
    // Before the face shapes, so it's in view without scrolling.
    const shapes = within(facts).getByText("Face shapes it suits");
    expect(book.compareDocumentPosition(shapes) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("offers photos only for a style that has some", async () => {
    mockGallery();
    const user = userEvent.setup();
    render(<StyleGallery onBook={() => {}} />);
    await screen.findByRole("region", { name: "Quiff" });
    await user.click(screen.getByRole("button", { name: "Previous style" })); // round to Edgar cut
    await screen.findByRole("region", { name: "Edgar cut" });
    expect(screen.queryByRole("button", { name: /^Photos/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Book this style" })).toBeInTheDocument();
  });

  it("books the front style, with what to ask for as the note", async () => {
    mockGallery();
    const onBook = vi.fn();
    const user = userEvent.setup();
    render(<StyleGallery onBook={onBook} />);
    await user.click(await screen.findByRole("button", { name: "Book this style" }));
    expect(onBook).toHaveBeenCalledWith({ style: "Quiff", note: "Style: Quiff\nAsk for: Up and back at the front." });
  });

  const SCAN: Scan = {
    face: {
      length_to_cheek_width: 1.12,
      forehead_to_cheek_width: 0.76,
      jaw_to_cheek_width: 0.82,
      chin_to_jaw_width: 0.38,
      temple_to_cheek_width: 0.9,
      jaw_angle_deg: 146,
      chin_length_to_face_length: 0.2,
      lower_to_middle_third: 1,
      hairline: null,
      hairline_hidden: false,
    },
    hair: { texture: "wavy", current_top_inches: 2 },
    shape: "round",
  };
  const fitFor = (cut_id: string, fit: PersonalFit["fit"], more: Partial<PersonalFit> = {}): PersonalFit => ({
    cut_id,
    fit,
    reasons: [],
    cautions: [],
    holds: true,
    months_to_grow: 0,
    ...more,
  });

  it("rates the style for the client once they've scanned, and says why", async () => {
    const fetchMock = mockGallery(STYLES, [
      fitFor("quiff", "great", {
        reasons: ["your face is on the short side, so height lengthens it"],
        months_to_grow: 2,
      }),
      fitFor("caesar", "avoid", { reasons: ["a heavy fringe would shorten a shorter face"] }),
    ]);
    const onScan = vi.fn();
    const user = userEvent.setup();
    render(<StyleGallery onBook={() => {}} onScan={onScan} scan={SCAN} />);
    const facts = await screen.findByRole("region", { name: "Quiff" });
    expect(await within(facts).findByText("Great for you")).toBeInTheDocument();
    expect(within(facts).getByText("Your face is on the short side, so height lengthens it.")).toBeInTheDocument();
    expect(within(facts).getByRole("listitem", { name: "Round (your face): great" })).toHaveTextContent("You");
    expect(within(facts).getByRole("listitem", { name: "Wavy (your hair): works" })).toBeInTheDocument();
    expect(within(facts).getByText("Grow yours 2 months")).toBeInTheDocument();
    expect(within(facts).queryByRole("button", { name: /Scan your face/ })).toBeNull();
    await user.click(within(facts).getByRole("button", { name: "Scan again" }));
    expect(onScan).toHaveBeenCalled();
    // The scan goes to the server for this request alone: the measurements and the hair.
    const [, init] = fetchMock.mock.calls.find(([url]) => String(url).endsWith("/consult/fit"))!;
    expect(JSON.parse(String(init?.body))).toEqual({ face: SCAN.face, hair: SCAN.hair });

    await user.click(screen.getByRole("button", { name: "Next style" }));
    const caesar = await screen.findByRole("region", { name: "Caesar cut" });
    expect(within(caesar).getByText("Not ideal for you")).toBeInTheDocument();
    expect(within(caesar).getByText("A heavy fringe would shorten a shorter face.")).toBeInTheDocument();
  });

  it("gives a heads-up with the verdict when something works against a style", async () => {
    mockGallery(STYLES, [fitFor("quiff", "good", { cautions: ["needs thicker hair to hold its shape"] })]);
    render(<StyleGallery onBook={() => {}} scan={SCAN} />);
    const facts = await screen.findByRole("region", { name: "Quiff" });
    expect(await within(facts).findByText("Good for you")).toBeInTheDocument();
    expect(within(facts).getByText("Heads up: Needs thicker hair to hold its shape.")).toBeInTheDocument();
  });

  it("starts on the focused style, reports the one in front, and scans from it", async () => {
    mockGallery();
    const onFocus = vi.fn();
    const onScan = vi.fn();
    const user = userEvent.setup();
    render(<StyleGallery onBook={() => {}} focus="edgar" onFocus={onFocus} onScan={onScan} />);
    expect(await screen.findByRole("region", { name: "Edgar cut" })).toBeInTheDocument();
    expect((await cards())[2]).toHaveAttribute("aria-current", "true");
    await user.click(screen.getByRole("button", { name: "Next style" }));
    expect(onFocus).toHaveBeenLastCalledWith("quiff");
    await user.click(await screen.findByRole("button", { name: /Scan your face/ }));
    expect(onScan).toHaveBeenCalledWith(expect.objectContaining({ cut_id: "quiff" }));
  });

  it("says when the styles can't be loaded, and tries again", async () => {
    const fetchMock = mockGallery("fail");
    const user = userEvent.setup();
    render(<StyleGallery onBook={() => {}} />);
    await user.click(await screen.findByRole("button", { name: "Try again" }));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
