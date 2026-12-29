import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import AppShell from "@/components/layout/AppShell";
import VoRecorder from "@/components/studio/VoRecorder";
import { T } from "@/lib/tokens";
import JobProgressPanel from "@/components/studio/JobProgressPanel";
import { jobProgress, renderedSeconds } from "@/lib/studioProgress";
import AboutVideo from "@/components/studio/AboutVideo";
import { useCredits } from "@/lib/useCredits";
import { CONTEXT_MAX } from "@/lib/studioProject";
import {
  type Bundle, type AgentReport, type Review, type PlanItem, type ItemEdit,
  loadReview, saveReview, emptyReview, asset, isMontage, hasLength,
  itemSeconds, canTrim, editCount, exportReview, fmt, round, TRIM_STEP, transOf, type Trans,
  voLen,
} from "@/lib/studioBundle";
import {
  type ProjectRow, type PlanSummary, type JobRow, type DeviceRow,
  getProject, listPlans, listJobs, listDevices, loadPlanBundle, loadStyles, queueJob, resendJob, cancelJob, uploadTake, saveNotes,
  budgetFor, online, LIVE, STATUS_LABEL, JOB_LABEL,
} from "@/lib/studioApi";

const mono = '"Geist Mono", "Fira Mono", monospace';
const sans = '"Geist", system-ui, sans-serif';
const WPS = 2.7; // voiceover speaking rate used by the planner
const GAP = 0.15; // space the PC keeps between placed voiceover lines (kv.voalign GAP_MIN)

type Tab = "about" | "shots" | "hook" | "vo" | "notes" | "ask";

// Sent as an AI revision when the creator saves new facts about the video ("About this video").
const CONTEXT_NOTE = "I added or corrected the facts about this video (NOTES FROM THE CREATOR). Update the voiceover draft, "
  + "section names and shot notes wherever those facts change them, and use the right names. Keep the cut otherwise the same.";

// Sent when the creator answers the questions under the voiceover lines; the answers are saved in the facts first.
const ANSWERS_NOTE = CONTEXT_NOTE + " The newest facts answer the questions in the lines' \"verify\" fields: rewrite only the lines "
  + "they affect (plus any line that would otherwise repeat another line's phrase), and set verify to \"\" and choices to [] on every line whose question is now answered.";

/** The most one Agent mode review may spend. The PC stops before crossing it. Bay Area Diners Club runs cost $0.56 to $1.11. */
const AGENT_USD = 2;
type AiMode = "standard" | "agent";

type LoadedBundle = Bundle & { planId: string; version: number };

/** A voiced final's caption files (kv.captions): .srt text plus where the PC saved them. Never burned in. */
type CaptionResult = { words?: string; phrases?: string; files?: { words?: string; phrases?: string }; error?: string };

/** The PC's file name ("…\Popoca-v3 - Captions (phrases).srt"), or a fallback. */
const srtName = (path: string | undefined, fallback: string) => path?.split(/[\\/]/).pop() || fallback;

/** A post caption drafted by the PC (kv.postcaption): web-searched handles and address, plus what Kel should confirm. */
type PostCaption = {
  instagram?: string; tiktok?: string; handles?: { instagram?: string; tiktok?: string }; address?: string;
  check?: string[]; sources?: string[]; usage?: { model?: string; web_searches?: number; cost_usd?: number }; error?: string;
};

/** Cap the PC may spend on one post caption (Sonnet 5.5 cost about $0.19 on Popoca, mostly search results read). */
const POST_CAPTION_USD = { sonnet: 0.3, opus: 0.6 } as const;

function copyText(text: string, what: string) {
  navigator.clipboard.writeText(text).then(() => toast.success(`${what} copied`), () => toast.error("Couldn't copy: select the text instead"));
}

function PostCaptionCard({ pc }: { pc: PostCaption }) {
  const [which, setWhich] = useState<"instagram" | "tiktok">("instagram");
  const text = (which === "tiktok" ? pc.tiktok : pc.instagram) ?? "";
  return (
    <div style={{ marginTop: 14, paddingTop: 12, borderTop: `1px solid ${T.borderSoft}` }}>
      <span style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, marginBottom: 8 }}>
        <span style={{ color: T.ink, fontWeight: 600 }}>Post caption</span>
        <span role="tablist" aria-label="Platform" style={{ display: "inline-flex", gap: 4 }}>
          {(["instagram", "tiktok"] as const).map(k => (
            <button key={k} role="tab" aria-selected={which === k} className="sr-tab" onClick={() => setWhich(k)}>
              {k === "instagram" ? "Instagram" : "TikTok"}
            </button>
          ))}
        </span>
        <button className="sr-btn" onClick={() => copyText(text, which === "tiktok" ? "TikTok caption" : "Instagram caption")}>Copy</button>
      </span>
      <textarea readOnly value={text} rows={Math.min(18, text.split("\n").length + 1)} aria-label={`${which} post caption`}
        style={{ width: "100%", boxSizing: "border-box", resize: "vertical", padding: "10px 12px", borderRadius: 8, border: `1px solid ${T.borderSoft}`,
          background: "oklch(100% 0 0 / 0.03)", color: T.ink, fontFamily: sans, fontSize: 13.5, lineHeight: 1.5 }} />
      {!!pc.check?.length && (
        <div style={{ marginTop: 8, color: T.amber }}>
          Check before posting:
          <ul style={{ margin: "4px 0 0", paddingLeft: 18 }}>{pc.check.map((c, i) => <li key={i}>{c}</li>)}</ul>
        </div>
      )}
      {!!pc.sources?.length && (
        <div style={{ marginTop: 6, fontSize: 12.5 }}>
          Sources: {pc.sources.map((u, i) => (
            <span key={i}>{i ? ", " : ""}<a href={u} target="_blank" rel="noopener noreferrer" style={{ color: T.accent }}>{hostOf(u)}</a></span>
          ))}
          {pc.usage?.cost_usd != null && <> · {pc.usage.web_searches ?? 0} searches, ${pc.usage.cost_usd.toFixed(2)}</>}
        </div>
      )}
    </div>
  );
}

const hostOf = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch { return u; } };

