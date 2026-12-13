import { ChevronDown, Users } from "lucide-react";
import { useEffect, useState } from "react";

import { type DuplicateClient, getDuplicateClients } from "@/lib/api";

import { displayPhone } from "./SchedulePanel";

function monthOf(day: string) {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString("en-US", { month: "short", year: "numeric" });
}

/**
 * Clients with more than one Square profile for one phone number (they booked on Square's own
 * page with two emails), so the owner can merge them in Square. Shows nothing when there are
 * none, and stays quiet if they can't be read: the schedule above reports Square problems.
 */
export function DuplicateClients({ token }: { token: string }) {
  const [clients, setClients] = useState<DuplicateClient[]>([]);

  useEffect(() => {
    let live = true;
    getDuplicateClients(token)
      .then((found) => live && setClients(found))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [token]);

  if (clients.length === 0) return null;
  const summary =
    clients.length === 1
      ? `${clients[0].profiles[0].name} has ${clients[0].profiles.length} Square profiles`
      : `${clients.length} clients have more than one Square profile`;

  return (
    <details className="group mx-4 mb-5 rounded-2xl border text-sm">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2.5 pointer-coarse:min-h-11">
        <Users className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <span className="flex-1">{summary}</span>
        <ChevronDown className="size-4 text-muted-foreground transition-transform group-open:rotate-180" aria-hidden />
      </summary>
      <div className="space-y-3 border-t px-3 py-3">
        <p className="leading-relaxed text-muted-foreground">
          The site already counts each as one client: bookings and what they owe come from every profile. To tidy up,
          merge them in Square: Customers, open a profile, then ••• › Merge customer. A merge can't be undone. If one
          had Text consent, check the merged profile still shows it.
        </p>
        <ul className="divide-y" aria-label="Clients with more than one profile">
          {clients.map((client) => (
            <li key={client.phone} className="py-2.5">
              <p className="font-medium tabular-nums">{displayPhone(client.phone)}</p>
              <ul className="mt-1 space-y-1">
                {client.profiles.map((profile) => (
                  <li key={profile.id} className="flex flex-wrap items-center gap-x-2 text-muted-foreground">
                    <span className="text-foreground">{profile.name}</span>
                    {profile.email && <span className="break-all">{profile.email}</span>}
                    {profile.created && <span>made {monthOf(profile.created)}</span>}
                    {profile.main && (
                      <span className="rounded-full bg-muted px-2 py-0.5 text-xs text-foreground">
                        New bookings go here
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      </div>
    </details>
  );
}
