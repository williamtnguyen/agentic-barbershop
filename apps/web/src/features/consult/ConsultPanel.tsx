import { Camera, Check, ChevronDown, ChevronLeft, ClipboardCopy, LoaderCircle, RotateCcw } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { Loading } from "@/components/loading";
import { Button } from "@/components/ui/button";
import { messageOf, Notice } from "@/features/booking/shared";
import { type FaceProfile, getFaceProfile, type Hair, type HairRead, readHair } from "@/lib/api";
import { cn } from "@/lib/utils";

import type { Capture, FrameState } from "./analyzer";
import { type ConsultView, ConsultSteps, stepIndex, VIEW_LABELS, VIEWS } from "./ConsultSteps";
import { canTrackInWorker, loadFaceTracking, preloadFaceTracking, releaseFaceTracking } from "./faceTracking";
import { loadTimes, reportLoadTimes } from "./loadTimes";
import { drawFace, type FaceConnections } from "./overlay";
import { grabPhoto } from "./photo";
import { HOLD_STILL } from "./quality";
import { FaceGuideArt, ScanTips } from "./ScanIntro";
import { toRequest } from "./request";
import { at, useCountUp, useReveal } from "./reveal";
import { LINE_MS, ScanResult } from "./ScanResult";
import { type StylePick, StylePicks } from "./StylePicks";

export { toRequest } from "./request";

type Step = "intro" | "starting" | "live" | "measuring" | "result" | "error";

/** The mesh's lines, kept once face tracking loads so a remembered result can draw them. */
let meshConnections: FaceConnections | null = null;

const REGION_LABELS: [string, string][] = [
  ["forehead", "Forehead"],
  ["cheekbones", "Cheekbones"],
  ["jaw_width", "Jaw width"],
  ["jaw_line", "Jaw line"],
  ["chin", "Chin"],
  ["length", "Face length"],
  ["lower_face", "Lower face"],
  ["hairline", "Hairline"],
  ["temples", "Temples"],
];

function cameraError(error: unknown) {
  const name = error instanceof DOMException ? error.name : "";
  if (name === "NotAllowedError")
    return "Camera access is off. Allow the camera for this site in your browser, then try again.";
  if (name === "NotFoundError") return "No camera found on this device.";
  if (name === "NotReadableError") return "Another app is using the camera. Close it and try again.";
  return "The camera couldn't start. Try again.";
}

const TRACKING_FAILED = "Face tracking couldn't load. Check your connection and try again.";
const TRACKING_STALLED = "Face tracking stopped responding. Try again.";
/** Longest wait for face tracking to load, and then for its first frame, before saying so. */
const LOAD_TIMEOUT_MS = 20_000;
const FIRST_FRAME_TIMEOUT_MS = 10_000;

/** After the scan's lines draw on (ScanResult.tsx): when the closest shapes' bars fill. */
const SHAPES_AT = (i: number) => 150 + 3 * LINE_MS + i * 160;

function ShapeBar({ shape, share, i, animate }: { shape: string; share: number; i: number; animate: boolean }) {
  const percent = Math.round(share * 100);
  const count = useCountUp(percent, animate, { delay: SHAPES_AT(i), duration: 800 });
  return (
    <li className="grid grid-cols-[5rem_1fr_2.5rem] items-center gap-3 text-sm">
      <span className="capitalize">{shape}</span>
      <div className="h-1.5 overflow-hidden rounded-full bg-muted">
        <div
          className={cn("h-full rounded-full bg-primary", animate && "reveal-fill")}
          style={{ width: `${percent}%`, ...at(SHAPES_AT(i)) }}
        />
      </div>
      <span className="text-right text-xs text-muted-foreground tabular-nums">{Math.round(count)}%</span>
    </li>
  );
}

/** The closest face shapes, their bars filling once the scan has drawn on. */
function ShapeBars({ profile }: { profile: FaceProfile }) {
  const { animate, skip } = useReveal(profile, "shapes");
  return (
    <ul className="space-y-2" aria-label="Closest shapes" onPointerDown={animate ? skip : undefined}>
      {profile.shapes.slice(0, 3).map((s, i) => (
        <ShapeBar key={s.shape} shape={s.shape} share={s.confidence} i={i} animate={animate} />
      ))}
    </ul>
  );
}

