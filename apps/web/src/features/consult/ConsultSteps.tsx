import { Check } from "lucide-react";
import { Fragment } from "react";

import { cn } from "@/lib/utils";

/** The consult's three steps, in order. */
export type ConsultView = "scan" | "face" | "styles";
export const VIEWS: readonly ConsultView[] = ["scan", "face", "styles"];
export const VIEW_LABELS: Record<ConsultView, string> = { scan: "Scan", face: "Your face", styles: "Styles" };

export const stepIndex = (view: ConsultView) => VIEWS.indexOf(view);

/**
 * The step bar: where the client is, and every step they've reached, which they can tap to go
 * back or forward. `locked` while the camera is on, so a scan can't be left half done.
 *
 * The current step is a filled pill; a step they can go to is green, with a check and a green
 * underline; one not reached yet is a faint outline. The line between two steps turns green
 * once both are reached.
 */
export function ConsultSteps({
  view,
  reached,
  locked = false,
  onGo,
}: {
  view: ConsultView;
  reached: ConsultView;
  locked?: boolean;
  onGo: (view: ConsultView) => void;
}) {
  const upTo = stepIndex(reached);
  return (
    <nav aria-label="Consult steps">
      <ol className="flex items-center gap-1.5">
        {VIEWS.map((step, i) => {
          const current = step === view;
          const done = !current && i <= upTo;
          const canGo = done && !locked;
          const dot = (
            <span
              aria-hidden
              className={cn(
                "flex size-5.5 shrink-0 items-center justify-center rounded-full text-xs font-semibold tabular-nums",
                current && "bg-background text-foreground",
                done && "bg-success text-background",
                !current && !done && "border border-dashed border-muted-foreground/50 text-muted-foreground",
              )}
            >
              {done ? <Check className="size-3" strokeWidth={3.5} /> : i + 1}
            </span>
          );
          const label = (
            <span
              className={cn(
                "text-[13px] whitespace-nowrap",
                current && "font-semibold",
                canGo && "underline decoration-success decoration-2 underline-offset-4",
                !current && !done && "text-muted-foreground",
              )}
            >
              {VIEW_LABELS[step]}
            </span>
          );
          return (
            <Fragment key={step}>
              <li className="flex">
                {canGo ? (
                  <button
                    type="button"
                    onClick={() => onGo(step)}
                    className="-mx-1 flex min-h-9 items-center gap-1.5 rounded-full px-1 outline-none transition-colors hover:bg-success/10 focus-visible:ring-[3px] focus-visible:ring-ring/50 pointer-coarse:min-h-11"
                  >
                    {dot}
                    {label}
                  </button>
                ) : (
                  <span
                    aria-current={current ? "step" : undefined}
                    className={cn(
                      "flex min-h-9 items-center gap-1.5 pointer-coarse:min-h-11",
                      // here: a filled pill round the dot and the name
                      current &&
                        "my-auto min-h-8 rounded-full bg-foreground py-1 pr-3 pl-1 text-background pointer-coarse:min-h-8",
                      done && "opacity-60", // reached, but the camera's on
                    )}
                  >
                    {dot}
                    {label}
                  </span>
                )}
              </li>
              {i < VIEWS.length - 1 && (
                <li
                  aria-hidden
                  className={cn("h-0.5 min-w-3 flex-1 rounded-full", i < upTo ? "bg-success" : "bg-border")}
                />
              )}
            </Fragment>
          );
        })}
      </ol>
    </nav>
  );
}
