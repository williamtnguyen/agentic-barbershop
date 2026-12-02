/**
 * The app's frame: full screen on phones, a centered card on larger screens.
 *
 * On phones the page itself never scrolls; only the conversation and panels inside do.
 * The page is pinned to the visible area (see lib/viewport.ts), so the header and the
 * text box stay put when the keyboard opens. viewport-fit=cover in index.html runs it edge
 * to edge, and padding keeps content clear of the notch, the home bar and, in landscape,
 * the rounded corners; with the keyboard open there's no home bar to clear.
 */
export const PAGE = [
  "fixed inset-x-0 top-[var(--app-top,0px)] flex h-[var(--app-height,100dvh)] justify-center bg-muted/50",
  "sm:static sm:h-auto sm:min-h-dvh sm:items-center sm:p-6",
].join(" ");

export const SHELL = [
  "relative h-full w-full gap-0 overflow-hidden rounded-none border-0 py-0 shadow-none",
  // The masthead pads for the notch itself, so its color runs up under it.
  "pb-[env(safe-area-inset-bottom)] in-data-[keyboard=open]:pb-0",
  "pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]",
  "sm:h-[min(52rem,calc(100dvh-3rem))] sm:max-w-xl sm:rounded-xl sm:border sm:p-0 sm:shadow-sm",
].join(" ");
