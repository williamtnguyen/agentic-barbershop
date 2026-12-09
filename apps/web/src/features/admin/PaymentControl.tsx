import { CheckCircle2, CircleDashed } from "lucide-react";
import { useId, useState, type FormEvent } from "react";

import { cn } from "@/lib/utils";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  ApiError,
  markPaid,
  markUnpaid,
  PAYMENT_METHODS,
  type BookingPayment,
  type PaymentMethod,
  type ScheduledBooking,
} from "@/lib/api";
import { messageOf } from "@/features/booking/shared";

export function money(cents: number) {
  return (cents / 100).toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
  });
}

/** "30", "30.5", "$30.00" -> cents; null if it isn't a positive amount. */
export function toCents(text: string): number | null {
  const cleaned = text.replace(/[$,\s]/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return null;
  const cents = Math.round(Number(cleaned) * 100);
  return cents > 0 ? cents : null;
}

const TALL = "pointer-coarse:h-11";

type Mode = "idle" | "marking" | "undoing";

/** Paid or not for one booking, and the owner's way to mark it either way. */
export function PaymentControl({
  booking,
  started,
  token,
  onChange,
  onSignedOut,
}: {
  booking: ScheduledBooking;
  /** The appointment has begun, so not being paid is worth showing. */
  started: boolean;
  token: string;
  onChange: (payment: BookingPayment | null) => void;
  onSignedOut: () => void;
}) {
  const [mode, setMode] = useState<Mode>("idle");
  const [method, setMethod] = useState<PaymentMethod>("Venmo");
  const [amount, setAmount] = useState(booking.price_cents ? (booking.price_cents / 100).toFixed(2) : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const payment = booking.payment;
  const amountId = useId();

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await action();
      setMode("idle");
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) return onSignedOut();
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  function save(event: FormEvent) {
    event.preventDefault();
    const cents = toCents(amount);
    if (cents === null) {
      setError("Enter how much they paid, like 30 or 30.00.");
      return;
    }
    void run(async () => onChange(await markPaid(token, booking.id, method, cents)));
  }

  if (payment) {
    return (
      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="inline-flex items-center gap-1.5 text-sm font-medium text-success">
            <CheckCircle2 className="size-4" aria-hidden />
            Paid {money(payment.amount_cents)} by {payment.method}
          </span>
          {payment.undoable && mode === "idle" && (
            <Button variant="ghost" size="sm" className={TALL} onClick={() => setMode("undoing")}>
              Undo
            </Button>
          )}
        </div>
        {mode === "undoing" && (
          <div className="rounded-2xl border p-3 text-sm">
            <p>Mark this unpaid? Square will show the payment as refunded.</p>
            <div className="mt-2 flex gap-2">
              <Button
                size="sm"
                variant="destructive"
                className={TALL}
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    await markUnpaid(token, booking.id);
                    onChange(null);
                  })
                }
              >
                {busy ? "Marking unpaid…" : "Mark unpaid"}
              </Button>
              <Button size="sm" variant="ghost" className={TALL} disabled={busy} onClick={() => setMode("idle")}>
                Keep it paid
              </Button>
            </div>
          </div>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </div>
    );
  }

  if (mode !== "marking") {
    return (
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {started && (
          <span className="inline-flex items-center gap-1.5 text-sm text-muted-foreground">
            <CircleDashed className="size-4" aria-hidden />
            Not paid yet
          </span>
        )}
        <Button variant="outline" size="sm" className={TALL} onClick={() => setMode("marking")}>
          Mark paid
        </Button>
      </div>
    );
  }

  return (
    <form onSubmit={save} className="space-y-3 rounded-2xl border p-3" aria-label={`Mark ${booking.client} paid`}>
      <fieldset>
        <legend className="text-sm font-medium">How did they pay?</legend>
        <div role="radiogroup" aria-label="How did they pay?" className="mt-2 flex flex-wrap gap-1.5">
          {PAYMENT_METHODS.map((m) => (
            <button
              key={m}
              type="button"
              role="radio"
              aria-checked={method === m}
              onClick={() => setMethod(m)}
              className={cn(
                "h-8 rounded-full border px-3 text-sm transition-colors pointer-coarse:h-11 pointer-coarse:px-4",
                method === m
                  ? "border-foreground bg-foreground text-background"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {m}
            </button>
          ))}
        </div>
      </fieldset>
      <div>
        <label htmlFor={amountId} className="block text-sm font-medium">
          Amount
        </label>
        <div className="relative mt-1.5">
          <span className="pointer-events-none absolute inset-y-0 left-3.5 flex items-center text-muted-foreground">
            $
          </span>
          <Input
            id={amountId}
            inputMode="decimal"
            autoComplete="off"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
            className="pl-7 tabular-nums"
            aria-invalid={error !== null && toCents(amount) === null}
          />
        </div>
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <Button type="submit" size="sm" className={TALL} disabled={busy}>
          {busy ? "Saving…" : "Mark paid"}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className={TALL}
          disabled={busy}
          onClick={() => {
            setMode("idle");
            setError(null);
          }}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}
