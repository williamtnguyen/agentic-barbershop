import { Camera, Check, ChevronDown, ClipboardCopy, RotateCcw, ScanFace } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { Loading } from "@/components/loading";
import { Button } from "@/components/ui/button";
import { messageOf, Notice } from "@/features/booking/shared";
import { type FaceProfile, type FaceProfileRequest, getFaceProfile, type HairRead, readHair } from "@/lib/api";
import { cn } from "@/lib/utils";

import type { Capture, FrameState } from "./analyzer";
import { loadFaceTracking, preloadFaceTracking } from "./faceTracking";
import { loadTimes } from "./loadTimes";
import { drawFace } from "./overlay";
import { grabPhoto } from "./photo";
import { HOLD_STILL } from "./quality";
import { type StylePick, StylePicks } from "./StylePicks";

type Step = "intro" | "starting" | "live" | "measuring" | "result" | "error";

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

export function toRequest(capture: Capture): FaceProfileRequest {
  const m = capture.measurements;
  return {
    length_to_cheek_width: m.lengthToCheekWidth,
    forehead_to_cheek_width: m.foreheadToCheekWidth,
    jaw_to_cheek_width: m.jawToCheekWidth,
    chin_to_jaw_width: m.chinToJawWidth,
    temple_to_cheek_width: m.templeToCheekWidth,
    jaw_angle_deg: m.jawAngleDeg,
    chin_length_to_face_length: m.chinLengthToFaceLength,
    lower_to_middle_third: m.lowerToMiddleThird,
    hairline: capture.hairline
      ? {
          upper_third_of_face: capture.hairline.upperThirdOfFace,
          temple_recession: capture.hairline.templeRecession,
        }
      : null,
    hairline_hidden: capture.hairlineHidden,
  };
}

function cameraError(error: unknown) {
  const name = error instanceof DOMException ? error.name : "";
  if (name === "NotAllowedError") return "Camera access is off. Allow the camera for this site in your browser, then try again.";
  if (name === "NotFoundError") return "No camera found on this device.";
  if (name === "NotReadableError") return "Another app is using the camera. Close it and try again.";
  return "The camera couldn't start. Try again.";
}

const TIPS: [string, string][] = [
  ["💡", "Face the light, not a window behind you"],
  ["💇", "Push your hair off your forehead"],
  ["🧢", "Take off glasses and hats"],
  ["📱", "Hold your phone at eye level"],
];

const TRACKING_FAILED = "Face tracking couldn't load. Check your connection and try again.";

/** A finished consult, kept by the app so it survives switching tabs. */
export interface ConsultResult {
  capture: Capture;
  profile: FaceProfile;
  /** Null when there was no photo read (it failed or took too long). */
  hairRead: HairRead | null;
}

/** Past this, the picks show without the photo read rather than keep the client waiting. */
const READ_TIMEOUT_MS = 20_000;

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  return Promise.race([work, new Promise<T>((_, reject) => setTimeout(() => reject(new Error("timed out")), ms))]);
}

