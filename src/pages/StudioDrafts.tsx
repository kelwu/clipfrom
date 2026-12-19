import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import AppShell from "@/components/layout/AppShell";
import { T } from "@/lib/tokens";
import { useCredits } from "@/lib/useCredits";
import { type BundleRow, BUNDLE_ROOT, loadIndex, fmt } from "@/lib/studioBundle";
import { type PendingProject, loadPending, removePending, runCommand } from "@/lib/studioProject";

const mono = '"Geist Mono", "Fira Mono", monospace';
const sans = '"Geist", system-ui, sans-serif';

// ClipFrom Studio: AI edit drafts planned to a channel's style rules. Admin-only while in development.
export default function StudioDrafts() {
  const navigate = useNavigate();
  const { isAdmin, loaded } = useCredits();
  const [rows, setRows] = useState<BundleRow[] | null>(null);
  const [pending, setPending] = useState<PendingProject[]>([]);

  useEffect(() => { if (isAdmin) loadIndex().then(setRows).catch(() => setRows([])); }, [isAdmin]);
  // a project stops waiting once the PC has written its draft
  useEffect(() => {
    if (!rows) return;
    const done = new Set(rows.map(r => r.id));
    loadPending().filter(p => done.has(p.id)).forEach(p => removePending(p.id));
    setPending(loadPending());
  }, [rows]);
  const copy = (id: string) =>
    navigator.clipboard.writeText(runCommand(id)).then(() => toast.success("Command copied"), () => toast.error("Couldn't copy"));
  const forget = (id: string) => { removePending(id); setPending(loadPending()); };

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
        .sd-new { padding: 8px 14px; background: ${T.accent}; border: none; border-radius: 8px; font-size: 13px; font-weight: 600; color: oklch(15% 0.02 280); cursor: pointer; font-family: ${sans}; }
        .sd-new:hover { filter: brightness(1.08); }
        .sd-btn { padding: 5px 10px; background: oklch(100% 0 0 / 0.04); border: 1px solid ${T.borderSoft}; border-radius: 7px; font-size: 12px; font-weight: 600; color: ${T.inkMuted}; cursor: pointer; font-family: ${sans}; }
        .sd-btn:hover { background: ${T.accentSubtle}; border-color: ${T.accentBorder}; color: ${T.accent}; }
        .sd-new:focus-visible, .sd-btn:focus-visible { outline: 2px solid ${T.accent}; outline-offset: 2px; }
        @media (max-width: 480px) { .sd-grid { grid-template-columns: repeat(2, 1fr); gap: 12px; } }
      `}</style>
      <div style={{
        display: "flex", alignItems: "center", gap: 10, padding: "14px clamp(16px, 3vw, 28px)",
        borderBottom: `1px solid ${T.borderSoft}`, background: "oklch(11% 0.018 255)", flexShrink: 0, fontFamily: sans,
      }}>
        <h1 style={{ fontSize: 17, fontWeight: 500, color: T.ink, margin: 0 }}>Studio</h1>
        {rows && <span style={{ fontFamily: mono, fontSize: 13, color: T.inkMuted }}>{rows.length} draft{rows.length !== 1 ? "s" : ""}</span>}
        <button className="sd-new" onClick={() => navigate("/studio/new")} style={{ marginLeft: "auto" }}>New project</button>
      </div>

      <div style={{ flex: 1, overflowY: "auto", padding: "24px clamp(16px, 3vw, 32px)", fontFamily: sans }}>
        <p style={{ margin: "0 0 22px", maxWidth: 640, fontSize: 14, lineHeight: 1.55, color: T.inkMuted }}>
          AI edit drafts, planned on your PC to a channel's style rules. Open one to watch the preview, pick the hook,
          trim or drop shots, and edit the voiceover script.
        </p>
        {pending.length > 0 && (
          <section aria-labelledby="sd-wait" style={{ marginBottom: 28, maxWidth: 760 }}>
            <h2 id="sd-wait" style={{ margin: "0 0 10px", fontSize: 13, fontWeight: 600, color: T.amber, fontFamily: mono, textTransform: "uppercase", letterSpacing: "0.04em" }}>
              Waiting for your PC
            </h2>
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {pending.map(p => (
                <div key={p.id} style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap", padding: "11px 14px", borderRadius: 10, background: T.surface, border: `1px solid ${T.borderSoft}` }}>
                  <div style={{ flex: "1 1 220px", minWidth: 0 }}>
                    <p style={{ margin: 0, fontSize: 14, fontWeight: 500, color: T.ink }}>{p.name}</p>
                    <p style={{ margin: "2px 0 0", fontSize: 12.5, color: T.inkMuted }}>{p.style} · {p.deliverable} · run <span style={{ fontFamily: mono, fontSize: 12 }}>{p.id}.project.json</span> in the toolkit</p>
                  </div>
                  <button className="sd-btn" onClick={() => copy(p.id)}>Copy command</button>
                  <button className="sd-btn" onClick={() => forget(p.id)} aria-label={`Remove ${p.name} from this list`}>Remove</button>
                </div>
              ))}
            </div>
          </section>
        )}
        {rows === null ? (
          <p style={{ color: T.inkDim, fontSize: 14 }}>Loading…</p>
        ) : rows.length === 0 ? (
          <div style={{ maxWidth: 560, padding: "20px 22px", borderRadius: 12, background: T.surface, border: `1px solid ${T.borderSoft}` }}>
            <p style={{ margin: "0 0 8px", fontSize: 15, color: T.ink }}>No drafts yet.</p>
            <p style={{ margin: "0 0 14px", fontSize: 14, lineHeight: 1.55, color: T.inkMuted }}>
              Start a project: pick a style, point it at a footage folder, and your PC plans the edit and renders a preview.
              Drafts it writes to <code style={{ fontFamily: mono, fontSize: 12, color: T.ink }}>public{BUNDLE_ROOT}</code> show up here.
            </p>
            <button className="sd-new" onClick={() => navigate("/studio/new")}>New project</button>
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