function downloadText(text: string, name: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "application/x-subrip;charset=utf-8" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// One Studio project: its latest (or chosen) plan version to review, and the PC's jobs for it.
export default function StudioReview() {
  const { projectId = "" } = useParams();
  const [params, setParams] = useSearchParams();
  const wantPlan = params.get("v") ?? undefined;
  const navigate = useNavigate();
  const { isAdmin, loaded } = useCredits();
  const [project, setProject] = useState<ProjectRow | null | undefined>(undefined);
  const [plans, setPlans] = useState<PlanSummary[]>([]);
  const [jobs, setJobs] = useState<JobRow[]>([]);
  const [devices, setDevices] = useState<DeviceRow[]>([]);
  const [budget, setBudget] = useState<number | null>(null);           // for an AI revision of this edit
  const [planBudget, setPlanBudget] = useState<number | null>(null);   // for planning from scratch
  const [claudeSeconds, setClaudeSeconds] = useState<{ plan: number | null; revise: number | null; agent: number | null }>({ plan: null, revise: null, agent: null });   // longest earlier runs in this style
  const [captionStyle, setCaptionStyle] = useState(false);   // the style has post-caption rules
  const [withCaption, setWithCaption] = useState(false);     // opt in per final: it's a paid lookup
  const [askNote, setAskNote] = useState(() => localStorage.getItem(`studio-ask:${projectId}`) ?? "");
  const [aiMode, setAiMode] = useState<AiMode>("standard");
  const [remember, setRemember] = useState(false);          // add the note to the style's feedback list
  const [busy, setBusy] = useState(false);
  const [bundle, setBundle] = useState<LoadedBundle | null | undefined>(undefined);
  const [review, setReview] = useState<Review>(emptyReview);
  const [tab, setTab] = useState<Tab>("shots");
  const [now, setNow] = useState(0);
  const [sel, setSel] = useState(0);                         // the shot whose controls are open
  const [playing, setPlaying] = useState(false);
  const [skipCuts, setSkipCuts] = useState(true);
  const [voFile, setVoFile] = useState(() => localStorage.getItem(`studio-vo-file:${projectId}`) ?? "Claude-Edit\\Voiceover.mp4");
  const video = useRef<HTMLVideoElement>(null);
  const rowRefs = useRef<(HTMLLIElement | null)[]>([]);

  // project, versions, jobs and PCs; polled while the PC is working on something
  const refresh = useCallback(async () => {
    const [p, pl, jb, dv] = await Promise.all([getProject(projectId), listPlans([projectId]), listJobs(projectId), listDevices()]);
    setProject(p); setPlans(pl); setJobs(jb); setDevices(dv);
    return { p, pl, jb };
  }, [projectId]);

  useEffect(() => {
    if (!isAdmin) return;
    refresh().then(({ p }) => {
      if (!p) return;
      loadStyles().then(st => {
        const style = st.find(s => s.id === p.style);
        setCaptionStyle(!!style?.post_caption);
        const dl = style?.deliverables.find(d => d.id === p.deliverable);
        const plan = dl?.cost[p.model] ?? null, revise = plan?.revise ?? plan;
        setBudget(budgetFor(revise?.usd));
        setPlanBudget(budgetFor(plan?.usd));
        setClaudeSeconds({ plan: plan?.seconds ?? null, revise: revise?.seconds ?? null, agent: plan?.agent?.seconds ?? null });
      }).catch(() => { setBudget(budgetFor(null)); setPlanBudget(budgetFor(null)); });
    }).catch(() => setProject(null));
  }, [isAdmin, refresh]);

  const liveJob = jobs.find(j => LIVE.includes(j.status)) ?? null;
  const liveId = liveJob?.id;
  // The newest job failed: say so until it is dismissed or something newer is sent. The video on screen is
  // still the old version, so a pop-up alone looks as if the change had been ignored.
  const [seenFailure, setSeenFailure] = useState(() => localStorage.getItem(`studio-failure-seen:${projectId}`));
  const failedJob = !liveJob && jobs[0]?.status === "failed" && jobs[0].id !== seenFailure ? jobs[0] : null;
  const dismissFailure = (id: string) => { localStorage.setItem(`studio-failure-seen:${projectId}`, id); setSeenFailure(id); };
  useEffect(() => {
    if (!liveId) return;
    const t = setInterval(async () => {
      const { jb } = await refresh().catch(() => ({ jb: null }));
      const done = jb?.find(j => j.id === liveId);
      if (!done || LIVE.includes(done.status)) return;
      if (done.status === "done") {
        const pid = done.result?.plan_id as string | undefined;
        const rev = done.result?.revision as RevisionResult | undefined;
        toast.success(rev?.agent ? "The agent finished its review" : rev ? `AI revision finished: ${rev.changes.length} change${rev.changes.length !== 1 ? "s" : ""}` : `${JOB_LABEL[done.kind]} finished`);
        if (rev?.remembered?.line) toast.message(`Saved to the ${rev.remembered.style} style`, { description: rev.remembered.line });
        else if (rev?.remembered?.error) toast.error(rev.remembered.error);
        // a new version is the newest one, which is what a plain address shows; pinning it would go stale
        if (pid && done.kind !== "final") setParams({}, { replace: true });
      } else if (done.status === "failed") toast.error(`${JOB_LABEL[done.kind]} failed`, { description: done.error ?? undefined });
    }, 4000);
    return () => clearInterval(t);
  }, [liveId, refresh, setParams]);

  // the plan version on screen: ?v=<plan id>, else the newest one
  const planKey = wantPlan ?? plans[0]?.id;
  // Not `project` itself: polling replaces that object every few seconds, and reloading the bundle then
  // signs a new video address each time, which made the player blank and restart while the PC worked.
  const projectLoaded = project !== undefined;
  useEffect(() => {
    if (!isAdmin || !projectLoaded) return;
    if (!planKey) { setBundle(null); return; }
    loadPlanBundle(projectId, planKey).then(b => { setBundle(b); if (b) { setReview(loadReview(b.id)); setSel(0); setNow(0); } })
      .catch(() => setBundle(null));
  }, [isAdmin, projectLoaded, projectId, planKey]);

  const act = async (fn: () => Promise<void>, ok: string) => {
    setBusy(true);
    try { await fn(); toast.success(ok); await refresh(); }
    catch (e) { toast.error((e as Error).message); }
    finally { setBusy(false); }
  };
  const sendReview = () => bundle && act(() => queueJob(projectId, "review", bundle.planId, { review: exportReview(bundle, review) }),
    "Changes sent. Your PC makes a new version with a fresh preview.");
  // One job: your pending edits (if any) plus the recording. The PC cuts the take into lines and places them.
  const placeVo = () => bundle && voFile.trim() && act(async () => {
    localStorage.setItem(`studio-vo-file:${projectId}`, voFile.trim());
    await queueJob(projectId, "review", bundle.planId, {
      ...(edits > 0 ? { review: exportReview(bundle, review) } : {}),
      voiceover: { file: voFile.trim() },
    });
  }, "Sent. Your PC cuts your take into lines and renders a preview with your voice.");
  // A take recorded on this page: upload it to the project's takes folder, then the PC fetches and places it.
  const placeTake = (blob: Blob) => bundle && project && act(async () => {
    const take = await uploadTake(project.owner, projectId, blob);
    await queueJob(projectId, "review", bundle.planId, {
      ...(edits > 0 ? { review: exportReview(bundle, review) } : {}),
      voiceover: { take },
    });
  }, "Take uploaded. Your PC cuts it into lines and renders a preview with your voice.");
  // Written feedback: your hand edits (if any) go first, then Claude revises that plan against the same footage and
  // style rules, and the PC renders it as a new version. Paid, so it carries its own approved budget.
  const hookChange = bundle && review.hook !== null && review.hook !== bundle.chosen_hook ? review.hook : null;
  const askAi = () => bundle && budget !== null && (askNote.trim() || hookChange !== null) && act(async () => {
    await queueJob(projectId, "review", bundle.planId, {
      ...(edits > 0 ? { review: exportReview(bundle, review) } : {}),
      revise: { note: askNote.trim(), hook: hookChange, remember: remember && !!askNote.trim(), max_usd: budget },
    });
    localStorage.removeItem(`studio-ask:${projectId}`);
    setAskNote(""); setRemember(false);
  }, "Sent. Claude revises the edit on your PC, then it renders a new preview.");
  // Agent mode: Claude watches the rendered cut, fixes what it finds and watches again, within a spending limit.
  const askAgent = () => bundle && act(async () => {
    await queueJob(projectId, "review", bundle.planId, {
      ...(edits > 0 ? { review: exportReview(bundle, review) } : {}),
      agent: { note: askNote.trim(), max_usd: AGENT_USD },
    });
    localStorage.removeItem(`studio-ask:${projectId}`);
    setAskNote("");
  }, "Sent. The agent reviews this cut on your PC and saves its work as a new version.");
  // A new opening has to be re-cut by Claude; a plain "Send changes" job only renders the plan it already has.
  const rebuildHook = () => bundle && budget !== null && hookChange !== null && act(async () => {
    await queueJob(projectId, "review", bundle.planId, {
      review: exportReview(bundle, review),
      revise: { note: "", hook: hookChange, remember: false, max_usd: budget },
    });
  }, `Sent. Claude rebuilds the opening on option ${hookChange + 1}, then your PC renders a new preview.`);
  const applyContext = () => bundle && budget !== null && act(async () => {
    await queueJob(projectId, "review", bundle.planId, {
      ...(edits > 0 ? { review: exportReview(bundle, review) } : {}),
      revise: { note: CONTEXT_NOTE, hook: null, remember: false, max_usd: budget },
    });
  }, "Sent. Claude updates the edit with your facts, then your PC renders a new preview.");
  // Answers to the voiceover questions join "About this video", so later plans and the post caption use them too.
  const sendAnswers = (answers: { q: string; a: string }[]) => bundle && budget !== null && act(async () => {
    const saved = (await getProject(projectId))?.notes ?? "";
    const add = answers.map(({ q, a }) => `- ${q} → ${a}`).filter(l => !saved.includes(l)); // a retry doesn't add them twice
    const notes = [saved.trim(), ...add].filter(Boolean).join("\n");
    if (notes.length > CONTEXT_MAX) throw new Error("About this video is full. Shorten it, then send your answers again.");
    await saveNotes(projectId, notes);
    notesSaved(notes);
    await queueJob(projectId, "review", bundle.planId, {
      ...(edits > 0 ? { review: exportReview(bundle, review) } : {}),
      revise: { note: ANSWERS_NOTE, hook: null, remember: false, max_usd: budget },
    });
    localStorage.removeItem(answersKey(bundle.id));
  }, "Sent. Claude updates the script with your answers, then your PC renders a new preview.");
  const notesSaved = (notes: string) => setProject(p => (p ? { ...p, notes } : p));
  const captionUsd = project ? POST_CAPTION_USD[project.model as keyof typeof POST_CAPTION_USD] ?? POST_CAPTION_USD.opus : 0;
  const offerCaption = captionStyle && !!bundle?.vo;
  const approve = () => bundle && act(() => queueJob(projectId, "final", bundle.planId,
    offerCaption && withCaption ? { post_caption: { max_usd: captionUsd } } : {}),
    offerCaption && withCaption ? "Approved. Your PC renders the full-quality video, then drafts the post caption."
      : "Approved. Your PC renders the full-quality video.");
  const replan = () => planBudget !== null && act(() => queueJob(projectId, "plan", null, { max_usd: planBudget }), "Plan queued for your PC.");
  const cancel = (j: JobRow) => act(() => cancelJob(j.id), "Cancelled");
  const pcOnline = devices.some(online);
  const lastFinal = jobs.find(j => j.kind === "final" && j.status === "done" && j.plan_id === bundle?.planId);
  const finalIssues = (lastFinal?.result?.qa as { issues?: string[] } | undefined)?.issues ?? [];
  const finalExtras = [
    (lastFinal?.result?.captions as CaptionResult | undefined)?.words && "caption files",
    (lastFinal?.result?.post_caption as PostCaption | undefined)?.instagram && "post caption",
  ].filter(Boolean).join(" and ");

  const update = (fn: (r: Review) => Review) => setReview(prev => {
    const next = fn(prev);
    if (bundle) saveReview(bundle.id, next);
    return next;
  });

  const total = bundle?.proxy_seconds ?? bundle?.timeline.at(-1)?.end ?? 0;
  const active = bundle ? bundle.timeline.findIndex(t => now >= t.start && now < t.end) : -1;
  const edits = bundle ? editCount(review, bundle) : 0;
  const editedLength = useMemo(
    () => bundle ? round(bundle.plan.items.reduce((s, it, i) => s + itemSeconds(it, review.items[i]), 0)) : 0,
    [bundle, review],
  );

  // Parts of the preview your edits cut out (dropped shots, trimmed heads and tails).
  // Playback jumps over them, so the preview plays your cut without a re-render.
  const skips = useMemo(() => {
    if (!bundle || !skipCuts) return [];
    const out: [number, number][] = [];
    bundle.timeline.forEach((t, i) => {
      const e = review.items[i]; if (!e) return;
      if (e.drop) out.push([t.start, t.end]);
      else {
        if ((e.dIn ?? 0) > 0) out.push([t.start, t.start + e.dIn!]);
        if ((e.dOut ?? 0) < 0) out.push([t.end + e.dOut!, t.end]);
      }
    });
    out.sort((a, b) => a[0] - b[0]);
    const merged: [number, number][] = [];
    for (const r of out) {
      const last = merged.at(-1);
      if (last && r[0] <= last[1] + 0.01) last[1] = Math.max(last[1], r[1]); else merged.push([...r]);
    }
    return merged;
  }, [bundle, review, skipCuts]);

  useEffect(() => {
    const v = video.current;
    if (!playing || !v || !skips.length) return;
    let raf = 0;
    const tick = () => {
      const t = v.currentTime;
      const s = skips.find(([a, b]) => t >= a - 0.02 && t < b - 0.02);
      if (s) v.currentTime = Math.min(s[1] + 0.001, v.duration || s[1]);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playing, skips]);

  // Keep the playing shot in view in the list
  useEffect(() => {
    if (!playing || active < 0 || tab !== "shots") return;
    rowRefs.current[active]?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [active, playing, tab]);

  // Paused, or picked on the timeline: show that shot's controls. Only where the list scrolls by itself (same
  // breakpoint as .sr-main): in the stacked layout it would scroll the player off screen.
  const shownSel = useRef(0);
  useEffect(() => {
    if (tab !== "shots" || shownSel.current === sel) return;
    shownSel.current = sel;
    if (!window.matchMedia("(min-width: 1100px) and (min-height: 600px)").matches) return;
    rowRefs.current[sel]?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [sel, tab]);

  const seek = (t: number, play = true) => {
    const v = video.current; if (!v) return;
    v.currentTime = Math.max(0, t + 0.001);
    if (play) v.play().catch(() => {});
  };

  const setItem = (i: number, fn: (e: ItemEdit) => ItemEdit) =>
    update(r => ({ ...r, items: { ...r.items, [i]: fn(r.items[i] ?? {}) } }));

  if (loaded && !isAdmin) return <AppShell><Centered>This page isn't available.</Centered></AppShell>;
  if (!loaded || project === undefined || (project && bundle === undefined)) return <AppShell activePage="Studio"><Centered>Loading…</Centered></AppShell>;
  if (project === null) return (
    <AppShell activePage="Studio">
      <Centered>
        <p style={{ marginBottom: 16 }}>We couldn't find that project.</p>
        <button className="sr-btn" onClick={() => navigate("/studio")}>Back to Studio</button>
      </Centered>
    </AppShell>
  );
  if (!bundle) return (
    <AppShell activePage="Studio">
      <Waiting project={project} job={liveJob ?? jobs[0] ?? null} pcOnline={pcOnline} paired={devices.length > 0}
        busy={busy} budget={planBudget} claudeSeconds={claudeSeconds.plan} onCancel={cancel} onReplan={replan} onBack={() => navigate("/studio")} onPair={() => navigate("/studio/pc")}
        onNotes={notesSaved} />
    </AppShell>
  );

  const b = bundle;
  const vertical = b.size[1] > b.size[0];
  const target = b.style?.deliverable?.target_s;
  const hookMax = b.style?.hook?.max_s ?? 3;
  const hookPick = review.hook ?? b.chosen_hook;
  const shotAt = (t: number) => b.timeline.findIndex(x => t >= x.start && t < x.end);
  const toRerecord = b.vo_draft.filter(l => l.rerecord).length;
  const rendered = liveJob && liveJob.status !== "queued" ? renderedSeconds(jobProgress(liveJob, !!b.vo), b.timeline, total) : null;

  return (
    <AppShell activePage="Studio">
      <style>{`
        .sr-btn { padding: 7px 12px; background: oklch(100% 0 0 / 0.04); border: 1px solid ${T.borderSoft}; border-radius: 8px; font-size: 13px; font-weight: 600; color: ${T.inkMuted}; cursor: pointer; font-family: ${sans}; transition: all 0.15s; }
        .sr-btn:hover:not(:disabled) { background: ${T.accentSubtle}; border-color: ${T.accentBorder}; color: ${T.accent}; }
        .sr-btn:disabled { opacity: 0.4; cursor: not-allowed; }
        .sr-primary { padding: 8px 16px; background: ${T.accent}; border: none; border-radius: 9px; font-size: 14px; font-weight: 600; color: ${T.bgDeep}; cursor: pointer; font-family: ${sans}; box-shadow: 0 2px 12px oklch(72% 0.17 280 / 0.3); }
        .sr-primary:hover:not(:disabled) { filter: brightness(1.08); }
        .sr-primary:disabled { opacity: 0.6; cursor: progress; }
        .sr-check { display: inline-flex; align-items: center; gap: 7px; font-size: 13px; color: ${T.inkMuted}; cursor: pointer; font-family: ${sans}; }
        .sr-check input { accent-color: ${T.accent}; width: 15px; height: 15px; margin: 0; }
        .sr-primary:focus-visible { outline: 2px solid ${T.accent}; outline-offset: 2px; }
        .sr-btn:focus-visible, .sr-step:focus-visible, .sr-tab:focus-visible, .sr-row-main:focus-visible, .sr-hook:focus-visible, .sr-time:focus-visible { outline: 2px solid ${T.accent}; outline-offset: 2px; }
        .sr-step { width: 26px; height: 26px; display: inline-flex; align-items: center; justify-content: center; background: oklch(100% 0 0 / 0.04); border: 1px solid ${T.borderSoft}; border-radius: 6px; color: ${T.inkMuted}; font-family: ${mono}; font-size: 14px; cursor: pointer; }
        .sr-step:hover:not(:disabled) { border-color: ${T.accentBorder}; color: ${T.accent}; }
        .sr-step:disabled { opacity: 0.3; cursor: not-allowed; }
        .sr-tab { padding: 10px 2px; margin-right: 22px; background: none; border: none; border-bottom: 2px solid transparent; color: ${T.inkMuted}; font-size: 14px; font-family: ${sans}; cursor: pointer; white-space: nowrap; }
        .sr-tab[aria-selected="true"] { color: ${T.ink}; border-bottom-color: ${T.accent}; font-weight: 500; }
        .sr-row { display: flex; align-items: center; gap: 12px; padding: 7px 10px; border-radius: 10px; border: 1px solid transparent; transition: background 0.12s, border-color 0.12s; }
        .sr-row:hover { background: oklch(100% 0 0 / 0.025); }
        .sr-row.active { border-color: ${T.accentBorder}; background: ${T.accentSubtle}; }
        .sr-row.open { background: oklch(100% 0 0 / 0.04); }
        .sr-row:not(.open) .sr-note { display: -webkit-box; -webkit-line-clamp: 1; -webkit-box-orient: vertical; overflow: hidden; }
        .sr-row.dropped .sr-row-main { opacity: 0.45; }
        .sr-row.dropped .sr-note { text-decoration: line-through; }
        .sr-row-main { flex: 1; min-width: 0; display: flex; gap: 12px; text-align: left; background: none; border: none; padding: 0; color: inherit; font: inherit; cursor: pointer; border-radius: 6px; }
        .sr-hook { text-align: left; width: 100%; padding: 14px 16px; border-radius: 10px; background: ${T.surface}; border: 1px solid ${T.borderSoft}; color: inherit; font: inherit; cursor: pointer; }
        .sr-hook[aria-checked="true"] { border-color: ${T.accentBorder}; background: ${T.accentSubtle}; }
        .sr-time { background: none; border: none; padding: 0; font-family: ${mono}; font-size: 13px; font-weight: 700; color: ${T.accent}; cursor: pointer; border-radius: 4px; }
        .sr-vo { width: 100%; resize: vertical; min-height: 56px; padding: 9px 11px; border-radius: 9px; border: 1px solid oklch(100% 0 0 / 0.1); background: ${T.bgDeep}; color: ${T.ink}; font-size: 15px; line-height: 1.45; font-family: ${sans}; }
        .sr-vo:focus { outline: none; border-color: oklch(72% 0.17 280 / 0.5); }
        .sr-main { flex: 1; min-height: 0; container-type: size; display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 28px; margin: 16px clamp(16px, 2vw, 28px); }
        .sr-video { display: block; width: min(${vertical ? 44 : 55}cqw, 100cqh * ${b.size[0]} / ${b.size[1]}); aspect-ratio: ${b.size[0]} / ${b.size[1]}; background: #000; border-radius: 12px; }
        .sr-right { min-width: 0; min-height: 0; max-width: 860px; display: flex; flex-direction: column; }
        .sr-panel { flex: 1; min-height: 0; overflow-y: auto; scrollbar-width: thin; scrollbar-color: oklch(100% 0 0 / 0.18) transparent; padding: 0 10px 20px 0; }
        .sr-body { color-scheme: dark; flex: 1; min-height: 0; display: flex; flex-direction: column; font-family: ${sans}; }
        .sr-band { flex-shrink: 0; padding: 12px clamp(16px, 2vw, 28px); border-bottom: 1px solid ${T.borderSoft}; }
        .sr-dock { flex-shrink: 0; padding: 10px clamp(16px, 2vw, 28px) 12px; border-top: 1px solid ${T.borderSoft}; background: oklch(11% 0.018 255); }
        .sr-final summary { cursor: pointer; font-size: 13.5px; color: ${T.inkMuted}; }
        .sr-final summary:focus-visible { outline: 2px solid ${T.accent}; outline-offset: 2px; border-radius: 4px; }
        @media (pointer: coarse) { .sr-step { width: 36px; height: 36px; } }
        @media (max-width: 1099px), (max-height: 599px) {
          .sr-body { overflow-y: auto; display: block; }
          .sr-main { container-type: normal; grid-template-columns: minmax(0, 1fr); }
          .sr-video { width: 100%; max-width: ${vertical ? "340px" : "640px"}; margin: 0 auto; }
          .sr-right { max-width: none; }
          .sr-panel { overflow: visible; padding-right: 0; }
          .sr-dock { position: sticky; bottom: 0; z-index: 2; }
        }
        @media (max-width: 560px) {
          .sr-row { flex-wrap: wrap; }
          .sr-controls { width: 100%; justify-content: flex-end; }
        }
      `}</style>

      {/* Topbar */}
      <div style={{
        display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap",
        padding: "12px clamp(16px, 3vw, 28px)", borderBottom: `1px solid ${T.borderSoft}`,
        background: "oklch(11% 0.018 255)", flexShrink: 0, fontFamily: sans,
      }}>
        <div style={{ display: "flex", alignItems: "center", gap: 12, minWidth: 0 }}>
          <button className="sr-btn" onClick={() => navigate("/studio")} aria-label="Back to Studio" style={{ padding: "6px 9px" }}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="15,18 9,12 15,6"/></svg>
          </button>
          <div style={{ minWidth: 0 }}>
            <h1 style={{ fontSize: 17, fontWeight: 500, color: T.ink, margin: 0, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
              {b.name}
            </h1>
            <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 3, flexWrap: "wrap" }}>
              {b.style && <span style={{ fontSize: 13, color: T.inkMuted }}>{b.style.name} · {b.plan.deliverable}</span>}
              {plans.length > 1 ? (
                <select aria-label="Plan version" value={bundle.planId} onChange={e => setParams(e.target.value === plans[0].id ? {} : { v: e.target.value })}
                  style={{ background: T.bgDeep, color: T.ink, border: `1px solid ${T.borderSoft}`, borderRadius: 6, padding: "2px 6px", fontFamily: mono, fontSize: 12 }}>
                  {plans.map(p => <option key={p.id} value={p.id}>v{p.version} · {p.source === "ai" ? "AI draft" : "reviewed"}</option>)}
                </select>
              ) : <Badge tone="amber">AI draft</Badge>}
              {plans[0] && plans[0].version > bundle.version && (
                <button className="sr-btn" onClick={() => setParams({})} title="You're on an older version. Changes you send build on the version shown here."
                  style={{ padding: "2px 8px", fontSize: 12.5, color: T.amber }}>
                  Older version · go to v{plans[0].version}
                </button>
              )}
            </div>
          </div>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          {edits > 0 && (
            <>
              <span style={{ fontFamily: mono, fontSize: 13, color: T.inkMuted }}>{edits} change{edits !== 1 ? "s" : ""}</span>
              <button className="sr-btn" onClick={() => { update(() => emptyReview()); toast.message("Changes cleared"); }}>
                Reset
              </button>
            </>
          )}
          {liveJob ? null : hookChange !== null ? (
            <button className="sr-primary" onClick={rebuildHook} disabled={busy || budget === null}
              title="Claude re-cuts the opening on the hook you picked, together with your other changes, and your PC renders a new version">
              Rebuild opening with option {hookChange + 1}{budget !== null ? ` · approve up to $${budget.toFixed(2)}` : ""}
            </button>
          ) : edits > 0 ? (
            <button className="sr-primary" onClick={sendReview} disabled={busy}
              title="Your PC applies these changes as a new version and renders a fresh preview">
              Send {edits} change{edits !== 1 ? "s" : ""} to PC
            </button>
          ) : (
            <>
              {offerCaption && (
                <label className="sr-check" title="One Claude call with web search finds the restaurant's handles and current address, then writes the caption in this style's format">
                  <input type="checkbox" checked={withCaption} onChange={e => setWithCaption(e.target.checked)} />
                  Also draft the post caption · up to ${captionUsd.toFixed(2)}
                </label>
              )}
              {toRerecord > 0 && (
                <button className="sr-btn" style={{ color: T.amber }} onClick={() => setTab("vo")}>
                  {toRerecord} voiceover line{toRerecord !== 1 ? "s" : ""} left out: needs re-recording
                </button>
              )}
              <button className="sr-primary" onClick={approve} disabled={busy}
                title="Your PC renders this version at full quality into the footage folder">
                Approve &amp; render final
              </button>
            </>
          )}
        </div>
      </div>

      {/* Body: what the PC is doing, then player beside the tabs, then the timeline across the full width */}
      <div className="sr-body">
        {liveJob && (
          <div className="sr-band">
            <JobProgressPanel job={liveJob} voiced={!!b.vo} pcOnline={pcOnline} claudeSeconds={liveJob.kind === "plan" ? claudeSeconds.plan : liveJob.wants_agent != null ? claudeSeconds.agent : claudeSeconds.revise} busy={busy} onCancel={() => cancel(liveJob)} />
          </div>
        )}
        {failedJob && (
          <div className="sr-band">
            <FailedJobBanner job={failedJob} version={b.version} busy={busy} onDismiss={() => dismissFailure(failedJob.id)}
              onResend={failedJob.wants_revise == null && failedJob.wants_agent == null && failedJob.wants_post == null && failedJob.kind !== "plan"
                ? () => act(() => resendJob(failedJob.id), "Sent again. Your PC is on it.") : undefined} />
          </div>
        )}
        {lastFinal && (
          <details className="sr-band sr-final">
            <summary>
              <span style={{ color: T.green, fontWeight: 600 }}>Final rendered.</span>{" "}
              {finalIssues.length ? <span style={{ color: T.amber }}>{finalIssues.length} thing{finalIssues.length !== 1 ? "s" : ""} to check</span> : "Quality check passed"}
              {finalExtras && ` · ${finalExtras}`}
            </summary>
            <div style={{ marginTop: 10, maxHeight: "45vh", overflowY: "auto", fontSize: 13.5, lineHeight: 1.55, color: T.inkMuted }}>
            <span style={{ fontFamily: mono, fontSize: 12.5, color: T.ink, overflowWrap: "anywhere" }}>{String(lastFinal.result?.output ?? "")}</span>
            {finalIssues.length > 0 && <span style={{ display: "block", color: T.amber }}>Check: {finalIssues.join("; ")}</span>}
            {(() => {
              const caps = lastFinal.result?.captions as CaptionResult | undefined;
              if (!caps?.words || !caps?.phrases) return null;
              return (
                <span style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, marginTop: 10 }}>
                  <span>Captions (.srt, saved next to the video too):</span>
                  <button className="sr-btn" onClick={() => downloadText(caps.words!, srtName(caps.files?.words, "Captions (word by word).srt"))}>
                    Download word by word
                  </button>
                  <button className="sr-btn" onClick={() => downloadText(caps.phrases!, srtName(caps.files?.phrases, "Captions (phrases).srt"))}>
                    Download phrases
                  </button>
                </span>
              );
            })()}
            {(() => {
              const pc = lastFinal.result?.post_caption as PostCaption | undefined;
              return pc?.instagram ? <PostCaptionCard pc={pc} /> : null;
            })()}
            </div>
          </details>
        )}
        <div className="sr-main">
          <video
            ref={video} className="sr-video"
            src={asset(b, b.proxy)}
            controls playsInline preload="metadata"
            onTimeUpdate={e => setNow(e.currentTarget.currentTime)}
            onPlay={() => setPlaying(true)}
            onPause={e => { setPlaying(false); const i = shotAt(e.currentTarget.currentTime); if (i >= 0) setSel(i); }}
          />

          {/* Right: tabs */}
          <div className="sr-right">
            <div role="tablist" aria-label="Review" style={{ display: "flex", borderBottom: `1px solid ${T.borderSoft}`, marginBottom: 10, overflowX: "auto", flexShrink: 0 }}>
              {([
                ["about", "About this video", -1],
                ["shots", `Shots`, b.plan.items.length],
                ["hook", "Hook", b.hook_options.length],
                ["vo", "Voiceover", b.vo_draft.length],
                ["notes", "AI notes", b.notes.length + b.fixes.length],
                ["ask", "Ask the AI", -1],
              ] as [Tab, string, number][]).filter(([t, , n]) => t !== "vo" || n > 0).map(([t, label, n]) => (
                <button key={t} role="tab" className="sr-tab" aria-selected={tab === t} onClick={() => setTab(t)}>
                  {label} {n >= 0 && <span style={{ fontFamily: mono, fontSize: 12, color: T.inkDim, marginLeft: 3 }}>{n}</span>}
                </button>
              ))}
            </div>

            <div className="sr-panel" key={tab}>
            {tab === "shots" && (
              <ol style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 2 }}>
                {b.plan.items.map((it, i) => (
                  <ShotRow
                    key={i} i={i} it={it} b={b} e={review.items[i]} active={i === active} open={i === sel} vertical={vertical}
                    rowRef={el => { rowRefs.current[i] = el; }}
                    onSeek={() => { setSel(i); seek(b.timeline[i].start); }}
                    onEdit={fn => setItem(i, fn)}
                  />
                ))}
              </ol>
            )}

            {tab === "hook" && (
              <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                {b.style?.hook?.patterns?.[0] && (
                  <p style={{ margin: "0 0 4px", fontSize: 14, lineHeight: 1.5, color: T.inkMuted }}>
                    <span style={{ color: T.ink, fontWeight: 500 }}>{b.style.name} rule, first {hookMax}s: </span>
                    {b.style.hook.patterns[0]}
                  </p>
                )}
                <div role="radiogroup" aria-label="Hook options" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                  {b.hook_options.map((h, i) => (
                    <button
                      key={i} role="radio" aria-checked={hookPick === i} className="sr-hook"
                      onClick={() => update(r => ({ ...r, hook: i === b.chosen_hook ? null : i }))}
                    >
                      <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
                        <span style={{ fontFamily: mono, fontSize: 12, fontWeight: 700, color: hookPick === i ? T.accent : T.inkDim }}>
                          OPTION {i + 1}
                        </span>
                        {i === b.chosen_hook && <Badge tone="neutral">AI pick · in preview</Badge>}
                      </div>
                      <p style={{ margin: "0 0 8px", fontSize: 15, lineHeight: 1.5, color: T.ink }}>{h.summary}</p>
                      <p style={{ margin: "0 0 8px", fontFamily: mono, fontSize: 12, color: T.inkDim }}>{h.source_moments}</p>
                      <p style={{ margin: 0, fontSize: 13, lineHeight: 1.5, color: T.inkMuted }}>{h.why}</p>
                    </button>
                  ))}
                </div>
                {hookChange !== null && (
                  <div style={{ display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
                    <button className="sr-primary" onClick={rebuildHook} disabled={busy || !!liveJob || budget === null}>
                      Rebuild opening with option {hookChange + 1}{budget !== null ? ` · approve up to $${budget.toFixed(2)}` : ""}
                    </button>
                    <span style={{ fontSize: 12.5, color: T.inkDim }}>
                      Claude re-cuts the opening{edits > 1 ? " and your other changes go in too" : ""}. Until then the preview keeps option {b.chosen_hook + 1}.
                    </span>
                  </div>
                )}
                <div><button className="sr-btn" onClick={() => seek(0)}>Play the opening</button></div>
              </div>
            )}

            {tab === "vo" && <VoPanel key={b.id} b={b} budget={budget} onAnswers={sendAnswers} review={review} hookMax={hookMax} onSeek={t => seek(t)} onText={(i, t) => update(r => ({ ...r, vo: { ...r.vo, [i]: t } }))}
              file={voFile} onFile={setVoFile} onPlace={placeVo} onTake={placeTake} busy={busy || !!liveJob} edits={edits} />}

            {tab === "about" && project && (
              <AboutVideo projectId={projectId} notes={project.notes} engine={b.plan.engine} onSaved={notesSaved}
                intro={<>Where you went, who you were with, the names of dishes, chefs and places. Claude reads this as facts for every plan and revision.{!project.notes.trim() && <> <strong style={{ color: T.amber, fontWeight: 500 }}>This version was planned without any.</strong></>}</>}
                footer={() => (
                  <div style={{ display: "flex", alignItems: "center", gap: 12, marginTop: 16, flexWrap: "wrap" }}>
                    <button className="sr-primary" onClick={applyContext} disabled={busy || !!liveJob || budget === null}>
                      Update this edit with it{budget !== null ? ` · approve up to $${budget.toFixed(2)}` : ""}
                    </button>
                    <span style={{ fontSize: 12.5, color: T.inkDim }}>Claude rewrites the voiceover and notes from your facts; the cut stays. Saved as a new version.</span>
                  </div>
                )} />
            )}

            {tab === "ask" && (
              <AskPanel b={b} note={askNote} onNote={t => { setAskNote(t); localStorage.setItem(`studio-ask:${projectId}`, t); }}
                remember={remember} onRemember={setRemember} hookChange={hookChange} edits={edits}
                budget={budget} model={project?.model ?? ""} busy={busy || !!liveJob} onSend={askAi}
                mode={aiMode} onMode={setAiMode} onAgent={askAgent} />
            )}

            {tab === "notes" && (
              <div style={{ display: "flex", flexDirection: "column", gap: 22 }}>
                <Section title="Checks">
                  {b.issues.length === 0
                    ? <p style={{ margin: 0, fontSize: 14, color: T.green }}>Every channel rule check passed.</p>
                    : <List items={b.issues.map(([lvl, m]) => `${lvl}: ${m}`)} />}
                </Section>
                <Section title="Notes from the AI"><List items={b.notes} /></Section>
                {b.fixes.length > 0 && (
                  <Section title="Fixed automatically" hint="Mechanical corrections the toolkit made to the AI's plan before you saw it.">
                    <List items={b.fixes} mono />
                  </Section>
                )}
              </div>
            )}
            </div>
          </div>
        </div>

        {/* Timeline: the whole edit, and how far the PC has rendered */}
        <div className="sr-dock">
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "4px 20px", fontSize: 13, color: T.inkMuted }}>
            <span>
              <span style={{ fontFamily: mono, color: T.ink }}>{fmt(now)}</span> / {fmt(total)}
              {edits > 0 && Math.abs(editedLength - total) > 0.05 && <span style={{ color: T.amber }}> → {fmt(editedLength)} edited</span>}
              {target && <span style={{ color: T.inkDim }}> · target {fmt(target[0], 0)}–{fmt(target[1], 0)}</span>}
            </span>
            <span>{b.plan.items.length - Object.values(review.items).filter(e => e.drop).length} of {b.plan.items.length} shots</span>
            {b.engine === "montage" && (b.vo
              ? <span title={b.vo.file}><Swatch /> your voiceover</span>
              : b.vo_draft.length > 0 && <span title="Natural sound only for now. The voiceover is added after you record it."><Swatch /> where voiceover lines go</span>)}
            {edits > 0 && (
              <label className="sr-check" style={{ color: T.ink }} title="Jumps over dropped shots and trimmed frames. Longer shots and a new hook show up after your PC renders them.">
                <input type="checkbox" checked={skipCuts} onChange={e => setSkipCuts(e.target.checked)} />
                Play my cut
              </label>
            )}
            {b.usage && <span style={{ marginLeft: "auto", color: T.inkDim }}>Planned by {modelName(b.usage.model)} · ${b.usage.cost_usd.toFixed(2)} · {Math.round(b.usage.seconds)}s</span>}
          </div>
          <Strip b={b} review={review} now={now} total={total} hookMax={hookMax} active={active} rendered={rendered}
            onSeek={t => { const i = shotAt(t); if (i >= 0) setSel(i); seek(t, false); }} />
        </div>
      </div>
    </AppShell>
  );
}

