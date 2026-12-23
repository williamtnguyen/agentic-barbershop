import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

const EASE = "duration-300 ease-[cubic-bezier(0.2,0.8,0.2,1)]";

/**
 * The grainy ombre (index.css) behind the whole frame: the masthead sits on it, the sheet
 * slides over it, and pulling the sheet down reveals more of it.
 */
export const STAGE = "ombre grain h-full min-h-0 gap-0";
/** Put on the element with STAGE, so the pull-down progress reaches the masthead. */
export const PULL_SCOPE = { "data-pull-scope": "" };

/**
 * The brand band: the shop's name and status line on the ombre, running up under the
 * notch. While the phone keyboard is open (data-keyboard on <html>, see lib/viewport.ts)
 * it tucks in so more of the conversation shows.
 */
export function Masthead({
  title,
  titleHref,
  status,
  actions,
  busy = false,
}: {
  title: string;
  /** Makes the name a link, such as back to the shop from the owner's page. */
  titleHref?: string;
  status: string;
  actions?: ReactNode;
  /** Shows a thin moving line along the bottom, e.g. while the assistant replies. */
  busy?: boolean;
}) {
  return (
    <header
      className={cn(
        "relative shrink-0 px-4 pb-7 pt-[calc(env(safe-area-inset-top)+0.875rem)]",
        `transition-[padding] ${EASE} in-data-[keyboard=open]:pb-6 in-data-[keyboard=open]:pt-[calc(env(safe-area-inset-top)+0.5rem)]`,
        "sm:pt-3.5",
      )}
    >
      <div className="flex min-h-9 items-center gap-3">
        {/* The name keeps its room (up to about half the row); the status gives way first. */}
        <h1 className="max-w-[55%] min-w-0 shrink-0 truncate text-[17px] font-medium tracking-[-0.02em]">
          {titleHref ? (
            <a href={titleHref} className="rounded-sm underline-offset-4 hover:underline pointer-coarse:py-2">
              {title}
            </a>
          ) : (
            title
          )}
        </h1>
        <Status text={status} />
        {actions}
      </div>
      <div
        aria-hidden
        className={cn(
          "absolute inset-x-0 bottom-4 h-px bg-white/70 transition-opacity",
          busy ? "animate-pulse opacity-100" : "opacity-0",
        )}
      />
    </header>
  );
}

/**
 * The status line. Anything after its first " · " (like the hours) folds away while the
 * pull-down sheet is open, since the shop card shows it, and the rest slides over.
 */
function Status({ text }: { text: string }) {
  const [lead, ...rest] = text.split(" · ");
  return (
    <p className="ml-auto flex min-w-0 font-mono text-[10.5px] tracking-[0.08em] whitespace-nowrap uppercase opacity-90">
      {/* Short of room, the details after the dot shorten first, so "Open" stays whole. */}
      <span className={rest.length > 0 ? "shrink-0" : "min-w-0 truncate"}>{lead}</span>
      {/* Non-breaking spaces: a plain leading space would vanish at the start of the span. */}
      {rest.length > 0 && <span className="pull-collapse min-w-0 truncate">{`\u00a0·\u00a0${rest.join(" · ")}`}</span>}
    </p>
  );
}

/** The white sheet that slides up over the band, holding everything below it. */
export function Sheet({ children }: { children: ReactNode }) {
  return (
    <div className="relative z-10 -mt-4 flex min-h-0 flex-1 flex-col rounded-t-[20px] bg-background pt-2 text-foreground">
      {children}
    </div>
  );
}

/** The big, light line at the top of the sheet. Folds away while the keyboard is open. */
export function Headline({ children }: { children: ReactNode }) {
  return (
    <div
      className={`grid grid-rows-[1fr] transition-[grid-template-rows,opacity] ${EASE} in-data-[keyboard=open]:grid-rows-[0fr] in-data-[keyboard=open]:opacity-0`}
    >
      <p
        aria-hidden
        className="overflow-hidden px-4 pt-2 text-[30px] leading-[1.05] font-light tracking-[-0.035em] text-muted-foreground/55"
      >
        {children}
      </p>
    </div>
  );
}
