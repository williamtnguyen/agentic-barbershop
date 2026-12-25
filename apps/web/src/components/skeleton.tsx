import { cn } from "@/lib/utils";

import { Spinner } from "./spinner";

/**
 * A placeholder for something still loading: a block a shade darker than the page (clearly
 * visible in light mode, where the muted colour all but vanishes), with a sheen sweeping
 * across it. Pass the size and shape in `className`.
 */
export function Skeleton({ className }: { className?: string }) {
  return (
    <div
      aria-hidden
      className={cn(
        "relative overflow-hidden rounded-full bg-foreground/[0.09] dark:bg-foreground/[0.11]",
        "motion-safe:after:absolute motion-safe:after:inset-0 motion-safe:after:animate-[sheen_1.3s_ease-in-out_infinite]",
        "motion-safe:after:bg-gradient-to-r motion-safe:after:from-transparent motion-safe:after:via-foreground/[0.09] motion-safe:after:to-transparent",
        className,
      )}
    />
  );
}

/** A spinner with words, so it's plain that something is on its way. */
export function Loading({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <p role="status" className={cn("flex items-center gap-2 text-sm text-foreground/70", className)}>
      <Spinner className="size-4" />
      {children}
    </p>
  );
}
