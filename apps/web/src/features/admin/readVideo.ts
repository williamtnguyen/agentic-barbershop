/**
 * A style video made ready to upload: its type for storage, a local address to preview it,
 * and a still from it (a base64 JPEG, at most 900 px on its long edge) to show before it
 * plays. The still is a nice-to-have: if the browser can't draw the video, there's none.
 */

const LONG_EDGE = 900;
const TYPES = { mp4: "video/mp4", mov: "video/quicktime", m4v: "video/mp4" } as const;

export interface PickedVideo {
  file: Blob;
  contentType: "video/mp4" | "video/quicktime";
  /** A local address for previewing it (revoke when done). */
  url: string;
  poster: string | null;
}

export function videoType(file: File): PickedVideo["contentType"] | null {
  if (file.type === "video/mp4" || file.type === "video/quicktime") return file.type;
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  return TYPES[ext as keyof typeof TYPES] ?? null;
}

export async function readVideo(file: File): Promise<PickedVideo> {
  const contentType = videoType(file);
  if (!contentType) throw new Error("Pick an MP4 or MOV video.");
  const url = URL.createObjectURL(file);
  return { file, contentType, url, poster: await still(url).catch(() => null) };
}

function still(url: string): Promise<string | null> {
  return new Promise((resolve) => {
    const video = document.createElement("video");
    const give = (value: string | null) => {
      clearTimeout(timer);
      video.removeAttribute("src");
      resolve(value);
    };
    const timer = setTimeout(() => give(null), 5000);
    video.muted = true;
    video.playsInline = true;
    video.preload = "auto";
    video.onloadedmetadata = () => {
      video.currentTime = Math.min(0.5, (video.duration || 1) / 2);
    };
    video.onseeked = () => {
      const scale = Math.min(1, LONG_EDGE / Math.max(video.videoWidth, video.videoHeight));
      if (!video.videoWidth) return give(null);
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(video.videoWidth * scale);
      canvas.height = Math.round(video.videoHeight * scale);
      canvas.getContext("2d")!.drawImage(video, 0, 0, canvas.width, canvas.height);
      give(canvas.toDataURL("image/jpeg", 0.85).split(",")[1] || null);
    };
    video.onerror = () => give(null);
    video.src = url;
  });
}
