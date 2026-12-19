import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import AppShell from "@/components/layout/AppShell";
import { T } from "@/lib/tokens";
import { useCredits } from "@/lib/useCredits";
import { type DeviceRow, listDevices, pairDevice, unpairDevice, online } from "@/lib/studioApi";

const mono = '"Geist Mono", "Fira Mono", monospace';
const sans = '"Geist", system-ui, sans-serif';
const LINK_CMD = "venv\\Scripts\\python -m kv.agent link";
const RUN_CMD = "venv\\Scripts\\python -m kv.agent";

function ago(iso: string | null) {
  if (!iso) return "never";
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 90) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString();
}

// Studio: the PCs that do the planning and rendering. Pairing shows a one-time token the PC stores.
export default function StudioDevices() {
  const navigate = useNavigate();
  const { isAdmin, loaded } = useCredits();
  const [devices, setDevices] = useState<DeviceRow[] | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [token, setToken] = useState<{ name: string; value: string } | null>(null);

  const load = useCallback(() => listDevices().then(setDevices).catch(() => setDevices([])), []);
  useEffect(() => { if (isAdmin) load(); }, [isAdmin, load]);
  // a just-paired PC turns online once its agent starts
  useEffect(() => {
    if (!token) return;
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [token, load]);

  const pair = async () => {
    const n = name.trim();
    if (!n) { toast.error("Name this PC first, like Studio desktop."); return; }
    setBusy(true);
    try {
      const r = await pairDevice(n);
      setToken({ name: r.device.name, value: r.token });
      setName("");
      load();
    } catch (e) { toast.error((e as Error).message); }
    finally { setBusy(false); }
  };

  const unpair = async (d: DeviceRow) => {
    if (!window.confirm(`Unpair ${d.name}? It stops picking up jobs until you pair it again.`)) return;
    try { await unpairDevice(d.id); toast.success(`${d.name} unpaired`); load(); }
    catch (e) { toast.error((e as Error).message); }
  };

  const copy = (text: string, what: string) =>
    navigator.clipboard.writeText(text).then(() => toast.success(`${what} copied`), () => toast.error("Couldn't copy. Select the text instead."));

  if (loaded && !isAdmin) {
    return <AppShell><div style={{ flex: 1, display: "grid", placeItems: "center", color: T.inkMuted, fontFamily: sans }}>This page isn't available.</div></AppShell>;
  }

  const Cmd = ({ text, label }: { text: string; label: string }) => (
    <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 6 }}>
      <code style={{ flex: "1 1 280px", padding: "9px 12px", background: T.bgDeep, border: `1px solid ${T.borderSoft}`, borderRadius: 8, fontFamily: mono, fontSize: 12.5, color: T.ink, overflowX: "auto", whiteSpace: "nowrap" }}>{text}</code>
      <button className="sp-btn" onClick={() => copy(text, label)}>Copy</button>
    </div>
  );

  return (
    <AppShell activePage="Studio">
      <style>{`
        .sp-btn { padding: 7px 12px; background: oklch(100% 0 0 / 0.04); border: 1px solid ${T.borderSoft}; border-radius: 8px; font-size: 13px; font-weight: 600; color: ${T.inkMuted}; cursor: pointer; font-family: ${sans}; }
        .sp-btn:hover:not(:disabled) { background: ${T.accentSubtle}; border-color: ${T.accentBorder}; color: ${T.accent}; }
        .sp-primary { padding: 9px 16px; background: ${T.accent}; border: none; border-radius: 9px; font-size: 14px; font-weight: 600; color: oklch(15% 0.02 280); cursor: pointer; font-family: ${sans}; }
        .sp-primary:disabled { opacity: 0.6; cursor: progress; }
        .sp-btn:focus-visible, .sp-primary:focus-visible { outline: 2px solid ${T.accent}; outline-offset: 2px; }
        .sp-input { flex: 1 1 220px; box-sizing: border-box; padding: 9px 12px; background: ${T.bgDeep}; border: 1px solid ${T.borderSoft}; border-radius: 9px; color: ${T.ink}; font: 14px ${sans}; }
        .sp-input:focus { outline: none; border-color: ${T.accentBorder}; box-shadow: 0 0 0 3px ${T.accentSubtle}; }
      `}</style>
      <div style={{
        display: "flex", alignItems: "center", gap: 10, padding: "12px clamp(16px, 3vw, 28px)",
        borderBottom: `1px solid ${T.borderSoft}`, background: "oklch(11% 0.018 255)", flexShrink: 0, fontFamily: sans,
      }}>
        <button className="sp-btn" onClick={() => navigate("/studio")} aria-label="Back to Studio" style={{ padding: "6px 9px" }}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M15 18l-6-6 6-6" /></svg>
        </button>
        <h1 style={{ fontSize: 17, fontWeight: 500, color: T.ink, margin: 0 }}>Your PCs</h1>
      </div>

      <div style={{ flex: 1, overflowY: "auto", padding: "24px clamp(16px, 3vw, 32px) 64px", fontFamily: sans }}>
        <div style={{ maxWidth: 640, display: "flex", flexDirection: "column", gap: 28 }}>
          <p style={{ margin: 0, fontSize: 14, lineHeight: 1.55, color: T.inkMuted }}>
            The PC with your footage does the work: it transcribes on its GPU, asks Claude to plan the edit with your
            Anthropic key, and renders. It sends back only the plan and a small preview. It needs Claude-Video-Toolkit installed.
          </p>

          {token && (
            <section aria-labelledby="sp-tok" aria-live="polite" style={{ padding: "18px 20px", borderRadius: 12, background: T.surface, border: `1px solid ${T.accentBorder}` }}>
              <h2 id="sp-tok" style={{ margin: "0 0 4px", fontSize: 15, fontWeight: 500, color: T.ink }}>Finish pairing {token.name}</h2>
              <p style={{ margin: "0 0 14px", fontSize: 13.5, lineHeight: 1.55, color: T.amber }}>
                This token is shown once. Anyone with it can pick up your Studio jobs, so don't share it.
              </p>
              <ol style={{ margin: 0, paddingLeft: 20, fontSize: 13.5, lineHeight: 1.6, color: T.inkMuted, display: "flex", flexDirection: "column", gap: 14 }}>
                <li>Copy the token.
                  <div style={{ display: "flex", gap: 8, marginTop: 6 }}>
                    <code style={{ flex: 1, padding: "9px 12px", background: T.bgDeep, border: `1px solid ${T.borderSoft}`, borderRadius: 8, fontFamily: mono, fontSize: 12, color: T.inkDim, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                      {token.value.slice(0, 10)}••••••••••••••••
                    </code>
                    <button className="sp-btn" onClick={() => copy(token.value, "Token")}>Copy token</button>
                  </div>
                </li>
                <li>On the PC, open a terminal in the Claude-Video-Toolkit folder, run this and paste the token when asked:
                  <Cmd text={LINK_CMD} label="Command" />
                </li>
                <li>Start the agent and leave it running. It picks up jobs as you queue them here:
                  <Cmd text={RUN_CMD} label="Command" />
                </li>
              </ol>
              <button className="sp-btn" style={{ marginTop: 16 }} onClick={() => setToken(null)}>Done</button>
            </section>
          )}

          <section aria-labelledby="sp-list">
            <h2 id="sp-list" style={{ margin: "0 0 10px", fontSize: 15, fontWeight: 500, color: T.ink }}>Paired</h2>
            {devices === null ? <p style={{ color: T.inkDim, fontSize: 14 }}>Loading…</p>
              : devices.length === 0 ? <p style={{ margin: 0, fontSize: 14, color: T.inkMuted }}>No PCs yet.</p>
              : (
                <ul style={{ listStyle: "none", margin: 0, padding: 0, display: "flex", flexDirection: "column", gap: 8 }}>
                  {devices.map(d => (
                    <li key={d.id} style={{ display: "flex", alignItems: "center", gap: 12, padding: "11px 14px", borderRadius: 10, background: T.surface, border: `1px solid ${T.borderSoft}` }}>
                      <span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: 99, background: online(d) ? T.green : T.inkDim, flexShrink: 0 }} />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <p style={{ margin: 0, fontSize: 14, fontWeight: 500, color: T.ink }}>{d.name}</p>
                        <p style={{ margin: "2px 0 0", fontSize: 12.5, color: T.inkMuted }}>
                          {online(d) ? "Online, agent running" : `Offline · last seen ${ago(d.last_seen_at)}`}
                        </p>
                      </div>
                      <button className="sp-btn" onClick={() => unpair(d)} aria-label={`Unpair ${d.name}`}>Unpair</button>
                    </li>
                  ))}
                </ul>
              )}
            {devices && devices.length > 0 && !devices.some(online) && (
              <div style={{ marginTop: 12, fontSize: 13.5, color: T.inkMuted }}>
                Start the agent on your PC to run queued jobs:
                <Cmd text={RUN_CMD} label="Command" />
              </div>
            )}
          </section>

          <section aria-labelledby="sp-new">
            <h2 id="sp-new" style={{ margin: "0 0 10px", fontSize: 15, fontWeight: 500, color: T.ink }}>Pair a PC</h2>
            <form onSubmit={e => { e.preventDefault(); pair(); }} style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
              <label htmlFor="sp-name" style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)" }}>PC name</label>
              <input id="sp-name" className="sp-input" value={name} maxLength={60} placeholder="Studio desktop" onChange={e => setName(e.target.value)} />
              <button className="sp-primary" type="submit" disabled={busy} aria-busy={busy}>{busy ? "Pairing…" : "Get pairing token"}</button>
            </form>
          </section>
        </div>
      </div>
    </AppShell>
  );
}
