import { ImagePlus, Plus, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Spinner } from "@/components/spinner";
import { Button } from "@/components/ui/button";
import { messageOf, Notice } from "@/features/booking/shared";
import {
  addStyle,
  addStylePhoto,
  ApiError,
  editStyle,
  getStylePhotos,
  removeStyle,
  removeStylePhoto,
  type StylePhotos,
} from "@/lib/api";
import { cn } from "@/lib/utils";

import { type ShrunkPhoto, shrinkPhoto } from "./shrinkPhoto";
import { editOf, StyleForm } from "./StyleForm";

type Show = "on" | "off" | "missing";

const BLANK = { on: true, name: "", ask_for: "", barber_notes: "", effects: {} };

/**
 * The shop's styles: the catalog the consult picks from. Every style is listed with its
 * first photo or an empty slot; opening one edits it (on or off, its words, how it's matched
 * to faces) and its photos (added only with the client's OK). The owner can add styles of
 * their own, starting from the closest built-in one.
 */
export function StylePhotosPanel({ token, onSignedOut }: { token: string; onSignedOut: () => void }) {
  const [styles, setStyles] = useState<StylePhotos[] | null>(null);
  const [show, setShow] = useState<Show | null>(null); // null: missing ones first, if any
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function failed(err: unknown) {
    if (err instanceof ApiError && err.status === 401) onSignedOut();
    setError(messageOf(err));
  }

  useEffect(() => {
    getStylePhotos(token).then(setStyles).catch(failed);
  }, [token]);

  if (!styles) {
    return error ? (
      <div className="px-4 py-5">
        <Notice>{error}</Notice>
      </div>
    ) : (
      <p className="flex items-center gap-2 px-4 py-5 text-sm text-muted-foreground">
        <Spinner /> Getting your styles…
      </p>
    );
  }

  const on = styles.filter((s) => s.on).length;
  const missing = styles.filter((s) => s.on && s.photos.length === 0).length;
  const showing: Show = show ?? "on";
  // The open style stays put while it's open, even once it no longer fits the filter (say,
  // its first photo just went up under "Missing a photo").
  const shown = styles.filter(
    (s) => s.id === open || (showing === "on" ? s.on : showing === "off" ? !s.on : s.on && !s.photos.length),
  );
  const replace = (style: StylePhotos) => setStyles((all) => all!.map((s) => (s.id === style.id ? style : s)));

  return (
    <div className="space-y-4 px-4 py-5">
      <div>
        <h2 className="text-xl font-semibold tracking-tight">Styles</h2>
        <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
          The consult picks only from styles that are on. More are under Off to turn on or to start a new style from.
        </p>
      </div>
      {adding ? (
        <section aria-label="Add a style" className="space-y-3 rounded-[20px] border p-4">
          <h3 className="font-semibold">Add a style</h3>
          <StyleForm
            initial={BLANK}
            starts={styles.filter((s) => !s.custom)}
            submitLabel="Add style"
            onCancel={() => setAdding(false)}
            onSubmit={async (edit, like) => {
              try {
                const added = await addStyle(token, like!, edit);
                setStyles((all) => [...all!, added]);
                setAdding(false);
                setShow("on");
                setOpen(added.id);
              } catch (err) {
                if (err instanceof ApiError && err.status === 401) onSignedOut();
                throw err;
              }
            }}
          />
        </section>
      ) : (
        <Button variant="outline" className="w-full pointer-coarse:h-11" onClick={() => setAdding(true)}>
          <Plus />
          Add a style
        </Button>
      )}
      <div role="radiogroup" aria-label="Show" className="flex flex-wrap gap-1.5">
        {(
          [
            ["on", `On ${on}`],
            ["off", `Off ${styles.length - on}`],
            ["missing", `Missing a photo ${missing}`],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={showing === id}
            onClick={() => setShow(id)}
            className={cn(
              "h-9 rounded-full border px-3.5 text-sm pointer-coarse:h-11",
              showing === id ? "border-foreground bg-foreground text-background" : "text-muted-foreground",
            )}
          >
            {label}
          </button>
        ))}
      </div>
      {shown.length === 0 ? (
        <p className="rounded-2xl border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
          {showing === "missing"
            ? "Every style that's on has a photo."
            : showing === "off"
              ? "Every style is on."
              : "No styles are on."}
        </p>
      ) : (
        <ul aria-label="Styles" className="divide-y border-t">
          {shown.map((style) => (
            <li key={style.id} className="py-2.5">
              <div className="flex items-center gap-3">
                <Thumb style={style} />
                <div className="min-w-0 flex-1">
                  <p className={cn("line-clamp-2 font-medium", !style.on && "text-muted-foreground line-through")}>
                    {style.name}
                  </p>
                  <p className="text-sm text-muted-foreground">
                    {[
                      !style.on && "Off",
                      style.custom && "Yours",
                      style.edited && "Edited",
                      style.photos.length === 0
                        ? "no photo yet"
                        : `${style.photos.length} ${style.photos.length === 1 ? "photo" : "photos"}`,
                    ]
                      .filter(Boolean)
                      .join(", ")
                      .replace(/^./, (c) => c.toUpperCase())}
                  </p>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  className="pointer-coarse:h-11"
                  aria-expanded={open === style.id}
                  aria-label={open === style.id ? `Close ${style.name}` : `Edit ${style.name}`}
                  onClick={() => setOpen(open === style.id ? null : style.id)}
                >
                  {open === style.id ? "Close" : "Edit"}
                </Button>
              </div>
              {open === style.id && (
                <StyleDetails
                  key={style.id}
                  token={token}
                  style={style}
                  onChange={replace}
                  onRemoved={(all) => {
                    setStyles(all);
                    setOpen(null);
                  }}
                  onSignedOut={onSignedOut}
                />
              )}
              {open === style.id && (
                <StyleEditor
                  key={style.id}
                  token={token}
                  style={style}
                  onChange={replace}
                  onDone={() => setOpen(null)}
                  onSignedOut={onSignedOut}
                />
              )}
            </li>
          ))}
        </ul>
      )}
      {error && <p className="text-sm text-destructive">{error}</p>}
    </div>
  );
}

