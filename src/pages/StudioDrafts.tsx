import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import AppShell from "@/components/layout/AppShell";
import { T } from "@/lib/tokens";
import { useCredits } from "@/lib/useCredits";
import { fmt } from "@/lib/studioBundle";
import {
  type ProjectRow, type PlanSummary, type JobRow, type DeviceRow,
  listProjects, listPlans, listJobs, listDevices, thumbUrls, online, LIVE, STATUS_LABEL,
} from "@/lib/studioApi";

const mono = '"Geist Mono", "Fira Mono", monospace';
const sans = '"Geist", system-ui, sans-serif';

interface Card { p: ProjectRow; plan: PlanSummary | null; job: JobRow | null; thumb: string | null }

// ClipFrom Studio: AI edit drafts planned to a channel's style rules. Admin-only while in development.
export default function StudioDrafts() {
  const navigate = useNavigate();
  const { isAdmin, loaded } = useCredits();
  const [cards, setCards] = useState<Card[] | null>(null);
  const [devices, setDevices] = useState<DeviceRow[] | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    const [projects, plans, jobs, devs] = await Promise.all([listProjects(), listPlans(), listJobs(), listDevices()]);
    const latest = new Map<string, PlanSummary>();
    plans.forEach(pl => { if (!latest.has(pl.project_id)) latest.set(pl.project_id, pl); });   // newest version first
    const owner = projects[0]?.owner;
    const thumbs = owner ? await thumbUrls(owner, [...latest.values()]).catch(() => ({} as Record<string, string>)) : {};
    setCards(projects.map(p => {
      const plan = latest.get(p.id) ?? null;
      return { p, plan, job: jobs.find(j => j.project_id === p.id && LIVE.includes(j.status)) ?? null, thumb: plan ? thumbs[plan.id] ?? null : null };
    }));
    setDevices(devs);
    setFailed(false);
  }, []);

  useEffect(() => { if (isAdmin) load().catch(() => setFailed(true)); }, [isAdmin, load]);
  // keep progress fresh while the PC is working
  const working = cards?.some(c => c.job) ?? false;
  useEffect(() => {
    if (!working) return;
    const t = setInterval(() => load().catch(() => {}), 5000);
    return () => clearInterval(t);
  }, [working, load]);

  if (loaded && !isAdmin) {
    return <AppShell><div style={{ flex: 1, display: "grid", placeItems: "center", color: T.inkMuted, fontFamily: sans }}>This page isn't available.</div></AppShell>;
  }

  const pc = devices?.find(online) ?? null;

  return (
    <AppShell activePage="Studio">
      <style>{`
        .sd-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(180px, 1fr)); gap: 16px; }
        .sd-card { text-align: left; padding: 0; background: ${T.surface}; border: 1px solid ${T.borderSoft}; border-radius: 12px; overflow: hidden; cursor: pointer; color: inherit; font: inherit; transition: all 0.15s; }
        .sd-card:hover, .sd-card:focus-visible { border-color: oklch(100% 0 0 / 0.14); transform: translateY(-2px); box-shadow: 0 10px 30px oklch(0% 0 0 / 0.5); outline: none; }
        .sd-card:focus-visible { border-color: oklch(72% 0.17 280 / 0.6); }
        .sd-new { padding: 8px 14px; background: ${T.accent}; border: none; border-radius: 8px; font-size: 13px; font-weight: 600; color: oklch(15% 0.02 280); cursor: pointer; font-family: ${sans}; }
        .sd-new:hover { filter: brightness(1.08); }
        .sd-btn { padding: 7px 12px; background: oklch(100% 0 0 / 0.04); border: 1px solid ${T.borderSoft}; border-radius: 8px; font-size: 13px; font-weight: 600; color: ${T.inkMuted}; cursor: pointer; font-family: ${sans}; display: inline-flex; align-items: center; gap: 7px; }
        .sd-btn:hover { background: ${T.accentSubtle}; border-color: ${T.accentBorder}; color: ${T.accent}; }
        .sd-new:focus-visible, .sd-btn:focus-visible { outline: 2px solid ${T.accent}; outline-offset: 2px; }
        @media (max-width: 480px) { .sd-grid { grid-template-columns: repeat(2, 1fr); gap: 12px; } }
      `}</style>
      <div style={{
        display: "flex", alignItems: "center", gap: 10, padding: "14px clamp(16px, 3vw, 28px)", flexWrap: "wrap",
        borderBottom: `1px solid ${T.borderSoft}`, background: "oklch(11% 0.018 255)", flexShrink: 0, fontFamily: sans,
      }}>
        <h1 style={{ fontSize: 17, fontWeight: 500, color: T.ink, margin: 0 }}>Studio</h1>
        {cards && <span style={{ fontFamily: mono, fontSize: 13, color: T.inkMuted }}>{cards.length} project{cards.length !== 1 ? "s" : ""}</span>}
        <div style={{ marginLeft: "auto", display: "flex", gap: 8 }}>
          <button className="sd-btn" onClick={() => navigate("/studio/pc")} aria-label={pc ? `Your PCs: ${pc.name} is online` : "Your PCs: none online"}>
            <span aria-hidden="true" style={{ width: 7, height: 7, borderRadius: 99, background: pc ? T.green : T.inkDim }} />
            {devices === null ? "PC" : pc ? pc.name : devices.length ? "PC offline" : "Pair a PC"}
          </button>
          <button className="sd-new" onClick={() => navigate("/studio/new")}>New project</button>
        </div>
      </div>

      <div style={{ flex: 1, overflowY: "auto", padding: "24px clamp(16px, 3vw, 32px)", fontFamily: sans }}>
        <p style={{ margin: "0 0 22px", maxWidth: 640, fontSize: 14, lineHeight: 1.55, color: T.inkMuted }}>
          AI edit drafts, planned on your PC to a channel's style rules. Open one to watch the preview, pick the hook,
          trim or drop shots, and edit the voiceover script. Raw footage never leaves your PC.
        </p>
        {failed ? (
          <p style={{ color: T.red, fontSize: 14 }}>Couldn't load your projects. <button className="sd-btn" onClick={() => load().catch(() => setFailed(true))}>Try again</button></p>
        ) : cards === null ? (
          <p style={{ color: T.inkDim, fontSize: 14 }}>Loading…</p>
        ) : cards.length === 0 ? (
          <div style={{ maxWidth: 560, padding: "20px 22px", borderRadius: 12, background: T.surface, border: `1px solid ${T.borderSoft}` }}>
            <p style={{ margin: "0 0 8px", fontSize: 15, color: T.ink }}>No projects yet.</p>
            <p style={{ margin: "0 0 14px", fontSize: 14, lineHeight: 1.55, color: T.inkMuted }}>
              {devices?.length
                ? "Start a project: pick a style, point it at a footage folder, and your PC plans the edit and renders a preview."
                : "First pair the PC that has your footage. It does the AI planning and rendering; this page is where you review."}
            </p>
            <button className="sd-new" onClick={() => navigate(devices?.length ? "/studio/new" : "/studio/pc")}>{devices?.length ? "New project" : "Pair a PC"}</button>
          </div>
        ) : (
          <div className="sd-grid">
            {cards.map(({ p, plan, job, thumb }) => {
              const tone = p.status === "failed" ? T.red : p.status === "ready" || p.status === "final_ready" ? T.green : T.amber;
              return (
                <button key={p.id} className="sd-card" onClick={() => navigate(`/studio/p/${p.id}`)}>
                  <div style={{ aspectRatio: "9 / 12", background: T.bgDeep, overflow: "hidden", display: "grid", placeItems: "center" }}>
                    {thumb ? <img src={thumb} alt="" style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }} />
                      : <span style={{ fontFamily: mono, fontSize: 12, color: T.inkDim, padding: 12, textAlign: "center" }}>{job?.progress ?? STATUS_LABEL[p.status]}</span>}
                  </div>
                  <div style={{ padding: "11px 12px 13px" }}>
                    <p style={{ margin: "0 0 4px", fontSize: 14, fontWeight: 500, color: T.ink, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{p.name}</p>
                    <p style={{ margin: "0 0 8px", fontSize: 13, color: T.inkMuted, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                      {p.style} · {p.deliverable}{plan ? ` · v${plan.version}` : ""}
                    </p>
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                      <span style={{ fontFamily: mono, fontSize: 12, color: T.inkDim }}>{plan?.seconds ? fmt(plan.seconds, 0) : "—"}</span>
                      <span style={{ fontFamily: mono, fontSize: 11, fontWeight: 600, color: tone, textTransform: "uppercase", letterSpacing: "0.04em", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                        {job ? (job.status === "queued" ? "queued" : "working") : STATUS_LABEL[p.status]}
                      </span>
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </AppShell>
  );
}
