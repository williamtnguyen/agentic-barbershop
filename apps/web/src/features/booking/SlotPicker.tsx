import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Calendar, type DateString, monthKey } from "@/components/ui/calendar";
import { getOpenDays, getOpenTimes, type TimeSlot } from "@/lib/api";

import { formatDay, messageOf, Section } from "./shared";

interface SlotPickerProps {
  serviceId: string;
  time: TimeSlot | null;
  onTimeChange: (time: TimeSlot | null) => void;
  onError: (message: string | null) => void;
  /** Bump to fetch the chosen day's times again, e.g. after a time was just taken. */
  reload?: number;
  dayTitle?: string;
  /** The day's step number in a numbered flow; the time is the next one. */
  firstStep?: number;
}

/** Pick a day with openings, then an open time, for one service. Remount to reset. */
export function SlotPicker({
  serviceId,
  time,
  onTimeChange,
  onError,
  reload = 0,
  dayTitle = "Day",
  firstStep,
}: SlotPickerProps) {
  const thisMonth = useRef(new Date(new Date().getFullYear(), new Date().getMonth(), 1)).current;
  const [month, setMonth] = useState(thisMonth);
  const [openDays, setOpenDays] = useState<Set<string> | null>(null);
  const [day, setDay] = useState<DateString | null>(null);
  const [times, setTimes] = useState<TimeSlot[] | null>(null);
  const timesRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let current = true;
    setOpenDays(null);
    onError(null);
    getOpenDays(serviceId, monthKey(month))
      .then((days) => current && setOpenDays(new Set(days)))
      .catch((err) => {
        if (!current) return;
        setOpenDays(new Set());
        onError(messageOf(err));
      });
    return () => {
      current = false;
    };
    // onError is a state setter from the parent, so it never changes.
  }, [serviceId, month]);

  useEffect(() => {
    if (!day) return;
    let current = true;
    setTimes(null);
    getOpenTimes(serviceId, day)
      .then((slots) => current && setTimes(slots))
      .catch((err) => {
        if (!current) return;
        setTimes([]);
        onError(messageOf(err));
      });
    return () => {
      current = false;
    };
  }, [serviceId, day, reload]);

  useEffect(() => {
    if (day) timesRef.current?.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
  }, [day]);

  return (
    <>
      <Section title={dayTitle} step={firstStep} chosen={day && formatDay(day)}>
        <Calendar
          month={month}
          onMonthChange={(m) => {
            setMonth(m);
            setDay(null);
            onTimeChange(null);
          }}
          minMonth={thisMonth}
          selected={day ?? undefined}
          onSelect={(next) => {
            setDay(next);
            onTimeChange(null);
            onError(null);
          }}
          isAvailable={(d) => openDays?.has(d) ?? false}
          loading={openDays === null}
        />
        {openDays && openDays.size === 0 && (
          <p className="text-sm text-muted-foreground">No openings this month. Try the next month.</p>
        )}
      </Section>

      {day && (
        <div ref={timesRef}>
          <Section title="Time" step={firstStep === undefined ? undefined : firstStep + 1} chosen={time?.label}>
            {times === null ? (
              <div className="grid grid-cols-3 gap-2" aria-label="Loading times" aria-busy>
                {Array.from({ length: 6 }, (_, i) => (
                  <div key={i} className="h-9 animate-pulse rounded-full bg-muted" />
                ))}
              </div>
            ) : times.length === 0 ? (
              <p className="text-sm text-muted-foreground">No open times left. Pick another day.</p>
            ) : (
              <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Times">
                {times.map((t) => (
                  <Button
                    key={t.start}
                    role="radio"
                    aria-checked={t.start === time?.start}
                    variant={t.start === time?.start ? "default" : "outline"}
                    onClick={() => {
                      onTimeChange(t);
                      onError(null);
                    }}
                  >
                    {t.label}
                  </Button>
                ))}
              </div>
            )}
          </Section>
        </div>
      )}
    </>
  );
}