/** A style's words, on/off and face-matching numbers; reset (built-in) or delete (yours). */
function StyleDetails({
  token,
  style,
  onChange,
  onRemoved,
  onSignedOut,
}: {
  token: string;
  style: StylePhotos;
  onChange: (s: StylePhotos) => void;
  onRemoved: (all: StylePhotos[]) => void;
  onSignedOut: () => void;
}) {
  const [asked, setAsked] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0); // remounts the form with fresh values after a reset

  function failed(err: unknown) {
    if (err instanceof ApiError && err.status === 401) onSignedOut();
    setError(messageOf(err));
  }

  async function remove() {
    if (!asked) return setAsked(true);
    try {
      const all = await removeStyle(token, style.id);
      if (style.custom) return onRemoved(all);
      onChange(all.find((s) => s.id === style.id)!);
      setVersion((v) => v + 1);
      setAsked(false);
    } catch (err) {
      failed(err);
    }
  }

  const removable = style.custom || style.edited;
  return (
    <section aria-label={`Edit ${style.name}`} className="mt-3 rounded-[20px] border p-4">
      <StyleForm
        key={version}
        initial={editOf(style)}
        submitLabel={saved ? "Saved" : "Save"}
        onSubmit={async (edit) => {
          try {
            onChange(await editStyle(token, style.id, edit));
            setSaved(true);
            setTimeout(() => setSaved(false), 1500);
          } catch (err) {
            if (err instanceof ApiError && err.status === 401) onSignedOut();
            throw err;
          }
        }}
        extra={
          removable && (
            <Button
              type="button"
              variant={asked ? "destructive" : "ghost"}
              className="w-full pointer-coarse:h-11"
              onClick={remove}
            >
              {style.custom
                ? asked
                  ? "Tap again to delete it and its photos"
                  : "Delete this style"
                : asked
                  ? "Tap again to put it back"
                  : "Put back as it was"}
            </Button>
          )
        }
      />
      {error && <p className="mt-2 text-sm text-destructive">{error}</p>}
    </section>
  );
}

function Thumb({ style }: { style: StylePhotos }) {
  const first = style.photos[0];
  return first ? (
    <img src={first.url} alt="" className="size-14 shrink-0 rounded-xl object-cover" loading="lazy" />
  ) : (
    <span
      aria-hidden
      className="grid size-14 shrink-0 place-items-center rounded-xl border-[1.5px] border-dashed border-muted-foreground/40 text-muted-foreground"
    >
      <Plus className="size-4" />
    </span>
  );
}