export function ConsultPanel({
  remembered = null,
  onResult = () => {},
  onBook = () => {},
}: {
  remembered?: ConsultResult | null;
  onResult?: (result: ConsultResult) => void;
  onBook?: (pick: StylePick) => void;
}) {
  const [step, setStep] = useState<Step>(remembered ? "result" : "intro");
  const [nudge, setNudge] = useState("");
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [capture, setCapture] = useState<Capture | null>(remembered?.capture ?? null);
  const [profile, setProfile] = useState<FaceProfile | null>(remembered?.profile ?? null);
  const face = useMemo(() => (capture ? toRequest(capture) : null), [capture]);
  // Undefined while the photo is being read.
  const [hairRead, setHairRead] = useState<HairRead | null | undefined>(remembered?.hairRead);
  // Each scan gets a number, so a slow read from an earlier scan can't land on a newer one.
  const attempt = useRef(0);
  const [copied, setCopied] = useState(false);
  const [tracking, setTracking] = useState(false);
  // Development only: how long the client waited for face tracking after the camera showed.
  const [waited, setWaited] = useState<number | null>(null);

  const video = useRef<HTMLVideoElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const stopTracking = useRef<() => void>(() => {});

  const stopCamera = useCallback(() => {
    stopTracking.current();
    stream.current?.getTracks().forEach((t) => t.stop());
    stream.current = null;
  }, []);

  // Opening the tab starts loading face tracking; leaving it turns the camera off.
  useEffect(() => {
    preloadFaceTracking();
    return stopCamera;
  }, [stopCamera]);

  async function start() {
    attempt.current++;
    setStep("starting");
    setError(null);
    setProfile(null);
    setNudge("");
    setProgress(0);

    // 1. The camera first, so the client sees themselves straight away.
    let media: MediaStream;
    try {
      media = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "user", width: { ideal: 1280 }, height: { ideal: 960 } },
        audio: false,
      });
      stream.current = media;
      const el = video.current!;
      el.srcObject = media;
      await el.play();
      if (canvas.current) {
        canvas.current.width = el.videoWidth;
        canvas.current.height = el.videoHeight;
      }
    } catch (err) {
      stopCamera();
      setError(cameraError(err));
      setStep("error");
      return;
    }
    setStep("live");
    setTracking(false);
    setWaited(null);
    const liveAt = performance.now();

    // 2. Face tracking, usually already loaded since the tab opened.
    let loaded;
    try {
      loaded = await loadFaceTracking();
    } catch {
      stopCamera();
      setError(TRACKING_FAILED);
      setStep("error");
      return;
    }
    if (stream.current !== media) return; // the client left or restarted meanwhile
    setTracking(true);
    setWaited(performance.now() - liveAt);
    const { analyzer, connections } = loaded;
    stopTracking.current = analyzer.stop;
    let lastNudge = "";
    analyzer.start(
      video.current!,
      (state: FrameState) => {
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
    const photo = video.current ? grabPhoto(video.current) : Promise.resolve(null); // copies the frame now
    stopCamera();
    setCapture(done);
    setHairRead(undefined);
    setStep("measuring");
    // The photo read runs alongside the face profile; if it fails, the hair questions start blank.
    const reading = photo
      .then((blob) => (blob ? withTimeout(readHair(blob), READ_TIMEOUT_MS) : null))
      .catch(() => null);

    let next: FaceProfile;
    try {
      next = await getFaceProfile(toRequest(done));
    } catch (err) {
      setError(messageOf(err));
      setStep("error");
      return;
    }
    if (id !== attempt.current) return;
    setProfile(next);
    setStep("result");
    onResult({ capture: done, profile: next, hairRead: null });

    const read = await reading;
    if (id !== attempt.current) return;
    setHairRead(read);
    onResult({ capture: done, profile: next, hairRead: read });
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

  return (
    <div className="space-y-5 px-4 py-5">
      {step === "intro" && (
        <div className="space-y-4">
          <div className="flex items-start gap-3">
            <ScanFace className="mt-0.5 size-6 shrink-0 text-primary" aria-hidden />
            <div>
              <h2 className="font-semibold">Find your face shape</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Look at your camera for a second. We measure your face shape on your device and take one photo
                so our AI can read your hair type and length. The photo is used for this consult only and isn't
                stored.
              </p>
            </div>
          </div>
          <ul className="space-y-2 pl-9 text-sm text-muted-foreground" aria-label="Before you start">
            {TIPS.map(([emoji, tip]) => (
              <li key={tip} className="flex gap-2.5">
                <span aria-hidden>{emoji}</span>
                {tip}
              </li>
            ))}
          </ul>
          <Button className="w-full" size="lg" onClick={start}>
            <Camera />
            Start camera
          </Button>
        </div>
      )}

      <div className={cn("relative mx-auto aspect-[3/4] w-full max-w-sm overflow-hidden rounded-2xl bg-black", !showCamera && "hidden")}>
        <video ref={video} playsInline muted className="absolute inset-0 size-full -scale-x-100 object-cover" />
        <canvas ref={canvas} className="absolute inset-0 size-full -scale-x-100 object-cover" aria-hidden />
        {step === "starting" && (
          <p className="absolute inset-0 flex items-center justify-center text-sm text-white/80">Starting the camera…</p>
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
              {!tracking ? "Starting face tracking…" : nudge || "Looking for your face"}
            </div>
            <div className="mx-6 mt-2 h-1 overflow-hidden rounded-full bg-white/25" aria-hidden>
              <div className="h-full bg-white transition-[width] duration-100" style={{ width: `${progress * 100}%` }} />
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

      {step === "result" && profile && (
        <div className="space-y-5">
          <div>
            <p className="text-xs text-muted-foreground">Your face shape</p>
            <h2 className="mt-1 text-lg font-semibold capitalize">
              {profile.shapes[0].confidence - profile.shapes[1].confidence > 0.15
                ? profile.shapes[0].shape
                : `${profile.shapes[0].shape} with ${profile.shapes[1].shape}`}
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">{profile.summary}</p>
          </div>

          <ul className="space-y-2" aria-label="Closest shapes">
            {profile.shapes.slice(0, 3).map((s) => (
              <li key={s.shape} className="grid grid-cols-[5rem_1fr_2.5rem] items-center gap-3 text-sm">
                <span className="capitalize">{s.shape}</span>
                <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                  <div className="h-full rounded-full bg-primary" style={{ width: `${Math.round(s.confidence * 100)}%` }} />
                </div>
                <span className="text-right text-xs text-muted-foreground tabular-nums">{Math.round(s.confidence * 100)}%</span>
              </li>
            ))}
          </ul>

          <details className="group rounded-lg border text-sm">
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

          {face &&
            (hairRead === undefined ? (
              <Loading hint="Takes a few seconds">Reading your hair from the photo…</Loading>
            ) : (
              <StylePicks key={attempt.current} face={face} profile={profile} hairRead={hairRead} onBook={onBook} />
            ))}

          <div className="grid grid-cols-2 gap-3">
            <Button variant="outline" onClick={start}>
              <RotateCcw />
              Retake
            </Button>
            <Button variant="ghost" onClick={copyMeasurements}>
              {copied ? <Check /> : <ClipboardCopy />}
              {copied ? "Copied" : "Copy measurements"}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
