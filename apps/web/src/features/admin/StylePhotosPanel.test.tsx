import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { StylePhotos } from "@/lib/api";

import { StylePhotosPanel } from "./StylePhotosPanel";

vi.mock("./shrinkPhoto", () => ({
  shrinkPhoto: async () => ({ base64: "SHRUNK", url: "blob:preview" }),
}));

function cut(id: string, name: string, more: Partial<StylePhotos> = {}): StylePhotos {
  return {
    id,
    name,
    photos: [],
    on: true,
    custom: false,
    like: null,
    edited: false,
    ask_for: `Ask for a ${name.toLowerCase()}.`,
    barber_notes: `${name} notes.`,
    effects: {},
    ...more,
  };
}

describe("StylePhotosPanel", () => {
  let styles: StylePhotos[];
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    styles = [
      cut("french_crop", "French crop", { effects: { forehead_cover: 1.5, softness: -0.5 } }),
      cut("quiff", "Quiff", { photos: [{ id: "q1", url: "/style-photos/quiff/q1.jpg" }], effects: { height: 1.5 } }),
      cut("buzz_cut", "Buzz cut", { on: false }),
    ];
    fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
      const path = new URL(input, "http://test").pathname;
      const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      if (path.endsWith("/admin/styles")) {
        if (init?.method === "POST") {
          const added = cut("custom_" + body.name.toLowerCase().replace(/\W+/g, "_"), body.name, {
            ...body,
            custom: true,
          });
          styles = [...styles, added];
          return json(added, 201);
        }
        return json({ styles });
      }
      const [, id, photoId] = path.match(/\/admin\/styles\/([^/]+)\/photos(?:\/([^/]+))?$/) ?? [];
      if (id) {
        const style = styles.find((s) => s.id === id)!;
        if (init?.method === "POST")
          style.photos = [...style.photos, { id: "new", url: `/style-photos/${id}/new.jpg` }];
        if (init?.method === "DELETE") style.photos = style.photos.filter((p) => p.id !== photoId);
        return json(style, init?.method === "POST" ? 201 : 200);
      }
      const styleId = path.split("/").at(-1)!;
      if (init?.method === "PUT") {
        styles = styles.map((s) => (s.id === styleId ? { ...s, ...body, edited: true } : s));
        return json(styles.find((s) => s.id === styleId));
      }
      if (init?.method === "DELETE") {
        const style = styles.find((s) => s.id === styleId)!;
        styles = style.custom
          ? styles.filter((s) => s.id !== styleId)
          : styles.map((s) => (s.id === styleId ? cut(s.id, "Quiff", { photos: s.photos }) : s));
        return json({ styles });
      }
      return json({ detail: "?" }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("URL", Object.assign(URL, { revokeObjectURL: vi.fn() }));
  });
  afterEach(() => vi.unstubAllGlobals());

  const names = () =>
    within(screen.getByRole("list", { name: "Styles" }))
      .getAllByRole("listitem")
      .map((li) => li.querySelector("p")?.textContent);
  const calls = (method: string) => fetchMock.mock.calls.filter(([, i]) => i?.method === method);

  it("lists every style, and filters to those off or missing a photo", async () => {
    render(<StylePhotosPanel token="tok" onSignedOut={() => {}} />);
    expect(await screen.findByText(/picks only from styles that are on: 2 of 3/)).toBeInTheDocument();
    expect(names()).toEqual(["French crop", "Quiff", "Buzz cut"]);
    expect(screen.getByText("Off, no photo yet")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("radio", { name: "Off 1" }));
    expect(names()).toEqual(["Buzz cut"]);
    await userEvent.click(screen.getByRole("radio", { name: "Missing a photo 2" }));
    expect(names()).toEqual(["French crop", "Buzz cut"]);
  });

  it("turns a style off and renames it", async () => {
    render(<StylePhotosPanel token="tok" onSignedOut={() => {}} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Edit Quiff" }));
    const editor = screen.getByRole("region", { name: "Edit Quiff" });
    expect(within(editor).getByRole("switch", { name: "On" })).toHaveAttribute("aria-checked", "true");
    expect(within(editor).getByLabelText("Height on top")).toHaveValue("1.5");

    await user.click(within(editor).getByRole("switch", { name: "On" }));
    await user.clear(within(editor).getByLabelText("Name"));
    await user.type(within(editor).getByLabelText("Name"), "Textured quiff");
    await user.click(within(editor).getByRole("button", { name: "Save" }));

    expect(await screen.findByText("Off, Edited, 1 photo")).toBeInTheDocument();
    const [, init] = calls("PUT")[0];
    expect(JSON.parse(String(init.body))).toEqual({
      on: false,
      name: "Textured quiff",
      ask_for: "Ask for a quiff.",
      barber_notes: "Quiff notes.",
      effects: { height: 1.5 },
    });
    expect(screen.getByText(/styles that are on: 1 of 3/)).toBeInTheDocument(); // buzz cut and quiff off
  });

  it("puts an edited built-in style back on a second tap", async () => {
    styles[1] = { ...styles[1], name: "Textured quiff", edited: true };
    render(<StylePhotosPanel token="tok" onSignedOut={() => {}} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Edit Textured quiff" }));
    await user.click(screen.getByRole("button", { name: "Put back as it was" }));
    expect(calls("DELETE")).toHaveLength(0); // asks first
    await user.click(screen.getByRole("button", { name: "Tap again to put it back" }));
    expect(await screen.findByRole("region", { name: "Edit Quiff" })).toBeInTheDocument();
    expect(screen.getByLabelText("Name")).toHaveValue("Quiff");
  });

  it("adds a style starting from the closest one, then deletes it", async () => {
    render(<StylePhotosPanel token="tok" onSignedOut={() => {}} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Add a style" }));
    const form = screen.getByRole("region", { name: "Add a style" });
    await user.type(within(form).getByLabelText("Name"), "Heavy fringe crop");
    await user.click(within(form).getByRole("button", { name: "Add style" }));
    expect(within(form).getByText("Pick a style to start from.")).toBeInTheDocument();

    await user.selectOptions(within(form).getByLabelText("Start from"), "french_crop");
    expect(within(form).getByLabelText("Ask for")).toHaveValue("Ask for a french crop.");
    expect(within(form).getByLabelText("Covers the forehead")).toHaveValue("1.5");
    await user.clear(within(form).getByLabelText("Ask for"));
    await user.type(within(form).getByLabelText("Ask for"), "A heavy, blunt fringe.");
    await user.click(within(form).getByRole("button", { name: "Add style" }));

    const editor = await screen.findByRole("region", { name: "Edit Heavy fringe crop" });
    expect(names()).toEqual(["French crop", "Quiff", "Buzz cut", "Heavy fringe crop"]);
    expect(JSON.parse(String(calls("POST")[0][1].body))).toEqual({
      like: "french_crop",
      on: true,
      name: "Heavy fringe crop",
      ask_for: "A heavy, blunt fringe.",
      barber_notes: "French crop notes.",
      effects: { forehead_cover: 1.5, softness: -0.5 },
    });

    await user.click(within(editor).getByRole("button", { name: "Delete this style" }));
    await user.click(within(editor).getByRole("button", { name: "Tap again to delete it and its photos" }));
    await vi.waitFor(() => expect(names()).toEqual(["French crop", "Quiff", "Buzz cut"]));
  });

  it("adds a photo only once the client's OK is ticked", async () => {
    render(<StylePhotosPanel token="tok" onSignedOut={() => {}} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Edit French crop" }));
    const editor = screen.getByRole("region", { name: "Photos of French crop" });
    const upload = within(editor).getByRole("button", { name: "Upload" });
    expect(upload).toBeDisabled();

    await user.upload(within(editor).getByLabelText("Photo file"), new File(["x"], "cut.jpg", { type: "image/jpeg" }));
    expect(await within(editor).findByAltText("The photo to add")).toHaveAttribute("src", "blob:preview");
    expect(upload).toBeDisabled(); // not without the client's OK
    await user.click(within(editor).getByRole("checkbox", { name: /The client said this photo can be shown/ }));
    await user.click(upload);

    expect(await within(editor).findByAltText("French crop, photo 1")).toBeInTheDocument();
    const [, init] = calls("POST")[0];
    expect(JSON.parse(String(init.body))).toEqual({ photo: "SHRUNK", consent: true });
  });

  it("removes a photo on a second tap", async () => {
    render(<StylePhotosPanel token="tok" onSignedOut={() => {}} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Edit Quiff" }));
    const editor = screen.getByRole("region", { name: "Photos of Quiff" });
    await user.click(within(editor).getByRole("button", { name: "Remove photo 1" }));
    expect(calls("DELETE")).toHaveLength(0); // asks first
    await user.click(within(editor).getByRole("button", { name: "Tap again to remove photo 1" }));
    expect(await screen.findAllByText("No photo yet")).toHaveLength(2); // French crop's and now Quiff's
  });
});