function StyleEditor({
  token,
  style,
  onChange,
  onDone,
  onSignedOut,
}: {
  token: string;
  style: StylePhotos;
  onChange: (s: StylePhotos) => void;
  onDone: () => void;
  onSignedOut: () => void;
}) {
  const file = useRef<HTMLInputElement>(null);
  const [picked, setPicked] = useState<ShrunkPhoto | null>(null);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState<"reading" | "uploading" | string | null>(null); // or a photo id
  const [removing, setRemoving] = useState<string | null>(null); // asked once, tap again to remove
  const [error, setError] = useState<string | null>(null);

  useEffect(() => () => void (picked && URL.revokeObjectURL(picked.url)), [picked]);

  function failed(err: unknown) {
    if (err instanceof ApiError && err.status === 401) onSignedOut();
    setError(messageOf(err));
  }

  async function choose(chosen: File | undefined) {
    if (!chosen) return;
    setError(null);
    setBusy("reading");
    try {
      setPicked(await shrinkPhoto(chosen));
    } catch {
      setError("Couldn't read that photo. Try another one.");
    } finally {
      setBusy(null);
    }
  }

  async function upload() {
    if (!picked || !consent) return;
    setBusy("uploading");
    setError(null);
    try {
      onChange(await addStylePhoto(token, style.id, picked.base64));
      setPicked(null);
      setConsent(false);
    } catch (err) {
      failed(err);
    } finally {
      setBusy(null);
    }
  }

  async function remove(photoId: string) {
    if (removing !== photoId) return setRemoving(photoId);
    setBusy(photoId);
    setError(null);
    try {
      onChange(await removeStylePhoto(token, style.id, photoId));
      setRemoving(null);
    } catch (err) {
      failed(err);
    } finally {
      setBusy(null);
    }
  }

  return (
    <section aria-label={`Photos of ${style.name}`} className="mt-3 space-y-4 rounded-[20px] border p-4">
      {style.photos.length > 0 && (
        <ul aria-label="Photos" className="flex gap-2 overflow-x-auto pb-1">
          {style.photos.map((p, i) => (
            <li key={p.id} className="relative shrink-0">
              <img
                src={p.url}
                alt={`${style.name}, photo ${i + 1}`}
                className="aspect-[4/5] w-24 rounded-xl object-cover"
              />
              <Button
                variant={removing === p.id ? "destructive" : "secondary"}
                size="sm"
                className="absolute right-1 bottom-1 h-7 px-2 text-xs pointer-coarse:h-9"
                disabled={busy !== null}
                onClick={() => remove(p.id)}
                aria-label={removing === p.id ? `Tap again to remove photo ${i + 1}` : `Remove photo ${i + 1}`}
              >
                {busy === p.id ? <Spinner /> : removing === p.id ? "Remove?" : <X className="size-3.5" />}
              </Button>
            </li>
          ))}
        </ul>
      )}
      <h3 className="font-semibold">Add a photo: {style.name}</h3>
      <div className="flex items-start gap-3.5">
        <button
          type="button"
          onClick={() => file.current?.click()}
          className={cn(
            "grid aspect-[4/5] w-32 shrink-0 place-items-center overflow-hidden rounded-[14px] text-sm text-muted-foreground",
            picked ? "" : "border-[1.5px] border-dashed border-muted-foreground/40",
          )}
          aria-label={picked ? "Choose a different photo" : "Choose a photo"}
        >
          {busy === "reading" ? (
            <Spinner />
          ) : picked ? (
            <img src={picked.url} alt="The photo to add" className="size-full object-cover" />
          ) : (
            <span className="flex flex-col items-center gap-1.5 px-2 text-center">
              <ImagePlus className="size-5" aria-hidden />
              Choose a photo
            </span>
          )}
        </button>
        <p className="text-sm leading-relaxed text-muted-foreground">
          A side or three-quarter view shows the fade and the top best. The picks show it upright, cropped to fit.
        </p>
      </div>
      <input
        ref={file}
        type="file"
        accept="image/*"
        className="sr-only"
        tabIndex={-1}
        aria-label="Photo file"
        onChange={(e) => {
          void choose(e.target.files?.[0]);
          e.target.value = "";
        }}
      />
      <label className="flex items-start gap-2.5 text-sm leading-snug">
        <input
          type="checkbox"
          checked={consent}
          onChange={(e) => setConsent(e.target.checked)}
          className="mt-0.5 size-5 shrink-0 accent-foreground"
        />
        <span>
          The client said this photo can be shown <span className="text-muted-foreground">(required)</span>
        </span>
      </label>
      <div className="flex gap-2">
        <Button className="flex-1" onClick={upload} disabled={!picked || !consent || busy !== null}>
          {busy === "uploading" && <Spinner />}
          Upload
        </Button>
        <Button variant="outline" className="flex-1" onClick={onDone} disabled={busy === "uploading"}>
          Done
        </Button>
      </div>
      {error && <p className="text-sm text-destructive">{error}</p>}
    </section>
  );
}
