import { LoaderCircle } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

/** A spinner with what's happening, announced to screen readers. */
export function Loading({ children, hint, className }: { children: ReactNode; hint?: ReactNode; className?: string }) {
  return (
    <div
      role="status"
      className={cn(
        "flex flex-col items-center gap-3 rounded-[20px] border border-dashed px-4 py-8 text-center",
        className,
      )}
    >
      <LoaderCircle className="size-7 text-primary motion-safe:animate-spin" aria-hidden />
      <div>
        <p className="text-sm font-medium">{children}</p>
        {hint && <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>}
      </div>
    </div>
  );
}
