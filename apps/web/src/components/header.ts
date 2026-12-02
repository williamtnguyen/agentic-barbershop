/**
 * The app header: frosted glass with a soft shadow, lifted above the content. While the
 * phone keyboard is open (data-keyboard on <html>, see lib/viewport.ts) it tucks in, so
 * more of the conversation shows; everything eases between the two sizes.
 */
const EASE = "duration-300 ease-[cubic-bezier(0.2,0.8,0.2,1)]";

export const HEADER = {
  bar: `frosted relative z-10 px-4 pt-3 pb-3 shadow-[0_1px_0_var(--border),var(--shadow-floating)] transition-[padding] ${EASE} in-data-[keyboard=open]:pt-2 in-data-[keyboard=open]:pb-2`,
  avatar: `size-10 transition-[width,height] ${EASE} in-data-[keyboard=open]:size-8`,
  /** Wraps a line that folds away while the keyboard is open. */
  fold: `grid grid-rows-[1fr] transition-[grid-template-rows,opacity] ${EASE} in-data-[keyboard=open]:grid-rows-[0fr] in-data-[keyboard=open]:opacity-0`,
  tabs: `mt-3 w-full transition-[margin,height] ${EASE} in-data-[keyboard=open]:mt-2 in-data-[keyboard=open]:h-9`,
};
