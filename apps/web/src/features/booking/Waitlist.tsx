import { BellRing } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";

import { Spinner } from "@/components/spinner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { config } from "@/config";
import { getWaitlistDays, joinWaitlist, sendBookingCode } from "@/lib/api";
import { cn } from "@/lib/utils";

import { messageOf } from "./shared";

type Day = { date: string; label: string };

/**
 * Under the calendar: the full days coming up, and a way to get a text if a spot opens on
 * one (first to book gets it). Shown only while texting is on and something is full.
 */
export function Waitlist({ serviceId }: { serviceId: string }) {
  const [days, setDays] = useState<Day[]>([]);
  const [day, setDay] = useState<Day | null>(null);
  const [form, setForm] = useState({ firstName: "", phone: "", code: "" });
  const [token, setToken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [joined, setJoined] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setDays([]);
    setDay(null);
    getWaitlistDays(serviceId)
      .then((d) => live && setDays(d))
      .catch(() => {}); // no waitlist offer; booking still works
    return () => {
      live = false;
    };
  }, [serviceId]);

  if (days.length === 0) return null;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!day) return;
    setBusy(true);
    setError(null);
    try {
      if (!token) {
        const sent = await sendBookingCode(form.phone);
        if (!sent.token) throw new Error("The waitlist isn't available right now.");
        setToken(sent.token);
        return;
      }
      const result = await joinWaitlist({
        phone: form.phone,
        day: day.date,
        firstName: form.firstName.trim(),
        verification: { code: form.code, token },
      });
      setJoined(result.label);
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  if (joined) {
    return (
      <p role="status" className="flex items-start gap-2 rounded-2xl border px-3.5 py-3 text-sm">
        <BellRing className="mt-0.5 size-4 shrink-0" aria-hidden />
        You're on the waitlist for {joined}. We'll text you if a spot opens.
      </p>
    );
  }

  return (
    <div className="space-y-3 rounded-2xl border px-3.5 py-3">
      <div>
        <p className="text-sm font-medium">Full day you wanted?</p>
        <p className="mt-0.5 text-xs text-muted-foreground">Get a text if a spot opens. First to book gets it.</p>
      </div>
      <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Full days">
        {days.map((d) => (
          <button
            key={d.date}
            type="button"
            role="radio"
            aria-checked={day?.date === d.date}
            onClick={() => {
              setDay(d);
              setError(null);
            }}
            className={cn(
              "h-8 rounded-full border px-3 text-xs transition-colors pointer-coarse:h-11 pointer-coarse:px-3.5",
              day?.date === d.date ? "border-foreground bg-foreground text-background" : "hover:border-foreground",
            )}
          >
            {d.label}
          </button>
        ))}
      </div>

      {day && (
        <form onSubmit={submit} className="rise-in space-y-3" aria-label={`Waitlist for ${day.label}`}>
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1.5">
              <Label htmlFor="waitlist-name">First name</Label>
              <Input
                id="waitlist-name"
                autoComplete="given-name"
                placeholder="If you're new"
                value={form.firstName}
                onChange={(e) => setForm({ ...form, firstName: e.target.value })}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="waitlist-phone">Mobile number</Label>
              <Input
                id="waitlist-phone"
                type="tel"
                inputMode="tel"
                autoComplete="tel-national"
                required
                value={form.phone}
                onChange={(e) => {
                  setForm({ ...form, phone: e.target.value, code: "" });
                  setToken(null); // a code belongs to one number
                }}
              />
            </div>
          </div>
          {token && (
            <div className="space-y-1.5">
              <Label htmlFor="waitlist-code">6-digit code · required</Label>
              <Input
                id="waitlist-code"
                autoFocus
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                value={form.code}
                onChange={(e) => setForm({ ...form, code: e.target.value.replace(/\D/g, "").slice(0, 6) })}
                className="text-center font-mono text-lg tracking-[0.4em]"
              />
            </div>
          )}
          <p className="text-xs text-muted-foreground">
            One text from {config.businessName} if a spot opens on {day.label}. Msg &amp; data rates may apply. Reply
            STOP to opt out.
          </p>
          {error && (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          )}
          <Button
            type="submit"
            className="w-full"
            disabled={busy || !form.phone.trim() || (!!token && form.code.length < 6)}
          >
            {busy && <Spinner />}
            {token ? `Join the waitlist for ${day.label}` : "Text me a code"}
          </Button>
        </form>
      )}
    </div>
  );
}