// ---------------------------------------------------------------- pieces

function ShotRow({ i, it, b, e, active, open, vertical, rowRef, onSeek, onEdit }: {
  i: number; it: PlanItem; b: Bundle; e?: ItemEdit; active: boolean; open: boolean; vertical: boolean;
  rowRef: (el: HTMLLIElement | null) => void; onSeek: () => void; onEdit: (fn: (e: ItemEdit) => ItemEdit) => void;
}) {
  const t = b.timeline[i];
  const dropped = !!e?.drop;
  const photo = hasLength(it);       // photos and menu cards: one Length control, no start point
  const secs = itemSeconds(it, { ...e, drop: false });
  const changed = !!(e?.dIn || e?.dOut);
  const trans = transOf(it, e);
  const transChanged = e?.trans !== undefined;
  const step = (which: "dIn" | "dOut", d: number) => onEdit(x => ({ ...x, [which]: round((x[which] ?? 0) + d) || undefined }));
  const src = isMontage(it) ? it.src : it.voice.src ?? "silent";
  const span = isMontage(it)
    ? it.kind === "card" ? `menu card ${it.src} over ${it.bg ?? "?"}`
      : photo ? `photo ${it.src}` : `${it.src} ${(it.in ?? 0).toFixed(2)}–${(it.out ?? 0).toFixed(2)}s`
    : `${src} ${it.voice.in.toFixed(2)}–${it.voice.out.toFixed(2)}s · ${it.layout}`;

  return (
    <li ref={rowRef} className={`sr-row${active ? " active" : ""}${open ? " open" : ""}${dropped ? " dropped" : ""}`}>
      <button className="sr-row-main" onClick={onSeek} aria-expanded={open} aria-label={`Play shot ${i + 1} from ${fmt(t.start)}`}>
        <img
          src={asset(b, t.thumb)} alt="" loading="lazy"
          style={{ width: vertical ? (open ? 50 : 32) : (open ? 96 : 72), height: vertical ? (open ? 89 : 57) : (open ? 54 : 40), objectFit: "cover", borderRadius: 6, flexShrink: 0, background: T.surface }}
        />
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", marginBottom: 4 }}>
            <span style={{ fontFamily: mono, fontSize: 13, fontWeight: 700, color: active ? T.accent : T.ink }}>{fmt(t.start)}</span>
            <span style={{ fontFamily: mono, fontSize: 12, color: changed ? T.amber : T.inkDim }}>{secs.toFixed(1)}s</span>
            {it.section && <span style={{ fontFamily: mono, fontSize: 11, fontWeight: 600, letterSpacing: "0.06em", textTransform: "uppercase", color: T.inkMuted }}>{it.section}</span>}
            {dropped && <Badge tone="red">Dropped</Badge>}
          </div>
          <p className="sr-note" style={{ margin: open ? "0 0 5px" : 0, fontSize: 14, lineHeight: 1.4, color: T.ink }}>{it.note || "—"}</p>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {open && <Mini>{span}</Mini>}
            {trans && (open || transChanged) && <Mini tone={transChanged ? "amber" : undefined}>{trans === "whip" ? "whip in" : "zoom in"}</Mini>}
            {!trans && transChanged && <Mini tone="amber">hard cut</Mini>}
            {open && isMontage(it) && <Mini>{it.grade}</Mini>}
            {open && isMontage(it) && it.pan && <Mini>pan</Mini>}
            {open && isMontage(it) && it.spread && <Mini>spread</Mini>}
            {open && isMontage(it) && !!it.push && <Mini>{it.push > 0 ? "push in" : "pull out"} {Math.round(Math.abs(it.push) * 100)}%</Mini>}
            {e?.dIn ? <Mini tone="amber">start {e.dIn > 0 ? "+" : ""}{e.dIn.toFixed(1)}s</Mini> : null}
            {e?.dOut ? <Mini tone="amber">end {e.dOut > 0 ? "+" : ""}{e.dOut.toFixed(1)}s</Mini> : null}
          </div>
        </div>
      </button>
      {(open || dropped) && <div className="sr-controls" style={{ display: "flex", alignItems: "center", gap: 10, flexShrink: 0 }}>
        {!dropped && (
          <>
            {!photo && (
              <Stepper label="Start" onMinus={() => step("dIn", -TRIM_STEP)} onPlus={() => step("dIn", TRIM_STEP)}
                minusOk={canTrim(it, e, "dIn", -TRIM_STEP)} plusOk={canTrim(it, e, "dIn", TRIM_STEP)}
                minusLabel={`Start shot ${i + 1} earlier`} plusLabel={`Start shot ${i + 1} later`} />
            )}
            <Stepper label={photo ? "Length" : "End"} onMinus={() => step("dOut", -TRIM_STEP)} onPlus={() => step("dOut", TRIM_STEP)}
              minusOk={canTrim(it, e, "dOut", -TRIM_STEP)} plusOk={canTrim(it, e, "dOut", TRIM_STEP)}
              minusLabel={`End shot ${i + 1} earlier`} plusLabel={`End shot ${i + 1} later`} />
          </>
        )}
        {!dropped && isMontage(it) && i > 0 && (
          <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 3 }}>
            <label htmlFor={`trans-${i}`} style={{ fontFamily: mono, fontSize: 10, fontWeight: 700, letterSpacing: "0.04em", color: T.inkDim, textTransform: "uppercase" }}>Into</label>
            <select
              id={`trans-${i}`} value={trans ?? ""} aria-label={`Transition into shot ${i + 1}`}
              onChange={ev => {
                const v = ev.target.value as Trans | "";
                onEdit(x => ({ ...x, trans: v === (it.trans ?? "") ? undefined : v }));
              }}
              style={{ padding: "4px 6px", borderRadius: 7, background: T.bgDeep, color: T.ink, border: "1px solid oklch(100% 0 0 / 0.1)", fontSize: 12 }}
            >
              <option value="">Cut</option>
              <option value="whip">Whip</option>
              <option value="zoom">Zoom</option>
            </select>
          </div>
        )}
        <button className="sr-btn" style={{ minWidth: 72 }} onClick={() => onEdit(x => ({ ...x, drop: !x.drop || undefined }))}>
          {dropped ? "Restore" : "Drop"}
        </button>
      </div>}
    </li>
  );
}

