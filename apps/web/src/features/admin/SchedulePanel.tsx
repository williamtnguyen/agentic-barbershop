import { ChevronLeft, ChevronRight, Phone, RefreshCw, StickyNote } from "lucide-react";
import { useCallback, useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { toDateString } from "@/components/ui/calendar";
import { ApiError, getSchedule, type ScheduledBooking } from "@/lib/api";
import { formatDay, messageOf, Notice } from "@/features/booking/shared";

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

function Row({ booking }: { booking: ScheduledBooking }) {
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
        {booking.note && (
          <p className="flex items-start gap-1.5 text-sm">
            <StickyNote className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
            {booking.note}
          </p>
        )}
      </div>
    </li>
  );
}

/** One day of the shop's bookings, with day-to-day navigation. */
export function SchedulePanel({ token, onSignedOut }: { token: string; onSignedOut: () => void }) {
  const [day, setDay] = useState(today);
  const [bookings, setBookings] = useState<ScheduledBooking[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    (which: string) => {
      setBookings(null);
      setError(null);
      getSchedule(token, which)
        .then((days) => setBookings(days[0]?.bookings ?? []))
        .catch((err) => {
          if (err instanceof ApiError && err.status === 401) return onSignedOut();
          setBookings([]);
          setError(messageOf(err));
        });
    },
    [token, onSignedOut],
  );

  useEffect(() => load(day), [load, day]);

  const isToday = day === today();

  return (
    <div className="px-4 py-4">
      <div className="flex items-center gap-1">
        <Button variant="ghost" size="icon" aria-label="Previous day" onClick={() => setDay((d) => shift(d, -1))}>
          <ChevronLeft />
        </Button>
        <h2 className="flex-1 text-center text-sm font-semibold" aria-live="polite">
          {isToday ? `Today, ${formatDay(day)}` : formatDay(day)}
        </h2>
        <Button variant="ghost" size="icon" aria-label="Next day" onClick={() => setDay((d) => shift(d, 1))}>
          <ChevronRight />
        </Button>
      </div>
      <div className="mt-1 flex justify-center gap-2">
        {!isToday && (
          <Button variant="outline" size="sm" onClick={() => setDay(today())}>
            Today
          </Button>
        )}
        <Button variant="ghost" size="sm" onClick={() => load(day)} disabled={bookings === null}>
          <RefreshCw />
          Refresh
        </Button>
      </div>

      <div className="mt-3">
        {error && <Notice>{error}</Notice>}
        {bookings === null ? (
          <div className="space-y-2" aria-label="Loading bookings">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-16 animate-pulse rounded-2xl bg-muted" />
            ))}
          </div>
        ) : bookings.length === 0 ? (
          !error && <p className="py-10 text-center text-sm text-muted-foreground">No bookings this day.</p>
        ) : (
          <>
            <p className="text-xs text-muted-foreground">
              {bookings.length} {bookings.length === 1 ? "booking" : "bookings"}
            </p>
            <ol className="divide-y">
              {bookings.map((b) => (
                <Row key={b.reference} booking={b} />
              ))}
            </ol>
          </>
        )}
      </div>
    </div>
  );
}
