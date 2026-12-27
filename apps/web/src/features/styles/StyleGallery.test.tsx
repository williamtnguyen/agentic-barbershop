import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { GalleryStyle } from "@/lib/api";

import { CARD_MS, ringSpot, StyleGallery } from "./StyleGallery";

const photo = (cut: string, n: number) => ({
  kind: "photo" as const,
  url: `/style-photos/${cut}/${n}.jpg`,
  poster: null,
});
const STYLES: GalleryStyle[] = [
  {
    cut_id: "quiff",
    cut: "Quiff",
    ask_for: "Up and back at the front.",
    media: [photo("quiff", 1), photo("quiff", 2)],
  },
  {
    cut_id: "caesar", // no sketch: starts on its video
    cut: "Caesar cut",
    ask_for: "Short, forward, lined up.",
    media: [{ kind: "video", url: "/style-photos/caesar/v.mp4", poster: "/style-photos/caesar/v.jpg" }],
  },
  { cut_id: "edgar", cut: "Edgar cut", ask_for: "Blunt fringe.", media: [] }, // a sketch, no photos yet
  { cut_id: "flat_top", cut: "Flat top", ask_for: "Flat and square.", media: [] }, // nothing to show
];

function mockGallery(styles: GalleryStyle[] | "fail" = STYLES) {
  const fetchMock = vi.fn(async (input: string) => {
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

describe("StyleGallery", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("shows each style with something to show as a card, the first in front", async () => {
    mockGallery();
    render(<StyleGallery onBook={() => {}} />);
    const all = await cards();
    expect(all.map((c) => c.querySelector("h3")?.textContent)).toEqual(["Quiff", "Caesar cut", "Edgar cut"]); // no Flat top
    expect(all[0]).toHaveAttribute("aria-current", "true");
    expect(showing(all[0])).toBe("/style-art/quiff.webp"); // its sketch first
    expect(all[0].querySelector("img")).toHaveClass("sketch-paper");
    expect(all[2]).toHaveTextContent("Photos soon");
    expect(screen.getByRole("group", { name: "Go to a style" })).toHaveTextContent("QuiffCaesar cutEdgar cut");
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

  it("jumps to a style from its name", async () => {
    mockGallery();
    const user = userEvent.setup();
    render(<StyleGallery onBook={() => {}} />);
    await cards();
    await user.click(screen.getByRole("button", { name: "Edgar cut" }));
    expect((await cards())[2]).toHaveAttribute("aria-current", "true");
    expect(screen.getByRole("button", { name: "Edgar cut" })).toHaveAttribute("aria-pressed", "true");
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

  it("turns at most two styles for one swipe, however hard", async () => {
    const many = ["quiff", "curtains", "edgar", "pompadour", "mod_cut", "wolf_cut", "brush_back"].map((id) => ({
      cut_id: id,
      cut: id,
      ask_for: "",
      media: [],
    }));
    mockGallery(many);
    render(<StyleGallery onBook={() => {}} />);
    const ring = await screen.findByRole("list", { name: "Styles" });
    fireEvent.pointerDown(ring, { button: 0, clientX: 300, pointerId: 1 });
    for (let x = 280; x > -3000; x -= 400) fireEvent.pointerMove(ring, { clientX: x, pointerId: 1 });
    fireEvent.pointerUp(ring, { pointerId: 1 });
    expect(screen.getByRole("button", { name: "edgar", pressed: true })).toBeInTheDocument();
  });

  it("makes the cards pictures to tap, not buttons or links to focus", async () => {
    mockGallery();
    render(<StyleGallery onBook={() => {}} />);
    const [quiff, crop] = await cards();
    expect(
      within(quiff)
        .getAllByRole("button")
        .map((b) => b.getAttribute("aria-label")),
    ).toEqual(["See all cuts of Quiff", "Book Quiff"]);
    for (const b of within(crop).queryAllByRole("button")) expect(b.closest("[inert]")).not.toBeNull(); // out of reach
    expect(quiff.querySelector("[tabindex], a")).toBeNull();
    for (const img of quiff.querySelectorAll("img")) expect(img).toHaveAttribute("draggable", "false");
  });

  it("shows only the front card's buttons", async () => {
    mockGallery();
    render(<StyleGallery onBook={() => {}} />);
    await cards();
    expect(screen.getByRole("button", { name: "Book Quiff" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Book Edgar cut" }).parentElement).toHaveClass("invisible");
  });

  it("lays the cards round a roundabout: smaller, higher and turned away going round the back", () => {
    expect(ringSpot(0, 6)).toMatchObject({ x: 0, y: -0, scale: 1, turn: 0, shown: true });
    const right = ringSpot(1, 6);
    const left = ringSpot(-1, 6);
    expect(right.x).toBeGreaterThan(0);
    expect(left.x).toBeCloseTo(-right.x);
    expect(right.scale).toBeLessThan(1);
    const back = ringSpot(3, 6);
    expect(back.x).toBeCloseTo(0);
    expect(back.scale).toBeLessThan(ringSpot(2, 6).scale);
    expect(back.y).toBeLessThan(ringSpot(2, 6).y); // higher up
    expect(ringSpot(4, 12).shown).toBe(false); // past the back: out of sight
  });

  it("opens a style's page with all its cuts, up close on a tap, and goes back", async () => {
    mockGallery();
    const user = userEvent.setup();
    render(<StyleGallery onBook={() => {}} />);
    await user.click(await screen.findByRole("button", { name: "See all cuts of Quiff" }));
    expect(screen.getByRole("heading", { name: "Quiff" })).toBeInTheDocument();
    expect(screen.getByText("Up and back at the front.")).toBeInTheDocument();
    const grid = screen.getByRole("list", { name: "Cuts of Quiff" });
    expect(Array.from(grid.querySelectorAll("img")).map((i) => i.getAttribute("src"))).toEqual([
      "/style-photos/quiff/1.jpg",
      "/style-photos/quiff/2.jpg",
    ]);
    await user.click(within(grid).getByRole("button", { name: "See photo 2 of 2 up close" }));
    expect(within(screen.getByRole("dialog")).getByText("2 of 2")).toBeInTheDocument();
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Close" }));
    await user.click(screen.getByRole("button", { name: "Styles" }));
    expect(await screen.findByRole("list", { name: "Styles" })).toBeInTheDocument();
  });

  it("books a style from its card, with what to ask for as the note", async () => {
    mockGallery();
    const onBook = vi.fn();
    const user = userEvent.setup();
    render(<StyleGallery onBook={onBook} />);
    await user.click(await screen.findByRole("button", { name: "Book Quiff" }));
    expect(onBook).toHaveBeenCalledWith({ style: "Quiff", note: "Style: Quiff\nAsk for: Up and back at the front." });
  });

  it("says when the styles can't be loaded, and tries again", async () => {
    const fetchMock = mockGallery("fail");
    const user = userEvent.setup();
    render(<StyleGallery onBook={() => {}} />);
    await user.click(await screen.findByRole("button", { name: "Try again" }));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
