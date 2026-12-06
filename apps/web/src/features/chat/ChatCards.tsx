import { CalendarCheck, CalendarX } from "lucide-react";

import type { ChatCard } from "@/lib/api";
import { cn } from "@/lib/utils";

const LABEL = "font-mono text-[10.5px] tracking-[0.08em] text-muted-foreground uppercase";

/**
 * Exact details from Square under a desk reply, laid out like the Book tab: the services
 * menu, open times to tap, a booking. `onPick` sends a message for a tapped time or
 * service, as if the client typed it.
 */
export function ChatCards({ cards, onPick }: { cards: ChatCard[]; onPick?: (text: string) => void }) {
  return (
    <div className="flex w-full max-w-[22rem] flex-col gap-2">
      {cards.map((card, i) => (
        <div key={i} className="rise-in overflow-hidden rounded-2xl border bg-background">
          {card.type === "services" && <Services card={card} onPick={onPick} />}
          {card.type === "times" && <Times card={card} onPick={onPick} />}
          {card.type === "booking" && <Booking card={card} />}
          {card.type === "schedule" && <Schedule card={card} />}
        </div>
      ))}
    </div>
  );
}

function Services({ card, onPick }: { card: Extract<ChatCard, { type: "services" }>; onPick?: (t: string) => void }) {
  return (
    <ul className="divide-y" aria-label="Services">
      {card.services.map((s) => (
        <li key={s.name}>
          <button
            type="button"
            disabled={!onPick}
            onClick={() => onPick?.(`I'd like a ${s.name}`)}
            className="flex w-full items-start gap-3 px-3.5 py-3 text-left transition-colors hover:bg-muted/60 disabled:hover:bg-transparent"
          >
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium">{s.name}</span>
              <span className={cn(LABEL, "mt-0.5 block")}>{s.minutes} min</span>
              {s.description && (
                <span className="mt-1 block text-xs leading-relaxed text-muted-foreground">{s.description}</span>
              )}
            </span>
            <span className="shrink-0 text-sm tabular-nums">{s.price}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function Times({ card, onPick }: { card: Extract<ChatCard, { type: "times" }>; onPick?: (t: string) => void }) {
  if (card.days.length === 0) {
    return <p className="px-3.5 py-3 text-sm text-muted-foreground">No open times for {card.service} then.</p>;
  }
  return (
    <div className="space-y-3 px-3.5 py-3" aria-label={`Open times for ${card.service}`}>
      <p className={LABEL}>{card.service}</p>
      {card.days.map((day) => (
        <div key={day.date} className="space-y-1.5">
          <p className="text-xs font-medium">{day.label}</p>
          <div className="flex flex-wrap gap-1.5">
            {day.slots.map((slot) => (
              <button
                key={slot.start}
                type="button"
                disabled={!onPick}
                onClick={() => onPick?.(`${day.label} at ${slot.label}, please`)}
                aria-label={`${day.label} at ${slot.label}`}
                className="h-8 rounded-full border px-3 text-xs tabular-nums transition-colors hover:border-foreground disabled:opacity-45 disabled:hover:border-border pointer-coarse:h-11 pointer-coarse:px-3.5"
              >
                {slot.label}
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

const STATUS = {
  booked: { title: "Booked", Icon: CalendarCheck },
  moved: { title: "Moved", Icon: CalendarCheck },
  cancelled: { title: "Cancelled", Icon: CalendarX },
};

function Booking({ card }: { card: Extract<ChatCard, { type: "booking" }> }) {
  const { title, Icon } = STATUS[card.status];
  return (
    <div className="flex items-start gap-3 px-3.5 py-3">
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className={LABEL}>{title}</p>
        <p
          className={cn(
            "mt-1 text-lg leading-tight font-light",
            card.status === "cancelled" && "line-through opacity-60",
          )}
        >
          {card.when}
        </p>
        <p className="mt-0.5 text-sm text-muted-foreground">
          {card.client ? `${card.client} · ${card.service}` : card.service}
        </p>
      </div>
      <p className="shrink-0 font-mono text-sm">#{card.reference}</p>
    </div>
  );
}

/** The owner's schedule by day (admin chat): time, client and service per booking. */
function Schedule({ card }: { card: Extract<ChatCard, { type: "schedule" }> }) {
  return (
    <ol className="divide-y" aria-label="Schedule">
      {card.days.map((day) => (
        <li key={day.date} className="px-3.5 py-2.5">
          <div className="flex items-baseline justify-between">
            <p className={LABEL}>{day.label}</p>
            <p className="text-xs text-muted-foreground tabular-nums">{day.bookings.length || "—"}</p>
          </div>
          {day.bookings.length > 0 && (
            <ul className="mt-1.5 space-y-1">
              {day.bookings.map((b) => (
                <li key={b.reference} className="grid grid-cols-[4.5rem_1fr] gap-2 text-sm">
                  <span className="tabular-nums">{b.time}</span>
                  <span className="min-w-0 truncate">
                    {b.client} <span className="text-muted-foreground">· {b.service}</span>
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
