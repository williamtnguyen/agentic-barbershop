import { AtSign, Clock, MapPin, Phone } from "lucide-react";
import type { ReactNode } from "react";

import { config } from "@/config";

function Row({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <li className="flex items-center gap-2.5 [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:opacity-80">
      {icon}
      <span className="min-w-0 truncate">{children}</span>
    </li>
  );
}

/**
 * What's behind the sheet when it's pulled down: the shop's details (each shows only
 * when set, see config.shop) and a little note.
 */
export function ShopCard({ note }: { note: string }) {
  const { hours, address, instagram, phone } = config.shop;
  const link = "underline decoration-white/40 underline-offset-4 hover:decoration-white";
  return (
    <div className="space-y-5 px-5 pt-2 pb-6 text-white">
      {(hours || address || instagram || phone) && (
        <ul className="space-y-2 text-sm">
          {hours && <Row icon={<Clock />}>{hours}</Row>}
          {address && (
            <Row icon={<MapPin />}>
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
            <Row icon={<AtSign />}>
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
            <Row icon={<Phone />}>
              <a className={link} href={`tel:${phone.replace(/[^\d+]/g, "")}`}>
                {phone}
              </a>
            </Row>
          )}
        </ul>
      )}
      <p className="text-[26px] leading-[1.1] font-light tracking-[-0.03em]">{note}</p>
    </div>
  );
}
