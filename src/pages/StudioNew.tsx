import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import AppShell from "@/components/layout/AppShell";
import { T } from "@/lib/tokens";
import { useCredits } from "@/lib/useCredits";
import {
  type Style, type Model, MODELS, projectId, cleanPath, looksLikeFolder, fmtLen, shape, costText,
} from "@/lib/studioProject";
import { type DeviceRow, loadStyles, listProjects, listDevices, createProject, budgetFor } from "@/lib/studioApi";

const mono = '"Geist Mono", "Fira Mono", monospace';
const sans = '"Geist", system-ui, sans-serif';

const NOTES_HINT: Record<string, string> = {
  montage: "Restaurant name and city, the dishes in the order they came out, who you were with, anything to leave out.",
  talk: "What the video is about, the sponsor and what they want said, lines that must stay, anything to cut.",
};

// New Studio project: pick a style, describe the shoot, queue the AI plan for the paired PC.
export default function StudioNew() {
  const navigate = useNavigate();
  const { isAdmin, loaded } = useCredits();
  const [styles, setStyles] = useState<Style[] | null>(null);
  const [existing, setExisting] = useState<Set<string>>(new Set());
  const [styleId, setStyleId] = useState<string | null>(null);
  const [deliverable, setDeliverable] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [footage, setFootage] = useState("");
  const [notes, setNotes] = useState("");
  const [names, setNames] = useState("");
  const [model, setModel] = useState<Model>("opus");
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [devices, setDevices] = useState<DeviceRow[] | null>(null);
  const shootRef = useRef<HTMLElement>(null);
  const reduce = typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const reveal = (el: HTMLElement | null) => el?.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
  // bring the next step into view when it appears (it starts below the fold on phones)
  useEffect(() => { if (styleId) reveal(shootRef.current); }, [styleId]);

  useEffect(() => {
    if (!isAdmin) return;
    loadStyles().then(setStyles).catch(() => setStyles([]));
    listProjects().then(rows => setExisting(new Set(rows.map(r => r.slug)))).catch(() => {});
    listDevices().then(setDevices).catch(() => setDevices([]));
  }, [isAdmin]);

  const style = styles?.find(s => s.id === styleId) ?? null;
  const dl = style?.deliverables.find(d => d.id === deliverable) ?? null;
  const id = dl ? projectId(name, dl.id) : "";
  const path = cleanPath(footage);
  const errors = {
    name: !id ? "Give the project a name." : "",
    footage: !path ? "Paste the folder with the clips." : !looksLikeFolder(path) ? "Paste the full folder path, like C:\\Users\\you\\Videos\\Four Kings." : "",
  };
  const ok = !!dl && !errors.name && !errors.footage;

  const pick = (s: Style) => {
    setStyleId(s.id);
    setDeliverable(s.deliverables.length === 1 ? s.deliverables[0].id : (s.deliverables.find(d => d.id === deliverable)?.id ?? null));
  };

  const budget = dl ? budgetFor(dl.cost[model]?.usd) : null;

  const create = async () => {
    setTried(true);
    if (!ok || !style || !dl || budget === null) { toast.error(!dl ? "Pick a format first." : "Fill in the highlighted fields."); return; }
    if (existing.has(id)) { toast.error("You already have a project with this name and format. Rename this one."); return; }
    setBusy(true);
    try {
      const pid = await createProject({
        slug: id, name: name.trim(), style: style.id, deliverable: dl.id, model,
        footage_path: path, notes: notes.trim(), names: names.trim(),
      }, budget);
      toast.success("Queued for your PC");
      navigate(`/studio/p/${pid}`);
    } catch (e) {
      toast.error((e as Error).message);
      setBusy(false);
    }
  };

  const costs = useMemo(() => dl ? { opus: dl.cost.opus, sonnet: dl.cost.sonnet } : null, [dl]);

  if (loaded && !isAdmin) {
    return <AppShell><div style={{ flex: 1, display: "grid", placeItems: "center", color: T.inkMuted, fontFamily: sans }}>This page isn't available.</div></AppShell>;
  }

  return (
    <AppShell activePage="Studio">
      <style>{`
        .sn-btn { padding: 7px 12px; background: oklch(100% 0 0 / 0.04); border: 1px solid ${T.borderSoft}; border-radius: 8px; font-size: 13px; font-weight: 600; color: ${T.inkMuted}; cursor: pointer; font-family: ${sans}; transition: all 0.15s; }
        .sn-btn:hover { background: ${T.accentSubtle}; border-color: ${T.accentBorder}; color: ${T.accent}; }
        .sn-primary { padding: 10px 18px; background: ${T.accent}; border: none; border-radius: 9px; font-size: 14px; font-weight: 600; color: oklch(15% 0.02 280); cursor: pointer; font-family: ${sans}; }
        .sn-primary:hover:not(:disabled) { filter: brightness(1.08); }
        .sn-primary:disabled { opacity: 0.6; cursor: progress; }
        .sn-styles { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); gap: 14px; }
        .sn-card { text-align: left; padding: 18px 18px 16px; background: ${T.surface}; border: 1px solid ${T.borderSoft}; border-radius: 12px; cursor: pointer; color: inherit; font: inherit; transition: border-color 0.15s, background 0.15s; display: flex; flex-direction: column; gap: 10px; }
        .sn-card:hover { border-color: oklch(100% 0 0 / 0.14); }
        .sn-card[aria-checked="true"] { border-color: ${T.accentBorder}; background: oklch(from ${T.surface} calc(l + 0.01) c h); box-shadow: inset 0 0 0 1px ${T.accentBorder}; }
        .sn-opt { text-align: left; padding: 11px 13px; background: oklch(100% 0 0 / 0.025); border: 1px solid ${T.borderSoft}; border-radius: 10px; cursor: pointer; color: inherit; font: inherit; flex: 1 1 220px; }
        .sn-opt[aria-checked="true"] { border-color: ${T.accentBorder}; box-shadow: inset 0 0 0 1px ${T.accentBorder}; }
        .sn-btn:focus-visible, .sn-primary:focus-visible, .sn-card:focus-visible, .sn-opt:focus-visible { outline: 2px solid ${T.accent}; outline-offset: 2px; }
        .sn-input { width: 100%; box-sizing: border-box; padding: 10px 12px; background: ${T.bgDeep}; border: 1px solid ${T.borderSoft}; border-radius: 9px; color: ${T.ink}; font: 14px/1.45 ${sans}; }
        .sn-input:focus { outline: none; border-color: ${T.accentBorder}; box-shadow: 0 0 0 3px ${T.accentSubtle}; }
        .sn-input[aria-invalid="true"] { border-color: ${T.red}; }
        .sn-input.mono { font-family: ${mono}; font-size: 13px; }
        textarea.sn-input { resize: vertical; min-height: 76px; }
        .sn-step { display: flex; align-items: baseline; gap: 10px; margin: 0 0 6px; font-size: 16px; font-weight: 500; color: ${T.ink}; }
        .sn-step span { font-family: ${mono}; font-size: 12px; color: ${T.inkDim}; }
        .sn-label { display: block; font-size: 13px; font-weight: 500; color: ${T.ink}; margin: 0 0 6px; }
        .sn-hint { margin: 6px 0 0; font-size: 12.5px; line-height: 1.5; color: ${T.inkDim}; }
        .sn-err { margin: 6px 0 0; font-size: 12.5px; color: ${T.red}; }
        .sn-chip { font-family: ${mono}; font-size: 11.5px; color: ${T.inkMuted}; padding: 3px 7px; border: 1px solid ${T.borderSoft}; border-radius: 6px; white-space: nowrap; }
      `}</style>

      <div style={{
        display: "flex", alignItems: "center", gap: 10, padding: "12px clamp(16px, 3vw, 28px)",
        borderBottom: `1px solid ${T.borderSoft}`, background: "oklch(11% 0.018 255)", flexShrink: 0, fontFamily: sans,
      }}>
        <button className="sn-btn" onClick={() => navigate("/studio")} aria-label="Back to Studio" style={{ padding: "6px 9px" }}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6" /></svg>
        </button>
        <h1 style={{ fontSize: 17, fontWeight: 500, color: T.ink, margin: 0 }}>New project</h1>
      </div>

      <div style={{ flex: 1, overflowY: "auto", padding: "24px clamp(16px, 3vw, 32px) 64px", fontFamily: sans }}>
        <div style={{ maxWidth: 940, display: "flex", flexDirection: "column", gap: 34 }}>

          {/* 1. style */}
          <section aria-labelledby="sn-s1">
            <h2 id="sn-s1" className="sn-step"><span>1</span>Pick a style</h2>
            <p style={{ margin: "0 0 14px", fontSize: 14, lineHeight: 1.55, color: T.inkMuted, maxWidth: 640 }}>
              A style is a channel's editing rules: how it hooks, how it cuts, what it never adds. The AI plans your edit to these rules.
            </p>
            {styles === null ? <p style={{ color: T.inkDim, fontSize: 14 }}>Loading styles…</p>
              : styles.length === 0 ? (
                <div style={{ maxWidth: 560, padding: "18px 20px", borderRadius: 12, background: T.surface, border: `1px solid ${T.borderSoft}`, fontSize: 14, lineHeight: 1.55, color: T.inkMuted }}>
                  No styles yet. They come from your PC:{" "}
                  <button className="sn-btn" onClick={() => navigate("/studio/pc")} style={{ padding: "3px 8px", fontSize: 12.5 }}>pair your PC</button>{" "}
                  and start its agent, and it sends its styles here.
                </div>
              ) : (
                <div className="sn-styles" role="radiogroup" aria-labelledby="sn-s1">
                  {styles.map(s => (
                    <button key={s.id} className="sn-card" role="radio" aria-checked={s.id === styleId} onClick={() => pick(s)}>
                      <div>
                        <p style={{ margin: "0 0 3px", fontSize: 15, fontWeight: 500, color: T.ink }}>{s.name}</p>
                        <p style={{ margin: 0, fontFamily: mono, fontSize: 12, color: s.id === styleId ? T.accent : T.inkDim }}>{s.engine_label}</p>
                      </div>
                      <p style={{ margin: 0, fontSize: 13.5, lineHeight: 1.5, color: T.inkMuted }}>{s.about}</p>
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                        {s.deliverables.map(d => (
                          <span key={d.id} className="sn-chip">{shape(d.size)}{d.target_s ? ` · ${fmtLen(d.target_s[0])}–${fmtLen(d.target_s[1])}` : ""}</span>
                        ))}
                      </div>
                      {s.hook.rule && (
                        <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5, color: T.inkMuted }}>
                          <span style={{ color: T.ink }}>Hook{s.hook.max_s ? ` (first ${s.hook.max_s}s)` : ""}:</span> {s.hook.rule}
                        </p>
                      )}
                      {s.never_add.length > 0 && (
                        <p style={{ margin: 0, fontSize: 12.5, color: T.inkDim }}>Never adds: {s.never_add.join(", ")}</p>
                      )}
                    </button>
                  ))}
                  <div className="sn-card" aria-disabled="true" style={{ cursor: "default", borderStyle: "dashed", background: "transparent" }}>
                    <p style={{ margin: 0, fontSize: 15, fontWeight: 500, color: T.inkMuted }}>Your own style</p>
                    <p style={{ margin: 0, fontSize: 13.5, lineHeight: 1.5, color: T.inkDim }}>
                      Point it at two or three videos you've published and it writes the rules from how you edit. Not built yet.
                    </p>
                  </div>
                </div>
              )}
          </section>

          {/* 2. shoot */}
          {style && (
            <section ref={shootRef} aria-labelledby="sn-s2" style={{ scrollMarginTop: 16,  display: "flex", flexDirection: "column", gap: 20, maxWidth: 640 }}>
              <h2 id="sn-s2" className="sn-step" style={{ marginBottom: -6 }}><span>2</span>Your shoot</h2>

              {style.deliverables.length > 1 && (
                <div>
                  <span className="sn-label" id="sn-fmt">Format</span>
                  <div role="radiogroup" aria-labelledby="sn-fmt" style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
                    {style.deliverables.map(d => (
                      <button key={d.id} className="sn-opt" role="radio" aria-checked={d.id === deliverable} onClick={() => { setDeliverable(d.id); }}>
                        <span style={{ display: "block", fontSize: 14, fontWeight: 500, color: T.ink, textTransform: "capitalize" }}>{d.id}</span>
                        <span style={{ display: "block", marginTop: 3, fontSize: 12.5, color: T.inkMuted }}>
                          {shape(d.size)} · {d.platforms.join(", ")}{d.target_s ? ` · ${fmtLen(d.target_s[0])}–${fmtLen(d.target_s[1])}` : ""}
                        </span>
                      </button>
                    ))}
                  </div>
                  {tried && !dl && <p className="sn-err">Pick a format.</p>}
                </div>
              )}

              <div>
                <label className="sn-label" htmlFor="sn-name">Project name</label>
                <input id="sn-name" className="sn-input" value={name} placeholder={style.engine === "montage" ? "Four Kings" : "Runable walkthrough"}
                  aria-invalid={tried && !!errors.name} onChange={e => { setName(e.target.value); }} />
                {tried && errors.name ? <p className="sn-err">{errors.name}</p>
                  : id && existing.has(id) ? <p className="sn-hint" style={{ color: T.amber }}>You already have a project called {name.trim()} in this format. Pick another name.</p>
                  : null}
              </div>

              <div>
                <label className="sn-label" htmlFor="sn-footage">Footage folder on your PC</label>
                <input id="sn-footage" className="sn-input mono" value={footage} spellCheck={false} placeholder="C:\Users\you\Videos\Four Kings"
                  aria-invalid={tried && !!errors.footage} aria-describedby="sn-footage-hint" onChange={e => { setFootage(e.target.value); }} />
                {tried && errors.footage ? <p className="sn-err">{errors.footage}</p> : (
                  <p className="sn-hint" id="sn-footage-hint">
                    In File Explorer, right-click the folder and choose Copy as path. Raw footage stays on your PC; only the plan and a small preview come back here.
                  </p>
                )}
              </div>

              <div>
                <label className="sn-label" htmlFor="sn-notes">Notes for the AI <span style={{ color: T.inkDim, fontWeight: 400 }}>(optional)</span></label>
                <textarea id="sn-notes" className="sn-input" value={notes} placeholder={NOTES_HINT[style.engine]} onChange={e => { setNotes(e.target.value); }} />
                <p className="sn-hint">
                  {style.has_voiceover
                    ? "Facts help most: the AI drafts the voiceover from them and flags anything it couldn't check."
                    : "The AI reads the transcript, so you only need what it can't hear."}
                </p>
              </div>

              <div>
                <label className="sn-label" htmlFor="sn-names">Names it might mishear <span style={{ color: T.inkDim, fontWeight: 400 }}>(optional)</span></label>
                <input id="sn-names" className="sn-input" value={names} placeholder="Runable, Claude, Lovable" onChange={e => { setNames(e.target.value); }} />
                <p className="sn-hint">Helps the transcriber spell people, places and products right.</p>
              </div>

              <div>
                <span className="sn-label" id="sn-model">AI model</span>
                <div role="radiogroup" aria-labelledby="sn-model" style={{ display: "flex", flexWrap: "wrap", gap: 10 }}>
                  {MODELS.map(m => (
                    <button key={m.id} className="sn-opt" role="radio" aria-checked={m.id === model} onClick={() => { setModel(m.id); }}>
                      <span style={{ display: "block", fontSize: 14, fontWeight: 500, color: T.ink }}>{m.label}</span>
                      <span style={{ display: "block", marginTop: 3, fontFamily: mono, fontSize: 12, color: T.inkMuted }}>
                        {costs ? costText(costs[m.id]) : "pick a format"}
                      </span>
                    </button>
                  ))}
                </div>
                <p className="sn-hint">Billed to your Anthropic API key on your PC. Costs are the highest from earlier runs of this style.</p>
              </div>

              {devices && devices.length === 0 && (
                <div role="note" style={{ padding: "12px 14px", borderRadius: 10, border: "1px solid oklch(80% 0.15 75 / 0.35)", background: "oklch(80% 0.15 75 / 0.06)", fontSize: 13.5, lineHeight: 1.55, color: T.inkMuted }}>
                  <span style={{ color: T.amber, fontWeight: 600 }}>No PC paired yet.</span> The project will wait until you{" "}
                  <button className="sn-btn" onClick={() => navigate("/studio/pc")} style={{ padding: "3px 8px", fontSize: 12.5 }}>pair a PC</button> and start its agent.
                </div>
              )}

              <div style={{ display: "flex", alignItems: "center", gap: 14, flexWrap: "wrap" }}>
                <button className="sn-primary" onClick={create} disabled={busy} aria-busy={busy}>
                  {busy ? "Queuing…" : budget !== null ? `Plan it · approve up to $${budget.toFixed(2)}` : "Plan it"}
                </button>
                {budget !== null && (
                  <p className="sn-hint" style={{ margin: 0, maxWidth: 340 }}>
                    This click approves one AI planning call. Your PC won't run it if earlier runs of this style cost more.
                  </p>
                )}
              </div>
            </section>
          )}

        </div>
      </div>
    </AppShell>
  );
}
