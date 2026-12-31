import { Check, Copy, KeyRound } from "lucide-react";
import { useEffect, useState } from "react";

import { Spinner } from "@/components/spinner";
import { Button } from "@/components/ui/button";
import { messageOf } from "@/features/booking/shared";
import {
  ApiError,
  getPaymentsApiKey,
  makePaymentsApiKey,
  type PaymentsApiKey as KeyStatus,
  revokePaymentsApiKey,
} from "@/lib/api";

const made = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });

/**
 * The key the owner's assistant uses to mark Venmo, Zelle and Apple Cash payments
 * (docs/PAYMENTS_API.md): make one (shown once), replace it, or revoke it. The key can only
 * list unpaid cuts and mark or undo payments.
 */
export function PaymentsApiKey({ token, onSignedOut }: { token: string; onSignedOut: () => void }) {
  const [status, setStatus] = useState<KeyStatus | null>(null);
  const [fresh, setFresh] = useState<string | null>(null); // the new key, until they leave
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState<"make" | "revoke" | null>(null);
  const [revoking, setRevoking] = useState(false); // asked once: tap again to revoke
  const [error, setError] = useState<string | null>(null);

  function failed(err: unknown) {
    if (err instanceof ApiError && err.status === 401) onSignedOut();
    setError(messageOf(err));
  }

  useEffect(() => {
    getPaymentsApiKey(token).then(setStatus).catch(failed);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  async function make() {
    setBusy("make");
    setError(null);
    try {
      const { key, ...info } = await makePaymentsApiKey(token);
      setStatus(info);
      setFresh(key);
      setCopied(false);
      setRevoking(false);
    } catch (err) {
      failed(err);
    } finally {
      setBusy(null);
    }
  }

  async function revoke() {
    if (!revoking) return setRevoking(true);
    setBusy("revoke");
    try {
      setStatus(await revokePaymentsApiKey(token));
      setFresh(null);
      setRevoking(false);
    } catch (err) {
      failed(err);
    } finally {
      setBusy(null);
    }
  }

  async function copy() {
    if (!fresh) return;
    try {
      await navigator.clipboard.writeText(fresh);
      setCopied(true);
    } catch {
      setError("Couldn't copy. Select the key and copy it.");
    }
  }

  return (
    <section aria-label="Payments key" className="mx-4 mb-3 space-y-3 rounded-2xl border px-3 py-3 text-sm">
      <div className="flex items-center gap-2">
        <KeyRound className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <h3 className="flex-1 font-medium">Assistant payments key</h3>
      </div>
      {!status ? (
        error ? null : (
          <p className="flex items-center gap-2 text-muted-foreground">
            <Spinner /> Checking…
          </p>
        )
      ) : (
        <>
          <p className="text-muted-foreground">
            {status.active
              ? `On: key ending ${status.hint}${status.created ? `, made ${made(status.created)}` : ""}.`
              : "Off."}{" "}
            Lets your assistant list unpaid cuts and mark Venmo, Zelle, Apple Cash or cash payments. It can't do
            anything else.
          </p>
          {fresh && (
            <div className="space-y-2 rounded-xl bg-muted p-2">
              <p className="font-medium">Save this key now: it won't be shown again.</p>
              <code className="block break-all select-all text-xs" aria-label="New key">
                {fresh}
              </code>
              <Button variant="outline" className="w-full" onClick={copy}>
                {copied ? <Check /> : <Copy />}
                {copied ? "Copied" : "Copy key"}
              </Button>
            </div>
          )}
          <div className="flex gap-2">
            <Button
              variant={status.active ? "outline" : "default"}
              className="flex-1"
              onClick={make}
              disabled={busy !== null}
            >
              {busy === "make" && <Spinner />}
              {status.active ? "Make a new key" : "Make a key"}
            </Button>
            {status.active && (
              <Button
                variant={revoking ? "destructive" : "ghost"}
                className="flex-1"
                onClick={revoke}
                disabled={busy !== null}
              >
                {busy === "revoke" && <Spinner />}
                {revoking ? "Tap again to revoke" : "Revoke"}
              </Button>
            )}
          </div>
        </>
      )}
      {error && <p className="text-destructive">{error}</p>}
    </section>
  );
}
