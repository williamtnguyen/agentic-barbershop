import { AtSign, CheckCircle2, CircleAlert, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";

import { Spinner } from "@/components/spinner";
import { Button } from "@/components/ui/button";
import { messageOf } from "@/features/booking/shared";
import {
  ApiError,
  checkInstagram,
  connectInstagram,
  disconnectInstagram,
  getInstagramStatus,
  type InstagramCheck,
  type InstagramStatus,
} from "@/lib/api";

/**
 * The shop's Instagram connection at a glance: connected as whom, and whether Instagram still
 * accepts it (a password change or removed access in Meta ends it), with connect again or
 * disconnect. Checks with Instagram when shown.
 */
export function InstagramConnection({ token, onSignedOut }: { token: string; onSignedOut: () => void }) {
  const [status, setStatus] = useState<InstagramStatus | null>(null);
  const [check, setCheck] = useState<InstagramCheck | null>(null);
  const [busy, setBusy] = useState<"check" | "connect" | "leave" | null>(null);
  const [leaving, setLeaving] = useState(false); // asked once: tap again to disconnect
  const [error, setError] = useState<string | null>(null);

  function failed(err: unknown) {
    if (err instanceof ApiError && err.status === 401) onSignedOut();
    setError(messageOf(err));
  }

  async function recheck() {
    setBusy("check");
    setError(null);
    try {
      setCheck(await checkInstagram(token));
    } catch (err) {
      failed(err);
    } finally {
      setBusy(null);
    }
  }

  useEffect(() => {
    getInstagramStatus(token)
      .then((s) => {
        setStatus(s);
        if (s.connected) void recheck();
      })
      .catch(failed);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  async function connect() {
    setBusy("connect");
    try {
      window.location.assign(await connectInstagram(token)); // Meta sends the owner back here
    } catch (err) {
      failed(err);
      setBusy(null);
    }
  }

  async function leave() {
    if (!leaving) return setLeaving(true);
    setBusy("leave");
    try {
      setStatus(await disconnectInstagram(token));
      setCheck(null);
      setLeaving(false);
    } catch (err) {
      failed(err);
    } finally {
      setBusy(null);
    }
  }

  const broken = check?.connected && !check.working;
  return (
    <section aria-label="Instagram" className="mx-4 mb-3 space-y-3 rounded-2xl border px-3 py-3 text-sm">
      <div className="flex items-center gap-2">
        <AtSign className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <h3 className="flex-1 font-medium">Instagram</h3>
        {status?.connected && (
          <Button variant="ghost" size="sm" onClick={recheck} disabled={busy !== null} aria-label="Check again">
            {busy === "check" ? <Spinner /> : <RefreshCw />}
            Check
          </Button>
        )}
      </div>
      {!status ? (
        error ? null : (
          <p className="flex items-center gap-2 text-muted-foreground">
            <Spinner /> Checking…
          </p>
        )
      ) : !status.ready ? (
        <p className="text-muted-foreground">Not set up yet: the Meta app needs saving first (docs/INSTAGRAM.md).</p>
      ) : !status.connected ? (
        <>
          <p className="text-muted-foreground">
            Not connected. Connect once to pick from the shop's posts on the Styles tab.
          </p>
          <Button className="w-full" onClick={connect} disabled={busy !== null}>
            {busy === "connect" ? <Spinner /> : <AtSign />}
            Connect Instagram
          </Button>
        </>
      ) : (
        <>
          <p role="status" className="flex items-start gap-2">
            {broken ? (
              <CircleAlert className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />
            ) : (
              <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" aria-hidden />
            )}
            <span>
              {broken ? (
                <>
                  Connected as @{status.username}, but Instagram turned the connection down. Connect again.
                  {check?.problem && <span className="block text-xs text-muted-foreground">{check.problem}</span>}
                </>
              ) : check?.working ? (
                <>Connected as @{status.username}, and working.</>
              ) : (
                <>Connected as @{status.username}.</>
              )}
            </span>
          </p>
          <div className="flex gap-2">
            <Button
              variant={broken ? "default" : "outline"}
              className="flex-1"
              onClick={connect}
              disabled={busy !== null}
            >
              {busy === "connect" && <Spinner />}
              Connect again
            </Button>
            <Button
              variant={leaving ? "destructive" : "ghost"}
              className="flex-1"
              onClick={leave}
              disabled={busy !== null}
            >
              {leaving ? "Tap again to disconnect" : "Disconnect"}
            </Button>
          </div>
        </>
      )}
      {error && <p className="text-destructive">{error}</p>}
    </section>
  );
}
