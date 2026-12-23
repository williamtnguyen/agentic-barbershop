import { AtSign, Clock, MapPin, Moon, Phone, SunMedium } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";

import { SlotText } from "@/components/slot-text";
import { config } from "@/config";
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

const LOOKS: { theme: Theme; label: string; icon: ReactNode }[] = [
  { theme: "light", label: "Light", icon: <SunMedium /> },
  { theme: "dark", label: "Dark", icon: <Moon /> },
];

/** Light or dark, kept on this device (lib/theme.ts): two icons, no words. */
function Appearance({ i }: { i: number }) {
  const [theme, setTheme] = useState<Theme>(loadTheme);
  return (
    <div
      role="radiogroup"
      aria-label="Appearance"
      className="pull-reveal inline-flex rounded-full bg-white/15 p-[3px] backdrop-blur-sm"
      style={order(i)}
    >
      {LOOKS.map((look) => (
        <button
          key={look.theme}
          type="button"
          role="radio"
          aria-checked={theme === look.theme}
          aria-label={look.label}
          title={look.label}
          onClick={() => {
            saveTheme(look.theme);
            setTheme(look.theme);
          }}
          className={cn(
            "flex size-8 items-center justify-center rounded-full transition-colors pointer-coarse:size-11 [&_svg]:size-4",
            theme === look.theme ? "bg-white text-neutral-900" : "text-white/85 hover:text-white",
          )}
        >
          {look.icon}
        </button>
      ))}
    </div>
  );
}

/**
 * What's behind the sheet when it's pulled down: the shop's details (each shows only
 * when set, see config.shop) and a little note, which changes every few seconds while the
 * card is open and is picked fresh, out of sight, when it closes. Last, light or dark.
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
  let i = 0;
  const link = "underline decoration-white/40 underline-offset-4 hover:decoration-white";
  return (
    <div className="space-y-5 px-5 pt-2 pb-6 text-white">
      {(hours || address || instagram || phone) && (
        <ul className="space-y-2 text-sm">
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
      {/* Two lines tall whatever the note, so a new one never moves the sheet. */}
      <p
        className="pull-reveal text-[22px] leading-[1.1] font-light tracking-[-0.025em]"
        style={{ ...order(i), ["--slot-line" as string]: "2.2em" }}
      >
        <SlotText text={note} fillers={() => [pickNote(note), pickNote()]} />
      </p>
      <Appearance i={i + 1} />
    </div>
  );
}
