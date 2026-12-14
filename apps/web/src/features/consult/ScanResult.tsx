import { useEffect, useRef, useState } from "react";

import type { FaceMeasurements, Landmarks } from "./geometry";
import type { FaceConnections } from "./overlay";
import { drawScan, SCAN_SIZE } from "./scanArt";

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
  n: number;
  label: string;
  value: string;
  meaning: string;
}

/** The four measured lines, numbered as on the picture (scanArt.ts SCAN_LINES). */
export function measuredLines(m: FaceMeasurements, regions: Record<string, string>): Measured[] {
  const jaw = JAW_WIDTH[regions.jaw_width] ?? "";
  const corners = JAW_LINE[regions.jaw_line];
  return [
    {
      n: 1,
      label: "Face length",
      value: `${ratio(m.lengthToCheekWidth)} your cheekbone width`,
      meaning: LENGTH[regions.length] ?? "",
    },
    { n: 2, label: "Cheekbones", value: "the widest line", meaning: "Everything else is compared to this." },
    {
      n: 3,
      label: "Forehead",
      value: `${ratio(m.foreheadToCheekWidth)} cheekbones`,
      meaning: FOREHEAD[regions.forehead] ?? "",
    },
    {
      n: 4,
      label: "Jaw",
      value: `${ratio(m.jawToCheekWidth)} cheekbones, ${Math.round(m.jawAngleDeg)}° corners`,
      meaning: corners && jaw ? `${jaw.slice(0, -1)}, ${corners}.` : jaw,
    },
  ];
}

/**
 * The scan as it was measured: the photo with the mesh and numbered lines, then what each
 * line measured and what it says about the face. The photo stays on the device.
 */
export function ScanResult({
  photoUrl,
  landmarks,
  measurements,
  regions,
  connections,
}: {
  photoUrl: string | null;
  landmarks: Landmarks | null;
  measurements: FaceMeasurements;
  regions: Record<string, string>;
  connections: FaceConnections | null;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [drawn, setDrawn] = useState(false);

  useEffect(() => {
    setDrawn(false);
    if (!photoUrl || !landmarks) return;
    let live = true;
    const image = new Image();
    image.onload = () => {
      const ctx = canvas.current?.getContext("2d");
      if (!live || !ctx) return;
      drawScan(ctx, image, landmarks, connections);
      setDrawn(true);
    };
    image.src = photoUrl;
    return () => {
      live = false;
    };
  }, [photoUrl, landmarks, connections]);

  const lines = measuredLines(measurements, regions);
  const showPicture = Boolean(photoUrl && landmarks);

  return (
    <section aria-label="What we measured" className="space-y-4">
      {showPicture && (
        <figure className="mx-auto w-3/4 max-w-xs overflow-hidden rounded-2xl bg-black">
          <canvas
            ref={canvas}
            width={SCAN_SIZE.width}
            height={SCAN_SIZE.height}
            role="img"
            aria-label="Your scan, with the four measured lines numbered 1 to 4"
            className="block aspect-square w-full"
            data-drawn={drawn || undefined}
          />
          <figcaption className="px-3 py-2.5 text-xs text-white/75">
            Your scan at the moment it was measured. This picture isn&apos;t saved.
          </figcaption>
        </figure>
      )}
      <div className="space-y-3">
        <p className="text-xs text-muted-foreground">What we measured</p>
        <ol className="space-y-3">
          {lines.map((line) => (
            <li key={line.n} className="grid grid-cols-[1.5rem_1fr] gap-3">
              <span
                aria-hidden
                className="flex size-6 items-center justify-center rounded-full bg-success text-xs font-semibold text-white"
              >
                {line.n}
              </span>
              <div>
                <p className="text-sm">
                  <span className="font-medium">{line.label}</span>{" "}
                  <span className="text-muted-foreground">{line.value}</span>
                </p>
                {line.meaning && <p className="mt-0.5 text-sm text-muted-foreground">{line.meaning}</p>}
              </div>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}
