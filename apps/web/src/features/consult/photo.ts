/**
 * One still from the camera for the hair read: the current frame, scaled down so the
 * upload stays around 100 KB.
 */

const MAX_SIDE = 768;
const QUALITY = 0.8;

/** Scale `width` x `height` to fit within `max` on its longer side, never up. */
export function fitWithin(width: number, height: number, max = MAX_SIDE) {
  const scale = Math.min(1, max / Math.max(width, height));
  return { width: Math.round(width * scale), height: Math.round(height * scale) };
}

/**
 * Copies the frame now (so the camera can be turned off straight after) and encodes it
 * as a JPEG. Null when the browser can't.
 */
export function grabPhoto(video: HTMLVideoElement): Promise<Blob | null> {
  if (!video.videoWidth || !video.videoHeight) return Promise.resolve(null);
  const size = fitWithin(video.videoWidth, video.videoHeight);
  const canvas = document.createElement("canvas");
  canvas.width = size.width;
  canvas.height = size.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) return Promise.resolve(null);
  ctx.drawImage(video, 0, 0, size.width, size.height);
  return new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", QUALITY));
}
