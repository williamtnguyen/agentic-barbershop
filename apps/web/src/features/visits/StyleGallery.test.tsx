import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { GalleryStyle } from "@/lib/api";

import { StyleGallery } from "./StyleGallery";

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
    cut_id: "textured_crop",
    cut: "Textured crop",
    ask_for: "Short and choppy.",
    media: [{ kind: "video", url: "/style-photos/textured_crop/v.mp4", poster: "/style-photos/textured_crop/v.jpg" }],
  },
  { cut_id: "flat_top", cut: "Flat top", ask_for: "Flat and square.", media: [] },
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

describe("StyleGallery", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("shows every style as a tile: its sketch, else a photo, else its initials, with how many cuts", async () => {
    mockGallery();
    render(<StyleGallery onBook={() => {}} />);
    const grid = await screen.findByRole("list", { name: "Styles" });
    const tiles = within(grid).getAllByRole("button");
    expect(tiles.map((t) => t.textContent)).toEqual(["Quiff2 cuts", "Textured crop1 cut", "FTFlat topPhotos soon"]);
    expect(tiles[0].querySelector("img")).toHaveAttribute("src", "/style-art/quiff.webp"); // its sketch
    expect(tiles[0].querySelector("img")).toHaveClass("sketch-paper");
    expect(tiles[1].querySelector("img")).toHaveAttribute("src", "/style-photos/textured_crop/v.jpg"); // a video's still
  });

  it("opens a style's page with all its cuts, up close on a tap, and goes back", async () => {
    mockGallery();
    const user = userEvent.setup();
    render(<StyleGallery onBook={() => {}} />);
    await user.click(await screen.findByRole("button", { name: /Quiff/ }));
    expect(screen.getByRole("heading", { name: "Quiff" })).toBeInTheDocument();
    expect(screen.getByText("Up and back at the front.")).toBeInTheDocument();
    const cuts = screen.getByRole("list", { name: "Cuts of Quiff" });
    expect(Array.from(cuts.querySelectorAll("img")).map((i) => i.getAttribute("src"))).toEqual([
      "/style-photos/quiff/1.jpg",
      "/style-photos/quiff/2.jpg",
    ]);
    await user.click(within(cuts).getByRole("button", { name: "See photo 2 of 2 up close" }));
    expect(within(screen.getByRole("dialog")).getByText("2 of 2")).toBeInTheDocument();
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Close" }));

    await user.click(screen.getByRole("button", { name: "Styles" }));
    expect(await screen.findByRole("list", { name: "Styles" })).toBeInTheDocument();
  });

  it("books a style with what to ask for as the note", async () => {
    mockGallery();
    const onBook = vi.fn();
    const user = userEvent.setup();
    render(<StyleGallery onBook={onBook} />);
    await user.click(await screen.findByRole("button", { name: /Flat top/ }));
    expect(screen.getByText(/No photos of this one yet/)).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Book this style" }));
    expect(onBook).toHaveBeenCalledWith({ style: "Flat top", note: "Style: Flat top\nAsk for: Flat and square." });
  });

  it("finds a style by name once there are a few", async () => {
    const many = Array.from({ length: 8 }, (_, i) => ({ ...STYLES[2], cut_id: `s${i}`, cut: `Style ${i}` }));
    mockGallery([...STYLES, ...many]);
    const user = userEvent.setup();
    render(<StyleGallery onBook={() => {}} />);
    await user.type(await screen.findByRole("searchbox", { name: "Find a style" }), "crop");
    expect(within(screen.getByRole("list", { name: "Styles" })).getAllByRole("button")).toHaveLength(1);
    await user.clear(screen.getByRole("searchbox", { name: "Find a style" }));
    await user.type(screen.getByRole("searchbox", { name: "Find a style" }), "mullet");
    expect(screen.getByText("No style called “mullet”.")).toBeInTheDocument();
  });

  it("says when the styles can't be loaded, and tries again", async () => {
    const fetchMock = mockGallery("fail");
    const user = userEvent.setup();
    render(<StyleGallery onBook={() => {}} />);
    await user.click(await screen.findByRole("button", { name: "Try again" }));
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
