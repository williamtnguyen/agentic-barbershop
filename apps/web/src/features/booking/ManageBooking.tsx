import { ArrowLeft, CalendarClock, CheckCircle2 } from "lucide-react";
import { type FormEvent, useState } from "react";

import { Spinner } from "@/components/spinner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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
    return (
      <div className="flex flex-col items-center px-6 py-12 text-center">
        <CheckCircle2 className="size-12 text-success" aria-hidden />
        <h2 className="mt-4 text-lg font-semibold">{cancelled ? "Booking cancelled" : "Booking moved"}</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {cancelled
            ? `${booking.service} on ${booking.when} is cancelled.`
            : `${booking.service} is now ${booking.when}.`}
        </p>
        {!cancelled && (
          <p className="mt-2 text-xs text-muted-foreground">Your reference is still #{booking.reference}.</p>
        )}
        <Button variant="outline" className="mt-6" onClick={onDone}>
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
              onClick={() => time && run(() => rescheduleBooking(phone, booking.reference, time.start), "done")}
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
