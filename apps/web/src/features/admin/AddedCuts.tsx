import { History } from "lucide-react";
import { type FormEvent, useState } from "react";

import { Spinner } from "@/components/spinner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { messageOf, validPhone } from "@/features/booking/shared";
import { type AddedClient, ApiError, getAddedCuts, type NewClient, setAddedCuts } from "@/lib/api";

import { displayPhone } from "./SchedulePanel";

/**
 * Cuts booked outside the app (by text or in person), added by hand per client so they count on the
 * leaderboard and in the shop's numbers. The server spreads them over the months since the
 * client's first booked visit, in step with how busy the shop was. Someone who never booked
 * through the app is added by name too (and, if known, the year they started). Loads when opened.
 */
export function AddedCuts({ token, onSignedOut }: { token: string; onSignedOut: () => void }) {
  const [clients, setClients] = useState<AddedClient[] | null>(null);
  const [phone, setPhone] = useState("");
  const [cuts, setCuts] = useState("");
  const [note, setNote] = useState("");
  // The number has no booked visit: ask who they are.
  const [isNew, setIsNew] = useState(false);
  const [name, setName] = useState("");
  const [since, setSince] = useState("");
  const [busy, setBusy] = useState<string | null>(null); // the phone being saved, or "form"
  const [error, setError] = useState<string | null>(null);

  function failed(err: unknown) {
    if (err instanceof ApiError && err.status === 401) onSignedOut();
    setError(messageOf(err));
  }

  function load() {
    if (clients) return;
    getAddedCuts(token).then(setClients).catch(failed);
  }

  async function save(target: string, count: number, text: string, key: string, newClient: NewClient | null = null) {
    setBusy(key);
    setError(null);
    try {
      setClients(await setAddedCuts(token, target, count, text, newClient));
      return true;
    } catch (err) {
      if (key === "form" && err instanceof ApiError && err.status === 404) {
        setIsNew(true); // never booked through the app: the form asks for their name
        setError(null);
        return false;
      }
      failed(err);
      return false;
    } finally {
      setBusy(null);
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const count = Number(cuts);
    if (!validPhone(phone) || !Number.isInteger(count) || count < 1 || count > 999) {
      setError("Enter the number they book with and 1 to 999 cuts.");
      return;
    }
    const year = since ? Number(since) : null;
    if (isNew && !name.trim()) {
      setError("Add their name: it's how the leaderboard shows them.");
      return;
    }
    if (isNew && year !== null && (!Number.isInteger(year) || year < 2000 || year > new Date().getFullYear())) {
      setError(`Enter the year they started, 2000 to ${new Date().getFullYear()}, or leave it blank.`);
      return;
    }
    if (await save(phone, count, note.trim(), "form", isNew ? { name: name.trim(), sinceYear: year } : null)) {
      setPhone("");
      setCuts("");
      setNote("");
      setIsNew(false);
      setName("");
      setSince("");
    }
  }

  function edit(client: AddedClient) {
    setPhone(displayPhone(client.phone));
    setCuts(String(client.added));
    setNote(client.note);
  }

  return (
    <details
      className="group mx-4 mb-5 rounded-2xl border px-3 py-3 text-sm"
      onToggle={(e) => (e.currentTarget.open ? load() : undefined)}
    >
      <summary className="flex cursor-pointer list-none items-center gap-2 pointer-coarse:min-h-11">
        <History className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <span className="font-medium">Add cuts booked outside the app</span>
      </summary>
      <div className="mt-3 space-y-3">
        <p className="text-muted-foreground">
          For cuts booked by text or in person, so they still count on the leaderboard and in the shop's numbers.
          They're spread over the months since the client's first booking here, more in the busier months. Not on
          streaks. Saving again replaces the number.
        </p>
        <form onSubmit={submit} noValidate className="space-y-2">
          <div className="space-y-1">
            <Label htmlFor="added-phone">Their mobile number</Label>
            <Input
              id="added-phone"
              type="tel"
              inputMode="tel"
              autoComplete="off"
              value={phone}
              onChange={(e) => {
                setPhone(e.target.value);
                setIsNew(false);
              }}
            />
          </div>
          {isNew && (
            <div className="space-y-2 rounded-xl bg-muted/60 p-3">
              <p className="text-muted-foreground">
                They haven't booked through the app yet. Add their name to put them on the leaderboard; they get a
                client profile in Square too.
              </p>
              <div className="flex gap-2">
                <div className="min-w-0 flex-1 space-y-1">
                  <Label htmlFor="added-name">Their name</Label>
                  <Input
                    id="added-name"
                    autoComplete="off"
                    maxLength={60}
                    placeholder="First and last"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                </div>
                <div className="w-28 space-y-1">
                  <Label htmlFor="added-since">Since (year)</Label>
                  <Input
                    id="added-since"
                    type="number"
                    inputMode="numeric"
                    min={2000}
                    max={new Date().getFullYear()}
                    placeholder="Optional"
                    value={since}
                    onChange={(e) => setSince(e.target.value)}
                  />
                </div>
              </div>
            </div>
          )}
          <div className="flex gap-2">
            <div className="w-24 space-y-1">
              <Label htmlFor="added-cuts">Cuts</Label>
              <Input
                id="added-cuts"
                type="number"
                inputMode="numeric"
                min={1}
                max={999}
                value={cuts}
                onChange={(e) => setCuts(e.target.value)}
              />
            </div>
            <div className="min-w-0 flex-1 space-y-1">
              <Label htmlFor="added-note">Note (optional)</Label>
              <Input
                id="added-note"
                maxLength={120}
                placeholder="Books by text"
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
            </div>
          </div>
          <Button type="submit" className="w-full" disabled={busy !== null || !phone || !cuts}>
            {busy === "form" && <Spinner />}
            {isNew ? "Add them and their cuts" : "Add cuts"}
          </Button>
        </form>
        {error && <p className="text-destructive">{error}</p>}
        {!clients && !error && (
          <p className="flex items-center gap-2 text-muted-foreground">
            <Spinner /> Getting the added cuts…
          </p>
        )}
        {clients && clients.length > 0 && (
          <ul aria-label="Added cuts" className="divide-y">
            {clients.map((c) => {
              const name = c.name ?? displayPhone(c.phone);
              return (
                <li key={c.phone} className="flex items-center gap-2 py-1.5">
                  <div className="min-w-0 flex-1">
                    <p className="truncate">{name}</p>
                    <p className="text-xs text-muted-foreground tabular-nums">
                      {c.booked} booked + {c.added} added
                    </p>
                    {c.note && <p className="truncate text-xs text-muted-foreground">{c.note}</p>}
                  </div>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="pointer-coarse:h-11"
                    disabled={busy !== null}
                    onClick={() => edit(c)}
                    aria-label={`Change ${name}`}
                  >
                    Change
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    className="w-20 pointer-coarse:h-11"
                    disabled={busy !== null}
                    onClick={() => save(c.phone, 0, "", c.phone)}
                    aria-label={`Take off ${name}'s added cuts`}
                  >
                    {busy === c.phone ? <Spinner /> : "Take off"}
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </details>
  );
}
