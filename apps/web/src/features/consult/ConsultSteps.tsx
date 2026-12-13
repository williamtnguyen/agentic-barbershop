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
      <ol className="flex items-center gap-2">
        {VIEWS.map((step, i) => {
          const current = step === view;
          const done = !current && i <= upTo;
          const dot = (
            <span
              aria-hidden
              className={cn(
                "flex size-5.5 shrink-0 items-center justify-center rounded-full text-xs tabular-nums",
                current || done ? "bg-primary font-semibold text-primary-foreground" : "border border-input",
                !current && !done && "text-muted-foreground",
              )}
            >
              {done ? <Check className="size-3" strokeWidth={3} /> : i + 1}
            </span>
          );
          const label = (
            <span
              className={cn(
                "text-[13px] whitespace-nowrap",
                current && "font-semibold",
                done && "underline underline-offset-3",
                !current && !done && "text-muted-foreground",
              )}
            >
              {VIEW_LABELS[step]}
            </span>
          );
          return (
            <Fragment key={step}>
              <li className="flex">
                {done && !locked ? (
                  <button
                    type="button"
                    onClick={() => onGo(step)}
                    className="flex min-h-9 items-center gap-1.5 rounded-md outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 pointer-coarse:min-h-11"
                  >
                    {dot}
                    {label}
                  </button>
                ) : (
                  <span
                    aria-current={current ? "step" : undefined}
                    className="flex min-h-9 items-center gap-1.5 pointer-coarse:min-h-11"
                  >
                    {dot}
                    {label}
                  </span>
                )}
              </li>
              {i < VIEWS.length - 1 && (
                <li aria-hidden className={cn("h-px min-w-3 flex-1", i < upTo ? "bg-primary" : "bg-border")} />
              )}
            </Fragment>
          );
        })}
      </ol>
    </nav>
  );
}
