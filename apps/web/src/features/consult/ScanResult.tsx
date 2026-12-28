import { useEffect, useRef, useState } from "react";

import { useShownTheme } from "@/lib/theme";
import { cn } from "@/lib/utils";

import type { FaceMeasurements, Landmarks } from "./geometry";
import type { Hairline } from "./hairline";
import type { FaceConnections } from "./overlay";
import { at, useCountUp, useReveal } from "./reveal";
import { drawScan, SCAN_LINES, SCAN_SIZE } from "./scanArt";

/** Each measured line takes this long to draw on, one after another (reveal.ts). */
export const LINE_MS = 450;
const ROW_AT = (i: number) => 150 + i * LINE_MS;

function Row({ line, i, animate }: { line: Measured; i: number; animate: boolean }) {
  const count = useCountUp(line.ratio, animate, { delay: ROW_AT(i), duration: LINE_MS + 150 });
  return (
    <li className={cn(animate && "reveal-rise")} style={at(ROW_AT(i))}>
      <p className="flex items-baseline justify-between gap-2 text-sm">
        <span className="font-medium">{line.label}</span>
        <span className="font-mono text-xs text-success tabular-nums">
          {animate ? ratio(count) : line.value}
          {line.of && <span className="sr-only"> {line.of}</span>}
        </span>
      </p>
      {line.meaning && <p className="text-xs leading-snug text-muted-foreground">{line.meaning}</p>}
    </li>
  );
}

const ratio = (value: number) => `${value.toFixed(2)}×`;

/** What each band means, in the words of the server's regions (face_profile.py). */
const LENGTH: Record<string, string> = {
  short: "Short for its width.",
  balanced: "About average for its width.",
  long: "Long for its width.",
};
const FOREHEAD: Record<string, string> = {
  narrow: "Clearly narrower than your cheekbones.",
  medium: "A little narrower than your cheekbones, like most.",
  broad: "Nearly as wide as your cheekbones.",
};
const JAW_WIDTH: Record<string, string> = {
  narrow: "Tapers in from your cheekbones.",
  medium: "A little narrower than your cheekbones.",
  wide: "Nearly as wide as your cheekbones.",
};
const JAW_LINE: Record<string, string> = {
  angular: "with sharp corners",
  soft: "with soft corners",
  rounded: "with rounded corners",
};

export interface Measured {
  label: string;
  /** The ratio, as drawn on the picture. */
  value: string;
  ratio: number;
  /** What the ratio compares with, for screen readers (the picture shows only the ratio). */
  of: string;
  meaning: string;
}

/** The four measured lines, in the order of the picture's lines (scanArt.ts SCAN_LINES). */
export function measuredLines(m: FaceMeasurements, regions: Record<string, string>): Measured[] {
  const jaw = JAW_WIDTH[regions.jaw_width] ?? "";
  const corners = JAW_LINE[regions.jaw_line];
  const angle = `${Math.round(m.jawAngleDeg)}°`;
  return [
    {
      label: "Face length",
      value: ratio(m.lengthToCheekWidth),
      ratio: m.lengthToCheekWidth,
      of: "your cheekbone width",
      meaning: LENGTH[regions.length] ?? "",
    },
    {
      label: "Forehead",
      value: ratio(m.foreheadToCheekWidth),
      ratio: m.foreheadToCheekWidth,
      of: "cheekbones",
      meaning: FOREHEAD[regions.forehead] ?? "",
    },
    {
      label: "Cheekbones",
      value: ratio(1),
      ratio: 1,
      of: "",
      meaning: "The widest line. The others are compared to it.",
    },
    {
      label: "Jaw",
      value: ratio(m.jawToCheekWidth),
      ratio: m.jawToCheekWidth,
      of: "cheekbones",
      meaning: corners && jaw ? `${jaw.slice(0, -1)}, ${corners} (${angle}).` : jaw || `${angle} corners.`,
    },
  ];
}

/**
 * The scan as it was measured: the photo with the mesh and each line's ratio on it, and
 * beside it what each line measured and what it says about the face. The photo stays on
 * the device.
 */
export function ScanResult({
  photoUrl,
  landmarks,
  measurements,
  regions,
  connections,
  hairline = null,
}: {
  photoUrl: string | null;
  landmarks: Landmarks | null;
  measurements: FaceMeasurements;
  regions: Record<string, string>;
  connections: FaceConnections | null;
  /** Where the hairline was found, to draw the forehead up to it (forehead.ts). */
  hairline?: Hairline | null;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [drawn, setDrawn] = useState(false);
  const lines = measuredLines(measurements, regions);
  const labels = lines.map((line) => line.value).join("|");
  const theme = useShownTheme();
  // The lines draw on one by one the first time this scan shows (reveal.ts).
  const { animate, skip } = useReveal(measurements, "scan");

  useEffect(() => {
    setDrawn(false);
    if (!photoUrl || !landmarks) return;
    let live = true;
    let frame = 0;
    const image = new Image();
    image.onload = () => {
      const ctx = canvas.current?.getContext("2d");
      if (!live || !ctx) return;
      const css = getComputedStyle(document.documentElement);
      const accent = css.getPropertyValue("--success").trim() || "rgb(22 163 74)";
      const ink = { accent, onAccent: theme === "dark" ? "rgb(5 46 22)" : "rgb(255 255 255)" };
      const draw = (reveal?: number) =>
        drawScan(ctx, image, landmarks, connections, labels.split("|"), ink, hairline, reveal);
      setDrawn(true);
      if (!animate) return draw();
      const start = performance.now() + ROW_AT(0);
      const tick = (now: number) => {
        if (!live) return;
        const reveal = Math.max(0, (now - start) / LINE_MS);
        draw(Math.min(reveal, SCAN_LINES.length));
        if (reveal < SCAN_LINES.length) frame = requestAnimationFrame(tick);
      };
      tick(performance.now());
    };
    image.src = photoUrl;
    return () => {
      live = false;
      cancelAnimationFrame(frame);
    };
  }, [photoUrl, landmarks, connections, labels, theme, hairline, animate]);

  const showPicture = Boolean(photoUrl && landmarks);

  return (
    <section
      aria-label="What we measured"
      className={cn("grid items-start gap-3", showPicture && "grid-cols-2")}
      // A tap finishes the reveal.
      onPointerDown={animate ? skip : undefined}
    >
      {showPicture && (
        <figure className="space-y-1">
          <canvas
            ref={canvas}
            width={SCAN_SIZE.width}
            height={SCAN_SIZE.height}
            role="img"
            aria-label="Your scan, with each measured line and its ratio"
            className={cn("block aspect-square w-full", !drawn && "rounded-xl bg-muted")}
            data-drawn={drawn || undefined}
          />
          <figcaption className="text-[11px] text-muted-foreground">This picture isn&apos;t saved.</figcaption>
        </figure>
      )}
      <ul className="space-y-2.5">
        {lines.map((line, i) => (
          <Row key={line.label} line={line} i={i} animate={animate} />
        ))}
      </ul>
    </section>
  );
}
