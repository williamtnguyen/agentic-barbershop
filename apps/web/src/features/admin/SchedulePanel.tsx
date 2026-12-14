import { ChevronLeft, ChevronRight, Phone, RefreshCw, StickyNote } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { cn } from "@/lib/utils";

import { Button } from "@/components/ui/button";
import { toDateString } from "@/components/ui/calendar";
import { ApiError, getSchedule, type BookingPayment, type ScheduleDay, type ScheduledBooking } from "@/lib/api";
import { formatDay, messageOf, Notice } from "@/features/booking/shared";

import { PaymentControl } from "./PaymentControl";
import { VisitsLinkButton } from "./VisitsLinkButton";

function today() {
  const now = new Date();
  return toDateString(now.getFullYear(), now.getMonth(), now.getDate());
}

function shift(day: string, by: number) {
  const [y, m, d] = day.split("-").map(Number);
  const next = new Date(y, m - 1, d + by);
  return toDateString(next.getFullYear(), next.getMonth(), next.getDate());
}

/** +14085550123 -> (408) 555-0123; anything else as is. */
export function displayPhone(phone: string) {
  const m = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(phone);
  return m ? `(${m[1]}) ${m[2]}-${m[3]}` : phone;
}

/** The appointment has begun (its start is shop-local, as is the owner's phone). */
function started(booking: ScheduledBooking) {
  return new Date(booking.start).getTime() <= Date.now();
}

function unpaid(booking: ScheduledBooking) {
  return !booking.payment && started(booking);
}

interface Payments {
  token: string;
  onSignedOut: () => void;
  onChange: (bookingId: string, payment: BookingPayment | null) => void;
}

function Row({
  booking,
  payments,
  token,
  onSignedOut,
}: {
  booking: ScheduledBooking;
  payments: Payments | null;
  token: string;
  onSignedOut: () => void;
}) {
  return (
    <li className="grid grid-cols-[5.5rem_1fr] gap-3 py-3">
      <div className="text-sm leading-tight font-medium tabular-nums">
        {booking.time.split(" – ").map((part, i) => (
          <div key={part} className={i ? "text-xs font-normal text-muted-foreground" : undefined}>
            {i ? `to ${part}` : part}
          </div>
        ))}
      </div>
      <div className="min-w-0 space-y-1">
        <div className="flex items-baseline justify-between gap-2">
          <span className="truncate font-medium">{booking.client}</span>
          <span className="shrink-0 font-mono text-[11px] text-muted-foreground">#{booking.reference}</span>
        </div>
        <p className="text-sm text-muted-foreground">{booking.service}</p>
        {booking.phone && (
          <a
            href={`tel:${booking.phone}`}
            className="inline-flex items-center gap-1.5 text-sm text-primary underline-offset-4 hover:underline"
          >
            <Phone className="size-3.5" aria-hidden />
            {displayPhone(booking.phone)}
          </a>
        )}
        {booking.phone && <VisitsLinkButton token={token} phone={booking.phone} onSignedOut={onSignedOut} />}
        {booking.note && (
          <p className="flex items-start gap-1.5 text-sm">
            <StickyNote className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
            {booking.note}
          </p>
        )}
        {payments && (
          <div className="pt-1">
            <PaymentControl
              booking={booking}
              started={started(booking)}
              token={payments.token}
              onSignedOut={payments.onSignedOut}
              onChange={(payment) => payments.onChange(booking.id, payment)}
            />
          </div>
        )}
      </div>
    </li>
  );
}

type View = "day" | "week" | "month";
const VIEWS: { id: View; label: string }[] = [
  { id: "day", label: "Day" },
  { id: "week", label: "Week" },
  { id: "month", label: "Month" },
];
const VIEW_KEY = "admin-schedule-view";
const MONO = "font-mono text-[10.5px] tracking-[0.08em] text-muted-foreground uppercase";

function parse(day: string) {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, m - 1, d);
}

/** The Sunday on or before `day`. */
function weekStart(day: string) {
  return shift(day, -parse(day).getDay());
}

/** The first day shown and how many, for a view around `day`. */
function range(view: View, day: string): { start: string; days: number } {
  if (view === "day") return { start: day, days: 1 };
  if (view === "week") return { start: weekStart(day), days: 7 };
  // Month: whole weeks covering the month (5 or 6 rows).
  const first = parse(day);
  const firstOfMonth = toDateString(first.getFullYear(), first.getMonth(), 1);
  const lastOfMonth = new Date(first.getFullYear(), first.getMonth() + 1, 0);
  const start = weekStart(firstOfMonth);
  const end = shift(
    toDateString(lastOfMonth.getFullYear(), lastOfMonth.getMonth(), lastOfMonth.getDate()),
    6 - lastOfMonth.getDay(),
  );
  const days = Math.round((parse(end).getTime() - parse(start).getTime()) / 86_400_000) + 1;
  return { start, days };
}

