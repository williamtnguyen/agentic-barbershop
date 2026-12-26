import { afterEach, describe, expect, it } from "vitest";

import { pageOf, pathOf, tidyUrl } from "./routes";

const at = (pathname: string, hash = "") => ({ pathname, hash });

describe("routes", () => {
  afterEach(() => window.history.replaceState(null, "", "/"));

  it("reads the page from the path", () => {
    expect(pageOf(at("/"))).toBe("book");
    expect(pageOf(at("/chat"))).toBe("chat");
    expect(pageOf(at("/consult/"))).toBe("consult");
    expect(pageOf(at("/gallery"))).toBe("gallery");
    expect(pageOf(at("/visits"))).toBe("visits");
    expect(pageOf(at("/admin"))).toBe("admin");
    expect(pageOf(at("/nope"))).toBe("book");
  });

  it("still opens old hash links", () => {
    expect(pageOf(at("/", "#admin"))).toBe("admin");
    expect(pageOf(at("/", "#chat"))).toBe("chat");
    expect(pageOf(at("/chat", "#admin"))).toBe("chat"); // the path wins
  });

  it("turns an old hash link into its path, keeping the query", () => {
    window.history.replaceState(null, "", "/?ref=ig#admin");
    tidyUrl();
    expect(window.location.pathname).toBe("/admin");
    expect(window.location.search).toBe("?ref=ig");
    expect(window.location.hash).toBe("");
  });

  it("leaves a Visits sign-in link for the Visits tab to read", () => {
    window.history.replaceState(null, "", "/visits#signin=abc");
    tidyUrl();
    expect(window.location.hash).toBe("#signin=abc");
  });

  it("writes Book as the bare site", () => {
    expect(pathOf("book")).toBe("/");
    expect(pathOf("admin")).toBe("/admin");
  });
});