function Stepper({ label, onMinus, onPlus, minusOk, plusOk, minusLabel, plusLabel }: {
  label: string; onMinus: () => void; onPlus: () => void; minusOk: boolean; plusOk: boolean; minusLabel: string; plusLabel: string;
}) {
  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: "center", gap: 3 }}>
      <span style={{ fontFamily: mono, fontSize: 10, fontWeight: 700, letterSpacing: "0.04em", color: T.inkDim, textTransform: "uppercase" }}>{label}</span>
      <div style={{ display: "flex", gap: 3 }}>
        <button className="sr-step" onClick={onMinus} disabled={!minusOk} aria-label={minusLabel}>−</button>
        <button className="sr-step" onClick={onPlus} disabled={!plusOk} aria-label={plusLabel}>+</button>
      </div>
    </div>
  );
}

function Strip({ b, review, now, total, hookMax, active, rendered, onSeek }: {
  b: Bundle; review: Review; now: number; total: number; hookMax: number; active: number; rendered: number | null; onSeek: (t: number) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const pct = (t: number) => `${Math.min(100, (t / (total || 1)) * 100)}%`;
  const click = (ev: React.MouseEvent) => {
    const r = ref.current?.getBoundingClientRect(); if (!r) return;
    onSeek(((ev.clientX - r.left) / r.width) * total);
  };
  return (
    <div style={{ marginTop: 8 }}>
      <div style={{ position: "relative", height: 12 }} aria-hidden="true">
        <div style={{ position: "absolute", left: 0, width: pct(hookMax), top: 0, height: 8, borderTop: `1px solid ${T.inkDim}`, borderLeft: `1px solid ${T.inkDim}`, borderRight: `1px solid ${T.inkDim}` }} />
        <span style={{ position: "absolute", left: 4, top: -2, fontFamily: mono, fontSize: 9, fontWeight: 700, color: T.inkDim, background: T.bgDeep, padding: "0 3px" }}>HOOK</span>
        {b.vo ? b.vo.lines.map((l, i) => (
          <div key={i} style={{ position: "absolute", left: pct(l.at), top: 4, width: pct(voLen(l)), height: 6, background: "oklch(75% 0.17 75 / 0.55)", borderRadius: 2 }} />
        )) : b.vo_draft.map((l, i) => (
          <div key={i} style={{ position: "absolute", left: pct(l.at), top: 4, width: 2, height: 8, background: T.amber, borderRadius: 1 }} />
        ))}
      </div>
      <div
        ref={ref} onClick={click}
        role="slider" aria-label="Edit timeline" aria-valuemin={0} aria-valuemax={Math.round(total)} aria-valuenow={Math.round(now)}
        tabIndex={-1}
        style={{ position: "relative", display: "flex", height: 48, borderRadius: 6, overflow: "hidden", cursor: "pointer", background: T.surface }}
      >
        {b.timeline.map((t, i) => {
          const it = b.plan.items[i];
          const dropped = review.items[i]?.drop;
          const photo = hasLength(it);
          return (
            <div key={i} title={`${fmt(t.start)} ${it.note ?? ""}`} style={{
              width: pct(t.end - t.start), flexShrink: 0, boxSizing: "border-box", borderRight: `1px solid ${T.bgDeep}`,
              position: "relative", background: photo ? T.surfaceLifted : T.surfaceRaised,
            }}>
              <img src={asset(b, t.thumb)} alt="" draggable={false} style={{ width: "100%", height: "100%", objectFit: "cover", display: "block", opacity: dropped ? 0.2 : i === active ? 1 : 0.6 }} />
              <span style={{ position: "absolute", inset: 0, boxShadow: i === active ? `inset 0 0 0 2px ${T.accent}` : undefined, background: dropped
                ? `repeating-linear-gradient(135deg, oklch(65% 0.2 25 / 0.35) 0 4px, transparent 4px 8px)`
                : undefined }} />
            </div>
          );
        })}
        {rendered !== null && (
          <>
            <div style={{ position: "absolute", top: 0, bottom: 0, left: pct(rendered), right: 0, background: "oklch(10% 0.018 255 / 0.78)", transition: "left 0.4s" }} />
            <div style={{ position: "absolute", left: 0, bottom: 0, height: 4, width: pct(rendered), background: T.accent, transition: "width 0.4s" }} />
          </>
        )}
        <div style={{ position: "absolute", top: 0, bottom: 0, left: pct(now), width: 2, background: T.ink, boxShadow: "0 0 6px oklch(96% 0.005 250 / 0.6)" }} />
      </div>
    </div>
  );
}

const answersKey = (id: string) => `studio-answers:${id}`;
function FailedJobBanner({ job, version, busy, onResend, onDismiss }: {
  job: JobRow; version: number; busy: boolean; onResend?: () => void; onDismiss: () => void;
}) {
  const title = job.kind === "final" ? "The final video wasn't rendered"
    : job.kind === "plan" ? "The new plan wasn't made"
    : job.wants_vo != null ? "Your voiceover wasn't added"
    : job.wants_agent != null ? "The agent didn't finish its review"
    : job.wants_revise != null ? "The AI revision wasn't finished" : "Your changes weren't applied";
  return (
    <div role="alert" style={{ display: "flex", alignItems: "flex-start", gap: 14, flexWrap: "wrap", fontSize: 13.5, lineHeight: 1.5 }}>
      <div style={{ flex: "1 1 320px", minWidth: 0 }}>
        <p style={{ margin: 0, fontWeight: 600, color: T.red }}>{title}</p>
        <p style={{ margin: "2px 0 0", color: T.inkMuted }}>
          You're still watching version {version}.{job.wants_vo != null && " Your recording is saved, so there's no need to record again."}
        </p>
        {job.error && <p style={{ margin: "4px 0 0", color: T.ink, whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxHeight: 120, overflowY: "auto" }}>{job.error}</p>}
      </div>
      <div style={{ display: "flex", gap: 8 }}>
        {onResend && <button className="sr-btn" onClick={onResend} disabled={busy}>Send again</button>}
        <button className="sr-btn" onClick={onDismiss}>Dismiss</button>
      </div>
    </div>
  );
}

function loadAnswers(id: string): Record<number, string> {
  try { return JSON.parse(localStorage.getItem(answersKey(id)) ?? "{}"); } catch { return {}; }
}

function VoPanel({ b, review, hookMax, onSeek, onText, file, onFile, onPlace, onTake, busy, edits, budget, onAnswers }: {
  budget: number | null; onAnswers: (answers: { q: string; a: string }[]) => void;
  b: Bundle; review: Review; hookMax: number; onSeek: (t: number) => void; onText: (i: number, t: string) => void;
  file: string; onFile: (f: string) => void; onPlace: () => void; onTake: (blob: Blob) => void; busy: boolean; edits: number;
}) {
  const [mode, setMode] = useState<"record" | "file">(() => (localStorage.getItem("studio-vo-mode") as "record" | "file") ?? "record");
  const pick = (m: "record" | "file") => { setMode(m); localStorage.setItem("studio-vo-mode", m); };
  const [answers, setAnswers] = useState(() => loadAnswers(b.id));
  const answer = (i: number, a: string) => {
    const next = { ...answers, [i]: a };
    setAnswers(next); localStorage.setItem(answersKey(b.id), JSON.stringify(next));
  };
  const answered = b.vo_draft.flatMap((l, i) => (l.verify && answers[i]?.trim() ? [{ q: l.verify, a: answers[i].trim() }] : []));
  const hasQuestions = !b.vo && b.vo_draft.some(l => l.verify);
  const lines = b.vo_draft.map((l, i) => ({ ...l, text: review.vo[i] ?? l.text }));
  const words = (s: string) => s.trim().split(/\s+/).filter(Boolean).length;
  const placed = b.vo;
  // match a draft line to its placed take by text (placement keeps the order, but skips lines it couldn't find)
  const take = (text: string) => placed?.lines.find(p => p.text === text);
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 16 }}>
      <section aria-label="Your recording" style={{ padding: "14px 16px", borderRadius: 11, background: T.surface, border: `1px solid ${T.borderSoft}`, display: "flex", flexDirection: "column", gap: 10 }}>
        <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 10, flexWrap: "wrap" }}>
          <h2 style={{ margin: 0, fontSize: 15, fontWeight: 600, color: T.ink }}>Your recording</h2>
          {placed && <span style={{ fontFamily: mono, fontSize: 12, color: T.green }}>{placed.lines.length} of {b.vo_draft.length} lines placed</span>}
        </div>
        <p style={{ margin: 0, fontSize: 13.5, lineHeight: 1.5, color: T.inkMuted }}>
          {placed
            ? <>The preview has your voice from <span style={{ fontFamily: mono, color: T.ink }}>{placed.file}</span>. Record again and send the new file to replace it.</>
            : "Read the lines in order, in one take. Retakes are fine: the last read of a line wins. Your PC finds each line, cuts it at the pauses and drops it on its shot."}
        </p>
        {placed && placed.issues.length > 0 && (
          <ul style={{ margin: 0, padding: "8px 11px 8px 28px", borderRadius: 8, background: "oklch(75% 0.17 75 / 0.08)", border: "1px solid oklch(75% 0.17 75 / 0.22)", display: "flex", flexDirection: "column", gap: 4 }}>
            {placed.issues.map((m, i) => <li key={i} style={{ fontSize: 13, lineHeight: 1.45, color: T.ink }}>{m}</li>)}
          </ul>
        )}
        <div role="radiogroup" aria-label="How to add your voice" style={{ display: "inline-flex", alignSelf: "flex-start", padding: 3, borderRadius: 9, background: T.bgDeep, border: `1px solid ${T.borderSoft}` }}>
          {([["record", "Record here"], ["file", "Use a file"]] as const).map(([m, label]) => (
            <button key={m} role="radio" aria-checked={mode === m} onClick={() => pick(m)} style={{
              padding: "5px 12px", borderRadius: 7, border: "none", cursor: "pointer", fontSize: 13, fontWeight: 600,
              background: mode === m ? T.accentSubtle : "transparent", color: mode === m ? T.accent : T.inkMuted,
            }}>{label}</button>
          ))}
        </div>
        {mode === "record" ? (
          <>
            <VoRecorder lines={lines.map(l => l.text)} busy={busy} onUse={onTake} />
            <p style={{ margin: 0, fontSize: 12.5, lineHeight: 1.45, color: T.inkDim }}>
              The take is uploaded to your private Studio storage so your PC can fetch it, and saved in the footage folder under Claude-Edit\voiceover.
              {edits > 0 && ` Your ${edits} pending change${edits !== 1 ? "s go" : " goes"} along with it.`}
            </p>
          </>
        ) : (<>
        <label htmlFor="vo-file" style={{ fontSize: 12.5, fontWeight: 600, color: T.inkMuted }}>File on your PC</label>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <input
            id="vo-file" value={file} onChange={e => onFile(e.target.value)} spellCheck={false}
            placeholder={"Claude-Edit\\Voiceover.mp4"}
            style={{ flex: "1 1 260px", minWidth: 0, padding: "8px 11px", borderRadius: 9, border: "1px solid oklch(100% 0 0 / 0.1)", background: T.bgDeep, color: T.ink, fontFamily: mono, fontSize: 13 }}
          />
          <button className="sr-primary" onClick={onPlace} disabled={busy || !file.trim()}>
            {placed ? "Replace voiceover" : "Place my voiceover"}
          </button>
        </div>
        <p style={{ margin: 0, fontSize: 12.5, lineHeight: 1.45, color: T.inkDim }}>
          A path inside the footage folder, or a full path. MP4, MOV, M4A, WAV or MP3.
          {edits > 0 && ` Your ${edits} pending change${edits !== 1 ? "s go" : " goes"} along with it.`}
        </p>
        </>)}
      </section>

      <p style={{ margin: 0, fontSize: 14, lineHeight: 1.5, color: T.inkMuted }}>
        {placed
          ? "Where each line landed. Change a line's words only if you'll record it again."
          : hasQuestions ? "Draft lines for you to record. Answer what you can and the AI fixes the script; leave the rest blank."
          : "Draft lines for you to record. Taste calls are left to you."}
      </p>
      {lines.map((l, i) => {
        const t = take(b.vo_draft[i].text);
        const secs = t ? voLen(t) : words(l.text) / WPS;
        const at = t ? t.at : l.at;
        const next = lines[i + 1] ? (take(b.vo_draft[i + 1].text)?.at ?? lines[i + 1].at) : undefined;
        const overlaps = next !== undefined && at + secs > next - (t ? GAP : 0) + 0.01; // placed lines keep a small gap, as on the PC
        const early = at < hookMax;
        const moved = t && Math.abs(t.at - l.at) > 0.05;
        const edited = review.vo[i] !== undefined && review.vo[i] !== b.vo_draft[i].text;
        return (
          <div key={i} style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              <button className="sr-time" onClick={() => onSeek(at)} aria-label={`Play from ${fmt(at)}`}>{fmt(at)}</button>
              {l.section && <span style={{ fontFamily: mono, fontSize: 11, fontWeight: 600, letterSpacing: "0.06em", textTransform: "uppercase", color: T.inkMuted }}>{l.section}</span>}
              <span style={{ fontFamily: mono, fontSize: 12, color: overlaps ? T.amber : T.inkDim }}>
                {t ? `your take ${secs.toFixed(1)}s` : `${words(l.text)} words · ~${secs.toFixed(1)}s`}
                {overlaps ? " · runs into the next line" : ""}
              </span>
              {l.rerecord ? <Badge tone="amber">Needs re-recording</Badge> : placed && !t && <Badge tone="amber">Not found in the take</Badge>}
              {moved && <Badge tone="neutral">Moved from {fmt(l.at)} to fit</Badge>}
              {early && <Badge tone="amber">In the hook: OK if the line itself hooks</Badge>}
              {edited && <button className="sr-btn" style={{ padding: "3px 8px", fontSize: 12 }} onClick={() => onText(i, b.vo_draft[i].text)}>Undo edit</button>}
            </div>
            <textarea className="sr-vo" value={l.text} onChange={e => onText(i, e.target.value)} rows={2} aria-label={`Voiceover line at ${fmt(at)}`} />
            {l.rerecord && (
              <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", fontSize: 13, lineHeight: 1.45, color: T.inkMuted }}>
                <span style={{ flex: "1 1 260px" }}>You recorded: “{l.rerecord}” It's left out of the video until you record the new words.</span>
                {l.text !== l.rerecord && <button className="sr-btn" style={{ padding: "3px 8px", fontSize: 12 }} onClick={() => onText(i, l.rerecord!)}>Keep my recording</button>}
              </div>
            )}
            {l.verify && !placed && (
              <div style={{
                display: "flex", flexDirection: "column", gap: 8, padding: "10px 11px", borderRadius: 8, fontSize: 13, lineHeight: 1.45,
                background: "oklch(75% 0.17 75 / 0.08)", border: "1px solid oklch(75% 0.17 75 / 0.22)", color: T.ink,
              }}>
                <label htmlFor={`vo-answer-${i}`}>{l.verify}</label>
                {!!l.choices?.length && (
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                    {l.choices.map(c => (
                      <button key={c} className="sr-btn" aria-pressed={answers[i] === c} onClick={() => answer(i, answers[i] === c ? "" : c)}
                        style={answers[i] === c ? { background: T.accentSubtle, borderColor: T.accentBorder, color: T.accent } : undefined}>{c}</button>
                    ))}
                  </div>
                )}
                <input id={`vo-answer-${i}`} value={answers[i] ?? ""} onChange={e => answer(i, e.target.value)} maxLength={300}
                  placeholder="Your answer (optional)"
                  style={{ width: "100%", boxSizing: "border-box", padding: "7px 10px", borderRadius: 8, border: "1px solid oklch(100% 0 0 / 0.1)", background: T.bgDeep, color: T.ink, fontFamily: sans, fontSize: 13.5 }} />
              </div>
            )}
          </div>
        );
      })}
      {hasQuestions && answered.length > 0 && (
        <div style={{ position: "sticky", bottom: -48, display: "flex", alignItems: "center", gap: 12, flexWrap: "wrap", padding: "12px 0", background: T.bgDeep }}>
          <button className="sr-primary" onClick={() => onAnswers(answered)} disabled={busy || budget === null}>
            Update the script{budget !== null ? ` · approve up to $${budget.toFixed(2)}` : ""}
          </button>
          <span style={{ fontSize: 12.5, color: T.inkDim }}>{answered.length} answer{answered.length !== 1 ? "s" : ""}. The cut stays the same.</span>
        </div>
      )}
    </div>
  );
}

