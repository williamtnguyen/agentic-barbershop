/**
 * A style photo made ready to upload: turned upright, at most 1200 px on its long edge, as a
 * JPEG. A phone photo of 3–5 MB comes out around 150–300 KB, well under the server's limit,
 * and quick to load on the consult's picks. iPhones hand over HEIC photos as JPEG already.
 */

const LONG_EDGE = 1200;
const QUALITY = 0.85;

export interface ShrunkPhoto {
  /** The JPEG, base64-encoded, for the upload. */
  base64: string;
  /** A local address for previewing it (revoke when done). */
  url: string;
}

export async function shrinkPhoto(file: Blob): Promise<ShrunkPhoto> {
  const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  const scale = Math.min(1, LONG_EDGE / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Couldn't read that photo."))), "image/jpeg", QUALITY),
  );
  const base64 = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.onerror = () => reject(new Error("Couldn't read that photo."));
    reader.readAsDataURL(blob);
  });
  return { base64, url: URL.createObjectURL(blob) };
}
