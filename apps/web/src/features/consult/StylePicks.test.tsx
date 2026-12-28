import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { FaceProfile, FaceProfileRequest } from "@/lib/api";

import { FRENCH_CROP, HAIR_READ, POMPADOUR, STYLES } from "./styleFixtures";
import { backFor, bookingNote, SLIDE_MS, StylePicks } from "./StylePicks";

const FACE: FaceProfileRequest = {
  length_to_cheek_width: 1.3,
  forehead_to_cheek_width: 0.76,
  jaw_to_cheek_width: 0.8,
  chin_to_jaw_width: 0.375,
  temple_to_cheek_width: 0.94,
  jaw_angle_deg: 134,
  chin_length_to_face_length: 0.19,
  lower_to_middle_third: 1,
  hairline: null,
  hairline_hidden: false,
};

function profile(jawLine = "soft"): FaceProfile {
  return {
    shapes: [{ shape: "oval", confidence: 0.4 }],
    regions: { jaw_line: jawLine },
    prototype_shape: "Oval",
    summary: "",
  };
}

// French crop stands in for a style with no sketch of its own, so its tile starts on the shop's photos.
vi.mock("@/lib/styleArt", async (original) => {
  const art = await original<typeof import("@/lib/styleArt")>();
  const without = new Set([...art.SKETCHED].filter((key) => key !== "textured_crop"));
  return { ...art, sketchFor: (id: string, name: string) => art.sketchFor(id, name, without) };
});