function Badge({ tone, children }: { tone: "amber" | "red" | "neutral"; children: React.ReactNode }) {
  const c = tone === "amber" ? T.amber : tone === "red" ? T.red : T.inkMuted;
  return (
    <span style={{
      display: "inline-flex", padding: "2px 8px", borderRadius: 999, fontFamily: mono, fontSize: 11, fontWeight: 600,
      color: c, background: tone === "neutral" ? "oklch(100% 0 0 / 0.05)" : `color-mix(in oklch, ${c} 9%, transparent)`,
      border: `1px solid ${tone === "neutral" ? T.borderSoft : `color-mix(in oklch, ${c} 24%, transparent)`}`, whiteSpace: "nowrap",
    }}>{children}</span>
  );
}

function Mini({ children, tone }: { children: React.ReactNode; tone?: "amber" }) {
  return (
    <span style={{
      padding: "2px 6px", borderRadius: 4, fontFamily: mono, fontSize: 11,
      background: tone ? "oklch(75% 0.17 75 / 0.1)" : "oklch(100% 0 0 / 0.05)", color: tone ? T.amber : T.inkDim,
    }}>{children}</span>
  );
}

interface RevisionResult {
  changes: string[]; style_rule: string; agent?: AgentReport;
  remembered?: { line?: string; style?: string; new?: boolean; error?: string };
}

