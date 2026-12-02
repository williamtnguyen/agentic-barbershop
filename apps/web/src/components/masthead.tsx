import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

const EASE = "duration-300 ease-[cubic-bezier(0.2,0.8,0.2,1)]";

/**
 * The grainy ombre (index.css) behind the whole frame: the masthead sits on it, the sheet
 * slides over it, and pulling the sheet down reveals more of it.
 */
export const STAGE = "ombre grain h-full min-h-0 gap-0";

/**
 * The brand band: the shop's name and status line on the ombre, running up under the
 * notch. While the phone keyboard is open (data-keyboard on <html>, see lib/viewport.ts)
 * it tucks in so more of the conversation shows.
 */
export function Masthead({
  title,
  status,
  actions,
  busy = false,
}: {
  title: string;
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
        <h1 className="min-w-0 truncate text-[17px] font-medium tracking-[-0.02em]">{title}</h1>
        <p className="ml-auto truncate font-mono text-[10.5px] tracking-[0.08em] uppercase opacity-90">{status}</p>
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
