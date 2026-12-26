import { CalendarClock, LogOut } from "lucide-react";
import { type FormEvent, useCallback, useEffect, useState } from "react";

import { Loading } from "@/components/loading";
import { Spinner } from "@/components/spinner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { config } from "@/config";
import { DmLink, formatDay, messageOf, Notice, Section, validPhone } from "@/features/booking/shared";
import { ManageBooking } from "@/features/booking/ManageBooking";
import type { StylePick } from "@/features/consult/StylePicks";
import {
  ApiError,
  getVisits,
  type PastVisit,
  signInToVisits,
  type UpcomingVisit,
  type Visits,
  type VisitsSession,
} from "@/lib/api";
import { cn } from "@/lib/utils";

import { LeaderboardView } from "./LeaderboardView";
import { StyleGallery } from "./StyleGallery";
import { ShopStatsView } from "./ShopStatsView";
import { loadVisitsSession, saveVisitsSession, takeLinkSession } from "./session";

function monthYear(day: string) {
  const [y, m] = day.split("-").map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString("en-US", { month: "long", year: "numeric" });
}

function SignIn({ onSignedIn }: { onSignedIn: (session: VisitsSession, visits: Visits) => void }) {
  const [phone, setPhone] = useState("");
  const [reference, setReference] = useState("");
  const [phoneTouched, setPhoneTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setPhoneTouched(true);
    if (!validPhone(phone) || !reference.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const { session, visits } = await signInToVisits(phone, reference.trim());
      onSignedIn(session, visits);
    } catch (err) {
      setError(messageOf(err));
      setBusy(false);
    }
  }

  const phoneInvalid = phoneTouched && !validPhone(phone);
  return (
    <div className="space-y-6 px-4 py-5">
      <div>
        <h2 className="text-xl font-semibold tracking-tight">See your visits</h2>
        <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
          Your next appointment and past cuts, with what you asked for. Sign in with the number you book with and the
          reference of a cut you've had in the past year.
        </p>
      </div>
      <form onSubmit={submit} className="space-y-4" noValidate>
        <div className="space-y-2">
          <Label htmlFor="visits-phone">Mobile number</Label>
          <Input
            id="visits-phone"
            type="tel"
            autoComplete="tel"
            inputMode="tel"
            aria-invalid={phoneInvalid}
            aria-describedby={phoneInvalid ? "visits-phone-error" : undefined}
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            onBlur={() => phone && setPhoneTouched(true)}
          />
          {phoneInvalid && (
            <p id="visits-phone-error" className="text-xs text-destructive">
              Enter the 10-digit number you book with.
            </p>
          )}
        </div>
        <div className="space-y-2">
          <Label htmlFor="visits-reference">Booking reference</Label>
          <Input
            id="visits-reference"
            autoComplete="off"
            autoCapitalize="characters"
            placeholder="7KQ2XD"
            className="font-mono tracking-widest uppercase"
            value={reference}
            onChange={(e) => setReference(e.target.value)}
          />
          <p className="text-xs leading-relaxed text-muted-foreground">
            It was on the screen when you booked. Don't have one?{" "}
            {config.shop.instagram ? (
              <>
                <DmLink handle={config.shop.instagram} className="underline underline-offset-4" /> for a sign-in link.
              </>
            ) : (
              "Ask us for a sign-in link."
            )}
          </p>
        </div>
        {error && <Notice>{error}</Notice>}
        <Button type="submit" className="w-full" size="lg" disabled={busy || !phone.trim() || !reference.trim()}>
          {busy && <Spinner />}
          {busy ? "Signing in…" : "See my visits"}
        </Button>
      </form>
    </div>
  );
}

function PaidTag({ paid }: { paid: boolean | null }) {
  if (paid === null) return null;
  return (
    <span
      className={cn(
        "shrink-0 rounded-full px-2 py-0.5 text-xs",
        paid ? "bg-success/10 text-success" : "bg-destructive/10 text-destructive",
      )}
    >
      {paid ? "Paid" : "Not paid yet"}
    </span>
  );
}

type Sub = "board" | "stats" | "styles" | "mine";
const SUBS: { id: Sub; label: string }[] = [
  { id: "board", label: "Leaderboard" },
  { id: "stats", label: "Shop stats" },
  { id: "styles", label: "Styles" },
  { id: "mine", label: "Your visits" },
];

/**
 * The Visits tab, in four parts: the Leaderboard, which it opens on, Shop stats (the shop's
 * own numbers), Styles (the gallery of the shop's cuts, by style), and Your visits (sign in with phone number and a booking reference or a link
 * from the shop, kept on this device for 30 days). Opening a sign-in link goes straight to
 * Your visits.
 */