// Standard: written feedback for Claude, one answer. Agent: Claude reviews and fixes the cut by itself.
// Shows what the AI changed if this version is itself a revision.
function AskPanel({ b, note, onNote, remember, onRemember, hookChange, edits, budget, model, busy, onSend, mode, onMode, onAgent }: {
  mode: AiMode; onMode: (m: AiMode) => void; onAgent: () => void;
  b: Bundle; note: string; onNote: (t: string) => void; remember: boolean; onRemember: (v: boolean) => void;
  hookChange: number | null; edits: number; budget: number | null; model: string; busy: boolean; onSend: () => void;
}) {
  const r = b.revision;
  const ready = !!note.trim() || hookChange !== null;
  const styleName = b.style?.name ?? "this";
  const agent = mode === "agent";
  const montage = b.plan.engine === "montage"; // else a talking-head edit: the voice is in the clips themselves
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 22 }}>
      {r && (
        <Section title={`What the ${r.agent ? "agent" : "AI"} changed${r.from_version ? ` from v${r.from_version}` : ""}`}>
          {r.note && <p style={{ margin: "0 0 10px", fontSize: 14, lineHeight: 1.5, color: T.ink }}>You asked: “{r.note}”</p>}
          {r.hook !== null && <p style={{ margin: "0 0 10px", fontSize: 14, color: T.inkMuted }}>Opening rebuilt on hook option {r.hook + 1}.</p>}
          <List items={r.changes} />
          {r.agent && <p style={{ margin: "10px 0 0", fontSize: 13, lineHeight: 1.45, color: T.inkDim }}>This is the agent's own report, and it can be wrong. Watch the cut before you approve it.</p>}
        </Section>
      )}
      {!!r?.agent?.not_fixed.length && <Section title="What it couldn't fix"><List items={r.agent.not_fixed} /></Section>}
      {!!r?.agent?.questions.length && <Section title="Questions for you"><List items={r.agent.questions} /></Section>}
      <Section title={agent ? "Let the agent review this cut" : "Tell the AI what to change"}
        hint={agent
          ? montage
            ? "Claude watches the cut next to your voiceover, checks the raw clips, fixes what it finds and watches again until it's happy. Your words and the opening shots stay as they are."
            : "Claude watches the cut next to what you say, checks that the right screen is showing, fixes what it finds and watches again until it's happy. It may cut repeated takes, filler and dead pauses, and lists every word it cuts. The opening stays as it is."
          : "Claude sees the same footage, style rules and About this video as the first plan, plus this version and your note. It changes only what you ask for. Facts (names, places, who's who) belong in About this video."}>
        <div role="radiogroup" aria-label="How the AI works" style={{ display: "inline-flex", padding: 3, borderRadius: 9, marginBottom: 12, background: T.bgDeep, border: `1px solid ${T.borderSoft}` }}>
          {([["standard", "Standard"], ["agent", "Agent"]] as const).map(([m, label]) => (
            <button key={m} type="button" role="radio" aria-checked={mode === m} onClick={() => onMode(m)} style={{
              padding: "5px 12px", borderRadius: 7, border: "none", cursor: "pointer", fontSize: 13, fontWeight: 600,
              background: mode === m ? T.accentSubtle : "transparent", color: mode === m ? T.accent : T.inkMuted,
            }}>{label}</button>
          ))}
        </div>
        <label htmlFor="sr-ask" style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)" }}>Your feedback</label>
        <textarea id="sr-ask" className="sr-vo" rows={4} maxLength={2000} value={note} onChange={e => onNote(e.target.value)}
          placeholder={agent ? "Optional: anything it should look at. Leave this empty to let it decide." : montage ? "e.g. The pupusa section drags: cut it to two shots and open it on the cheese pull." : "e.g. Show the finished app while I talk about it, and cut the first take of the intro."} />
        <div style={{ display: "flex", flexDirection: "column", gap: 6, marginTop: 10, fontSize: 13, lineHeight: 1.45, color: T.inkMuted }}>
          {edits > 0 && <span>Your {edits} hand edit{edits !== 1 ? "s go" : " goes"} in first; the AI works from the result.</span>}
          {agent && hookChange !== null && <span style={{ color: T.amber }}>You picked a new opening in Hook. Rebuild it there first: the agent doesn't change the opening.</span>}
          {agent && montage && !b.vo && <span>There's no recording yet, so it judges the timing from your script at a normal reading speed.</span>}
          {!agent && hookChange !== null && <span>Also rebuilds the opening on hook option {hookChange + 1}, your pick in Hook.</span>}
          {!agent && b.vo && <span>Your recorded voiceover is placed again on the new cut. If your note corrects something you said, that line is rewritten and marked for re-recording.</span>}
        </div>
        {!agent && <><label className="sr-check" style={{ marginTop: 12 }}>
          <input type="checkbox" checked={remember} disabled={!note.trim()} onChange={e => onRemember(e.target.checked)} />
          Remember this for the {styleName} style
        </label>
        <p style={{ margin: "4px 0 0 22px", fontSize: 12.5, lineHeight: 1.45, color: T.inkDim }}>
          The AI rewrites your note as a general rule and adds it, dated, to the style's feedback list. Every future plan reads it.
        </p></>}
        <div style={{ display: "flex", alignItems: "center", gap: 12, marginTop: 14, flexWrap: "wrap" }}>
          {agent ? (
            <button className="sr-primary" onClick={onAgent} disabled={busy || hookChange !== null}>
              Start agent review · approve up to ${AGENT_USD.toFixed(2)}
            </button>
          ) : (
            <button className="sr-primary" onClick={onSend} disabled={busy || !ready || budget === null}>
              Revise{budget !== null ? ` · approve up to $${budget.toFixed(2)}` : ""}
            </button>
          )}
          <span style={{ fontSize: 12.5, color: T.inkDim }}>
            {agent ? `${montage ? "So far it has taken 5 to 16 minutes and cost $0.56 to $1.11 with Claude Opus." : "The one test so far, a 57-second short, took 4 minutes and cost $0.85 with Claude Opus. Longer videos take longer and cost more."} It stops before the limit. Saved as a new version; this one stays in the list.` : <>Based on the dearest earlier revision, plus 25%{model ? ` (Claude ${model})` : ""}. Saved as a new version; this one stays in the list.</>}
          </span>
        </div>
      </Section>
    </div>
  );
}

