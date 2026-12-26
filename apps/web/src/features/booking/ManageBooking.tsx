import { ArrowLeft, CalendarClock, CheckCircle2, XCircle } from "lucide-react";
import { type FormEvent, useState } from "react";

import { Spinner } from "@/components/spinner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import {
  ApiError,
  cancelBooking,
  lookupBooking,
  type ManagedBooking,
  rescheduleBooking,
  type TimeSlot,
} from "@/lib/api";

import { formatDay, messageOf, Notice, Section, validPhone } from "./shared";
import { SlotPicker } from "./SlotPicker";

type Step = "find" | "view" | "cancel" | "move" | "done";

/**
 * Change or cancel a booking with the phone number and booking reference. `found` skips the
 * finding (Visits already knows both); `backLabel` names where the back link goes.
 */
export function ManageBooking({
  onDone,
  found = null,
  backLabel = "Book an appointment",
}: {
  onDone: () => void;
  found?: { phone: string; booking: ManagedBooking } | null;
  backLabel?: string;
}) {
  const [step, setStep] = useState<Step>(found ? "view" : "find");
  const [phone, setPhone] = useState(found?.phone ?? "");
  const [reference, setReference] = useState("");
  const [phoneTouched, setPhoneTouched] = useState(false);
  const [booking, setBooking] = useState<ManagedBooking | null>(found?.booking ?? null);
  const [time, setTime] = useState<TimeSlot | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadTimes, setReloadTimes] = useState(0);
  // When it was before a move, for the done screen.
  const [was, setWas] = useState<string | null>(null);

  async function run(action: () => Promise<ManagedBooking>, next: Step) {
    setBusy(true);
    setError(null);
    try {
      setBooking(await action());
      setStep(next);
    } catch (err) {
      setError(messageOf(err));
      if (step === "move" && err instanceof ApiError && err.status === 409) {
        setTime(null);
        setReloadTimes((n) => n + 1);
      }
    } finally {
      setBusy(false);
    }
  }

  function find(event: FormEvent) {
    event.preventDefault();
    setPhoneTouched(true);
    if (!validPhone(phone) || !reference.trim()) return;
    void run(() => lookupBooking(phone, reference.trim()), "view");
  }

  const back = (
    <button
      type="button"
      onClick={onDone}
      className="flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
    >
      <ArrowLeft className="size-4" aria-hidden />
      {backLabel}
    </button>
  );

  if (step === "done" && booking) {
    const cancelled = booking.status === "cancelled";
    // Like the booking confirmation: a quiet label, the news in big type, then the details.
    return (
      <div className="rise-in px-4 py-6">
        <p className="flex items-center gap-1.5 font-mono text-[10.5px] tracking-[0.08em] text-muted-foreground uppercase">
          {cancelled ? (
            <XCircle className="size-3.5" aria-hidden />
          ) : (
            <CheckCircle2 className="size-3.5 text-success" aria-hidden />
          )}
          {cancelled ? "Cancelled" : "Moved"}
        </p>
        <h2 className="mt-2 text-[30px] leading-[1.05] font-light tracking-[-0.035em]">
          {cancelled ? "Booking cancelled" : "Booking moved"}
        </h2>
        <p className="mt-2 text-sm text-muted-foreground">
          {cancelled ? "The time is free for someone else. Thanks for the heads-up." : "See you then."}
        </p>
        <dl className="mt-6 divide-y border-y text-sm">
          <div className="flex justify-between gap-4 py-3">
            <dt className="text-muted-foreground">Service</dt>
            <dd className="text-right">{booking.service}</dd>
          </div>
          {!cancelled && was && was !== booking.when && (
            <div className="flex justify-between gap-4 py-3">
              <dt className="text-muted-foreground">Was</dt>
              <dd className="text-right text-muted-foreground line-through decoration-foreground/30">{was}</dd>
            </div>
          )}
          <div className="flex justify-between gap-4 py-3">
            <dt className="text-muted-foreground">{cancelled ? "Was" : "Now"}</dt>
            <dd
              className={cn(
                "text-right",
                cancelled ? "text-muted-foreground line-through decoration-foreground/30" : "font-medium",
              )}
            >
              {booking.when}
            </dd>
          </div>
          <div className="flex items-center justify-between gap-4 py-3">
            <dt className="text-muted-foreground">Reference</dt>
            <dd className="font-mono text-lg tracking-widest">#{booking.reference}</dd>
          </div>
        </dl>
        {!cancelled && (
          <p className="mt-3 text-xs text-muted-foreground">Same reference as before, to change it again.</p>
        )}
        <Button variant="outline" className="mt-6 w-full" onClick={onDone}>
          Done
        </Button>
      </div>
    );
  }

  const phoneInvalid = phoneTouched && !validPhone(phone);

  return (
    <div className="space-y-7 px-4 py-5">
      {back}

      {step === "find" && (
        <Section title="Change or cancel a booking">
          <form onSubmit={find} className="space-y-4" noValidate>
            <div className="space-y-2">
              <Label htmlFor="manage-phone">Mobile number</Label>
              <Input
                id="manage-phone"
                type="tel"
                autoComplete="tel"
                inputMode="tel"
                aria-invalid={phoneInvalid}
                aria-describedby={phoneInvalid ? "manage-phone-error" : undefined}
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                onBlur={() => phone && setPhoneTouched(true)}
              />
              {phoneInvalid && (
                <p id="manage-phone-error" className="text-xs text-destructive">
                  Enter the 10-digit number you booked with.
                </p>
              )}
            </div>
            <div className="space-y-2">
              <Label htmlFor="manage-reference">Booking reference</Label>
              <Input
                id="manage-reference"
                autoComplete="off"
                autoCapitalize="characters"
                placeholder="7KQ2XD"
                className="font-mono uppercase tracking-widest"
                value={reference}
                onChange={(e) => setReference(e.target.value)}
              />
              <p className="text-xs text-muted-foreground">It's on your booking confirmation.</p>
            </div>
            {error && <Notice>{error}</Notice>}
            <Button type="submit" className="w-full" disabled={busy || !phone.trim() || !reference.trim()}>
              {busy && <Spinner />}
              {busy ? "Finding…" : "Find booking"}
            </Button>
          </form>
        </Section>
      )}

      {step !== "find" && booking && (
        <div className="rounded-2xl border px-4 py-3">
          <div className="flex items-baseline justify-between gap-3">
            <span className="font-medium">{booking.service}</span>
            <span className="font-mono text-xs text-muted-foreground">#{booking.reference}</span>
          </div>
          <p className="mt-1 flex items-center gap-1.5 text-sm text-muted-foreground">
            <CalendarClock className="size-4" aria-hidden />
            {booking.when}
          </p>
        </div>
      )}

      {step === "view" && (
        <div className="grid grid-cols-2 gap-3">
          <Button variant="outline" onClick={() => setStep("move")} disabled={!booking?.serviceId}>
            Change time
          </Button>
          <Button
            variant="outline"
            className="text-destructive hover:text-destructive"
            onClick={() => setStep("cancel")}
          >
            Cancel booking
          </Button>
        </div>
      )}

      {step === "cancel" && booking && (
        <Section title="Cancel this booking?">
          {error && <Notice>{error}</Notice>}
          <div className="grid grid-cols-2 gap-3">
            <Button variant="outline" onClick={() => setStep("view")} disabled={busy}>
              Keep it
            </Button>
            <Button
              variant="destructive"
              disabled={busy}
              onClick={() => run(() => cancelBooking(phone, booking.reference), "done")}
            >
              {busy && <Spinner />}
              {busy ? "Cancelling…" : "Yes, cancel"}
            </Button>
          </div>
        </Section>
      )}

      {step === "move" && booking?.serviceId && (
        <>
          <SlotPicker
            serviceId={booking.serviceId}
            time={time}
            onTimeChange={setTime}
            onError={setError}
            reload={reloadTimes}
            dayTitle="New day"
          />
          {error && <Notice>{error}</Notice>}
          <div className="space-y-2">
            <Button
              className="w-full"
              size="lg"
              disabled={busy || !time}
              onClick={() => {
                if (!time) return;
                setWas(booking.when);
                void run(() => rescheduleBooking(phone, booking.reference, time.start), "done");
              }}
            >
              {busy && <Spinner />}
              {busy
                ? "Moving…"
                : time
                  ? `Move to ${formatDay(time.start.slice(0, 10))} at ${time.label}`
                  : "Pick a new time"}
            </Button>
            <Button variant="ghost" className="w-full" onClick={() => setStep("view")} disabled={busy}>
              Keep the current time
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
