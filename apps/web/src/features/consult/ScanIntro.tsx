/**
 * What the Consult tab shows before the camera starts: a face outline that draws itself
 * in, with a scan line sweeping down it (a nod to the face mesh during the scan), and the
 * tips as short lines that rise in one after another. Motion stops for reduced motion.
 */

const TIPS: [string, string][] = [
  ["Light", "Face the light"],
  ["Hair", "Off your forehead"],
  ["Glasses", "No glasses or hats"],
  ["Angle", "Phone at eye level"],
];

/** Face features, drawn in order. Coordinates in a 200 x 240 box. */
const FEATURES = [
  "M100 38 C 140 38 162 70 162 116 C 162 168 134 204 100 204 C 66 204 38 168 38 116 C 38 70 60 38 100 38 Z", // outline
  "M64 100 Q 76 92 88 98", // brows
  "M112 98 Q 124 92 136 100",
  "M68 114 Q 76 109 84 114 Q 76 119 68 114 Z", // eyes
  "M116 114 Q 124 109 132 114 Q 124 119 116 114 Z",
  "M100 116 L 96 142 Q 100 146 104 142", // nose
  "M84 166 Q 100 174 116 166", // lips
];

const CORNERS = ["M18 30 V18 H30", "M170 18 H182 V30", "M182 210 V222 H170", "M30 222 H18 V210"];

export function FaceGuideArt() {
  return (
    // Scales with the screen's height (7rem on the smallest phones, up to 12rem), so it fills
    // the space above the tips without pushing "Start camera" off an iPhone SE.
    <svg
      viewBox="0 0 200 240"
      className="mx-auto h-[clamp(7rem,26svh,12rem)] w-auto overflow-visible text-foreground"
      aria-hidden
    >
      <defs>
        <linearGradient id="scan-line" x1="0" x2="1">
          <stop offset="0" stopColor="var(--o3)" stopOpacity="0" />
          <stop offset="0.5" stopColor="var(--o3)" />
          <stop offset="1" stopColor="var(--o3)" stopOpacity="0" />
        </linearGradient>
        <linearGradient id="scan-glow" x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor="var(--o2)" stopOpacity="0" />
          <stop offset="1" stopColor="var(--o2)" stopOpacity="0.25" />
        </linearGradient>
        <clipPath id="face-clip">
          <path d={FEATURES[0]} />
        </clipPath>
      </defs>
      {CORNERS.map((d) => (
        <path
          key={d}
          d={d}
          fill="none"
          stroke="currentColor"
          strokeOpacity="0.35"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      ))}
      {FEATURES.map((d, i) => (
        <path
          key={d}
          d={d}
          pathLength={1}
          fill="none"
          stroke="currentColor"
          strokeOpacity={i === 0 ? 0.55 : 0.35}
          strokeWidth="1.25"
          strokeLinecap="round"
          strokeLinejoin="round"
          className="draw-in"
          style={{ animationDelay: `${i * 140}ms` }}
        />
      ))}
      {/* The clip stays put on the outer group; only the inner one moves. */}
      <g clipPath="url(#face-clip)">
        <g className="scan-sweep">
          <rect x="30" y="-26" width="140" height="26" fill="url(#scan-glow)" />
          <rect x="30" y="0" width="140" height="1.5" fill="url(#scan-line)" />
        </g>
      </g>
    </svg>
  );
}

export function ScanTips() {
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-3 border-t pt-4" aria-label="Before you start">
      {TIPS.map(([label, tip], i) => (
        <div key={label} className="rise-in" style={{ animationDelay: `${300 + i * 90}ms` }}>
          <dt className="font-mono text-[10.5px] tracking-[0.08em] text-muted-foreground uppercase">{label}</dt>
          <dd className="mt-0.5 text-[15px] leading-snug font-light tracking-[-0.01em]">{tip}</dd>
        </div>
      ))}
    </dl>
  );
}
