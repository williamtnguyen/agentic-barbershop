import { type Ref, useCallback, useEffect, useRef } from "react";

/**
 * A shop video on the site: muted, inline, never a sound or a full-screen surprise.
 *
 * - `play="in-view"` (default): plays while at least half of it is on screen, pauses off it,
 *   so a page of them only spends battery on what you can see.
 * - `play="now"`: plays as soon as it can (the carousel's front card).
 * - `play="never"`: a thumbnail.
 *
 * Two things phones need that React won't do by itself:
 * - The `muted` attribute, not just the property (React sets only the property): iOS Safari
 *   decides whether a video may play on its own from the attribute.
 * - A picture before it plays. With no poster, iOS shows an empty box for a video that
 *   hasn't played; asking for the first moment (`#t=0.001`) makes it draw that frame.
 *
 * A phone that won't autoplay at all (iOS Low Power Mode) shows the poster or first frame;
 * `onBlocked` says so.
 */
export function LoopVideo({
  src,
  poster,
  play = "in-view",
  loop = true,
  onEnded,
  onBlocked,
  label,
  className,
  style,
  ref: outer,
  ...rest
}: {
  src: string;
  poster?: string | null;
  play?: "in-view" | "now" | "never";
  loop?: boolean;
  onEnded?: () => void;
  onBlocked?: () => void;
  label?: string;
  className?: string;
  style?: React.CSSProperties;
  ref?: Ref<HTMLVideoElement>;
} & Omit<React.VideoHTMLAttributes<HTMLVideoElement>, "src" | "poster" | "loop" | "onEnded" | "style">) {
  const el = useRef<HTMLVideoElement | null>(null);
  const blocked = useRef(onBlocked);
  blocked.current = onBlocked;

  const attach = useCallback(
    (video: HTMLVideoElement | null) => {
      el.current = video;
      if (video) {
        video.muted = true;
        video.defaultMuted = true;
        video.setAttribute("muted", "");
      }
      if (typeof outer === "function") outer(video);
      else if (outer) (outer as React.RefObject<HTMLVideoElement | null>).current = video;
    },
    [outer],
  );

  useEffect(() => {
    const video = el.current;
    if (!video || play === "never") return;
    const start = () => video.play?.()?.catch?.(() => blocked.current?.());
    if (play === "now" || typeof IntersectionObserver === "undefined") {
      start();
      return;
    }
    let seen = false;
    const onReady = () => seen && start();
    video.addEventListener("loadeddata", onReady);
    const watch = new IntersectionObserver(
      ([entry]) => {
        seen = entry.isIntersecting;
        if (seen) start();
        else video.pause?.();
      },
      { threshold: 0.5 },
    );
    watch.observe(video);
    return () => {
      watch.disconnect();
      video.removeEventListener("loadeddata", onReady);
    };
  }, [play, src]);

  return (
    <video
      ref={attach}
      src={poster ? src : `${src}#t=0.001`}
      poster={poster ?? undefined}
      muted
      playsInline
      loop={loop}
      autoPlay={play !== "never"}
      preload={play === "never" ? "metadata" : "auto"}
      disablePictureInPicture
      onEnded={onEnded}
      aria-label={label}
      className={className}
      style={style}
      {...rest}
    />
  );
}
