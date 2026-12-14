import { Check, Link } from "lucide-react";
import { useState } from "react";

import { ApiError, makeVisitsLink } from "@/lib/api";

/**
 * Copies a sign-in link to the client's Visits, for the owner to DM them: for clients with no
 * booking reference (they booked on Square's own page) or who've lost it.
 */
export function VisitsLinkButton({
  token,
  phone,
  onSignedOut,
}: {
  token: string;
  phone: string;
  onSignedOut: () => void;
}) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");

  async function copy() {
    try {
      const link = makeVisitsLink(token, phone);
      if (typeof ClipboardItem !== "undefined") {
        // Safari only lets the clipboard be written straight from the tap, so it gets a promise.
        await navigator.clipboard.write([new ClipboardItem({ "text/plain": link.then((l) => new Blob([l])) })]);
      } else {
        await navigator.clipboard.writeText(await link);
      }
      setState("copied");
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) onSignedOut();
      setState("failed");
    }
    setTimeout(() => setState("idle"), 2500);
  }

  return (
    <button
      type="button"
      onClick={copy}
      className="flex min-h-8 items-center gap-1.5 text-sm text-muted-foreground underline-offset-4 hover:text-foreground hover:underline pointer-coarse:min-h-11"
    >
      {state === "copied" ? <Check className="size-3.5" aria-hidden /> : <Link className="size-3.5" aria-hidden />}
      {state === "copied" ? "Link copied: DM it to them" : state === "failed" ? "Couldn't copy" : "Copy Visits link"}
    </button>
  );
}
