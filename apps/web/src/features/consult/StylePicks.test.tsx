import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { FaceProfile, FaceProfileRequest } from "@/lib/api";

import { FRENCH_CROP, POMPADOUR, STYLES } from "./styleFixtures";
import { bookingNote, StylePicks } from "./StylePicks";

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

describe("StylePicks", () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  const sent = () => fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init?.body)));

  beforeEach(() => {
    fetchMock = vi.fn(async () => new Response(JSON.stringify(STYLES), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it("shows the top pick in full and the rest as names to open", async () => {
    render(<StylePicks face={FACE} profile={profile()} onBook={() => {}} />);

    const top = await screen.findByRole("article", { name: "French crop" });
    expect(within(top).getByRole("heading", { name: "French crop" })).toBeInTheDocument();
    expect(within(top).getByText("Top pick")).toBeInTheDocument();
    expect(within(top).getByText(/Short textured top pushed forward/)).toBeInTheDocument();
    // Plain reasons for the client: no principle IDs.
    expect(within(top).getByText("Bringing hair forward softens a higher or receding hairline.")).toBeInTheDocument();
    expect(within(top).getByText(/blended #1–#2 up to #3/)).toBeInTheDocument();

    expect(screen.queryByRole("article", { name: "Pompadour" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /Pompadour/ }));
    const second = screen.getByRole("article", { name: "Pompadour" });
    expect(within(second).getByText("Heads up: needs thicker hair to hold its shape.")).toBeInTheDocument();
  });

  it("re-ranks as the client answers, and a second tap clears the answer", async () => {
    render(<StylePicks face={FACE} profile={profile()} onBook={() => {}} />);
    await screen.findByRole("article", { name: "French crop" });
    expect(sent()[0]).toEqual({ face: FACE, hair: {}, preferences: {} });

    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "Curly" }));
    await user.click(screen.getByRole("button", { name: "Thinning" }));
    await user.click(screen.getByRole("button", { name: "5+ weeks" }));
    await user.click(screen.getByRole("button", { name: "No" }));
    expect(sent().at(-1)).toEqual({
      face: FACE,
      hair: { texture: "curly", thinning: true },
      preferences: { maintenance: "low", beard: "no" },
    });
    expect(screen.getByRole("button", { name: "Curly" })).toHaveAttribute("aria-pressed", "true");

    await user.click(screen.getByRole("button", { name: "Curly" }));
    expect(sent().at(-1).hair).toEqual({ thinning: true });
  });

  it("asks about the jaw only when it's angular", async () => {
    const { unmount } = render(<StylePicks face={FACE} profile={profile()} onBook={() => {}} />);
    await screen.findByRole("article", { name: "French crop" });
    expect(screen.queryByRole("group", { name: "Your jaw" })).not.toBeInTheDocument();
    unmount();

    render(<StylePicks face={FACE} profile={profile("angular")} onBook={() => {}} />);
    await userEvent.click(await screen.findByRole("button", { name: "Show it off" }));
    expect(sent().at(-1).preferences).toEqual({ jaw: "emphasize" });
  });

  it("books the pick with the barber notes", async () => {
    const onBook = vi.fn();
    render(<StylePicks face={FACE} profile={profile()} onBook={onBook} />);
    await userEvent.click(await screen.findByRole("button", { name: "Book this" }));
    expect(onBook).toHaveBeenCalledWith({ style: "French crop + Low fade", note: bookingNote(FRENCH_CROP) });
  });

  it("offers a retry when the styles don't load", async () => {
    fetchMock.mockResolvedValueOnce(new Response("{}", { status: 500 }));
    render(<StylePicks face={FACE} profile={profile()} onBook={() => {}} />);
    await userEvent.click(await screen.findByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("article", { name: "French crop" })).toBeInTheDocument();
  });
});

describe("bookingNote", () => {
  it("names the pick and gives the barber the spec, within the note limit", () => {
    expect(bookingNote(POMPADOUR)).toBe(
      [
        "Consult pick: Pompadour + High fade + Full beard",
        'Top: Front 4–6" graduating to 2" at the crown.',
        "Sides: Skin up to just below the parietal ridge, blended tight through #1–#2 into the top.",
        'Beard: 1–2" at the chin, sides kept to ½–¾".',
      ].join("\n"),
    );
    const long = { ...POMPADOUR, barber_notes: { ...POMPADOUR.barber_notes, top: "x".repeat(600) } };
    expect(bookingNote(long).length).toBe(500);
  });
});
