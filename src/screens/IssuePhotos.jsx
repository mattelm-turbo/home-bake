import { useEffect, useRef, useState } from "react";
import { MAX_ISSUE_PHOTOS, cleanIssuePhoto, issuePhotoLinks } from "../lib/issues.js";
import { supabase } from "../supabaseClient";
import { ic, t } from "../theme.js";
import { I } from "../ui.jsx";

const thumb = { width: 88, height: 88, objectFit: "cover", borderRadius: 12, display: "block", border: `1px solid ${t.bdr}` };

// Photos on a report, for its buyer, its baker and admins. Tap one to open it full size.
export function IssuePhotos({ paths }) {
  const [links, setLinks] = useState(null); // null while loading
  const [err, setErr] = useState(false);
  const key = (paths || []).join("|");
  useEffect(() => {
    if (!key) return;
    let live = true;
    issuePhotoLinks(supabase, key.split("|")).then(x => { if (live) { setLinks(x); setErr(false); } }, () => { if (live) setErr(true); });
    return () => { live = false; };
  }, [key]);
  if (!key) return null;
  if (err) return <div style={{ fontSize: 13, color: "#57534e", margin: "8px 0" }}>Couldn&apos;t load the photos. Refresh to try again.</div>;
  return <div style={{ display: "flex", gap: 8, flexWrap: "wrap", margin: "8px 0" }}>
    {(links || []).map((u, n) => <a key={u} href={u} target="_blank" rel="noopener noreferrer"><img src={u} alt={`Photo ${n + 1} from the buyer's report`} style={thumb} /></a>)}
  </div>;
}

// Choosing up to 3 photos for a report. `photos` is [{ blob, url }].
export function IssuePhotoPicker({ photos, setPhotos, onError, s }) {
  const input = useRef(null);
  const [busy, setBusy] = useState(false);
  const add = async e => {
    const files = [...e.target.files].slice(0, MAX_ISSUE_PHOTOS - photos.length);
    e.target.value = "";
    setBusy(true);
    try {
      const added = [];
      for (const f of files) {
        if (f.size > 20 * 1024 * 1024) throw new Error("Each photo must be under 20MB");
        const blob = await cleanIssuePhoto(f);
        added.push({ blob, url: URL.createObjectURL(blob) });
      }
      setPhotos(p => [...p, ...added].slice(0, MAX_ISSUE_PHOTOS));
    } catch (x) { onError(x.message); }
    setBusy(false);
  };
  const remove = p => { URL.revokeObjectURL(p.url); setPhotos(ps => ps.filter(x => x !== p)); };
  return <div style={{ marginBottom: 16 }}>
    <div id="issue-photos-label" style={{ fontSize: 13, fontWeight: 600, marginBottom: 2 }}>Photos (optional, up to {MAX_ISSUE_PHOTOS})</div>
    <div style={{ fontSize: 12, color: "#57534e", marginBottom: 8 }}>Only you, the baker and HomeBaked can see them.</div>
    <div role="group" aria-labelledby="issue-photos-label" style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
      {photos.map((p, n) => <div key={p.url} style={{ position: "relative" }}>
        <img src={p.url} alt={`Your photo ${n + 1}`} style={thumb} />
        <button type="button" aria-label={`Remove photo ${n + 1}`} onClick={() => remove(p)} style={{ position: "absolute", top: 0, right: 0, width: 44, height: 44, border: "none", background: "none", cursor: "pointer", display: "flex", alignItems: "flex-start", justifyContent: "flex-end", padding: 4 }}>
          <span style={{ width: 26, height: 26, borderRadius: 13, background: "rgba(0,0,0,0.65)", display: "flex", alignItems: "center", justifyContent: "center" }}><I d={ic.x} s={14} c="#fff" /></span></button>
      </div>)}
      {photos.length < MAX_ISSUE_PHOTOS && <button type="button" disabled={busy} onClick={() => input.current?.click()} style={{ ...s.btnOutline, minHeight: 44 }}>{busy ? "Adding..." : "Add photos"}</button>}
      <input ref={input} type="file" accept="image/*" multiple hidden aria-label="Choose photos" onChange={add} />
    </div>
  </div>;
}