function step(view: View, day: string, by: number) {
  if (view === "day") return shift(day, by);
  if (view === "week") return shift(day, 7 * by);
  const d = parse(day);
  const next = new Date(d.getFullYear(), d.getMonth() + by, 1);
  return toDateString(next.getFullYear(), next.getMonth(), next.getDate());
}

const short = (day: string) => parse(day).toLocaleDateString("en-US", { month: "short", day: "numeric" });

function title(view: View, day: string) {
  if (view === "day") return day === today() ? `Today, ${formatDay(day)}` : formatDay(day);
  if (view === "week") {
    const start = weekStart(day);
    return `${short(start)} – ${short(shift(start, 6))}`;
  }
  return parse(day).toLocaleDateString("en-US", { month: "long", year: "numeric" });
}

function rememberedView(): View {
  try {
    const saved = localStorage.getItem(VIEW_KEY);
    if (saved === "day" || saved === "week" || saved === "month") return saved;
  } catch {
    // storage unavailable: start on the day
  }
  return "day";
}

/** The shop's bookings by day, week or month, with navigation; a week or month day opens it. */
export function SchedulePanel({ token, onSignedOut }: { token: string; onSignedOut: () => void }) {
  const [view, setView] = useState<View>(rememberedView);
  const [day, setDay] = useState(today);
  const [days, setDays] = useState<ScheduleDay[] | null>(null);
  const [tracked, setTracked] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    (which: View, around: string) => {
      const { start, days: count } = range(which, around);
      setDays(null);
      setError(null);
      getSchedule(token, start, count)
        .then((schedule) => {
          setDays(schedule.days);
          setTracked(schedule.paymentsTracked);
        })
        .catch((err) => {
          if (err instanceof ApiError && err.status === 401) return onSignedOut();
          setDays([]);
          setError(messageOf(err));
        });
    },
    [token, onSignedOut],
  );

  useEffect(() => load(view, day), [load, view, day]);

  function choose(next: View) {
    setView(next);
    try {
      localStorage.setItem(VIEW_KEY, next);
    } catch {
      // not remembered; fine
    }
  }

  function open(date: string) {
    setDay(date);
    choose("day");
  }

  const payments: Payments | null = tracked
    ? {
        token,
        onSignedOut,
        onChange: (bookingId, payment) =>
          setDays(
            (current) =>
              current?.map((d) => ({
                ...d,
                bookings: d.bookings.map((b) => (b.id === bookingId ? { ...b, payment } : b)),
              })) ?? null,
          ),
      }
    : null;

  const unit = view === "day" ? "day" : view === "week" ? "week" : "month";
  const showsToday = view === "day" ? day === today() : range(view, day).start === range(view, today()).start;

  return (
    <div className="px-4 py-4">
      <div role="radiogroup" aria-label="View" className="mx-auto flex w-fit rounded-full border p-0.5">
        {VIEWS.map((v) => (
          <button
            key={v.id}
            type="button"
            role="radio"
            aria-checked={view === v.id}
            onClick={() => choose(v.id)}
            className={cn(
              "h-8 rounded-full px-4 text-xs font-medium transition-colors pointer-coarse:h-10",
              view === v.id ? "bg-foreground text-background" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {v.label}
          </button>
        ))}
      </div>

      <div className="mt-3 flex items-center gap-1">
        <Button
          variant="ghost"
          size="icon"
          aria-label={`Previous ${unit}`}
          onClick={() => setDay((d) => step(view, d, -1))}
        >
          <ChevronLeft />
        </Button>
        <h2 className="flex-1 text-center text-sm font-semibold" aria-live="polite">
          {title(view, day)}
        </h2>
        <Button variant="ghost" size="icon" aria-label={`Next ${unit}`} onClick={() => setDay((d) => step(view, d, 1))}>
          <ChevronRight />
        </Button>
      </div>
      <div className="mt-1 flex justify-center gap-2">
        {!showsToday && (
          <Button variant="outline" size="sm" onClick={() => setDay(today())}>
            Today
          </Button>
        )}
        <Button variant="ghost" size="sm" onClick={() => load(view, day)} disabled={days === null}>
          <RefreshCw />
          Refresh
        </Button>
      </div>

      <div className="mt-3">
        {error && <Notice>{error}</Notice>}
        {!error && !tracked && days !== null && (
          <p className="mb-3 rounded-2xl border px-3 py-2.5 text-sm text-muted-foreground">
            Payments aren't showing. Run the Square sign-in step again to give the app payment access.
          </p>
        )}
        {days === null ? (
          <div className="space-y-2" aria-label="Loading bookings">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-16 animate-pulse rounded-2xl bg-muted" />
            ))}
          </div>
        ) : view === "day" ? (
          <DayList
            bookings={days[0]?.bookings ?? []}
            quiet={!!error}
            payments={payments}
            token={token}
            onSignedOut={onSignedOut}
          />
        ) : view === "week" ? (
          <WeekList days={days} onOpen={open} tracked={tracked} />
        ) : (
          <MonthGrid days={days} month={parse(day).getMonth()} onOpen={open} />
        )}
      </div>
    </div>
  );
}

