import {
  closestCenter,
  DndContext,
  type DragEndEvent,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import {
  arrayMove,
  horizontalListSortingStrategy,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  AtSign,
  ChevronLeft,
  ChevronRight,
  Film,
  GripHorizontal,
  ImagePlus,
  Play,
  Plus,
  Search,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Spinner } from "@/components/spinner";
import { Button } from "@/components/ui/button";
import { messageOf, Notice } from "@/features/booking/shared";
import {
  addFromInstagram,
  addStyle,
  addStylePhoto,
  addStyleVideo,
  ApiError,
  editStyle,
  connectInstagram,
  disconnectInstagram,
  getInstagramPosts,
  getInstagramStatus,
  getStylePhotos,
  type InstagramPost,
  type InstagramStatus,
  type DeletedStyle,
  removeStyle,
  removeStylePhoto,
  reorderStylePhotos,
  resetStyle,
  type StyleCatalog,
  type StylePhotos,
} from "@/lib/api";
import { drawingFor, portraitOf } from "@/lib/styleArt";
import { cn } from "@/lib/utils";

import { type PickedVideo, readVideo } from "./readVideo";
import { type ShrunkPhoto, shrinkPhoto } from "./shrinkPhoto";
import { editOf, StyleForm } from "./StyleForm";

type Show = "on" | "off" | "missing";

const BLANK = { on: true, name: "", ask_for: "", barber_notes: "", effects: {} };

/**
 * The shop's styles: the catalog the consult picks from. Every style is listed with its
 * first photo or an empty slot, filtered or searched by name; opening one shows just that
 * style, to edit its photos (added only with the client's OK) and details (on or off, its
 * words, how it's matched to faces), or delete it. The owner can add styles of their own,
 * starting from the closest built-in one, and bring back a built-in one they deleted.
 */
/** How connecting Instagram went, as the API says on the way back from Meta. */
export const INSTAGRAM_OUTCOMES = {
  connected: "Instagram is connected. Open a style and tap From Instagram to add your posts.",
  "no-account":
    "Meta didn't share an Instagram account. Add the shop's Instagram to your business portfolio (Business settings → Accounts → Instagram accounts), then connect again and pick it.",
  declined: "Connecting was cancelled in Meta. Open a style, tap From Instagram and try again.",
  expired: "That connect link expired. Open a style, tap From Instagram and start again.",
  meta: "Meta didn't finish connecting. Try again; if it keeps happening, check the steps in docs/INSTAGRAM.md.",
} as const;
export type InstagramOutcome = keyof typeof INSTAGRAM_OUTCOMES;

export function StylePhotosPanel({
  token,
  onSignedOut,
  instagram = null,
}: {
  token: string;
  onSignedOut: () => void;
  /** Just back from connecting Instagram: how it went. */
  instagram?: InstagramOutcome | null;
}) {
  const [styles, setStyles] = useState<StylePhotos[] | null>(null);
  const [deleted, setDeleted] = useState<DeletedStyle[]>([]);
  const [show, setShow] = useState<Show>("on");
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  function failed(err: unknown) {
    if (err instanceof ApiError && err.status === 401) onSignedOut();
    setError(messageOf(err));
  }

  function take(catalog: StyleCatalog) {
    setStyles(catalog.styles);
    setDeleted(catalog.deleted);
  }

  useEffect(() => {
    getStylePhotos(token).then(take).catch(failed);
    // eslint-disable-next-line react-hooks/exhaustive-deps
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

  const replace = (style: StylePhotos) => setStyles((all) => all!.map((s) => (s.id === style.id ? style : s)));
  const editing = styles.find((s) => s.id === open);

  if (editing) {
    return (
      <StyleScreen
        token={token}
        style={editing}
        onChange={replace}
        onBack={() => setOpen(null)}
        onDeleted={(catalog) => {
          take(catalog);
          setOpen(null);
          setNotice(
            editing.custom
              ? `Deleted ${editing.name}.`
              : `Deleted ${editing.name}. You can bring it back under Deleted styles.`,
          );
        }}
        onReset={take}
        onSignedOut={onSignedOut}
      />
    );
  }

  const on = styles.filter((s) => s.on).length;
  const missing = styles.filter((s) => s.on && s.photos.length === 0).length;
  const words = query.trim().toLowerCase();
  // A search looks through every style; otherwise the chips filter.
  const shown = words
    ? styles.filter((s) => s.name.toLowerCase().includes(words))
    : styles.filter((s) => (show === "on" ? s.on : show === "off" ? !s.on : s.on && !s.photos.length));

  async function bringBack(style: DeletedStyle) {
    setError(null);
    try {
      take(await resetStyle(token, style.id));
      setNotice(`${style.name} is back, as it was.`);
    } catch (err) {
      failed(err);
    }
  }

  return (
    <div className="space-y-4 px-4 py-5">
      <div>
        <h2 className="text-xl font-semibold tracking-tight">Styles</h2>
        <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
          The consult picks only from styles that are on. More are under Off to turn on or to start a new style from.
        </p>
      </div>
      {instagram && (
        <p
          role="status"
          className={cn(
            "rounded-xl px-3 py-2.5 text-sm",
            instagram === "connected" ? "bg-muted" : "bg-destructive/10 text-destructive",
          )}
        >
          {INSTAGRAM_OUTCOMES[instagram]}
        </p>
      )}
      {notice && (
        <p role="status" className="rounded-xl bg-muted px-3 py-2.5 text-sm">
          {notice}
        </p>
      )}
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
                setNotice(null);
                setOpen(added.id);
              } catch (err) {
                if (err instanceof ApiError && err.status === 401) onSignedOut();
                throw err;
              }
            }}
          />
        </section>
      ) : (
        <Button variant="outline" className="w-full" onClick={() => setAdding(true)}>
          <Plus />
          Add a style
        </Button>
      )}
      <label className="relative block">
        <span className="sr-only">Find a style</span>
        <Search
          aria-hidden
          className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
        />
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Find a style"
          className="h-10 w-full rounded-full border bg-background pr-3 pl-9 text-base outline-none focus-visible:ring-2 focus-visible:ring-ring md:text-sm"
        />
      </label>
      {!words && (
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
              aria-checked={show === id}
              onClick={() => setShow(id)}
              className={cn(
                "tap h-8 rounded-full border px-3 text-sm",
                show === id ? "border-foreground bg-foreground text-background" : "text-muted-foreground",
              )}
            >
              {label}
            </button>
          ))}
        </div>
      )}
      {shown.length === 0 ? (
        <p className="rounded-2xl border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
          {words
            ? "No style has that name."
            : show === "missing"
              ? "Every style that's on has a photo."
              : show === "off"
                ? "Every style is on."
                : "No styles are on."}
        </p>
      ) : (
        <ul aria-label="Styles" className="divide-y border-t">
          {shown.map((style) => (
            <li key={style.id}>
              <button
                type="button"
                aria-label={`Edit ${style.name}`}
                onClick={() => {
                  setNotice(null);
                  setOpen(style.id);
                }}
                className="flex w-full items-center gap-3 py-2.5 text-left transition-colors hover:bg-muted/50"
              >
                <Thumb style={style} />
                <span className="min-w-0 flex-1">
                  <p className={cn("line-clamp-2 font-medium", !style.on && "text-muted-foreground line-through")}>
                    {style.name}
                  </p>
                  <span className="block text-sm text-muted-foreground">{summary(style)}</span>
                </span>
                <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {deleted.length > 0 && (
        <details className="group rounded-2xl border px-4 py-1">
          <summary className="flex h-11 cursor-pointer list-none items-center justify-between text-sm font-medium">
            Deleted styles {deleted.length}
            <ChevronRight
              aria-hidden
              className="size-4 text-muted-foreground transition-transform group-open:rotate-90"
            />
          </summary>
          <ul aria-label="Deleted styles" className="divide-y border-t">
            {deleted.map((style) => (
              <li key={style.id} className="flex items-center justify-between gap-3 py-2">
                <span className="text-sm">{style.name}</span>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => bringBack(style)}
                  aria-label={`Bring back ${style.name}`}
                >
                  Bring back
                </Button>
              </li>
            ))}
          </ul>
        </details>
      )}
      {error && <p className="text-sm text-destructive">{error}</p>}
    </div>
  );
}

/** A style's line in the list: off, yours, edited, and how many photos. */
function summary(style: StylePhotos) {
  return [
    !style.on && "Off",
    style.custom && "Yours",
    style.edited && "Edited",
    style.photos.length === 0
      ? drawingFor(style.id, style.name)
        ? "drawing, no photo yet"
        : "no photo yet"
      : `${style.photos.length} ${style.photos.length === 1 ? "photo" : "photos"}`,
  ]
    .filter(Boolean)
    .join(", ")
    .replace(/^./, (c) => c.toUpperCase());
}

/** One style on its own, the rest of the list out of the way: its photos, then its details. */
function StyleScreen({
  token,
  style,
  onChange,
  onBack,
  onDeleted,
  onReset,
  onSignedOut,
}: {
  token: string;
  style: StylePhotos;
  onChange: (s: StylePhotos) => void;
  onBack: () => void;
  onDeleted: (catalog: StyleCatalog) => void;
  onReset: (catalog: StyleCatalog) => void;
  onSignedOut: () => void;
}) {
  const top = useRef<HTMLDivElement>(null);
  // A block body: newer browsers return a promise from scrollIntoView, and an effect that
  // returns anything but a cleanup function crashes the page when this screen closes.
  useEffect(() => {
    top.current?.scrollIntoView?.({ block: "start" });
  }, []);
  return (
    <div className="px-4 pb-5">
      {/* Opens at the top, wherever the list was scrolled to. */}
      <div ref={top} aria-hidden className="scroll-mt-0" />
      <div className="sticky top-0 z-10 -mx-4 flex items-center gap-1 border-b bg-background/90 px-2 py-1 backdrop-blur">
        <Button variant="ghost" size="sm" onClick={onBack} aria-label="Back to all styles">
          <ChevronLeft />
          Styles
        </Button>
        <h2 className="min-w-0 truncate text-base font-semibold">{style.name}</h2>
      </div>
      <StyleEditor token={token} style={style} onChange={onChange} onDone={onBack} onSignedOut={onSignedOut} />
      <StyleDetails
        key={style.id}
        token={token}
        style={style}
        onChange={onChange}
        onDeleted={onDeleted}
        onReset={onReset}
        onSignedOut={onSignedOut}
      />
    </div>
  );
}

/** A style's words, on/off and face-matching numbers; put back as it was (an edited
 * built-in one), or delete it. */
function StyleDetails({
  token,
  style,
  onChange,
  onDeleted,
  onReset,
  onSignedOut,
}: {
  token: string;
  style: StylePhotos;
  onChange: (s: StylePhotos) => void;
  onDeleted: (catalog: StyleCatalog) => void;
  onReset: (catalog: StyleCatalog) => void;
  onSignedOut: () => void;
}) {
  const [asked, setAsked] = useState<"reset" | "delete" | null>(null);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0); // remounts the form with fresh values after a reset

  function failed(err: unknown) {
    if (err instanceof ApiError && err.status === 401) onSignedOut();
    setError(messageOf(err));
  }

  async function reset() {
    if (asked !== "reset") return setAsked("reset");
    try {
      onReset(await resetStyle(token, style.id));
      setVersion((v) => v + 1);
      setAsked(null);
    } catch (err) {
      failed(err);
    }
  }

  async function remove() {
    if (asked !== "delete") return setAsked("delete");
    try {
      onDeleted(await removeStyle(token, style.id));
    } catch (err) {
      failed(err);
    }
  }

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
          <div className="space-y-1">
            {!style.custom && style.edited && (
              <Button
                type="button"
                variant={asked === "reset" ? "destructive" : "ghost"}
                className="w-full"
                onClick={reset}
              >
                {asked === "reset" ? "Tap again to put it back" : "Put back as it was"}
              </Button>
            )}
            <Button
              type="button"
              variant={asked === "delete" ? "destructive" : "ghost"}
              className={cn("w-full", asked !== "delete" && "text-destructive hover:text-destructive")}
              onClick={remove}
            >
              {asked === "delete" ? "Tap again to delete it and its photos" : "Delete this style"}
            </Button>
          </div>
        }
      />
      {error && <p className="mt-2 text-sm text-destructive">{error}</p>}
    </section>
  );
}

