import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { StylePhotos } from "@/lib/api";

import { StylePhotosPanel } from "./StylePhotosPanel";

vi.mock("./shrinkPhoto", () => ({
  shrinkPhoto: async () => ({ base64: "SHRUNK", url: "blob:preview" }),
}));

describe("StylePhotosPanel", () => {
  let styles: StylePhotos[];
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    styles = [
      { id: "french_crop", name: "French crop", photos: [] },
      { id: "quiff", name: "Quiff", photos: [{ id: "q1", url: "/style-photos/quiff/q1.jpg" }] },
      { id: "buzz_cut", name: "Buzz cut", photos: [] },
    ];
    fetchMock = vi.fn(async (input: string, init?: RequestInit) => {
      const path = new URL(input, "http://test").pathname;
      const [, id, photoId] = path.match(/\/admin\/styles\/([^/]+)\/photos(?:\/([^/]+))?$/) ?? [];
      if (path.endsWith("/admin/styles")) return new Response(JSON.stringify({ styles }), { status: 200 });
      const style = styles.find((s) => s.id === id)!;
      if (init?.method === "POST") style.photos = [...style.photos, { id: "new", url: `/style-photos/${id}/new.jpg` }];
      if (init?.method === "DELETE") style.photos = style.photos.filter((p) => p.id !== photoId);
      return new Response(JSON.stringify(style), { status: init?.method === "POST" ? 201 : 200 });
    });
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("URL", Object.assign(URL, { revokeObjectURL: vi.fn() }));
  });
  afterEach(() => vi.unstubAllGlobals());

  it("lists the styles missing a photo first, and filters", async () => {
    render(<StylePhotosPanel token="tok" onSignedOut={() => {}} />);
    expect(await screen.findByText(/1 of 3 styles have one/)).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "Missing a photo 2" })).toHaveAttribute("aria-checked", "true");
    const names = () =>
      within(screen.getByRole("list", { name: "Styles" }))
        .getAllByRole("listitem")
        .map((li) => li.querySelector("p")?.textContent);
    expect(names()).toEqual(["French crop", "Buzz cut"]);

    await userEvent.click(screen.getByRole("radio", { name: "Has one 1" }));
    expect(names()).toEqual(["Quiff"]);
    expect(screen.getByText("1 photo, on consult picks")).toBeInTheDocument();
  });

  it("adds a photo only once the client's OK is ticked", async () => {
    render(<StylePhotosPanel token="tok" onSignedOut={() => {}} />);
    const user = userEvent.setup();
    await user.click((await screen.findAllByRole("button", { name: "Add photo" }))[0]);
    const editor = screen.getByRole("region", { name: "Photos of French crop" });
    const upload = within(editor).getByRole("button", { name: "Upload" });
    expect(upload).toBeDisabled();

    await user.upload(within(editor).getByLabelText("Photo file"), new File(["x"], "cut.jpg", { type: "image/jpeg" }));
    expect(await within(editor).findByAltText("The photo to add")).toHaveAttribute("src", "blob:preview");
    expect(upload).toBeDisabled(); // not without the client's OK
    await user.click(within(editor).getByRole("checkbox", { name: /The client said this photo can be shown/ }));
    await user.click(upload);

    expect(await within(editor).findByAltText("French crop, photo 1")).toBeInTheDocument();
    const [, init] = fetchMock.mock.calls.find(([, i]) => i?.method === "POST")!;
    expect(JSON.parse(String(init.body))).toEqual({ photo: "SHRUNK", consent: true });
    expect(screen.getByText(/2 of 3 styles have one/)).toBeInTheDocument();
  });

  it("removes a photo on a second tap", async () => {
    render(<StylePhotosPanel token="tok" onSignedOut={() => {}} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("radio", { name: "Has one 1" }));
    await user.click(screen.getByRole("button", { name: "Manage" }));
    const editor = screen.getByRole("region", { name: "Photos of Quiff" });
    await user.click(within(editor).getByRole("button", { name: "Remove photo 1" }));
    expect(fetchMock.mock.calls.some(([, i]) => i?.method === "DELETE")).toBe(false); // asks first
    await user.click(within(editor).getByRole("button", { name: "Tap again to remove photo 1" }));
    expect(await screen.findByText(/0 of 3 styles have one/)).toBeInTheDocument();
  });
});