function DayList({
  bookings,
  quiet,
  payments,
  token,
  onSignedOut,
}: {
  bookings: ScheduledBooking[];
  quiet: boolean;
  payments: Payments | null;
  token: string;
  onSignedOut: () => void;
}) {
  if (bookings.length === 0) {
    return quiet ? null : <p className="py-10 text-center text-sm text-muted-foreground">No bookings this day.</p>;
  }
  const owed = payments ? bookings.filter(unpaid).length : 0;
  return (
    <>
      <p className="text-xs text-muted-foreground">
        {bookings.length} {bookings.length === 1 ? "booking" : "bookings"}
        {owed > 0 && `, ${owed} not paid yet`}
      </p>
      <ol className="divide-y">
        {bookings.map((b) => (
          <Row key={b.reference} booking={b} payments={payments} token={token} onSignedOut={onSignedOut} />
        ))}
      </ol>
    </>
  );
}

/** A week stacked by day: compact rows; a day's heading opens it. */
function WeekList({
  days,
  onOpen,
  tracked,
}: {
  days: ScheduleDay[];
  onOpen: (date: string) => void;
  tracked: boolean;
}) {
  return (
    <ol className="space-y-1">
      {days.map((d) => (
        <li key={d.date} className={d.bookings.length ? "pb-2" : undefined}>
          <button
            type="button"
            onClick={() => onOpen(d.date)}
            className="flex w-full items-baseline justify-between border-b pb-1.5 text-left pointer-coarse:min-h-11 pointer-coarse:items-end"
            aria-label={`Open ${formatDay(d.date)}, ${d.bookings.length} ${d.bookings.length === 1 ? "booking" : "bookings"}`}
          >
            <span className={cn(MONO, d.date === today() && "text-foreground")}>
              {parse(d.date).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })}
            </span>
            <span className="text-xs text-muted-foreground tabular-nums">{d.bookings.length || "—"}</span>
          </button>
          {d.bookings.length > 0 && (
            <ul className="mt-1">
              {d.bookings.map((b) => (
                <li key={b.reference} className="grid grid-cols-[4.75rem_1fr] gap-2 py-1.5 text-sm">
                  <span className="tabular-nums">{b.time.split(" – ")[0]}</span>
                  <span className="min-w-0 truncate">
                    {b.client} <span className="text-muted-foreground">· {b.service}</span>
                    {tracked && unpaid(b) && <span className="text-muted-foreground"> · not paid</span>}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </li>
      ))}
    </ol>
  );
}

/** A month as a calendar: each day shows how many are booked; tap one to open it. */
function MonthGrid({ days, month, onOpen }: { days: ScheduleDay[]; month: number; onOpen: (date: string) => void }) {
  return (
    <div>
      <div className="grid grid-cols-7 text-center" aria-hidden>
        {["S", "M", "T", "W", "T", "F", "S"].map((d, i) => (
          <span key={i} className={cn(MONO, "py-1")}>
            {d}
          </span>
        ))}
      </div>
      <div className="grid grid-cols-7 gap-1">
        {days.map((d) => {
          const date = parse(d.date);
          const count = d.bookings.length;
          const inMonth = date.getMonth() === month;
          return (
            <button
              key={d.date}
              type="button"
              onClick={() => onOpen(d.date)}
              aria-label={`${formatDay(d.date)}: ${count} ${count === 1 ? "booking" : "bookings"}`}
              className={cn(
                "flex aspect-square flex-col items-center justify-center gap-1 rounded-xl text-sm tabular-nums transition-colors hover:bg-muted",
                !inMonth && "text-muted-foreground/50",
                d.date === today() && "ring-1 ring-foreground",
                count > 0 && inMonth && "bg-muted/60",
              )}
            >
              {date.getDate()}
              <span
                className={cn(
                  "h-3.5 text-[10px] leading-none font-medium",
                  count ? "text-foreground" : "text-transparent",
                )}
              >
                {count || "0"}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