/**
 * The shop's Instagram posts, newest first, to bring onto the style: a tap copies one over.
 * Posts Instagram doesn't share the file of (often a reel with licensed music) are dimmed.
 */
function InstagramPicker({
  token,
  styleId,
  onAdded,
  onSignedOut,
}: {
  token: string;
  styleId: string;
  onAdded: (s: StylePhotos) => void;
  onSignedOut: () => void;
}) {
  const [posts, setPosts] = useState<InstagramPost[] | null>(null);
  const [status, setStatus] = useState<InstagramStatus | null>(null);
  const [leaving, setLeaving] = useState(false); // asked once: tap again to disconnect
  const [next, setNext] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null); // a post id, or "more"
  const [added, setAdded] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  function failed(err: unknown) {
    if (err instanceof ApiError && err.status === 401) onSignedOut();
    setError(messageOf(err));
  }

  async function load(after: string | null) {
    setBusy(after ? "more" : null);
    try {
      const page = await getInstagramPosts(token, after);
      setPosts((was) => [...(after ? (was ?? []) : []), ...page.posts]);
      setNext(page.next);
    } catch (err) {
      failed(err);
    } finally {
      setBusy(null);
    }
  }

  useEffect(() => {
    getInstagramStatus(token)
      .then((s) => {
        setStatus(s);
        if (s.connected) void load(null);
      })
      .catch(failed);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function connect() {
    setBusy("connect");
    try {
      window.location.assign(await connectInstagram(token)); // Meta sends the owner back here
    } catch (err) {
      failed(err);
      setBusy(null);
    }
  }

  async function leave() {
    if (!leaving) return setLeaving(true);
    try {
      setStatus(await disconnectInstagram(token));
      setPosts(null);
    } catch (err) {
      failed(err);
    }
  }

  async function add(post: InstagramPost) {
    setBusy(post.id);
    setError(null);
    try {
      onAdded(await addFromInstagram(token, styleId, post.id));
      setAdded((a) => [...a, post.id]);
    } catch (err) {
      failed(err);
    } finally {
      setBusy(null);
    }
  }

  if (status && !status.connected) {
    return status.ready ? (
      <div className="space-y-2 rounded-xl bg-muted/60 p-3 text-sm">
        <p className="text-muted-foreground">
          Connect the shop's Instagram once to pick from your posts. You'll sign in with Meta and come back here.
        </p>
        <Button className="w-full pointer-coarse:h-11" disabled={busy !== null} onClick={connect}>
          {busy === "connect" ? <Spinner /> : <AtSign />}
          Connect Instagram
        </Button>
        {error && <p className="text-destructive">{error}</p>}
      </div>
    ) : (
      <p className="rounded-xl bg-muted/60 px-3 py-2.5 text-sm text-muted-foreground">
        Instagram isn't set up yet: the Meta app needs saving first (docs/INSTAGRAM.md).
      </p>
    );
  }
  return (
    <div className="space-y-2">
      {status?.connected && (
        <p className="flex items-center justify-between gap-2 text-sm text-muted-foreground">
          <span className="truncate">{status.username ? `Connected as @${status.username}` : "Connected"}</span>
          <button
            type="button"
            onClick={leave}
            className={cn("shrink-0 underline underline-offset-4 pointer-coarse:py-2", leaving && "text-destructive")}
          >
            {leaving ? "Tap again to disconnect" : "Disconnect"}
          </button>
        </p>
      )}
      {posts === null && !error && (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Spinner /> Getting your posts…
        </p>
      )}
      {posts && (
        <ul aria-label="Instagram posts" className="grid grid-cols-3 gap-1.5">
          {posts.map((post) => (
            <li key={post.id} className="relative">
              <button
                type="button"
                disabled={!post.can_add || busy !== null || added.includes(post.id)}
                onClick={() => add(post)}
                aria-label={
                  added.includes(post.id)
                    ? `Added ${post.kind}`
                    : post.can_add
                      ? `Add this ${post.kind}`
                      : `Instagram doesn't share this ${post.kind}`
                }
                className="block w-full disabled:cursor-default"
              >
                <img
                  src={post.thumb}
                  alt=""
                  loading="lazy"
                  referrerPolicy="no-referrer"
                  className={cn(
                    "aspect-square w-full rounded-lg bg-muted object-cover",
                    (!post.can_add || added.includes(post.id)) && "opacity-40",
                  )}
                />
                {post.kind === "video" && (
                  <Play aria-hidden className="absolute top-1 left-1 size-5 rounded-full bg-black/55 p-1 text-white" />
                )}
                <span className="absolute inset-0 grid place-items-center text-xs font-medium text-white">
                  {busy === post.id ? <Spinner /> : added.includes(post.id) ? "Added" : null}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {posts?.length === 0 && <p className="text-sm text-muted-foreground">No posts yet.</p>}
      {next && (
        <Button
          variant="ghost"
          className="w-full pointer-coarse:h-11"
          disabled={busy !== null}
          onClick={() => load(next)}
        >
          {busy === "more" && <Spinner />}
          More posts
        </Button>
      )}
      {error && <p className="text-sm text-destructive">{error}</p>}
    </div>
  );
}

function Thumb({ style }: { style: StylePhotos }) {
  const first = style.photos[0];
  const drawn = drawingFor(style.id, style.name);
  // The first photo, else the style's drawing (shown first on the consult either way).
  const still = first?.kind === "video" ? first.poster : (first?.url ?? (drawn ? portraitOf(drawn) : undefined));
  return still ? (
    <img src={still} alt="" className="size-14 shrink-0 rounded-xl object-cover" loading="lazy" />
  ) : first ? (
    <span aria-hidden className="grid size-14 shrink-0 place-items-center rounded-xl bg-muted text-muted-foreground">
      <Film className="size-4" />
    </span>
  ) : (
    <span
      aria-hidden
      className="grid size-14 shrink-0 place-items-center rounded-xl border-[1.5px] border-dashed border-muted-foreground/40 text-muted-foreground"
    >
      <Plus className="size-4" />
    </span>
  );
}

/**
 * One photo in the style's row, to drag into a new place: held on a touch screen, dragged
 * with a mouse, or from its grip with the keyboard (space, arrows, space).
 */
function SortablePhoto({
  photo,
  index,
  locked,
  children,
}: {
  photo: StylePhotos["photos"][number];
  index: number;
  locked: boolean;
  children: React.ReactNode;
}) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
    id: photo.id,
    disabled: locked,
  });
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      // Pointer and touch start a drag anywhere on the photo; keys only from the grip, so
      // space on the remove button still removes.
      onMouseDown={listeners?.onMouseDown as React.MouseEventHandler | undefined}
      onTouchStart={listeners?.onTouchStart as React.TouchEventHandler | undefined}
      className={cn(
        "relative shrink-0 touch-manipulation select-none [-webkit-touch-callout:none] [&_img]:pointer-events-none",
        isDragging && "z-10 scale-105 rounded-xl shadow-lg ring-2 ring-foreground/70 transition-[scale,box-shadow]",
      )}
    >
      {children}
      <button
        type="button"
        ref={setActivatorNodeRef}
        {...attributes}
        onKeyDown={listeners?.onKeyDown as React.KeyboardEventHandler | undefined}
        aria-label={`Move photo ${index + 1}`}
        className="absolute bottom-1 left-1 grid size-7 place-items-center rounded-full bg-black/55 text-white"
      >
        <GripHorizontal aria-hidden className="size-3.5" />
      </button>
    </li>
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
  const [picked, setPicked] = useState<ShrunkPhoto | (PickedVideo & { video: true }) | null>(null);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState<"reading" | "uploading" | string | null>(null); // or a photo id
  const [sent, setSent] = useState<number | null>(null); // a video's upload, 0 to 1
  const [removing, setRemoving] = useState<string | null>(null); // asked once, tap again to remove
  const [fromInstagram, setFromInstagram] = useState(false);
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
      if (chosen.type.startsWith("video/") || /\.(mov|mp4|m4v)$/i.test(chosen.name)) {
        setPicked({ ...(await readVideo(chosen)), video: true });
      } else {
        setPicked(await shrinkPhoto(chosen));
      }
    } catch (err) {
      setError(
        err instanceof Error && err.message.startsWith("Pick") ? err.message : "Couldn't read that. Try another one.",
      );
    } finally {
      setBusy(null);
    }
  }

  async function upload() {
    if (!picked || !consent) return;
    setBusy("uploading");
    setError(null);
    try {
      if ("video" in picked) {
        setSent(0);
        onChange(await addStyleVideo(token, style.id, picked.file, picked.contentType, picked.poster, setSent));
      } else {
        onChange(await addStylePhoto(token, style.id, picked.base64));
      }
      setPicked(null);
      setConsent(false);
    } catch (err) {
      failed(err);
    } finally {
      setBusy(null);
      setSent(null);
    }
  }

  // A mouse drags after a few pixels; a finger after holding still a moment, so the row
  // still scrolls with a swipe.
  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 220, tolerance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const place = (id: string | number) => style.photos.findIndex((p) => p.id === id) + 1;

  async function reorder({ active, over }: DragEndEvent) {
    if (!over || active.id === over.id) return;
    const before = style;
    const ids = style.photos.map((p) => p.id);
    const photos = arrayMove(style.photos, ids.indexOf(String(active.id)), ids.indexOf(String(over.id)));
    onChange({ ...style, photos }); // moves at once; put back if saving fails
    setBusy("ordering");
    setError(null);
    try {
      onChange(
        await reorderStylePhotos(
          token,
          style.id,
          photos.map((p) => p.id),
        ),
      );
    } catch (err) {
      onChange(before);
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
        <div className="space-y-1.5">
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragEnd={reorder}
            accessibility={{
              screenReaderInstructions: {
                draggable:
                  "To move a photo, press space, then the left or right arrow, then space again to drop it or escape to cancel.",
              },
              announcements: {
                onDragStart: ({ active }) => `Picked up photo ${place(active.id)}.`,
                onDragOver: ({ active, over }) =>
                  over ? `Photo ${place(active.id)} is over place ${place(over.id)}.` : undefined,
                onDragEnd: ({ active, over }) =>
                  over ? `Photo ${place(active.id)} moved to place ${place(over.id)}.` : undefined,
                onDragCancel: ({ active }) => `Photo ${place(active.id)} stayed where it was.`,
              },
            }}
          >
            <SortableContext items={style.photos.map((p) => p.id)} strategy={horizontalListSortingStrategy}>
              <ul aria-label="Photos" className="-m-2 flex gap-2 overflow-x-auto p-2">
                {style.photos.map((p, i) => (
                  <SortablePhoto key={p.id} photo={p} index={i} locked={busy !== null}>
                    {p.kind === "video" ? (
                      <span className="relative block">
                        {p.poster ? (
                          <img
                            src={p.poster}
                            alt={`${style.name}, video ${i + 1}`}
                            className="aspect-[4/5] w-24 rounded-xl object-cover"
                          />
                        ) : (
                          <video
                            src={`${p.url}#t=0.1`}
                            muted
                            playsInline
                            preload="metadata"
                            aria-label={`${style.name}, video ${i + 1}`}
                            className="aspect-[4/5] w-24 rounded-xl bg-muted object-cover"
                          />
                        )}
                        <Play
                          aria-hidden
                          className="absolute top-1.5 left-1.5 size-5 rounded-full bg-black/55 p-1 text-white"
                        />
                      </span>
                    ) : (
                      <img
                        src={p.url}
                        alt={`${style.name}, photo ${i + 1}`}
                        className="aspect-[4/5] w-24 rounded-xl object-cover"
                      />
                    )}
                    {p.source === "instagram" && (
                      <AtSign
                        aria-label="From Instagram"
                        className="absolute top-1.5 right-1.5 size-5 rounded-full bg-black/55 p-1 text-white"
                      />
                    )}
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
                  </SortablePhoto>
                ))}
              </ul>
            </SortableContext>
          </DndContext>
          {style.photos.length > 1 && (
            <p className="text-xs text-muted-foreground">
              {busy === "ordering"
                ? "Saving the order…"
                : "Hold and drag to change the order. Clients see the first one first."}
            </p>
          )}
        </div>
      )}
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-semibold">Add more</h3>
        <Button
          variant="outline"
          size="sm"
          className="pointer-coarse:h-11"
          aria-expanded={fromInstagram}
          onClick={() => setFromInstagram(!fromInstagram)}
        >
          <AtSign />
          {fromInstagram ? "Hide Instagram" : "From Instagram"}
        </Button>
      </div>
      {fromInstagram && (
        <InstagramPicker
          token={token}
          styleId={style.id}
          onAdded={(next) => onChange(next)}
          onSignedOut={onSignedOut}
        />
      )}
      <div className="flex items-start gap-3.5">
        <button
          type="button"
          onClick={() => file.current?.click()}
          className={cn(
            "grid aspect-[4/5] w-32 shrink-0 place-items-center overflow-hidden rounded-[14px] text-sm text-muted-foreground",
            picked ? "" : "border-[1.5px] border-dashed border-muted-foreground/40",
          )}
          aria-label={picked ? "Choose a different photo or video" : "Choose a photo or video"}
        >
          {busy === "reading" ? (
            <Spinner />
          ) : picked && "video" in picked ? (
            <video
              src={picked.url}
              poster={picked.poster ? `data:image/jpeg;base64,${picked.poster}` : undefined}
              muted
              playsInline
              loop
              autoPlay
              aria-label="The video to add"
              className="size-full object-cover"
            />
          ) : picked ? (
            <img src={picked.url} alt="The photo to add" className="size-full object-cover" />
          ) : (
            <span className="flex flex-col items-center gap-1.5 px-2 text-center">
              <span className="flex gap-1">
                <ImagePlus className="size-5" aria-hidden />
                <Film className="size-5" aria-hidden />
              </span>
              From your camera roll
            </span>
          )}
        </button>
        <p className="text-sm leading-relaxed text-muted-foreground">
          A side or three-quarter view shows the fade and the top best. Videos play muted on a loop; keep them short.
        </p>
      </div>
      <input
        ref={file}
        type="file"
        accept="image/*,video/mp4,video/quicktime"
        className="sr-only"
        tabIndex={-1}
        aria-label="Photo or video file"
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
          The client said this can be shown <span className="text-muted-foreground">(required)</span>
        </span>
      </label>
      <div className="flex gap-2">
        <Button className="flex-1" onClick={upload} disabled={!picked || !consent || busy !== null}>
          {busy === "uploading" && <Spinner />}
          {sent !== null ? `Uploading ${Math.round(sent * 100)}%` : "Upload"}
        </Button>
        <Button variant="outline" className="flex-1" onClick={onDone} disabled={busy === "uploading"}>
          Done
        </Button>
      </div>
      {error && <p className="text-sm text-destructive">{error}</p>}
    </section>
  );
}
