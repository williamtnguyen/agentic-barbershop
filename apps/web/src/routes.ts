/** The app's pages are plain paths: / (Book), /chat, /consult, /gallery, /visits and /admin. CloudFront serves
 * the app for any path without a file extension (infra/lib/shop-stack.ts), and Vite does
 * the same locally. Links from before, like /#admin and /#chat, still open their page. */

export type Tab = "book" | "chat" | "consult" | "gallery" | "visits";
export type Page = Tab | "admin";

const PAGES: readonly Page[] = ["chat", "consult", "gallery", "visits", "admin"];

type Where = Pick<Location, "pathname" | "hash">;

/** The page a URL opens; anything unknown opens Book. */
export function pageOf(where: Where = window.location): Page {
  const path = where.pathname.replace(/\/+$/, "");
  const name = path === "" ? where.hash.slice(1) : path.slice(1);
  return PAGES.find((p) => p === name) ?? "book";
}

export function pathOf(page: Page): string {
  return page === "book" ? "/" : `/${page}`;
}

/** Turn an old hash link into its path, keeping any query, without adding a history entry.
 * A Visits sign-in link (/visits#signin=…) is left for the Visits tab to read. */
export function tidyUrl() {
  const { hash, search } = window.location;
  if (!hash || hash.startsWith("#signin=")) return;
  window.history.replaceState(null, "", pathOf(pageOf()) + search);
}

/** Show a tab's page in the address bar, without adding a history entry per tap. */
export function showTab(tab: Tab) {
  window.history.replaceState(null, "", pathOf(tab) + window.location.search);
}
