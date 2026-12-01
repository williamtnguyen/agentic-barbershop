/**
 * The app's frame: full screen on phones, a centered card on larger screens.
 *
 * On phones the page runs edge to edge (viewport-fit=cover in index.html), so padding
 * keeps content clear of the notch, the home bar and, in landscape, the rounded corners.
 */
export const SHELL = [
  "relative h-dvh w-full gap-0 overflow-hidden rounded-none border-0 py-0 shadow-none",
  "pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]",
  "pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]",
  "sm:h-[min(52rem,calc(100dvh-3rem))] sm:max-w-xl sm:rounded-xl sm:border sm:p-0 sm:shadow-sm",
].join(" ");
