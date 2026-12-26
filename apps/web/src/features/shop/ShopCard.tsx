import { AtSign, Clock, LockKeyhole, MapPin, Moon, Phone, SunMedium } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";

import { SlotText } from "@/components/slot-text";
import { config } from "@/config";
import { loadSession, saveSession, timeLeft, useNow } from "@/lib/adminSession";
import { loadTheme, saveTheme, type Theme } from "@/lib/theme";
import { cn } from "@/lib/utils";

import { pickNote } from "./notes";

/** While the card is open, a new note this often. */
export const NOTE_EVERY_MS = 3200;

/** Order of appearance for the pull-down reveal (--i in index.css). */
const order = (i: number) => ({ ["--i" as string]: i });

function Row({ icon, i, children }: { icon: ReactNode; i: number; children: ReactNode }) {
  return (
    <li
      className="pull-reveal flex items-center gap-2.5 [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:opacity-80"
      style={order(i)}
    >
      {icon}
      <span className="min-w-0 truncate">{children}</span>
    </li>
  );
}

/**
 * Light or dark, kept on this device (lib/theme.ts): one switch, sun one end and moon the
 * other. A tap flips it; a swipe sets it to the side swiped toward.
 */
function ThemeSwitch({ i }: { i: number }) {
  const [theme, setTheme] = useState<Theme>(loadTheme);
  const start = useRef<number | null>(null);
  const swiped = useRef(false);
  const set = (next: Theme) => {
    saveTheme(next);
    setTheme(next);
  };
  const dark = theme === "dark";
  return (
    <button
      type="button"
      role="switch"
      aria-checked={dark}
      aria-label="Dark mode"
      className="pull-reveal relative flex h-9 w-[72px] shrink-0 touch-pan-y items-center justify-between rounded-full bg-white/15 px-2.5 backdrop-blur-sm pointer-coarse:h-11 pointer-coarse:w-[88px] [&_svg]:size-4"
      style={order(i)}
      onPointerDown={(e) => {
        start.current = e.clientX;
        swiped.current = false;
      }}
      onPointerUp={(e) => {
        const dx = start.current === null ? 0 : e.clientX - start.current;
        start.current = null;
        if (Math.abs(dx) < 12) return; // a tap: the click flips it
        swiped.current = true;
        set(dx > 0 ? "dark" : "light");
      }}
      onClick={() => {
        if (swiped.current) return void (swiped.current = false);
        set(dark ? "light" : "dark");
      }}
    >
      {/* The track's icons sit under the knob, which covers the one it's on with its own. */}
      <SunMedium aria-hidden className="text-white/80" />
      <Moon aria-hidden className="text-white/80" />
      <span
        aria-hidden
        className={cn(
          "absolute top-[3px] left-[3px] grid aspect-square h-[calc(100%-6px)] place-items-center rounded-full bg-white text-neutral-900 transition-transform duration-200 ease-out motion-reduce:transition-none",
          dark && "translate-x-9 pointer-coarse:translate-x-11",
        )}
      >
        {dark ? <Moon /> : <SunMedium />}
      </span>
    </button>
  );
}

/**
 * For the owner, when signed in on this device: the way back to the admin page, how long
 * the session has left, and signing out. Clients never see it.
 */
function OwnerRow({ i }: { i: number }) {
  const [session, setSession] = useState(loadSession);
  const now = useNow();
  if (!session || session.expiresAt * 1000 <= now) return null;
  return (
    <div className="pull-reveal flex items-center justify-between gap-3 text-sm" style={order(i)}>
      <a
        href="/admin"
        className="inline-flex h-9 items-center gap-1.5 rounded-full bg-white/15 px-3.5 backdrop-blur-sm pointer-coarse:h-11 [&_svg]:size-4"
      >
        <LockKeyhole aria-hidden />
        Owner page
        <span className="text-white/70">· {timeLeft(session, now)}</span>
      </a>
      <button
        type="button"
        onClick={() => {
          saveSession(null);
          setSession(null);
        }}
        className="h-9 px-1 text-white/85 underline decoration-white/40 underline-offset-4 hover:text-white pointer-coarse:h-11"
      >
        Sign out
      </button>
    </div>
  );
}

/**
 * What's behind the sheet when it's pulled down: a little note on top, which changes every
 * few seconds while the card is open and is picked fresh, out of sight, when it closes;
 * then the shop's details (each shows only when set, see config.shop), with the light/dark
 * switch beside them.
 */
export function ShopCard({ open }: { open: boolean }) {
  const [note, setNote] = useState(() => pickNote());

  useEffect(() => {
    if (!open) return () => {};
    const timer = setInterval(() => setNote((last) => pickNote(last)), NOTE_EVERY_MS);
    return () => {
      clearInterval(timer);
      setNote((last) => pickNote(last)); // closed: a new one for next time
    };
  }, [open]);

  const { hours, address, instagram, phone } = config.shop;
  let i = 1; // the note first
  const link = "underline decoration-white/40 underline-offset-4 hover:decoration-white";
  const rows = hours || address || instagram || phone;
  return (
    <div className="space-y-5 px-5 pt-2 pb-6 text-white">
      {/* Two lines tall whatever the note, so a new one never moves the sheet. */}
      <p
        className="pull-reveal text-[22px] leading-[1.1] font-light tracking-[-0.025em]"
        style={{ ...order(0), ["--slot-line" as string]: "2.2em" }}
      >
        <SlotText text={note} fillers={() => [pickNote(note), pickNote()]} />
      </p>
      <div className={cn("flex items-end gap-4", rows ? "justify-between" : "justify-end")}>
        {rows && (
          <ul className="min-w-0 space-y-2 text-sm">
            {hours && (
              <Row icon={<Clock />} i={i++}>
                {hours}
              </Row>
            )}
            {address && (
              <Row icon={<MapPin />} i={i++}>
                <a
                  className={link}
                  href={`https://maps.apple.com/?q=${encodeURIComponent(address)}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  {address}
                </a>
              </Row>
            )}
            {instagram && (
              <Row icon={<AtSign />} i={i++}>
                <a
                  className={link}
                  href={`https://instagram.com/${encodeURIComponent(instagram)}`}
                  target="_blank"
                  rel="noreferrer"
                >
                  {instagram}
                </a>
              </Row>
            )}
            {phone && (
              <Row icon={<Phone />} i={i++}>
                <a className={link} href={`tel:${phone.replace(/[^\d+]/g, "")}`}>
                  {phone}
                </a>
              </Row>
            )}
          </ul>
        )}
        <ThemeSwitch i={i} />
      </div>
      {open && <OwnerRow i={i + 1} />}
    </div>
  );
}