function Section({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section>
      <h2 style={{ margin: "0 0 8px", fontFamily: mono, fontSize: 11, fontWeight: 600, letterSpacing: "0.06em", textTransform: "uppercase", color: T.inkMuted }}>{title}</h2>
      {hint && <p style={{ margin: "0 0 8px", fontSize: 13, color: T.inkDim }}>{hint}</p>}
      {children}
    </section>
  );
}

function List({ items, mono: m }: { items: string[]; mono?: boolean }) {
  if (!items.length) return <p style={{ margin: 0, fontSize: 14, color: T.inkDim }}>None.</p>;
  return (
    <ul style={{ margin: 0, paddingLeft: 18, display: "flex", flexDirection: "column", gap: 7 }}>
      {items.map((s, i) => <li key={i} style={{ fontSize: m ? 12 : 14, lineHeight: 1.5, color: T.inkMuted, fontFamily: m ? mono : sans }}>{s}</li>)}
    </ul>
  );
}

function Centered({ children }: { children: React.ReactNode }) {
  return <div style={{ flex: 1, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", color: T.inkMuted, fontSize: 14, fontFamily: sans, textAlign: "center", padding: 24 }}>{children}</div>;
}

function modelName(id: string) {
  return id.replace("claude-", "").replace(/-(\d)-(\d)$/, " $1.$2").replace(/^\w/, c => c.toUpperCase());
}

function Swatch() {
  return <span aria-hidden="true" style={{ display: "inline-block", width: 10, height: 6, borderRadius: 2, background: T.amber, marginRight: 4, verticalAlign: "middle" }} />;
}

function Waiting({ project, job, pcOnline, paired, busy, budget, claudeSeconds, onCancel, onReplan, onBack, onPair, onNotes }: {
  project: ProjectRow; job: JobRow | null; pcOnline: boolean; paired: boolean; busy: boolean; budget: number | null; claudeSeconds: number | null;
  onCancel: (j: JobRow) => void; onReplan: () => void; onBack: () => void; onPair: () => void; onNotes: (notes: string) => void;
}) {
  const live = job && LIVE.includes(job.status);
  const failed = !live && (project.status === "failed" || job?.status === "failed" || job?.status === "cancelled");
  return (
    <div style={{ flex: 1, overflowY: "auto", padding: "28px clamp(16px, 3vw, 32px)", fontFamily: sans }}>
      <style>{`
        .sr-btn { padding: 7px 12px; background: oklch(100% 0 0 / 0.04); border: 1px solid ${T.borderSoft}; border-radius: 8px; font-size: 13px; font-weight: 600; color: ${T.inkMuted}; cursor: pointer; font-family: ${sans}; }
        .sr-btn:hover:not(:disabled) { background: ${T.accentSubtle}; border-color: ${T.accentBorder}; color: ${T.accent}; }
        .sr-btn:disabled { opacity: 0.4; cursor: not-allowed; }
        .sr-btn:focus-visible { outline: 2px solid ${T.accent}; outline-offset: 2px; }
      `}</style>
      <div style={{ maxWidth: 720 }}>
        <button className="sr-btn" onClick={onBack} style={{ marginBottom: 18 }}>Back to Studio</button>
        <h1 style={{ fontSize: 20, fontWeight: 500, color: T.ink, margin: "0 0 4px" }}>{project.name}</h1>
        <p style={{ margin: "0 0 20px", fontSize: 13.5, color: T.inkMuted }}>{project.style} · {project.deliverable} · Claude {project.model}</p>
        <div style={{ padding: "18px 20px", borderRadius: 12, background: T.surface, border: `1px solid ${T.borderSoft}` }}>
          {live && job ? (
            <JobProgressPanel job={job} pcOnline={pcOnline} claudeSeconds={claudeSeconds} bar busy={busy} onCancel={() => onCancel(job)}
              waitingText={!paired ? "Waiting for a PC. Pair one and start its agent to begin."
                : pcOnline ? undefined : "Waiting for your PC. Open the ClipFrom Studio shortcut on it to start."} />
          ) : (
            <p role="status" style={{ margin: "0 0 6px", fontFamily: mono, fontSize: 12, fontWeight: 600, textTransform: "uppercase", letterSpacing: "0.04em", color: failed ? T.red : T.amber }}>
              {failed ? (job?.status === "cancelled" ? "cancelled" : "failed") : STATUS_LABEL[project.status]}
            </p>
          )}
          {failed && (
            <p style={{ margin: "0 0 14px", fontSize: 14, lineHeight: 1.55, color: T.inkMuted }}>
              {job?.error ?? project.status_note ?? "The PC stopped before making a draft."}
            </p>
          )}
          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            {!paired && <button className="sr-btn" onClick={onPair}>Pair a PC</button>}
            {failed && budget !== null && <button className="sr-btn" onClick={onReplan} disabled={busy}>Plan again · approve up to ${budget.toFixed(2)}</button>}
          </div>
        </div>
        <div style={{ marginTop: 24 }}>
          <AboutVideo projectId={project.id} notes={project.notes} onSaved={onNotes}
            intro={live ? "Claude has already started from what was here. Changes are used by the next plan or revision."
              : "Where you went, who you were with, the names of dishes, chefs and places. Save it before Plan again and Claude uses it as facts."} />
        </div>
      </div>
    </div>
  );
}
