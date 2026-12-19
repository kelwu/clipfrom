import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import AppShell from "@/components/layout/AppShell";
import { T } from "@/lib/tokens";
import { useCredits } from "@/lib/useCredits";
import { type BundleRow, BUNDLE_ROOT, loadIndex, fmt } from "@/lib/studioBundle";

const mono = '"Geist Mono", "Fira Mono", monospace';
const sans = '"Geist", system-ui, sans-serif';

// ClipFrom Studio: AI edit drafts planned to a channel's style rules. Admin-only while in development.
export default function StudioDrafts() {
  const navigate = useNavigate();
  const { isAdmin, loaded } = useCredits();
  const [rows, setRows] = useState<BundleRow[] | null>(null);

  useEffect(() => { if (isAdmin) loadIndex().then(setRows).catch(() => setRows([])); }, [isAdmin]);

  if (loaded && !isAdmin) {
    return <AppShell><div style={{ flex: 1, display: "grid", placeItems: "center", color: T.inkMuted, fontFamily: sans }}>This page isn't available.</div></AppShell>;
  }

  return (
    <AppShell activePage="Studio">
      <style>{`
        .sd-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(180px, 1fr)); gap: 16px; }
        .sd-card { text-align: left; padding: 0; background: ${T.surface}; border: 1px solid ${T.borderSoft}; border-radius: 12px; overflow: hidden; cursor: pointer; color: inherit; font: inherit; transition: all 0.15s; }
        .sd-card:hover, .sd-card:focus-visible { border-color: oklch(100% 0 0 / 0.14); transform: translateY(-2px); box-shadow: 0 10px 30px oklch(0% 0 0 / 0.5); outline: none; }
        .sd-card:focus-visible { border-color: oklch(72% 0.17 280 / 0.6); }
        @media (max-width: 480px) { .sd-grid { grid-template-columns: repeat(2, 1fr); gap: 12px; } }
      `}</style>
      <div style={{
        display: "flex", alignItems: "center", gap: 10, padding: "14px clamp(16px, 3vw, 28px)",
        borderBottom: `1px solid ${T.borderSoft}`, background: "oklch(11% 0.018 255)", flexShrink: 0, fontFamily: sans,
      }}>
        <h1 style={{ fontSize: 17, fontWeight: 500, color: T.ink, margin: 0 }}>Studio</h1>
        {rows && <span style={{ fontFamily: mono, fontSize: 13, color: T.inkMuted }}>{rows.length} draft{rows.length !== 1 ? "s" : ""}</span>}
      </div>

      <div style={{ flex: 1, overflowY: "auto", padding: "24px clamp(16px, 3vw, 32px)", fontFamily: sans }}>
        <p style={{ margin: "0 0 22px", maxWidth: 640, fontSize: 14, lineHeight: 1.55, color: T.inkMuted }}>
          AI edit drafts, planned on your PC to a channel's style rules. Open one to watch the preview, pick the hook,
          trim or drop shots, and edit the voiceover script.
        </p>
        {rows === null ? (
          <p style={{ color: T.inkDim, fontSize: 14 }}>Loading…</p>
        ) : rows.length === 0 ? (
          <div style={{ maxWidth: 560, padding: "20px 22px", borderRadius: 12, background: T.surface, border: `1px solid ${T.borderSoft}` }}>
            <p style={{ margin: "0 0 8px", fontSize: 15, color: T.ink }}>No drafts yet.</p>
            <p style={{ margin: 0, fontSize: 14, lineHeight: 1.55, color: T.inkMuted }}>
              On your PC, plan a shoot and export it for review with{" "}
              <code style={{ fontFamily: mono, fontSize: 12, color: T.ink }}>python -m kv.bundle</code>.
              Drafts in <code style={{ fontFamily: mono, fontSize: 12, color: T.ink }}>public{BUNDLE_ROOT}</code> show up here.
            </p>
          </div>
        ) : (
          <div className="sd-grid">
            {rows.map(r => (
              <button key={r.id} className="sd-card" onClick={() => navigate(`/studio/drafts/${r.id}`)}>
                <div style={{ aspectRatio: "9 / 12", background: T.bgDeep, overflow: "hidden" }}>
                  {r.thumb && <img src={`${BUNDLE_ROOT}/${r.thumb}`} alt="" style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} />}
                </div>
                <div style={{ padding: "11px 12px 13px" }}>
                  <p style={{ margin: "0 0 4px", fontSize: 14, fontWeight: 500, color: T.ink, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{r.name}</p>
                  <p style={{ margin: "0 0 8px", fontSize: 13, color: T.inkMuted, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                    {r.style ?? "No style"}{r.deliverable ? ` · ${r.deliverable}` : ""}
                  </p>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                    <span style={{ fontFamily: mono, fontSize: 12, color: T.inkDim }}>{r.seconds ? fmt(r.seconds, 0) : "—"}</span>
                    <span style={{ fontFamily: mono, fontSize: 11, fontWeight: 600, color: T.amber, textTransform: "uppercase", letterSpacing: "0.04em" }}>{r.status}</span>
                  </div>
                </div>
              </button>
            ))}
          </div>
        )}
      </div>
    </AppShell>
  );
}