describe("StylePicks", () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  const sent = () => fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init?.body)));

  beforeEach(() => {
    fetchMock = vi.fn(async () => new Response(JSON.stringify(STYLES), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  const builder = (cut: string) => screen.findByRole("region", { name: `Build your ${cut}` });
  const choice = (group: string) =>
    within(screen.getByRole("radiogroup", { name: group }))
      .getAllByRole("radio")
      .find((r) => r.getAttribute("aria-checked") === "true")?.textContent;

  it("says what the face asks for and how well each pick suits it, counting up the first time", async () => {
    const picks = {
      asks_for: [
        { dimension: "height", label: "Height on top" },
        { dimension: "side_width", label: "Close sides" },
      ],
      picks: [
        { ...POMPADOUR, fit: "great", match: 98 },
        { ...FRENCH_CROP, fit: "good", match: 44, statement: true },
      ],
    };
    fetchMock.mockImplementation(async () => new Response(JSON.stringify(picks), { status: 200 }));
    const round = { ...profile(), shapes: [{ shape: "round", confidence: 0.5 }] };
    render(<StylePicks face={FACE} profile={round} onBook={() => {}} />);

    const build = await builder("Pompadour");
    expect(fetchMock.mock.calls[0][0]).toMatch(/\/consult\/picks$/);
    const asks = screen.getByRole("region", { name: "Your round face asks for" });
    expect(
      within(asks)
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toEqual(["Height on top", "Close sides"]);
    const cards = screen.getByRole("list", { name: "Styles for you" });
    expect(screen.getByText("Your top 2")).toBeInTheDocument();
    within(cards).getByRole("button", { name: "Pompadour, Top pick, Great match, 98%" });
    const bold = within(cards).getByRole("button", { name: "French crop, Bold option, Good match, 44%" });
    expect(within(build).getByText(/Great for you/)).toHaveTextContent("Great for you · 98%");

    // A tap finishes the reveal: every number shows as it ends.
    expect(bold).toHaveTextContent("0%");
    act(() => void bold.dispatchEvent(new Event("pointerdown", { bubbles: true })));
    expect(bold).toHaveTextContent("44%");
  });

  it("says a face with nothing to correct suits most styles", async () => {
    fetchMock.mockImplementation(
      async () => new Response(JSON.stringify({ asks_for: [], picks: [POMPADOUR] }), { status: 200 }),
    );
    render(<StylePicks face={FACE} profile={profile()} onBook={() => {}} />);
    await builder("Pompadour");
    expect(screen.getByText(/Your oval face suits most styles/)).toBeInTheDocument();
  });

  it("shows the picks as bases to choose, and builds the top one as we'd suggest", async () => {
    render(<StylePicks face={FACE} profile={profile()} onBook={() => {}} />);
    const build = await builder("French crop");
    const cards = screen.getByRole("list", { name: "Styles for you" });
    expect(within(cards).getByRole("button", { name: /French crop/ })).toHaveAttribute("aria-pressed", "true");
    // Plain reasons for the client: no principle IDs.
    expect(within(build).getByText("Bringing hair forward softens a higher or receding hairline")).toBeInTheDocument();

    expect(choice("Sides")).toBe("Fade");
    expect(choice("Fade starts")).toBe("Low");
    expect(within(build).getByText(/Low fade: close sides keep a shorter face/)).toBeInTheDocument();
    expect(screen.queryByRole("radiogroup", { name: "Back" })).toBeNull(); // a fade goes all the way round
    expect(within(build).getByText("Faded all the way round, with the sides.")).toBeInTheDocument();
    expect(choice("Top")).toBe("As pictured");
    expect(screen.queryByRole("radiogroup", { name: "Beard" })).toBeNull(); // none offered
    expect(within(build).getByText("Low fade")).toBeInTheDocument();
    expect(within(build).getByText("Every 3 weeks")).toBeInTheDocument();
  });

  it("lets the client change the sides, neckline and top, and books what they built", async () => {
    const onBook = vi.fn();
    render(<StylePicks face={FACE} profile={profile()} onBook={onBook} />);
    const build = await builder("French crop");
    const user = userEvent.setup();

    await user.click(within(build).getByRole("radio", { name: "Taper" }));
    expect(choice("Taper starts")).toBe("Mid"); // no taper recommended: mid to start
    expect(within(build).getByText("Every 4 weeks")).toBeInTheDocument();
    expect(choice("Back")).toBe("Tapered"); // a taper takes the back with it, unless asked
    await user.click(within(build).getByRole("radio", { name: "Low" }));
    await user.click(within(build).getByRole("radio", { name: "Blocked" }));
    await user.click(within(build).getByRole("radio", { name: "Shorter" }));
    expect(within(build).getByText("Low taper, blocked back")).toBeInTheDocument();

    await user.click(within(build).getByText("What to tell the barber"));
    expect(
      within(build).getByText(
        "“Short textured top pushed forward to a blunt, straight fringe. Low taper please. Block the neckline.”",
      ),
    ).toBeInTheDocument();
    await user.click(within(build).getByRole("button", { name: "Book this cut" }));
    expect(onBook).toHaveBeenCalledWith({
      style: "French crop + Low taper",
      note: [
        "Consult pick: French crop + Low taper",
        'Top: 1–2", point-cut, pushed forward to a blunt fringe at mid-forehead. (a little shorter than the spec)',
        "Sides: Low taper spec.",
        "Back: squared off straight across",
      ].join("\n"),
    });
  });

  it("offers only the backs that go with the sides", async () => {
    const onBook = vi.fn();
    render(<StylePicks face={FACE} profile={profile()} onBook={onBook} />);
    const build = await builder("French crop");
    const user = userEvent.setup();
    const backs = () =>
      within(within(build).getByRole("radiogroup", { name: "Back" }))
        .getAllByRole("radio")
        .map((r) => r.textContent);

    await user.click(within(build).getByRole("radio", { name: "Taper" }));
    expect(backs()).toEqual(["Tapered", "Grown out", "Blocked"]);
    await user.click(within(build).getByRole("radio", { name: "Grown out" }));
    expect(within(build).getByText("Mid taper, back grown out")).toBeInTheDocument();
    await user.click(within(build).getByText("What to tell the barber"));
    expect(within(build).getByText(/Taper the sides only, leave the back grown out\./)).toBeInTheDocument();
    await user.click(within(build).getByRole("radio", { name: "Low" })); // still a taper: the back stays
    expect(choice("Back")).toBe("Grown out");
    await user.click(within(build).getByRole("button", { name: "Book this cut" }));
    expect(onBook.mock.calls.at(-1)?.[0].note).toContain(
      "Back: taper on the sides only; back left grown out, cleaned up",
    );

    await user.click(within(build).getByRole("radio", { name: "Undercut" }));
    expect(backs()).toEqual(["Tapered", "Blocked"]); // an undercut's back is cut short

    await user.click(within(build).getByRole("radio", { name: /^Fade/ }));
    expect(screen.queryByRole("radiogroup", { name: "Back" })).toBeNull();
    await user.click(within(build).getByRole("button", { name: "Book this cut" }));
    expect(onBook.mock.calls.at(-1)?.[0].note).toContain("Back: faded with the sides, all the way round");
  });

  it("builds another base when the client picks it, with its own beard and cautions", async () => {
    render(<StylePicks face={FACE} profile={profile()} onBook={() => {}} />);
    await builder("French crop");
    await userEvent.click(screen.getByRole("button", { name: /Pompadour/ }));
    const build = await builder("Pompadour");
    expect(choice("Beard")).toBe("Full beard");
    expect(within(build).getByText("Heads up: needs thicker hair to hold its shape.")).toBeInTheDocument();
    expect(within(build).getByText("Grow it out about 4 months first")).toBeInTheDocument();
    expect(within(build).getByText("High fade, Full beard")).toBeInTheDocument();
  });

  it("shows a style's sketch first, then the shop's photos, labelled as a sketch", async () => {
    const photos = ["/style-photos/quiff/a.jpg"];
    const quiff = { ...FRENCH_CROP, cut_id: "quiff", cut: "Quiff", photos };
    fetchMock.mockImplementation(async () => new Response(JSON.stringify([quiff]), { status: 200 }));
    const user = userEvent.setup();
    render(<StylePicks face={FACE} profile={profile()} onBook={() => {}} />);
    const build = await builder("Quiff");
    const tile = within(screen.getByRole("list", { name: "Styles for you" })).getByRole("button", {
      name: /Quiff/,
    });
    expect(within(tile).getByAltText("Sketch of Quiff")).toHaveAttribute("src", "/style-art/quiff.webp");
    const row = within(build).getByRole("list", { name: "Photos of Quiff" });
    expect(
      within(row)
        .getAllByRole("button")
        .map((b) => b.querySelector("img")?.getAttribute("src")),
    ).toEqual(["/style-art/quiff.webp", ...photos]);
    // The pencil alone, on the site's card colour, wherever it shows.
    expect(within(tile).getByAltText("Sketch of Quiff")).toHaveClass("sketch-paper");
    expect(within(row).getAllByRole("button")[0].querySelector("img")).toHaveClass("sketch-paper");

    await user.click(within(build).getByRole("button", { name: "See the sketch of 2 up close" }));
    const viewer = screen.getByRole("dialog");
    expect(within(viewer).getByText("Sketch")).toBeInTheDocument(); // not the shop's name: it isn't a cut from the shop
  });

  it("fades a tile through its pictures, slowly", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const photos = ["/style-photos/quiff/a.jpg"];
      const quiff = { ...FRENCH_CROP, cut_id: "quiff", cut: "Quiff", photos };
      fetchMock.mockImplementation(async () => new Response(JSON.stringify([quiff]), { status: 200 }));
      render(<StylePicks face={FACE} profile={profile()} onBook={() => {}} />);
      await builder("Quiff");
      const tile = within(screen.getByRole("list", { name: "Styles for you" })).getByRole("button", {
        name: /Quiff/,
      });
      const shown = () =>
        Array.from(tile.querySelectorAll("img"))
          .find((img) => !img.closest("[aria-hidden]"))
          ?.getAttribute("src");
      expect(shown()).toBe("/style-art/quiff.webp");
      await act(() => vi.advanceTimersByTimeAsync(SLIDE_MS - 100));
      expect(shown()).toBe("/style-art/quiff.webp");
      await act(() => vi.advanceTimersByTimeAsync(200));
      expect(shown()).toBe(photos[0]);
      await act(() => vi.advanceTimersByTimeAsync(SLIDE_MS));
      expect(shown()).toBe("/style-art/quiff.webp"); // round again
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows the first photo on the tile and all of them in the builder, and a tile when there are none", async () => {
    const photos = ["/style-photos/french_crop/a.jpg", "/style-photos/french_crop/b.jpg"];
    fetchMock.mockImplementation(
      async () =>
        new Response(
          JSON.stringify([
            { ...FRENCH_CROP, photos },
            { ...POMPADOUR, cut_id: "flat_top", cut: "Flat top" },
          ]),
          { status: 200 },
        ),
    );
    render(<StylePicks face={FACE} profile={profile()} onBook={() => {}} />);
    const build = await builder("French crop");
    const cards = screen.getByRole("list", { name: "Styles for you" });
    // The first photo is the one showing; the rest wait their turn in the slideshow.
    const tileImages = within(cards).getAllByAltText("French crop cut at the shop");
    expect(tileImages.map((img) => img.getAttribute("src"))).toEqual(photos);
    expect(tileImages[0].closest("[aria-hidden]")).toBeNull();
    const row = within(build).getByRole("list", { name: "Photos of French crop" });
    expect(
      within(row)
        .getAllByRole("button")
        .map((b) => b.querySelector("img")?.getAttribute("src")),
    ).toEqual(photos);

    const flatTop = within(cards).getByRole("button", { name: /Flat top/ }); // no sketch yet
    expect(flatTop).toHaveTextContent("No photo yet");
    await userEvent.click(flatTop);
    expect(within(await builder("Flat top")).queryByRole("list", { name: /Photos of/ })).toBeNull();
  });

  it("opens the photos up close from the builder, and closes back to where it was", async () => {
    const photos = ["/style-photos/french_crop/a.jpg", "/style-photos/french_crop/b.jpg"];
    fetchMock.mockImplementation(
      async () => new Response(JSON.stringify([{ ...FRENCH_CROP, photos }, POMPADOUR]), { status: 200 }),
    );
    render(<StylePicks face={FACE} profile={profile()} onBook={() => {}} />);
    const build = await builder("French crop");
    const user = userEvent.setup();
    const second = within(build).getByRole("button", { name: "See photo 2 of 2 up close" });
    await user.click(second);

    const viewer = screen.getByRole("dialog", { name: "French crop, photos and videos" });
    expect(
      within(viewer)
        .getAllByRole("img")
        .map((img) => img.getAttribute("src")),
    ).toEqual(photos);
    expect(within(viewer).getByRole("button", { name: "Close" })).toHaveFocus();
    expect(within(viewer).getByText("2 of 2")).toBeInTheDocument();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(second).toHaveFocus();

    await user.click(second);
    await user.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("plays the picked tile's video muted on a loop, and shows its still otherwise", async () => {
    const media = [
      { kind: "video", url: "/style-photos/french_crop/v.mp4", poster: "/style-photos/french_crop/v.jpg" },
      { kind: "photo", url: "/style-photos/french_crop/a.jpg", poster: null },
    ];
    const photos = ["/style-photos/french_crop/v.jpg", "/style-photos/french_crop/a.jpg"];
    fetchMock.mockImplementation(
      async () => new Response(JSON.stringify([{ ...FRENCH_CROP, photos, media }, POMPADOUR]), { status: 200 }),
    );
    render(<StylePicks face={FACE} profile={profile()} onBook={() => {}} />);
    const build = await builder("French crop");
    const cards = screen.getByRole("list", { name: "Styles for you" });
    const video = within(cards).getByLabelText("French crop cut at the shop, video") as HTMLVideoElement;
    expect(video.tagName).toBe("VIDEO");
    expect(video).toHaveAttribute("poster", "/style-photos/french_crop/v.jpg");
    expect(video.muted && video.loop && video.autoplay).toBe(true);
    expect(video).toHaveAttribute("playsinline");

    // In the builder's row, the video shows its still; up close, it plays with a sound button.
    const user = userEvent.setup();
    await user.click(within(build).getByRole("button", { name: "See video 1 of 2 up close" }));
    const viewer = screen.getByRole("dialog");
    expect(within(viewer).getByLabelText("French crop cut at the shop, video 1").tagName).toBe("VIDEO");
    await user.click(within(viewer).getByRole("button", { name: "Turn sound on" }));
    expect((within(viewer).getByLabelText("French crop cut at the shop, video 1") as HTMLVideoElement).muted).toBe(
      false,
    );
    await user.keyboard("{Escape}");

    await user.click(within(cards).getByRole("button", { name: /Pompadour/ }));
    await builder("Pompadour");
    expect(within(cards).getAllByAltText("French crop cut at the shop")[0]).toHaveAttribute(
      "src",
      "/style-photos/french_crop/v.jpg",
    );
    expect(within(cards).queryByLabelText("French crop cut at the shop, video")).toBeNull();
  });

  it("works with a pick from an older server, which sends no photos or options", async () => {
    const { photos: _p, side_options: _s, beard_options: _b, cut_ask_for: _a, ...older } = POMPADOUR;
    const onBook = vi.fn();
    fetchMock.mockImplementation(async () => new Response(JSON.stringify([older]), { status: 200 }));
    render(<StylePicks face={FACE} profile={profile()} onBook={onBook} />);
    const build = await builder("Pompadour");
    expect(within(build).queryByRole("img")).toBeNull();
    await userEvent.click(within(build).getByRole("button", { name: "Book this cut" }));
    expect(onBook.mock.calls[0][0].style).toBe("Pompadour + High fade + Full beard");
  });

  it("re-ranks as the client answers about their hair, and a second tap clears the answer", async () => {
    render(<StylePicks face={FACE} profile={profile()} onBook={() => {}} />);
    await builder("French crop");
    expect(sent()[0]).toEqual({ face: FACE, hair: {}, preferences: { beard: "maybe" } });

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Curly" }));
    await user.click(screen.getByRole("button", { name: "Thinning" }));
    await user.click(screen.getByRole("button", { name: "Something bold" }));
    expect(sent().at(-1)).toEqual({
      face: FACE,
      hair: { texture: "curly", thinning: true },
      preferences: { beard: "maybe", look: "bold" },
    });
    expect(screen.getByText("Thinning, curly hair.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Curly" }));
    expect(sent().at(-1).hair).toEqual({ thinning: true });
  });

  it("tells the app the hair answers, and starts from earlier answers over the photo", async () => {
    const onHair = vi.fn();
    const { unmount } = render(<StylePicks face={FACE} profile={profile()} onBook={() => {}} onHair={onHair} />);
    await builder("French crop");
    await userEvent.setup().click(screen.getByRole("button", { name: "Curly" }));
    expect(onHair).toHaveBeenLastCalledWith({ texture: "curly" });
    unmount();
    fetchMock.mockClear();
    render(
      <StylePicks face={FACE} profile={profile()} hairRead={HAIR_READ} hair={{ texture: "curly" }} onBook={() => {}} />,
    );
    await builder("French crop");
    expect(sent()[0].hair.texture).toBe("curly"); // not the photo's wavy
  });

  it("opens a pick in the gallery, when the gallery has something to show of it", async () => {
    const onGallery = vi.fn();
    const { unmount } = render(<StylePicks face={FACE} profile={profile()} onBook={() => {}} onGallery={onGallery} />);
    // No sketch and no photos: the gallery doesn't list it, so no link.
    expect(within(await builder("French crop")).queryByRole("button", { name: "See it in the Gallery" })).toBeNull();
    unmount();
    const withPhoto = { ...FRENCH_CROP, photos: ["/style-photos/french_crop/1.jpg"] };
    fetchMock.mockImplementation(async () => new Response(JSON.stringify([withPhoto, POMPADOUR]), { status: 200 }));
    render(<StylePicks face={FACE} profile={profile()} onBook={() => {}} onGallery={onGallery} />);
    await userEvent
      .setup()
      .click(within(await builder("French crop")).getByRole("button", { name: "See it in the Gallery" }));
    expect(onGallery).toHaveBeenCalledWith("french_crop");
  });

  it("starts from what the photo shows, tucked away until the client wants to change it", async () => {
    render(<StylePicks face={FACE} profile={profile()} hairRead={HAIR_READ} onBook={() => {}} />);
    expect(await screen.findByText("Thick, wavy hair.")).toBeInTheDocument();
    expect(screen.getByText("About 2 inches on top now.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Wavy" })).toBeNull();
    expect(sent()[0]).toEqual({
      face: FACE,
      hair: { texture: "wavy", density: "thick", current_top_inches: 2 },
      preferences: { beard: "yes" },
    });

    await userEvent.click(screen.getByRole("button", { name: "Change" }));
    expect(screen.getByRole("button", { name: "Wavy" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText(/^Hair type/)).toHaveTextContent("Hair type · from your photo");
    await userEvent.click(screen.getByRole("button", { name: "Curly" }));
    expect(sent().at(-1).hair).toEqual({ texture: "curly", density: "thick", current_top_inches: 2 });
  });

  it("asks about the jaw only when it's angular", async () => {
    const { unmount } = render(<StylePicks face={FACE} profile={profile()} onBook={() => {}} />);
    await builder("French crop");
    expect(screen.queryByRole("group", { name: "Your jaw" })).not.toBeInTheDocument();
    unmount();

    render(<StylePicks face={FACE} profile={profile("angular")} onBook={() => {}} />);
    await userEvent.click(await screen.findByRole("button", { name: "Show it off" }));
    expect(sent().at(-1).preferences).toEqual({ beard: "maybe", jaw: "emphasize" });
  });

  it("offers a retry when the styles don't load", async () => {
    fetchMock.mockResolvedValueOnce(new Response("{}", { status: 500 }));
    render(<StylePicks face={FACE} profile={profile()} onBook={() => {}} />);
    await userEvent.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await builder("French crop")).toBeInTheDocument();
  });
});

describe("backFor", () => {
  it("asks about the back only when the sides leave it open", () => {
    expect(backFor({ kind: "fade", level: "mid" })).toEqual({
      options: ["faded"],
      fixed: "Faded all the way round, with the sides.",
    });
    expect(backFor({ kind: "fade", level: "drop" }).options).toEqual(["faded"]);
    expect(backFor({ kind: "fade", level: "burst" })).toEqual({
      options: ["natural"],
      fixed: "Left longer: a burst fade curves around the ear.",
    });
    expect(backFor({ kind: "taper", level: "low" })).toEqual({ options: ["tapered", "natural", "blocked"] });
    expect(backFor({ kind: "undercut", level: null })).toEqual({ options: ["tapered", "blocked"] });
    expect(backFor({ kind: "scissor", level: null })).toEqual({ options: ["natural", "tapered", "blocked"] });
  });
});

describe("bookingNote", () => {
  it("names the build and gives the barber the spec, within the note limit", () => {
    expect(bookingNote(POMPADOUR)).toBe(
      [
        "Consult pick: Pompadour + High fade + Full beard",
        'Top: Front 4–6" graduating to 2" at the crown.',
        "Sides: Skin up to just below the parietal ridge, blended tight through #1–#2 into the top.",
        "Back: faded with the sides, all the way round",
        'Beard: 1–2" at the chin, sides kept to ½–¾".',
      ].join("\n"),
    );
    const long = { ...POMPADOUR, barber_notes: { ...POMPADOUR.barber_notes, top: "x".repeat(600) } };
    expect(bookingNote(long).length).toBe(500);
  });
});