export function VisitsPanel({
  onBook,
  onBookAgain,
  onBookStyle,
}: {
  onBook: () => void;
  onBookAgain: (visit: PastVisit) => void;
  onBookStyle: (pick: StylePick) => void;
}) {
  const [opened] = useState(() => {
    const link = takeLinkSession();
    return { session: link ?? loadVisitsSession(), fromLink: link !== null };
  });
  const [session, setSession] = useState<VisitsSession | null>(opened.session);
  const [sub, setSub] = useState<Sub>(opened.fromLink ? "mine" : "board");
  const [managing, setManaging] = useState(false);

  const signIn = useCallback((next: VisitsSession) => {
    saveVisitsSession(next);
    setSession(next);
  }, []);
  const signOut = useCallback(() => {
    saveVisitsSession(null);
    setSession(null);
  }, []);

  return (
    <div>
      {!managing && (
        <div role="tablist" aria-label="Visits" className="mx-4 mt-4 grid grid-cols-4 rounded-full bg-muted p-[3px]">
          {SUBS.map((s) => (
            <button
              key={s.id}
              type="button"
              role="tab"
              aria-selected={sub === s.id}
              onClick={() => setSub(s.id)}
              className={cn(
                "tap h-9 rounded-full px-1 text-[13px] whitespace-nowrap transition-colors",
                sub === s.id ? "bg-background font-medium shadow-sm" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {s.label}
            </button>
          ))}
        </div>
      )}
      {sub === "stats" ? (
        <div className="px-4 py-5">
          <ShopStatsView />
        </div>
      ) : sub === "styles" ? (
        <div className="px-4 py-5">
          <StyleGallery onBook={onBookStyle} />
        </div>
      ) : sub === "board" ? (
        <div className="px-4 py-5">
          <LeaderboardView session={session} onSignIn={() => setSub("mine")} onSignedOut={signOut} />
        </div>
      ) : (
        <YourVisits
          session={session}
          onSignedIn={signIn}
          onSignOut={signOut}
          onManaging={setManaging}
          onBook={onBook}
          onBookAgain={onBookAgain}
        />
      )}
    </div>
  );
}

function YourVisits({
  session,
  onSignedIn,
  onSignOut,
  onManaging,
  onBook,
  onBookAgain,
}: {
  session: VisitsSession | null;
  onSignedIn: (session: VisitsSession) => void;
  onSignOut: () => void;
  onManaging: (managing: boolean) => void;
  onBook: () => void;
  onBookAgain: (visit: PastVisit) => void;
}) {
  const [visits, setVisits] = useState<Visits | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [managing, setManagingVisit] = useState<UpcomingVisit | null>(null);
  const setManaging = (visit: UpcomingVisit | null) => {
    setManagingVisit(visit);
    onManaging(visit !== null);
  };

  const signOut = useCallback(() => {
    onSignOut();
    setVisits(null);
    setError(null);
  }, [onSignOut]);

  const load = useCallback(
    (token: string) => {
      setError(null);
      getVisits(token)
        .then(setVisits)
        .catch((err) => {
          if (err instanceof ApiError && err.status === 401) signOut();
          else setError(messageOf(err));
        });
    },
    [signOut],
  );

  useEffect(() => {
    if (session && !visits) load(session.token);
  }, [session, visits, load]);

  if (!session) {
    return (
      <SignIn
        onSignedIn={(next, found) => {
          onSignedIn(next);
          setVisits(found);
        }}
      />
    );
  }

  if (managing) {
    return (
      <ManageBooking
        found={{ phone: session.phone, booking: { ...managing, status: "booked" } }}
        backLabel="Your visits"
        onDone={() => {
          setManaging(null);
          setVisits(null); // read again: it may have moved or been cancelled
        }}
      />
    );
  }

  if (!visits) {
    return (
      <div className="px-4 py-5">
        {error ? (
          <Notice
            action={
              <Button variant="outline" size="sm" onClick={() => load(session.token)}>
                Try again
              </Button>
            }
          >
            {error}
          </Notice>
        ) : (
          <Loading>Getting your visits…</Loading>
        )}
      </div>
    );
  }

  const since = visits.clientSince && `Client since ${monthYear(visits.clientSince)}`;
  const count = `${visits.visitsThisYear} ${visits.visitsThisYear === 1 ? "visit" : "visits"} in the past year`;

  return (
    <div className="space-y-8 px-4 py-5">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-xl font-semibold tracking-tight">
            {visits.firstName ? `Hi ${visits.firstName}` : "Your visits"}
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">{since ? `${since}, ${count}` : count}</p>
        </div>
        <Button variant="ghost" size="sm" onClick={signOut} className="-mr-2 shrink-0 text-muted-foreground">
          <LogOut />
          Sign out
        </Button>
      </div>

      <Section title="Coming up">
        {visits.upcoming.length === 0 ? (
          <div className="flex items-center justify-between gap-3 rounded-2xl border px-4 py-3">
            <p className="text-sm text-muted-foreground">Nothing booked yet.</p>
            <Button size="sm" onClick={onBook}>
              Book a cut
            </Button>
          </div>
        ) : (
          <ul className="space-y-3">
            {visits.upcoming.map((visit) => (
              <li key={visit.reference} className="space-y-3 rounded-2xl border px-4 py-3">
                <div>
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="font-medium">{visit.service}</span>
                    <span className="font-mono text-xs text-muted-foreground">#{visit.reference}</span>
                  </div>
                  <p className="mt-1 flex items-center gap-1.5 text-sm text-muted-foreground">
                    <CalendarClock className="size-4" aria-hidden />
                    {visit.when}
                  </p>
                </div>
                <Button variant="outline" className="w-full" onClick={() => setManaging(visit)}>
                  Change or cancel
                </Button>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Past visits">
        {visits.past.length === 0 ? (
          <p className="text-sm text-muted-foreground">No visits in the past year yet.</p>
        ) : (
          <ul className="divide-y" aria-label="Past visits">
            {visits.past.map((visit) => (
              <li key={visit.reference} className="space-y-1 py-3 first:pt-0">
                <div className="flex items-center justify-between gap-3">
                  <span className="font-medium">{visit.service}</span>
                  <PaidTag paid={visit.paid} />
                </div>
                <p className="text-sm text-muted-foreground">{formatDay(visit.date)}</p>
                {visit.note && <p className="text-sm">“{visit.note}”</p>}
                <button
                  type="button"
                  onClick={() => onBookAgain(visit)}
                  className="min-h-9 text-sm font-medium underline underline-offset-4 pointer-coarse:min-h-11"
                >
                  Book this again
                </button>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </div>
  );
}
