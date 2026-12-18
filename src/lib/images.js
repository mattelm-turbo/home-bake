// Photo uploads (Security U-1, U-4, 18 Dec): every photo is decoded and re-drawn on a canvas,
// then saved as a fresh JPEG. That drops EXIF (including GPS location) and any other metadata.
// HEIC is converted where the browser can decode it (Safari); otherwise it's refused with a message.
// The file extension comes from the re-encoded type, never from the user's file name.

export const UNSUPPORTED_PHOTO = "This photo format isn't supported. Choose a JPEG or PNG photo.";

function decode(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error(UNSUPPORTED_PHOTO)); };
    img.src = url;
  });
}

// Returns { blob, ext: "jpg", type: "image/jpeg" }. Throws Error(UNSUPPORTED_PHOTO) if it can't be decoded.
export async function cleanPhoto(file, { maxDim = 1600, quality = 0.85 } = {}) {
  if (!file || !/^image\//.test(file.type || "image/")) throw new Error(UNSUPPORTED_PHOTO);
  const img = await decode(file);
  const w0 = img.naturalWidth || img.width, h0 = img.naturalHeight || img.height;
  if (!w0 || !h0) throw new Error(UNSUPPORTED_PHOTO);
  const scale = Math.min(1, maxDim / Math.max(w0, h0));
  const w = Math.max(1, Math.round(w0 * scale)), h = Math.max(1, Math.round(h0 * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, w, h); // transparent PNGs get a white background in JPEG
  ctx.drawImage(img, 0, 0, w, h);
  const blob = await new Promise(res => canvas.toBlob(res, "image/jpeg", quality));
  if (!blob) throw new Error(UNSUPPORTED_PHOTO);
  return { blob, ext: "jpg", type: "image/jpeg" };
}

// Storage path inside a bucket from one of our public URLs, or null if it isn't ours.
export function storagePath(url, bucket) {
  if (!url) return null;
  const m = String(url).split("?")[0].match(new RegExp(`/storage/v1/object/public/${bucket}/(.+)$`));
  return m ? decodeURIComponent(m[1]) : null;
}
