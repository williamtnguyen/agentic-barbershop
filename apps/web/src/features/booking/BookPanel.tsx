import { Scissors } from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";

import { Spinner } from "@/components/spinner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  ApiError,
  type BookingResult,
  createBooking,
  getNextOpenings,
  bookingNeedsCode,
  getServices,
  sendBookingCode,
  type NextOpening,
  type Service,
  type TimeSlot,
} from "@/lib/api";
import { config } from "@/config";
import { cn } from "@/lib/utils";

import { ManageBooking } from "./ManageBooking";
import { DmLink, formatDay, messageOf, Notice, Section, validPhone } from "./shared";
import { SlotPicker } from "./SlotPicker";

const EMPTY_FORM = { firstName: "", lastName: "", phone: "", note: "", texts: false };

/** "2026-11-19T13:30" → "1:30 PM", the same label the time picker shows. */
function clockLabel(start: string) {
  const [h, m] = start.slice(11, 16).split(":").map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

function weekLeft(count: number) {
  if (count === 0) return "Booked up this week";
  return `${count} left this week`;
}

function WeekLeft({ opening }: { opening: NextOpening | undefined }) {
  if (!opening) return null;
  // Short, to stay on one line beside the length; the hero above spells out "this week".
  return <> · {opening.openingsThisWeek === 0 ? "Booked up" : `${opening.openingsThisWeek} left`}</>;
}

/**
 * The soonest anyone can get in, for the chosen service (or the shop's first one), with
 * how full the week is and a one-tap way to take it. Hidden if it can't be loaded: the
 * steps below still work.
 */
function SoonestOpening({
  service,
  opening,
  taken,
  onTake,
}: {
  service: Service | undefined;
  opening: NextOpening | undefined | null;
  taken: boolean;
  onTake: () => void;
}) {
  if (opening === null || !service) {
    return (
      <div className="space-y-2.5" aria-label="Loading the soonest opening" aria-busy>
        <div className="h-2.5 w-24 animate-pulse rounded-full bg-muted" />
        <div className="h-7 w-52 animate-pulse rounded-full bg-muted" />
        <div className="h-3 w-40 animate-pulse rounded-full bg-muted" />
      </div>
    );
  }
  if (!opening) return null;
  return (
    <section aria-labelledby="soonest-heading" className="rise-in">
      <h2 id="soonest-heading" className="font-mono text-[10.5px] tracking-[0.08em] text-muted-foreground uppercase">
        Soonest opening
      </h2>
      <p className="mt-1.5 text-[30px] leading-[1.05] font-light tracking-[-0.035em]">
        {opening.label ?? "Fully booked"}
      </p>
      <div className="mt-2 flex items-center justify-between gap-3">
        <p className="min-w-0 truncate text-sm text-muted-foreground">
          {service.name} · {opening.label ? weekLeft(opening.openingsThisWeek) : "Nothing open in the next month"}
        </p>
        {opening.start && !taken && (
          <Button size="sm" className="shrink-0 rounded-full" onClick={onTake}>
            Book it
          </Button>
        )}
      </div>
    </section>
  );
}

/**
 * A style picked in the consult, or a past visit booked again: shown at the top, its spec
 * goes into the barber's note.
 */
export interface ChosenStyle {
  style: string;
  note: string;
  /** Changes with every pick, so picking the same style again still refills the note. */
  id: number;
  /** Picks this service too (booking a past visit again). */
  serviceId?: string | null;
  /** The banner's label; "Your style" when not set. */
  heading?: string;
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
  /** Set once a code is texted: the client types it in to confirm the booking. */
  const [verify, setVerify] = useState<{ token: string; code: string } | null>(null);
  const [sendingCode, setSendingCode] = useState(false);
  /** Booking needs a texted code (texting is on): known up front, so the form can say so. */
  const [needsCode, setNeedsCode] = useState(false);
  useEffect(() => {
    bookingNeedsCode()
      .then(setNeedsCode)
      .catch(() => {}); // unknown: the plain wording, and the code step still appears if needed
  }, []);
  /** A wrong or expired code: shown under the code field, where the client is looking. */
  const [codeError, setCodeError] = useState<string | null>(null);
  const codeRef = useRef<HTMLInputElement>(null);
  const formErrorRef = useRef<HTMLDivElement>(null);
  const codeStepRef = useRef<HTMLDivElement>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The error is the unpaid limit, so the notice offers the shop's Instagram DMs.
  const [owes, setOwes] = useState(false);
  const [booked, setBooked] = useState<BookingResult | null>(null);
  const [reloadTimes, setReloadTimes] = useState(0);
  const [openings, setOpenings] = useState<NextOpening[] | null>(null);
  const [openingsFailed, setOpeningsFailed] = useState(false);
  /** Bumped when the soonest opening is taken, so the day and time pickers start on it. */
  const [jumps, setJumps] = useState(0);

  const detailsRef = useRef<HTMLDivElement>(null);

  const loadServices = () => {
    setServicesError(null);
    getServices()
      .then(setServices)
      .catch((err) => setServicesError(messageOf(err)));
  };
  useEffect(loadServices, []);

  const loadOpenings = () => {
    setOpenings(null);
    setOpeningsFailed(false);
    getNextOpenings()
      .then(setOpenings)
      .catch(() => setOpeningsFailed(true));
  };
  useEffect(loadOpenings, []);

  useEffect(() => {
    if (!chosen) return;
    setManaging(false);
    setBooked(null);
    setForm((f) => ({ ...f, note: chosen.note }));
    setStyle(chosen.style);
  }, [chosen]);

  // Booking a past visit again picks its service, once the services are in.
  useEffect(() => {
    const again = chosen?.serviceId && services?.find((s) => s.id === chosen.serviceId);
    if (!again) return;
    setService(again);
    setTime(null);
  }, [chosen, services]);

  const showDetails = () => detailsRef.current?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
  useEffect(() => {
    if (time) showDetails();
  }, [time]);

  function chooseService(next: Service) {
    if (next.id === service?.id) return;
    setService(next);
    setTime(null);
    setError(null);
  }

  // An error by the button may be under the keyboard or below the fold: bring it into view.
  useEffect(() => {
    if (error) formErrorRef.current?.scrollIntoView?.({ behavior: "smooth", block: "center" });
  }, [error]);
  // Likewise the code step, when it opens and when a code is wrong.
  const codeStepOpen = verify !== null;
  useEffect(() => {
    if (codeStepOpen) codeStepRef.current?.scrollIntoView?.({ behavior: "smooth", block: "center" });
  }, [codeStepOpen, codeError]);

  const leadService = service ?? services?.[0];
  const leadOpening = openingsFailed ? undefined : openings && openings.find((o) => o.serviceId === leadService?.id);

  function takeSoonest() {
    if (!leadService || !leadOpening?.start) return;
    setService(leadService);
    setTime({ start: leadOpening.start, label: clockLabel(leadOpening.start) });
    setError(null);
    setJumps((n) => n + 1);
  }

  /** Text a code to the number; books straight away while texting isn't set up. */
  async function sendCode() {
    setSendingCode(true);
    setError(null);
    setCodeError(null);
    try {
      const sent = await sendBookingCode(form.phone);
      setNeedsCode(sent.required);
      if (!sent.required || !sent.token) return void (await bookNow());
      setVerify({ token: sent.token, code: "" });
      codeRef.current?.focus();
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setSendingCode(false);
    }
  }

  async function bookNow(verification?: { code: string; token: string }) {
    if (!service || !time) return;
    setSubmitting(true);
    setError(null);
    setOwes(false);
    try {
      setBooked(
        await createBooking({
          serviceId: service.id,
          start: time.start,
          phone: form.phone,
          firstName: form.firstName.trim(),
          lastName: form.lastName.trim(),
          note: form.note.trim(),
          smsConsent: form.texts,
          verification,
        }),
      );
      setVerify(null);
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) return void (await sendCode()); // texting just came on
      if (err instanceof ApiError && err.status === 400 && verification) {
        // Wrong or expired code: clear it and say so by the field.
        setCodeError(messageOf(err));
        setVerify({ token: verification.token, code: "" });
        codeRef.current?.focus();
        return;
      }
      // Anything else (say, this number's booking limit) starts the code step over.
      setVerify(null);
      setError(messageOf(err));
      setOwes(err instanceof ApiError && err.status === 402);
      if (err instanceof ApiError && err.status === 409) {
        setTime(null);
        setReloadTimes((n) => n + 1);
        loadOpenings();
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    setPhoneTouched(true);
    if (!service || !time || !form.firstName.trim() || !validPhone(form.phone)) return;
    if (!verify) return sendCode();
    if (verify.code.length === 6) return bookNow(verify);
  }

  function enterCode(value: string) {
    if (!verify) return;
    const code = value.replace(/\D/g, "").slice(0, 6);
    setVerify({ ...verify, code });
    setCodeError(null);
    // A full code (typed, or offered by the keyboard from the text) books right away.
    if (code.length === 6 && !submitting) void bookNow({ token: verify.token, code });
  }

  function startOver() {
    setBooked(null);
    setService(null);
    setTime(null);
    setForm(EMPTY_FORM);
    setStyle(null);
    setPhoneTouched(false);
    setVerify(null);
    setCodeError(null);
    setError(null);
    loadOpenings();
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
        {booked.headsUp && (
          <div role="status" className="mt-5 rounded-2xl border px-4 py-3 text-sm">
            <p>{booked.headsUp}</p>
            <DmLink
              handle={config.shop.instagram}
              className="mt-2 inline-block font-medium underline underline-offset-4"
            />
          </div>
        )}
        <Button variant="outline" className="mt-6 w-full" onClick={startOver}>
          Book another appointment
        </Button>
      </div>
    );
  }

  const phoneInvalid = phoneTouched && !validPhone(form.phone);
  const day = time?.start.slice(0, 10);

  return (
    <div className="space-y-6 px-4 py-4">
      {style && (
        <div className="rise-in flex items-start gap-3 rounded-[20px] border px-4 py-3">
          <Scissors className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
          <div className="min-w-0">
            <p className="font-mono text-[10.5px] tracking-[0.08em] text-muted-foreground uppercase">
              {chosen?.heading ?? "Your style"}
            </p>
            <p className="mt-0.5 text-sm">{style}</p>
            {form.note && (
              <p className="mt-0.5 text-xs text-muted-foreground">The cut details are in your note for the barber.</p>
            )}
          </div>
        </div>
      )}
      {!servicesError && (
        <SoonestOpening
          service={leadService}
          opening={openings === null && !openingsFailed ? null : leadOpening}
          taken={!!time && time.start === leadOpening?.start && service?.id === leadService?.id}
          onTake={takeSoonest}
        />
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
                    "flex w-full items-center gap-4 px-4 py-3 text-left transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset",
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
                      {openings && <WeekLeft opening={openings.find((o) => o.serviceId === s.id)} />}
                    </span>
                    {s.description && (
                      <span
                        className={cn(
                          // Two lines until picked; the picked one shows it all.
                          "mt-1 text-sm",
                          selected ? "block text-background/70" : "line-clamp-2 text-muted-foreground",
                        )}
                      >
                        {s.description}
                      </span>
                    )}
                  </span>
                  <span className="text-lg font-light tracking-[-0.02em] tabular-nums">{s.price}</span>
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
          key={`${service.id}-${jumps}`}
          serviceId={service.id}
          time={time}
          onTimeChange={setTime}
          onError={setError}
          reload={reloadTimes}
          firstStep={2}
          onSettled={showDetails}
        />
      )}

      {/* With the details form open, errors show by its button instead, in view. */}
      {error && !(service && day && time) && <Notice>{error}</Notice>}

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
                <Label htmlFor="phone">Mobile number · required</Label>
                <Input
                  id="phone"
                  type="tel"
                  autoComplete="tel"
                  inputMode="tel"
                  required
                  aria-invalid={phoneInvalid}
                  aria-describedby={phoneInvalid ? "phone-error" : "phone-hint"}
                  value={form.phone}
                  onChange={(e) => {
                    setForm({ ...form, phone: e.target.value });
                    // A code belongs to one number: a new number starts over, errors and all.
                    setVerify(null);
                    setCodeError(null);
                    setError(null);
                  }}
                  onBlur={() => form.phone && setPhoneTouched(true)}
                />
                {phoneInvalid ? (
                  <p id="phone-error" className="text-xs text-destructive">
                    Enter a 10-digit US number.
                  </p>
                ) : (
                  <p id="phone-hint" className="text-xs text-muted-foreground">
                    {needsCode
                      ? "We'll text a 6-digit code to this number. You'll enter it below to confirm your booking."
                      : "So we can reach you about your booking."}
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
              <label className="flex cursor-pointer items-start gap-3 rounded-xl py-1 text-sm">
                {/* Never ticked for them: texting rules need a choice the client makes. */}
                <input
                  type="checkbox"
                  checked={form.texts}
                  onChange={(e) => setForm({ ...form, texts: e.target.checked })}
                  aria-describedby="texts-fine-print"
                  className="mt-0.5 size-5 shrink-0 accent-foreground pointer-coarse:size-6"
                />
                <span>
                  Text me updates and reminders <span className="text-muted-foreground">· optional</span>
                  <span id="texts-fine-print" className="mt-1 block text-xs text-muted-foreground">
                    Your confirmation, any changes, a reminder the day before and, if unpaid, a payment reminder after,
                    from {config.businessName}. About 2–6 texts per booking. Msg &amp; data rates may apply. Reply STOP
                    to opt out, HELP for help.
                    {needsCode && " Your booking code is texted either way."}{" "}
                    <a href="/terms.html" className="underline underline-offset-2">
                      Terms
                    </a>{" "}
                    ·{" "}
                    <a href="/privacy.html" className="underline underline-offset-2">
                      Privacy
                    </a>
                  </span>
                </span>
              </label>
              {verify && (
                <div ref={codeStepRef} className="rise-in space-y-2">
                  <Label htmlFor="code">6-digit code · required</Label>
                  <Input
                    id="code"
                    ref={codeRef}
                    autoFocus
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    aria-invalid={!!codeError}
                    aria-describedby={codeError ? "code-error code-hint" : "code-hint"}
                    value={verify.code}
                    onChange={(e) => enterCode(e.target.value)}
                    className="text-center font-mono text-lg tracking-[0.4em]"
                  />
                  {codeError && (
                    <p id="code-error" role="alert" className="text-xs text-destructive">
                      {codeError}
                    </p>
                  )}
                  <p id="code-hint" className="text-xs text-muted-foreground">
                    Texted to {form.phone}. Enter it to confirm; you're not booked until you do.
                  </p>
                  <button
                    type="button"
                    onClick={sendCode}
                    disabled={sendingCode}
                    className="text-xs text-muted-foreground underline underline-offset-2 disabled:opacity-50 pointer-coarse:min-h-11"
                  >
                    Send a new code
                  </button>
                </div>
              )}
              {error && (
                <div ref={formErrorRef}>
                  <Notice>
                    {error}
                    {owes && (
                      <DmLink
                        handle={config.shop.instagram}
                        className="mt-2 block w-fit font-medium underline underline-offset-4"
                      />
                    )}
                  </Notice>
                </div>
              )}
              <Button
                type="submit"
                className="w-full"
                size="lg"
                disabled={
                  submitting ||
                  sendingCode ||
                  !form.firstName.trim() ||
                  !form.phone.trim() ||
                  (!!verify && verify.code.length < 6)
                }
              >
                {(submitting || sendingCode) && <Spinner />}
                {submitting
                  ? "Booking…"
                  : sendingCode
                    ? "Sending code…"
                    : verify
                      ? "Confirm booking"
                      : needsCode
                        ? "Text me a code to book"
                        : `Book ${formatDay(day)} at ${time.label}`}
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