/** A finished consult, kept by the app so it survives switching tabs. */
export interface ConsultResult {
  capture: Capture;
  profile: FaceProfile;
  /** Null when there was no photo read (it failed or took too long). */
  hairRead: HairRead | null;
  /** The scan photo as a local object URL, for the result's picture; never uploaded for this. */
  photoUrl?: string | null;
  /** The client's own hair answers on the styles step, which win over the photo's read. */
  hair?: Hair | null;
  /** The step showing, and the furthest step reached, so coming back to the tab lands there. */
  view?: ConsultView;
  reached?: ConsultView;
}

/**
 * Each step forward adds a browser history entry, so the phone's back button (or swipe) goes
 * back one step rather than off the page. An entry holds its step and how many consult entries
 * sit under it, so the step bar can jump back with history.go only over entries it made.
 */
interface StepEntry {
  consultStep: ConsultView;
  below: number;
}

function entryOf(state: unknown): StepEntry | null {
  const entry = state as Partial<StepEntry> | null;
  return entry && VIEWS.includes(entry.consultStep as ConsultView) && typeof entry.below === "number"
    ? (entry as StepEntry)
    : null;
}

/** The step to open on: the one in the current history entry if it's still reachable. */
function openingView(remembered: ConsultResult | null): ConsultView {
  if (!remembered) return "scan";
  const reached = remembered.reached ?? "face";
  const entry = entryOf(window.history.state);
  if (entry && stepIndex(entry.consultStep) <= stepIndex(reached)) return entry.consultStep;
  return remembered.view ?? "face";
}

/** The least time "Reading your measurements" shows. None in tests. */
const READING_MIN_MS = import.meta.env.MODE === "test" ? 0 : 1200;

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Past this, the picks show without the photo read rather than keep the client waiting. */
const READ_TIMEOUT_MS = 20_000;

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  return Promise.race([work, new Promise<T>((_, reject) => setTimeout(() => reject(new Error("timed out")), ms))]);
}

/** How long the picture must keep one size to count as settled, and the most we wait. */
const SETTLE_MS = 250;
const SETTLE_MAX_MS = 800;

/**
 * Resolves once the camera's picture keeps one size for 250 ms, and always within 800 ms,
 * so the first visible frame is the one that stays.
 *
 * Polled with a timer on purpose: browsers may hold back frame and animation callbacks
 * for a video that isn't visible yet, and this runs while it's hidden.
 */
export function settled(video: HTMLVideoElement): Promise<void> {
  return new Promise((resolve) => {
    if (!video.videoWidth) return resolve(); // no picture to measure (never on a real camera)
    let size = `${video.videoWidth}x${video.videoHeight}`;
    let steadyFor = 0;
    let waited = 0;
    const timer = setInterval(() => {
      waited += 50;
      const now = `${video.videoWidth}x${video.videoHeight}`;
      steadyFor = now === size ? steadyFor + 50 : 0;
      size = now;
      if (steadyFor >= SETTLE_MS || waited >= SETTLE_MAX_MS) {
        clearInterval(timer);
        resolve();
      }
    }, 50);
  });
}

/** The nearest ancestor that scrolls (the tab's panel), or the page. */
function scrollerOf(el: HTMLElement | null): Element | null {
  for (let node = el?.parentElement; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node);
    if ((overflowY === "auto" || overflowY === "scroll") && node.scrollHeight > node.clientHeight) return node;
  }
  return document.scrollingElement;
}

