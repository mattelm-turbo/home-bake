// Problem reports: how long a buyer has, and the private photos that go with a report.
// The database enforces both (report_deadline and the issue-photos bucket rules); this is what people see.
import { cleanPhoto } from "./images.js";

// Shown at checkout. The real limit is review_settings.report_days in the database: change both together.
export const REPORT_DAYS = 2;
export const MAX_ISSUE_PHOTOS = 3;
const BUCKET = "issue-photos";

// "open" (can report), "ended" (deadline passed in the last week, so say so) or null.
export function reportWindow(o, now = Date.now()) {
  if (o.status !== "completed" || !o.report_deadline) return null;
  const left = new Date(o.report_deadline) - now;
  return left > 0 ? "open" : left > -7 * 86400000 ? "ended" : null;
}

// "Thu 24 Dec, 5:00 pm" in the reader's own time.
export const fmtDeadline = at => {
  const d = new Date(at);
  return `${d.toLocaleDateString("en-AU", { weekday: "short", day: "numeric", month: "short" }).replace(",", "")}, ${d.toLocaleTimeString("en-AU", { hour: "numeric", minute: "2-digit" })}`;
};

// Cleaned photos (cleanPhoto drops the location and other hidden details) -> storage paths.
export async function uploadIssuePhotos(supabase, { orderId, userId, blobs }) {
  const paths = [];
  for (const blob of blobs) {
    const path = `${orderId}/${userId}/${crypto.randomUUID()}.jpg`;
    const { error } = await supabase.storage.from(BUCKET).upload(path, blob, { contentType: "image/jpeg" });
    if (error) { await removeIssuePhotos(supabase, paths); throw error; }
    paths.push(path);
  }
  return paths;
}
export const removeIssuePhotos = async (supabase, paths) => { if (paths.length) await supabase.storage.from(BUCKET).remove(paths); };

// Links that work for 10 minutes. A photo that's gone is left out.
export async function issuePhotoLinks(supabase, paths) {
  const { data, error } = await supabase.storage.from(BUCKET).createSignedUrls(paths, 600);
  if (error) throw error;
  return (data || []).filter(x => x.signedUrl && !x.error).map(x => x.signedUrl);
}

export const cleanIssuePhoto = async file => (await cleanPhoto(file)).blob;
