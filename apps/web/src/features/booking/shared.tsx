import { AlertCircle } from "lucide-react";
import type { ReactNode } from "react";

import type { DateString } from "@/components/ui/calendar";
import { ApiError } from "@/lib/api";

const dayLabel = new Intl.DateTimeFormat(undefined, { weekday: "long", month: "short", day: "numeric" });

export function formatDay(value: DateString) {
  const [y, m, d] = value.split("-").map(Number);
  return dayLabel.format(new Date(y, m - 1, d));
}

export function validPhone(phone: string) {
  const digits = phone.replace(/\D/g, "");
  return digits.length === 10 || (digits.length === 11 && digits.startsWith("1"));
}

export function messageOf(error: unknown) {
  return error instanceof ApiError ? error.message : "Something went wrong. Try again.";
}

/**
 * One step of a flow: a small mono label (with its step number, when it's a sequence)
 * over a hairline, and on the right what's been chosen so far.
 */
export function Section({
  title,
  step,
  chosen,
  children,
  id,
}: {
  title: string;
  step?: number;
  chosen?: ReactNode;
  children: ReactNode;
  id?: string;
}) {
  return (
    <section aria-labelledby={id} className="rise-in space-y-3">
      <div className="flex items-baseline justify-between gap-3 border-b pb-2">
        <h2 id={id} className="shrink-0 font-mono text-[10.5px] tracking-[0.08em] text-muted-foreground uppercase">
          {step !== undefined && (
            <span aria-hidden className="mr-2 text-foreground">
              {step}
            </span>
          )}
          {title}
        </h2>
        {chosen && <p className="min-w-0 truncate text-sm">{chosen}</p>}
      </div>
      {children}
    </section>
  );
}

/** Instagram's direct-message link for the shop, if it has an Instagram. */
export function instagramDm(handle: string): string | null {
  return handle ? `https://ig.me/m/${encodeURIComponent(handle)}` : null;
}

/** "DM us on Instagram" as a link to the shop's DMs, when the shop has an Instagram. */
export function DmLink({ handle, className }: { handle: string; className?: string }) {
  const href = instagramDm(handle);
  if (!href) return null;
  return (
    <a href={href} target="_blank" rel="noreferrer" className={className ?? "font-medium underline underline-offset-4"}>
      DM @{handle}
    </a>
  );
}

export function Notice({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div
      role="alert"
      className="flex items-center gap-3 rounded-2xl border border-destructive/30 bg-destructive/5 px-3 py-2.5 text-sm text-destructive"
    >
      <AlertCircle className="size-4 shrink-0" aria-hidden />
      <span className="flex-1">{children}</span>
      {action}
    </div>
  );
}