export function ConsultPanel({
  remembered = null,
  onResult = () => {},
  onBook = () => {},
  onGallery,
  back = null,
}: {
  remembered?: ConsultResult | null;
  onResult?: (result: ConsultResult) => void;
  onBook?: (pick: StylePick) => void;
  /** Opens a style in the gallery. */
  onGallery?: (cutId: string) => void;
  /** Where the client came from to scan (a style in the gallery), to go back once it's done. */
  back?: { label: string; onBack: () => void } | null;
}) {
  const [step, setStep] = useState<Step>(remembered ? "result" : "intro");
  const [view, setView] = useState<ConsultView>(() => openingView(remembered));
  const [reached, setReached] = useState<ConsultView>(remembered ? (remembered.reached ?? "face") : "scan");
  /** The camera's picture has settled; until then it stays hidden behind "Starting…". */
  const [pictureReady, setPictureReady] = useState(false);
  const [nudge, setNudge] = useState("");
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [capture, setCapture] = useState<Capture | null>(remembered?.capture ?? null);
  const [profile, setProfile] = useState<FaceProfile | null>(remembered?.profile ?? null);
  const [photoUrl, setPhotoUrl] = useState<string | null>(remembered?.photoUrl ?? null);
  const face = useMemo(() => (capture ? toRequest(capture) : null), [capture]);
  // Undefined while the photo is being read.
  const [hairRead, setHairRead] = useState<HairRead | null | undefined>(remembered?.hairRead);
  const [hair, setHair] = useState<Hair | null>(remembered?.hair ?? null);
  // Each scan gets a number, so a slow read from an earlier scan can't land on a newer one.
  const attempt = useRef(0);
  const [copied, setCopied] = useState(false);
  // Development only: how long the client waited for face tracking after the camera started.
  const [waited, setWaited] = useState<number | null>(null);
  const waitedMs = useRef<number | undefined>(undefined);

  const video = useRef<HTMLVideoElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const stopTracking = useRef<() => void>(() => {});

  const stopCamera = useCallback(() => {
    stopTracking.current();
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
  }, []);

  // Opening the tab starts downloading face tracking; leaving it turns the camera off.
  useEffect(() => {
    preloadFaceTracking();
    return stopCamera;
  }, [stopCamera]);

  // The app keeps the finished consult, including which step shows, so switching tabs keeps it.
  const report = useRef(onResult);
  report.current = onResult;
  useEffect(() => {
    if (step !== "result" || !capture || !profile) return;
    report.current({ capture, profile, hairRead: hairRead ?? null, photoUrl, view, reached, hair });
  }, [step, capture, profile, hairRead, photoUrl, view, reached, hair]);

  const latest = useRef({ reached, step });
  latest.current = { reached, step };

  // Switching apps or tabs mid-scan turns the camera off (the scan starts over on return),
  // and closing or reloading the page also frees face tracking, so the next page doesn't
  // start while this one still holds the camera and the graphics chip.
  useEffect(() => {
    function onHidden() {
      if (document.visibilityState !== "hidden") return;
      const { step } = latest.current;
      if (step !== "starting" && step !== "live") return;
      attempt.current++;
      stopCamera();
      setStep("intro");
    }
    function onPageHide() {
      reportLoadTimes();
      attempt.current++;
      stopCamera();
      releaseFaceTracking();
    }
    document.addEventListener("visibilitychange", onHidden);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      document.removeEventListener("visibilitychange", onHidden);
      window.removeEventListener("pagehide", onPageHide);
    };
  }, [stopCamera]);

  // The back button: show the step its history entry holds, if the client has reached it.
  useEffect(() => {
    function onPopState(event: PopStateEvent) {
      const entry = entryOf(event.state);
      const { reached, step } = latest.current;
      if (!entry || step !== "result" || stepIndex(entry.consultStep) > stepIndex(reached)) return;
      setView(entry.consultStep);
    }
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const viewNow = useRef(view);
  viewNow.current = view;

  // A new step, forward or back, starts at its top rather than where the last one was
  // scrolled to, and takes focus so a screen reader announces it.
  const root = useRef<HTMLDivElement>(null);
  const viewTop = useRef<HTMLElement>(null);
  const shown = useRef(view);
  useEffect(() => {
    if (shown.current === view) return;
    shown.current = view;
    scrollerOf(root.current)?.scrollTo?.({ top: 0 });
    viewTop.current?.focus({ preventScroll: true });
  }, [view]);

  /** Move to a step, back or forward, keeping the browser history in step with it. */
  function go(next: ConsultView) {
    // Read through a ref: a scan finishing calls this from the closure of the render that started it.
    const view = viewNow.current;
    const from = stepIndex(view);
    const to = stepIndex(next);
    if (to === from) return;
    const entry = entryOf(window.history.state);
    const ours = entry?.consultStep === view ? entry : null;
    if (to < from) {
      // Back over entries this consult added: undo them, so the back button doesn't replay them.
      if (ours && ours.below >= from - to) window.history.go(to - from);
      else window.history.replaceState({ consultStep: next, below: 0 } satisfies StepEntry, "");
    } else {
      // Label the entry we're leaving, then add one per step forward.
      let below = ours?.below ?? 0;
      if (!ours) window.history.replaceState({ consultStep: view, below } satisfies StepEntry, "");
      for (let i = from + 1; i <= to; i++) {
        window.history.pushState({ consultStep: VIEWS[i], below: ++below } satisfies StepEntry, "");
      }
    }
    viewNow.current = next;
    setView(next);
  }

  function setReachedAndGo(next: ConsultView) {
    if (stepIndex(next) > stepIndex(reached)) setReached(next);
    go(next);
  }

  async function start() {
    const id = ++attempt.current;
    go("scan");
    setReached("scan");
    setStep("starting");
    setPictureReady(false);
    setError(null);
    setProfile(null);
    setPhotoUrl((old) => {
      if (old) URL.revokeObjectURL(old);
      return null;
    });
    setNudge("");
    setProgress(0);

    // Face tracking, usually set up since the tab opened; otherwise it sets up now, while
    // the camera asks for permission and starts.
    const tracking = loadFaceTracking();
    let tracked = false;
    tracking.then(() => (tracked = true)).catch(() => {});
    tracking.catch(() => {}); // handled below; the camera may fail first

    // 1. The camera.
    let media: MediaStream;
    try {
      media = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 960 } },
        audio: false,
      });
      if (id !== attempt.current) {
        // The client left while the camera asked or started.
        media.getTracks().forEach((t) => t.stop());
        return;
      }
      stream.current = media;
      const el = video.current!;
      el.srcObject = media;
      // Keep the overlay the size of the picture, whatever size the camera settles on.
      const sizeOverlay = () => {
        if (canvas.current && el.videoWidth) {
          canvas.current.width = el.videoWidth;
          canvas.current.height = el.videoHeight;
        }
      };
      el.onresize = sizeOverlay;
      await el.play();
      sizeOverlay();
      // Phones often send a few frames at another size first, which looks like a zoom: wait
      // until the size holds.
      await settled(el);
    } catch (err) {
      stopCamera();
      setError(cameraError(err));
      setStep("error");
      return;
    }
    setWaited(null);
    const cameraAt = performance.now();
    // In a worker, the picture shows as soon as the camera does, with a note until the face
    // guide is ready. On the page's thread (the fallback) it stays behind the spinner until
    // set up, because setting up in view froze the picture (analyzer.ts).
    if (tracked || canTrackInWorker()) setPictureReady(true);

    // 2. Face tracking; then the face guide starts.
    let loaded;
    try {
      loaded = await withTimeout(tracking, LOAD_TIMEOUT_MS);
    } catch {
      stopCamera();
      setError(TRACKING_FAILED);
      setStep("error");
      return;
    }
    if (stream.current !== media) return; // the client left or restarted meanwhile
    setPictureReady(true);
    setStep("live");
    waitedMs.current = performance.now() - cameraAt;
    setWaited(waitedMs.current);
    const { analyzer, connections } = loaded;
    meshConnections = connections;
    stopTracking.current = analyzer.stop;
    let lastNudge = "";
    // A watchdog: tracking that never reports a frame says so instead of sitting there.
    let framed = false;
    const watchdog = setTimeout(() => {
      if (framed || stream.current !== media) return;
      stopCamera();
      setError(TRACKING_STALLED);
      setStep("error");
    }, FIRST_FRAME_TIMEOUT_MS);
    analyzer.start(
      video.current!,
      (state: FrameState) => {
        if (!framed) {
          framed = true;
          clearTimeout(watchdog);
        }
        const ctx = canvas.current?.getContext("2d");
        if (ctx) drawFace(ctx, state.landmarks, connections, { ok: state.check.ok, progress: state.progress });
        if (state.check.nudge !== lastNudge) setNudge((lastNudge = state.check.nudge));
        setProgress(Math.round(state.progress * 10) / 10);
      },
      (done) => void finish(done),
    );
  }

  async function finish(done: Capture) {
    const id = ++attempt.current;
    reportLoadTimes(waitedMs.current);
    const photo = video.current ? grabPhoto(video.current) : Promise.resolve(null); // copies the frame now
    stopCamera();
    setCapture(done);
    setHairRead(undefined);
    setHair(null);
    setStep("measuring");
    // The photo read runs alongside the face profile; if it fails, the hair questions start blank.
    const reading = photo
      .then((blob) => (blob ? withTimeout(readHair(blob), READ_TIMEOUT_MS) : null))
      .catch(() => null);
    const picture = photo.then((blob) => (blob ? URL.createObjectURL(blob) : null)).catch(() => null);

    let next: FaceProfile;
    try {
      // The profile is fast; a short beat on "Reading your measurements" lets the result land.
      [next] = await Promise.all([getFaceProfile(toRequest(done)), pause(READING_MIN_MS)]);
    } catch (err) {
      setError(messageOf(err));
      setStep("error");
      return;
    }
    const url = await picture;
    if (id !== attempt.current) {
      if (url) URL.revokeObjectURL(url);
      return;
    }
    setPhotoUrl(url);
    setProfile(next);
    setStep("result");
    setReached("face");
    go("face");

    const read = await reading;
    if (id !== attempt.current) return;
    setHairRead(read);
  }

  async function copyMeasurements() {
    if (!capture) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(toRequest(capture), null, 2));
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError("Couldn't copy. Your browser blocked the clipboard.");
    }
  }

  const showCamera = step === "starting" || step === "live";
  const steady = nudge === HOLD_STILL;
  // The step bar can be used before a scan and once one is done, not while the camera is on.
  const settledStep = step === "intro" || step === "result" || step === "error";

  return (
    <div ref={root} className="space-y-5 px-4 py-5">
      <ConsultSteps view={view} reached={reached} locked={!settledStep} onGo={go} />

      {back && step === "result" && profile && (
        <Button variant="secondary" onClick={back.onBack} className="h-11 w-full justify-between rounded-2xl">
          <span className="flex items-center gap-2">
            <ChevronLeft aria-hidden />
            {back.label}
          </span>
          <span className="text-xs font-normal text-muted-foreground">rated for you now</span>
        </Button>
      )}

      {(step === "intro" || (step === "result" && view === "scan")) && (
        <section ref={viewTop} tabIndex={-1} aria-label={VIEW_LABELS.scan} className="space-y-4 outline-none">
          <FaceGuideArt />
          <ScanTips />
          <p className="text-xs leading-relaxed text-muted-foreground">
            Your face shape is measured on your device. One photo goes to our AI to read your hair type and length, just
            for this consult; it isn't stored.
          </p>
          {step === "result" && (
            <p className="text-sm text-muted-foreground">A new scan replaces your current result.</p>
          )}
          <Button className="w-full" size="lg" onClick={start}>
            <Camera />
            {step === "result" ? "Scan again" : "Start camera"}
          </Button>
        </section>
      )}

      <div
        className={cn(
          // Square: the whole width of the camera, without the room above the head a tall
          // frame shows. The result's picture (scanArt.ts) shows the same square.
          "relative mx-auto aspect-square w-full max-w-sm overflow-hidden rounded-2xl bg-black",
          !showCamera && "hidden",
        )}
      >
        <video
          ref={video}
          playsInline
          muted
          className={cn(
            "absolute inset-0 size-full -scale-x-100 object-cover transition-opacity duration-300 motion-reduce:transition-none",
            !pictureReady && "opacity-0",
          )}
        />
        <canvas ref={canvas} className="absolute inset-0 size-full -scale-x-100 object-cover" aria-hidden />
        {!pictureReady ? (
          <p
            role="status"
            className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-sm text-white/80"
          >
            {/* A transform animation keeps turning while setup holds the page's thread. */}
            <LoaderCircle className="size-7 motion-safe:animate-spin" aria-hidden />
            Getting the camera ready…
          </p>
        ) : (
          step === "starting" && (
            <p
              role="status"
              className="absolute inset-x-3 bottom-3 flex items-center justify-center gap-2 rounded-full bg-black/60 px-4 py-2 text-sm font-medium text-white backdrop-blur"
            >
              <LoaderCircle className="size-4 motion-safe:animate-spin" aria-hidden />
              Getting the face guide ready…
            </p>
          )
        )}
        {step === "live" && (
          <div className="absolute inset-x-3 bottom-3">
            <div
              role="status"
              aria-live="polite"
              className={cn(
                "rounded-full px-4 py-2 text-center text-sm font-medium shadow-sm backdrop-blur",
                steady ? "bg-success/90 text-white" : "bg-black/60 text-white",
              )}
            >
              {nudge || "Looking for your face"}
            </div>
            <div className="mx-6 mt-2 h-1 overflow-hidden rounded-full bg-white/25" aria-hidden>
              <div
                className="h-full bg-white transition-[width] duration-100"
                style={{ width: `${progress * 100}%` }}
              />
            </div>
          </div>
        )}
      </div>

      {import.meta.env.DEV && showCamera && (
        <p className="text-center font-mono text-[11px] text-muted-foreground" data-testid="load-times">
          {[loadTimes(), waited !== null && `waited ${(waited / 1000).toFixed(1)}s`].filter(Boolean).join(" · ") ||
            "loading…"}
        </p>
      )}

      {step === "measuring" && <Loading>Reading your measurements…</Loading>}

      {step === "error" && error && (
        <div className="space-y-3">
          <Notice>{error}</Notice>
          <Button variant="outline" className="w-full" onClick={start}>
            Try again
          </Button>
        </div>
      )}

      {step === "result" && profile && view === "face" && (
        <section ref={viewTop} tabIndex={-1} aria-label={VIEW_LABELS.face} className="space-y-5 outline-none">
          <div>
            <p className="text-xs text-muted-foreground">Your face shape</p>
            <h2 className="mt-1 text-lg font-semibold capitalize">
              {profile.shapes[0].confidence - profile.shapes[1].confidence > 0.15
                ? profile.shapes[0].shape
                : `${profile.shapes[0].shape} with ${profile.shapes[1].shape}`}
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">{profile.summary}</p>
          </div>

          {capture && (
            <ScanResult
              photoUrl={photoUrl}
              landmarks={capture.landmarks ?? null}
              measurements={capture.measurements}
              regions={profile.regions}
              connections={meshConnections}
              hairline={capture.hairline}
            />
          )}

          <ShapeBars profile={profile} />

          <details className="group rounded-2xl border text-sm">
            <summary className="flex cursor-pointer list-none items-center justify-between px-3 py-2.5 text-muted-foreground pointer-coarse:min-h-11">
              Face details
              <ChevronDown className="size-4 transition-transform group-open:rotate-180" aria-hidden />
            </summary>
            <dl className="divide-y border-t">
              {REGION_LABELS.map(([key, label]) => (
                <div key={key} className="flex justify-between gap-3 px-3 py-2">
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd className="capitalize">{profile.regions[key]}</dd>
                </div>
              ))}
            </dl>
            {capture?.hairlineHidden && (
              <p className="border-t px-3 py-2 text-xs text-muted-foreground">
                Hair was covering your forehead, so the hairline wasn't measured.
              </p>
            )}
          </details>

          <Button className="w-full" size="lg" onClick={() => setReachedAndGo("styles")}>
            See styles for you
          </Button>

          <div className="grid grid-cols-2 gap-3">
            <Button variant="outline" onClick={start}>
              <RotateCcw />
              Scan again
            </Button>
            <Button variant="ghost" onClick={copyMeasurements}>
              {copied ? <Check /> : <ClipboardCopy />}
              {copied ? "Copied" : "Copy measurements"}
            </Button>
          </div>
        </section>
      )}

      {step === "result" && profile && view === "styles" && hairRead === undefined && (
        <Loading hint="Takes a few seconds">Reading your hair from the photo…</Loading>
      )}

      {/* Mounted as soon as it can be, and kept while on other steps, so its answers survive going back. */}
      {step === "result" && profile && face && hairRead !== undefined && (
        <section
          ref={view === "styles" ? viewTop : undefined}
          tabIndex={-1}
          aria-label={VIEW_LABELS.styles}
          hidden={view !== "styles"}
          className="outline-none"
        >
          <StylePicks
            key={attempt.current}
            face={face}
            profile={profile}
            hairRead={hairRead}
            hair={hair}
            onHair={setHair}
            onBook={onBook}
            onGallery={onGallery}
          />
        </section>
      )}
    </div>
  );
}
