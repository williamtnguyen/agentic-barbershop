import { Scissors } from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";

import { Spinner } from "@/components/spinner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ApiError, type BookingResult, createBooking, getServices, type Service, type TimeSlot } from "@/lib/api";
import { cn } from "@/lib/utils";

import { ManageBooking } from "./ManageBooking";
import { formatDay, messageOf, Notice, Section, validPhone } from "./shared";
import { SlotPicker } from "./SlotPicker";

const EMPTY_FORM = { firstName: "", lastName: "", phone: "", note: "" };

/** A style picked in the consult: shown at the top, its spec goes into the barber's note. */
export interface ChosenStyle {
  style: string;
  note: string;
  /** Changes with every pick, so picking the same style again still refills the note. */
  id: number;
}

export function BookPanel({ chosen = null }: { chosen?: ChosenStyle | null }) {
  const [managing, setManaging] = useState(false);
  const [services, setServices] = useState<Service[] | null>(null);
  const [servicesError, setServicesError] = useState<string | null>(null);
  const [service, setService] = useState<Service | null>(null);
  const [time, setTime] = useState<TimeSlot | null>(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [style, setStyle] = useState<string | null>(null);
  const [phoneTouched, setPhoneTouched] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [booked, setBooked] = useState<BookingResult | null>(null);
  const [reloadTimes, setReloadTimes] = useState(0);

  const detailsRef = useRef<HTMLDivElement>(null);

  const loadServices = () => {
    setServicesError(null);
    getServices()
      .then(setServices)
      .catch((err) => setServicesError(messageOf(err)));
  };
  useEffect(loadServices, []);

  useEffect(() => {
    if (!chosen) return;
    setManaging(false);
    setBooked(null);
    setForm((f) => ({ ...f, note: chosen.note }));
    setStyle(chosen.style);
  }, [chosen]);

  useEffect(() => {
    if (time) detailsRef.current?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
  }, [time]);

  function chooseService(next: Service) {
    if (next.id === service?.id) return;
    setService(next);
    setTime(null);
    setError(null);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setPhoneTouched(true);
    if (!service || !time || !form.firstName.trim() || !validPhone(form.phone)) return;
    setSubmitting(true);
    setError(null);
    try {
      setBooked(
        await createBooking({
          serviceId: service.id,
          start: time.start,
          phone: form.phone,
          firstName: form.firstName.trim(),
          lastName: form.lastName.trim(),
          note: form.note.trim(),
        }),
      );
    } catch (err) {
      setError(messageOf(err));
      if (err instanceof ApiError && err.status === 409) {
        setTime(null);
        setReloadTimes((n) => n + 1);
      }
    } finally {
      setSubmitting(false);
    }
  }

  function startOver() {
    setBooked(null);
    setService(null);
    setTime(null);
    setForm(EMPTY_FORM);
    setStyle(null);
    setPhoneTouched(false);
    setError(null);
  }

  if (managing) {
    return <ManageBooking onDone={() => setManaging(false)} />;
  }

  if (booked) {
    return (
      <div className="rise-in px-4 py-6">
        <p className="font-mono text-[10.5px] tracking-[0.08em] text-muted-foreground uppercase">Booked</p>
        <h2 className="mt-2 text-[30px] leading-[1.05] font-light tracking-[-0.035em]">
          You're booked, {booked.client}
        </h2>
        <dl className="mt-6 divide-y border-y text-sm">
          <div className="flex justify-between gap-4 py-3">
            <dt className="text-muted-foreground">Service</dt>
            <dd className="text-right">{booked.service}</dd>
          </div>
          <div className="flex justify-between gap-4 py-3">
            <dt className="text-muted-foreground">When</dt>
            <dd className="text-right">{booked.when}</dd>
          </div>
          <div className="flex items-center justify-between gap-4 py-3">
            <dt className="text-muted-foreground">Reference</dt>
            <dd className="font-mono text-lg tracking-widest">#{booked.reference}</dd>
          </div>
        </dl>
        <p className="mt-3 text-xs text-muted-foreground">
          Keep the reference with your phone number to change or cancel online.
        </p>
        <Button variant="outline" className="mt-6 w-full" onClick={startOver}>
          Book another appointment
        </Button>
      </div>
    );
  }

  const phoneInvalid = phoneTouched && !validPhone(form.phone);
  const day = time?.start.slice(0, 10);

  return (
    <div className="space-y-8 px-4 py-5">
      {style && (
        <div className="rise-in flex items-start gap-3 rounded-[20px] border px-4 py-3">
          <Scissors className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
          <div className="min-w-0">
            <p className="font-mono text-[10.5px] tracking-[0.08em] text-muted-foreground uppercase">Your style</p>
            <p className="mt-0.5 text-sm">{style}</p>
            <p className="mt-0.5 text-xs text-muted-foreground">The cut details are in your note for the barber.</p>
          </div>
        </div>
      )}
      <Section title="Service" step={1} id="service-heading" chosen={service && `${service.name} · ${service.price}`}>
        {servicesError && (
          <Notice
            action={
              <Button variant="outline" size="sm" onClick={loadServices}>
                Try again
              </Button>
            }
          >
            {servicesError}
          </Notice>
        )}
        {!services && !servicesError && (
          <div className="divide-y overflow-hidden rounded-[20px] border" aria-label="Loading services" aria-busy>
            {[0, 1, 2].map((i) => (
              <div key={i} className="flex items-center gap-4 px-4 py-4">
                <div className="flex-1 space-y-2">
                  <div className="h-3.5 w-32 animate-pulse rounded-full bg-muted" />
                  <div className="h-2.5 w-14 animate-pulse rounded-full bg-muted" />
                </div>
                <div className="h-5 w-12 animate-pulse rounded-full bg-muted" />
              </div>
            ))}
          </div>
        )}
        {services && services.length === 0 && (
          <p className="text-sm text-muted-foreground">No services are open for online booking right now.</p>
        )}
        {services && services.length > 0 && (
          <div className="overflow-hidden rounded-[20px] border" role="radiogroup" aria-labelledby="service-heading">
            {services.map((s, i) => {
              const selected = s.id === service?.id;
              return (
                <button
                  key={s.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => chooseService(s)}
                  className={cn(
                    "flex w-full items-center gap-4 px-4 py-3.5 text-left transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset",
                    i > 0 && "border-t",
                    selected ? "bg-foreground text-background" : "hover:bg-accent",
                  )}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block">{s.name}</span>
                    <span
                      className={cn(
                        "mt-1 block font-mono text-[10.5px] tracking-[0.08em] uppercase",
                        selected ? "text-background/60" : "text-muted-foreground",
                      )}
                    >
                      {s.minutes} min
                    </span>
                    {s.description && (
                      <span
                        className={cn(
                          "mt-1.5 block text-sm",
                          selected ? "text-background/70" : "text-muted-foreground",
                        )}
                      >
                        {s.description}
                      </span>
                    )}
                  </span>
                  <span className="text-xl font-light tracking-[-0.02em] tabular-nums">{s.price}</span>
                </button>
              );
            })}
          </div>
        )}
        {!service && (
          <p className="pt-1 text-center text-sm text-muted-foreground">
            Already booked?{" "}
            <button
              type="button"
              onClick={() => setManaging(true)}
              className="text-foreground underline decoration-foreground/30 underline-offset-4 hover:decoration-foreground"
            >
              Change or cancel
            </button>
          </p>
        )}
      </Section>

      {service && (
        <SlotPicker
          key={service.id}
          serviceId={service.id}
          time={time}
          onTimeChange={setTime}
          onError={setError}
          reload={reloadTimes}
          firstStep={2}
        />
      )}

      {error && <Notice>{error}</Notice>}

      {service && day && time && (
        <div ref={detailsRef}>
          <Section title="Your details" step={4}>
            <form onSubmit={submit} className="space-y-4" noValidate>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-2">
                  <Label htmlFor="first-name">First name</Label>
                  <Input
                    id="first-name"
                    autoComplete="given-name"
                    required
                    value={form.firstName}
                    onChange={(e) => setForm({ ...form, firstName: e.target.value })}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="last-name">Last name</Label>
                  <Input
                    id="last-name"
                    autoComplete="family-name"
                    placeholder="Optional"
                    value={form.lastName}
                    onChange={(e) => setForm({ ...form, lastName: e.target.value })}
                  />
                </div>
              </div>
              <div className="space-y-2">
                <Label htmlFor="phone">Mobile number</Label>
                <Input
                  id="phone"
                  type="tel"
                  autoComplete="tel"
                  inputMode="tel"
                  required
                  aria-invalid={phoneInvalid}
                  aria-describedby={phoneInvalid ? "phone-error" : undefined}
                  value={form.phone}
                  onChange={(e) => setForm({ ...form, phone: e.target.value })}
                  onBlur={() => form.phone && setPhoneTouched(true)}
                />
                {phoneInvalid && (
                  <p id="phone-error" className="text-xs text-destructive">
                    Enter a 10-digit US number.
                  </p>
                )}
              </div>
              <div className="space-y-2">
                <Label htmlFor="note">Note for the barber · optional</Label>
                <Textarea
                  id="note"
                  rows={2}
                  maxLength={500}
                  placeholder="Low fade, keep length on top"
                  value={form.note}
                  onChange={(e) => setForm({ ...form, note: e.target.value })}
                  className="min-h-0"
                />
              </div>
              <Button
                type="submit"
                className="w-full"
                size="lg"
                disabled={submitting || !form.firstName.trim() || !form.phone.trim()}
              >
                {submitting && <Spinner />}
                {submitting ? "Booking…" : `Book ${formatDay(day)} at ${time.label}`}
              </Button>
              <p className="text-center font-mono text-[10.5px] tracking-[0.08em] text-muted-foreground uppercase">
                {service.name} · {service.minutes} min · {service.price}
              </p>
            </form>
          </Section>
        </div>
      )}
    </div>
  );
}
