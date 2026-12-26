import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import type { StylePhotos } from "@/lib/api";

import { StylePhotosPanel } from "./StylePhotosPanel";

vi.mock("./shrinkPhoto", () => ({
  shrinkPhoto: async () => ({ base64: "SHRUNK", url: "blob:preview" }),
}));
vi.mock("./readVideo", () => ({
  readVideo: async (file: File) => ({ file, contentType: "video/quicktime", url: "blob:video", poster: "STILL" }),
}));

/** Stands in for the browser sending a video to storage. */
class FakeUpload {
  static sent: { url: string; headers: Record<string, string>; body: unknown }[] = [];
  upload = { onprogress: null as null | ((e: { lengthComputable: boolean; loaded: number; total: number }) => void) };
  onload: null | (() => void) = null;
  onerror: null | (() => void) = null;
  status = 200;
  private url = "";
  private headers: Record<string, string> = {};
  open(_method: string, url: string) {
    this.url = url;
  }
  setRequestHeader(name: string, value: string) {
    this.headers[name] = value;
  }
  send(body: unknown) {
    FakeUpload.sent.push({ url: this.url, headers: this.headers, body });
    this.upload.onprogress?.({ lengthComputable: true, loaded: 5, total: 10 });
    setTimeout(() => this.onload?.(), 0);
  }
}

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
  let deleted: { id: string; name: string }[];
  let instagram: { ready: boolean; connected: boolean; username: string | null };
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    styles = [
      cut("french_crop", "French crop", { effects: { forehead_cover: 1.5, softness: -0.5 } }),
      cut("quiff", "Quiff", { photos: [{ id: "q1", url: "/style-photos/quiff/q1.jpg" }], effects: { height: 1.5 } }),
      cut("buzz_cut", "Buzz cut", { on: false }),
    ];
    deleted = [];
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
        return json({ styles, deleted });
      }
      if (path.endsWith("/admin/instagram")) {
        if (init?.method === "DELETE") instagram = { ...instagram, connected: false, username: null };
        return json(instagram);
      }
      if (path.endsWith("/admin/instagram/connect")) {
        return json({ url: "https://www.facebook.com/v26.0/dialog/oauth?client_id=1&state=s" });
      }
      if (path.endsWith("/admin/instagram/posts")) {
        return json({
          connected: true,
          posts: [
            { id: "1001", kind: "photo", thumb: "https://cdn/ig1.jpg", permalink: null, taken_at: null, can_add: true },
            {
              id: "1003",
              kind: "video",
              thumb: "https://cdn/ig3.jpg",
              permalink: null,
              taken_at: null,
              can_add: false,
            },
          ],
          next: null,
        });
      }
      const ig = path.match(/\/admin\/styles\/([^/]+)\/instagram$/);
      if (ig) {
        const style = styles.find((s) => s.id === ig[1])!;
        style.photos = [
          ...style.photos,
          { id: "ig", url: "/style-photos/x/ig.jpg", kind: "photo", source: "instagram" },
        ];
        return json(style, 201);
      }
      const video = path.match(/\/admin\/styles\/([^/]+)\/videos(\/done)?$/);
      if (video) {
        if (!video[2]) {
          return json({
            video_id: "vid12345",
            upload_url: "https://bucket/v.mov?sig",
            headers: { "content-type": body.content_type, "cache-control": "public" },
          });
        }
        const style = styles.find((s) => s.id === video[1])!;
        style.photos = [
          ...style.photos,
          {
            id: "vid12345",
            url: "/style-photos/x/vid12345.mov",
            kind: "video",
            poster: "/style-photos/x/vid12345.jpg",
          },
        ];
        return json(style, 201);
      }
      const order = path.match(/\/admin\/styles\/([^/]+)\/photos\/order$/);
      if (order) {
        if (body.ids.includes("stale")) return json({ detail: "The photos changed since the page loaded." }, 409);
        const style = styles.find((s) => s.id === order[1])!;
        style.photos = body.ids.map((i: string) => style.photos.find((p) => p.id === i)!);
        return json(style);
      }
      const [, id, photoId] = path.match(/\/admin\/styles\/([^/]+)\/photos(?:\/([^/]+))?$/) ?? [];
      if (id) {
        const style = styles.find((s) => s.id === id)!;
        if (init?.method === "POST")
          style.photos = [...style.photos, { id: "new", url: `/style-photos/${id}/new.jpg` }];
        if (init?.method === "DELETE") style.photos = style.photos.filter((p) => p.id !== photoId);
        return json(style, init?.method === "POST" ? 201 : 200);
      }
      const reset = path.match(/\/admin\/styles\/([^/]+)\/reset$/);
      if (reset) {
        const back = deleted.find((d) => d.id === reset[1]);
        if (back) {
          deleted = deleted.filter((d) => d !== back);
          styles = [...styles, cut(back.id, back.name)];
        } else {
          styles = styles.map((s) => (s.id === reset[1] ? cut(s.id, "Quiff", { photos: s.photos }) : s));
        }
        return json({ styles, deleted });
      }
      const styleId = path.split("/").at(-1)!;
      if (init?.method === "PUT") {
        styles = styles.map((s) => (s.id === styleId ? { ...s, ...body, edited: true } : s));
        return json(styles.find((s) => s.id === styleId));
      }
      if (init?.method === "DELETE") {
        const style = styles.find((s) => s.id === styleId)!;
        styles = styles.filter((s) => s.id !== styleId);
        if (!style.custom) deleted = [...deleted, { id: style.id, name: style.name }];
        return json({ styles, deleted });
      }
      return json({ detail: "?" }, 404);
    });
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("URL", Object.assign(URL, { revokeObjectURL: vi.fn() }));
    vi.stubGlobal("XMLHttpRequest", FakeUpload);
    instagram = { ready: true, connected: true, username: "the.shop" };
    FakeUpload.sent = [];
  });
  afterEach(() => vi.unstubAllGlobals());

  const names = () =>
    within(screen.getByRole("list", { name: "Styles" }))
      .getAllByRole("listitem")
      .map((li) => li.querySelector("p")?.textContent);
  const calls = (method: string) => fetchMock.mock.calls.filter(([, i]) => i?.method === method);

  it("lists the styles that are on, and filters to those off or missing a photo", async () => {
    render(<StylePhotosPanel token="tok" onSignedOut={() => {}} />);
    expect(await screen.findByRole("radio", { name: "On 2" })).toHaveAttribute("aria-checked", "true");
    expect(names()).toEqual(["French crop", "Quiff"]);

    await userEvent.click(screen.getByRole("radio", { name: "Off 1" }));
    expect(names()).toEqual(["Buzz cut"]);
    expect(screen.getByText("Off, sketch, no photo yet")).toBeInTheDocument(); // the buzz cut has a sketch
    await userEvent.click(screen.getByRole("radio", { name: "Missing a photo 1" }));
    expect(names()).toEqual(["French crop"]);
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

    expect(await within(editor).findByRole("button", { name: "Saved" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Back to all styles" }));
    await user.click(screen.getByRole("radio", { name: "Off 2" })); // buzz cut and now quiff
    expect(screen.getByText("Off, Edited, 1 photo")).toBeInTheDocument();
    const [, init] = calls("PUT")[0];
    expect(JSON.parse(String(init.body))).toEqual({
      on: false,
      name: "Textured quiff",
      ask_for: "Ask for a quiff.",
      barber_notes: "Quiff notes.",
      effects: { height: 1.5 },
    });
  });

  it("puts an edited built-in style back on a second tap", async () => {
    styles[1] = { ...styles[1], name: "Textured quiff", edited: true };
    render(<StylePhotosPanel token="tok" onSignedOut={() => {}} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Edit Textured quiff" }));
    await user.click(screen.getByRole("button", { name: "Put back as it was" }));
    expect(calls("POST")).toHaveLength(0); // asks first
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
    expect(screen.queryByRole("list", { name: "Styles" })).toBeNull(); // just this style, on its own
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
    await vi.waitFor(() => expect(names()).toEqual(["French crop", "Quiff"]));
    expect(screen.getByRole("status")).toHaveTextContent("Deleted Heavy fringe crop.");
    expect(screen.queryByText(/Deleted styles/)).toBeNull(); // yours is gone for good
  });

  it("deletes a built-in style on a second tap, and brings it back", async () => {
    render(<StylePhotosPanel token="tok" onSignedOut={() => {}} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Edit French crop" }));
    await user.click(screen.getByRole("button", { name: "Delete this style" }));
    expect(calls("DELETE")).toHaveLength(0); // asks first
    await user.click(screen.getByRole("button", { name: "Tap again to delete it and its photos" }));

    await vi.waitFor(() => expect(names()).toEqual(["Quiff"]));
    expect(screen.getByRole("status")).toHaveTextContent("Deleted French crop. You can bring it back");
    await user.click(screen.getByText("Deleted styles 1"));
    await user.click(screen.getByRole("button", { name: "Bring back French crop" }));
    await vi.waitFor(() => expect(names()).toEqual(["Quiff", "French crop"]));
    expect(screen.queryByText(/Deleted styles/)).toBeNull();
  });

  it("finds a style by name among those on and off, and goes back to the list", async () => {
    // Like newer browsers, where scrollIntoView returns a promise: going back mustn't crash.
    Object.defineProperty(Element.prototype, "scrollIntoView", {
      value: () => Promise.resolve(),
      configurable: true,
      writable: true,
    });
    onTestFinished(() => {
      delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    });
    render(<StylePhotosPanel token="tok" onSignedOut={() => {}} />);
    const user = userEvent.setup();
    await user.type(await screen.findByRole("searchbox", { name: "Find a style" }), "cut");
    expect(names()).toEqual(["Buzz cut"]);
    expect(screen.queryByRole("radiogroup", { name: "Show" })).toBeNull();
    await user.clear(screen.getByRole("searchbox"));
    await user.type(screen.getByRole("searchbox"), "zzz");
    expect(screen.getByText("No style has that name.")).toBeInTheDocument();

    await user.clear(screen.getByRole("searchbox"));
    await user.click(screen.getByRole("button", { name: "Edit Quiff" }));
    expect(screen.getByRole("heading", { name: "Quiff" })).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Done" }));
    expect(names()).toEqual(["French crop", "Quiff"]);
  });

  it("adds a photo only once the client's OK is ticked", async () => {
    render(<StylePhotosPanel token="tok" onSignedOut={() => {}} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Edit French crop" }));
    const editor = screen.getByRole("region", { name: "Photos of French crop" });
    const upload = within(editor).getByRole("button", { name: "Upload" });
    expect(upload).toBeDisabled();

    await user.upload(
      within(editor).getByLabelText("Photo or video file"),
      new File(["x"], "cut.jpg", { type: "image/jpeg" }),
    );
    expect(await within(editor).findByAltText("The photo to add")).toHaveAttribute("src", "blob:preview");
    expect(upload).toBeDisabled(); // not without the client's OK
    await user.click(within(editor).getByRole("checkbox", { name: /The client said this can be shown/ }));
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
    await vi.waitFor(() => expect(within(editor).queryByRole("button", { name: /Remove photo/ })).toBeNull());
    await user.click(screen.getByRole("button", { name: "Back to all styles" }));
    // French crop has no photo; Quiff, its photo gone, falls back to its sketch.
    expect(screen.getByText("No photo yet")).toBeInTheDocument();
    expect(screen.getByText("Sketch, no photo yet")).toBeInTheDocument();
  });

  it("moves a photo to a new place with the keyboard, and saves the order", async () => {
    const quiff = styles.find((s) => s.id === "quiff")!;
    quiff.photos = ["q1", "q2", "q3"].map((id) => ({ id, url: `/style-photos/quiff/${id}.jpg` }));
    render(<StylePhotosPanel token="tok" onSignedOut={() => {}} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Edit Quiff" }));
    const editor = screen.getByRole("region", { name: "Photos of Quiff" });
    const row = within(editor).getByRole("list", { name: "Photos" });
    // jsdom lays nothing out: give each photo its place in the row.
    within(row)
      .getAllByRole("listitem")
      .forEach((li, i) => {
        li.getBoundingClientRect = () => new DOMRect(i * 104, 0, 96, 120);
      });
    expect(within(editor).getByText(/Hold and drag to change the order/)).toBeInTheDocument();

    within(editor).getByRole("button", { name: "Move photo 1" }).focus();
    await user.keyboard(" ");
    await user.keyboard("{ArrowRight}");
    await user.keyboard(" ");

    await vi.waitFor(() => expect(calls("PUT")).toHaveLength(1));
    const [url, init] = calls("PUT")[0];
    expect(url).toMatch(/\/admin\/styles\/quiff\/photos\/order$/);
    expect(JSON.parse(String(init.body))).toEqual({ ids: ["q2", "q1", "q3"] });
    await vi.waitFor(() =>
      expect(
        within(row)
          .getAllByRole("img")
          .map((img) => img.getAttribute("src")),
      ).toEqual(["/style-photos/quiff/q2.jpg", "/style-photos/quiff/q1.jpg", "/style-photos/quiff/q3.jpg"]),
    );
  });

  it("puts the photos back and says why when the order can't be saved", async () => {
    const quiff = styles.find((s) => s.id === "quiff")!;
    quiff.photos = ["q1", "stale"].map((id) => ({ id, url: `/style-photos/quiff/${id}.jpg` }));
    render(<StylePhotosPanel token="tok" onSignedOut={() => {}} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Edit Quiff" }));
    const editor = screen.getByRole("region", { name: "Photos of Quiff" });
    const row = within(editor).getByRole("list", { name: "Photos" });
    within(row)
      .getAllByRole("listitem")
      .forEach((li, i) => {
        li.getBoundingClientRect = () => new DOMRect(i * 104, 0, 96, 120);
      });

    within(editor).getByRole("button", { name: "Move photo 2" }).focus();
    await user.keyboard(" ");
    await user.keyboard("{ArrowLeft}");
    await user.keyboard(" ");

    expect(await within(editor).findByText(/The photos changed since the page loaded/)).toBeInTheDocument();
    expect(
      within(row)
        .getAllByRole("img")
        .map((img) => img.getAttribute("src")),
    ).toEqual(["/style-photos/quiff/q1.jpg", "/style-photos/quiff/stale.jpg"]);
  });

  it("sends a video from the phone straight to storage, with a still, once the client's OK is ticked", async () => {
    render(<StylePhotosPanel token="tok" onSignedOut={() => {}} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Edit French crop" }));
    const editor = screen.getByRole("region", { name: "Photos of French crop" });
    const clip = new File(["v"], "clip.mov", { type: "video/quicktime" });
    await user.upload(within(editor).getByLabelText("Photo or video file"), clip);
    expect(await within(editor).findByLabelText("The video to add")).toHaveAttribute("src", "blob:video");
    await user.click(within(editor).getByRole("checkbox", { name: /The client said this can be shown/ }));
    await user.click(within(editor).getByRole("button", { name: "Upload" }));

    expect(await within(editor).findByAltText("French crop, video 1")).toHaveAttribute(
      "src",
      "/style-photos/x/vid12345.jpg",
    );
    expect(FakeUpload.sent).toEqual([
      {
        url: "https://bucket/v.mov?sig",
        headers: { "content-type": "video/quicktime", "cache-control": "public" },
        body: clip,
      },
    ]);
    const done = calls("POST").find(([url]) => String(url).endsWith("/videos/done"))!;
    expect(JSON.parse(String(done[1].body))).toEqual({
      video_id: "vid12345",
      content_type: "video/quicktime",
      poster: "STILL",
      consent: true,
    });
  });

  it("brings a post over from Instagram, and dims the ones Instagram doesn't share", async () => {
    render(<StylePhotosPanel token="tok" onSignedOut={() => {}} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Edit French crop" }));
    const editor = screen.getByRole("region", { name: "Photos of French crop" });
    await user.click(within(editor).getByRole("button", { name: "From Instagram" }));
    const posts = await within(editor).findByRole("list", { name: "Instagram posts" });
    expect(within(editor).getByText("Connected as @the.shop")).toBeInTheDocument();
    expect(within(posts).getByRole("button", { name: "Instagram doesn't share this video" })).toBeDisabled();

    await user.click(within(posts).getByRole("button", { name: "Add this photo" }));
    expect(await within(posts).findByRole("button", { name: "Added photo" })).toBeDisabled();
    expect(within(editor).getByLabelText("From Instagram")).toBeInTheDocument(); // the badge on the new photo
    const [url, init] = calls("POST").find(([u]) => String(u).endsWith("/instagram"))!;
    expect(String(url)).toContain("/admin/styles/french_crop/instagram");
    expect(JSON.parse(String(init.body))).toEqual({ post_id: "1001" });
  });

  it("connects the shop's Instagram once, by sending the owner to sign in with Meta", async () => {
    instagram = { ready: true, connected: false, username: null };
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign });
    render(<StylePhotosPanel token="tok" onSignedOut={() => {}} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Edit French crop" }));
    const editor = screen.getByRole("region", { name: "Photos of French crop" });
    await user.click(within(editor).getByRole("button", { name: "From Instagram" }));
    await user.click(await within(editor).findByRole("button", { name: "Connect Instagram" }));
    expect(assign).toHaveBeenCalledWith("https://www.facebook.com/v26.0/dialog/oauth?client_id=1&state=s");
    expect(fetchMock.mock.calls.some(([u]) => String(u).endsWith("/instagram/posts"))).toBe(false);
  });

  it("says when the Meta app isn't set up, and disconnects on a second tap", async () => {
    instagram = { ready: false, connected: false, username: null };
    const { unmount } = render(<StylePhotosPanel token="tok" onSignedOut={() => {}} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Edit French crop" }));
    await user.click(screen.getByRole("button", { name: "From Instagram" }));
    expect(await screen.findByText(/the Meta app needs saving first/)).toBeInTheDocument();
    unmount();

    instagram = { ready: true, connected: true, username: "the.shop" };
    render(<StylePhotosPanel token="tok" onSignedOut={() => {}} />);
    await user.click(await screen.findByRole("button", { name: "Edit French crop" }));
    await user.click(screen.getByRole("button", { name: "From Instagram" }));
    await user.click(await screen.findByRole("button", { name: "Disconnect" }));
    await user.click(screen.getByRole("button", { name: "Tap again to disconnect" }));
    expect(await screen.findByRole("button", { name: "Connect Instagram" })).toBeInTheDocument();
  });

  it("says how connecting went, when back from Meta", async () => {
    const { unmount } = render(<StylePhotosPanel token="tok" onSignedOut={() => {}} instagram="connected" />);
    expect(await screen.findByRole("status")).toHaveTextContent("Instagram is connected.");
    unmount();
    render(<StylePhotosPanel token="tok" onSignedOut={() => {}} instagram="no-account" />);
    expect(await screen.findByRole("status")).toHaveTextContent("Add the shop's Instagram to your business portfolio");
  });
});
