import { LoaderCircle } from "lucide-react";

/** A small spinner for buttons and labels while something loads. */
export function Spinner({ className = "size-4" }: { className?: string }) {
  return <LoaderCircle aria-hidden className={`${className} shrink-0 motion-safe:animate-spin`} />;
}
