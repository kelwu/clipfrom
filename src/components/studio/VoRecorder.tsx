import { useEffect, useRef, useState } from "react";
import { T } from "@/lib/tokens";

const mono = '"Geist Mono", "Fira Mono", monospace';

type Phase = "off" | "asking" | "ready" | "recording" | "recorded";

/** Pick the first container the browser can record (Chrome/Firefox: webm/opus, Safari: mp4/aac). */
function recordType(): string | undefined {
  const tries = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"];
  return tries.find(t => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(t));
}

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

/**
 * Record the voiceover in the browser, reading the lines like a teleprompter.
 * Raw input: echo cancellation, noise suppression and auto gain are off, because the PC's voice chain
 * (high-pass, de-ess, compression, loudness) does that work and browser processing would colour the voice.
 */
export default function VoRecorder({ lines, busy, onUse }: {
  lines: string[]; busy: boolean; onUse: (take: Blob) => void;
}) {
  const [phase, setPhase] = useState<Phase>("off");
  const [error, setError] = useState<string | null>(null);
  const [mics, setMics] = useState<MediaDeviceInfo[]>([]);
  const [mic, setMic] = useState<string>(() => localStorage.getItem("studio-vo-mic") ?? "");
  const [level, setLevel] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const [line, setLine] = useState(0);
  const [take, setTake] = useState<{ blob: Blob; url: string } | null>(null);

  const stream = useRef<MediaStream | null>(null);
  const rec = useRef<MediaRecorder | null>(null);
  const chunks = useRef<Blob[]>([]);
  const audio = useRef<{ ctx: AudioContext; raf: number } | null>(null);
  const started = useRef(0);

  const stopStream = () => {
    if (audio.current) { cancelAnimationFrame(audio.current.raf); audio.current.ctx.close().catch(() => {}); audio.current = null; }
    stream.current?.getTracks().forEach(t => t.stop());
    stream.current = null;
    setLevel(0);
  };
  useEffect(() => () => { rec.current?.state === "recording" && rec.current.stop(); stopStream(); }, []);
  useEffect(() => () => { if (take) URL.revokeObjectURL(take.url); }, [take]);

  const open = async (deviceId = mic) => {
    setError(null);
    if (!navigator.mediaDevices?.getUserMedia || !recordType()) {
      setError("This browser can't record audio here. Use Chrome, or record on your phone and use a file instead.");
      return;
    }
    setPhase("asking");
    stopStream();
    try {
      const s = await navigator.mediaDevices.getUserMedia({
        audio: {
          ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
          echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1,
        },
      });
      stream.current = s;
      const all = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === "audioinput");
      setMics(all);
      const used = s.getAudioTracks()[0]?.getSettings().deviceId ?? "";
      setMic(used);
      // input meter
      const ctx = new AudioContext();
      const an = ctx.createAnalyser(); an.fftSize = 1024;
      ctx.createMediaStreamSource(s).connect(an);
      const buf = new Float32Array(an.fftSize);
      const tick = () => {
        an.getFloatTimeDomainData(buf);
        let peak = 0; for (const v of buf) peak = Math.max(peak, Math.abs(v));
        setLevel(peak);
        if (audio.current) audio.current.raf = requestAnimationFrame(tick);
      };
      audio.current = { ctx, raf: requestAnimationFrame(tick) };
      setPhase("ready");
    } catch (e) {
      const name = (e as DOMException).name;
      setError(name === "NotAllowedError"
        ? "The browser blocked the microphone. Allow it from the icon in the address bar, then try again."
        : name === "NotFoundError" ? "No microphone found." : `Couldn't open the microphone (${(e as Error).message}).`);
      setPhase("off");
    }
  };

  const pickMic = (id: string) => { setMic(id); localStorage.setItem("studio-vo-mic", id); open(id); };

  const start = () => {
    if (!stream.current) return;
    const type = recordType();
    const r = new MediaRecorder(stream.current, { mimeType: type, audioBitsPerSecond: 160_000 });
    chunks.current = [];
    r.ondataavailable = e => { if (e.data.size) chunks.current.push(e.data); };
    r.onstop = () => {
      const blob = new Blob(chunks.current, { type: (r.mimeType || type || "audio/webm").split(";")[0] });
      setTake({ blob, url: URL.createObjectURL(blob) });
      setPhase("recorded");
    };
    r.start(1000);
    rec.current = r;
    started.current = performance.now();
    setElapsed(0); setLine(0); setTake(null);
    setPhase("recording");
  };
  useEffect(() => {
    if (phase !== "recording") return;
    const id = setInterval(() => setElapsed((performance.now() - started.current) / 1000), 250);
    return () => clearInterval(id);
  }, [phase]);

  const stop = () => rec.current?.state === "recording" && rec.current.stop();
  const again = () => { setTake(null); setPhase("ready"); };

  const clipping = level > 0.97;
  const meterPct = Math.min(100, Math.round(Math.sqrt(level) * 100));   // sqrt: readable for speech levels

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      {error && <p role="alert" style={{ margin: 0, fontSize: 13, lineHeight: 1.45, color: T.red }}>{error}</p>}

      {phase === "off" || phase === "asking" ? (
        <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <button className="sr-primary" onClick={() => open()} disabled={phase === "asking"}>
            {phase === "asking" ? "Waiting for the microphone…" : "Set up microphone"}
          </button>
          <span style={{ fontSize: 12.5, color: T.inkDim }}>The browser asks for permission the first time.</span>
        </div>
      ) : (
        <>
          <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
            <label htmlFor="vo-mic" style={{ fontSize: 12.5, fontWeight: 600, color: T.inkMuted }}>Microphone</label>
            <select
              id="vo-mic" value={mic} onChange={e => pickMic(e.target.value)} disabled={phase === "recording"}
              style={{ flex: "1 1 200px", minWidth: 0, padding: "6px 9px", borderRadius: 8, background: T.bgDeep, color: T.ink, border: "1px solid oklch(100% 0 0 / 0.1)", fontSize: 13 }}
            >
              {mics.map((m, i) => <option key={m.deviceId || i} value={m.deviceId}>{m.label || `Microphone ${i + 1}`}</option>)}
            </select>
          </div>
          <div aria-label="Input level" role="meter" aria-valuemin={0} aria-valuemax={100} aria-valuenow={meterPct}
            style={{ height: 6, borderRadius: 3, background: T.bgDeep, overflow: "hidden" }}>
            <div style={{ height: "100%", width: `${meterPct}%`, background: clipping ? T.red : meterPct > 80 ? T.amber : T.green, transition: "width 60ms linear" }} />
          </div>
          <p style={{ margin: 0, fontSize: 12.5, color: clipping ? T.red : T.inkDim }}>
            {clipping ? "Too loud: move back from the mic or turn its gain down." : "Speak at your normal level: the bar should reach about two thirds."}
          </p>
        </>
      )}

      {phase === "recording" && (
        <div aria-live="polite" style={{ padding: "14px 16px", borderRadius: 10, background: T.bgDeep, border: `1px solid ${T.borderSoft}` }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 10, fontFamily: mono, fontSize: 12, color: T.inkMuted }}>
            <span style={{ width: 8, height: 8, borderRadius: 99, background: T.red }} aria-hidden="true" />
            Recording {clock(elapsed)} · line {Math.min(line + 1, lines.length)} of {lines.length}
          </div>
          <p style={{ margin: 0, fontSize: 21, lineHeight: 1.4, color: T.ink, fontWeight: 500 }}>{lines[line] ?? "That's all the lines. Stop when you're done."}</p>
          {lines[line + 1] && <p style={{ margin: "10px 0 0", fontSize: 15, lineHeight: 1.4, color: T.inkDim }}>Next: {lines[line + 1]}</p>}
        </div>
      )}

      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {phase === "ready" && <button className="sr-primary" onClick={start} disabled={busy}>Start recording</button>}
        {phase === "recording" && (
          <>
            <button className="sr-btn" onClick={() => setLine(l => Math.min(l + 1, lines.length))} disabled={line >= lines.length}>Next line</button>
            <button className="sr-btn" onClick={() => setLine(l => Math.max(0, l - 1))} disabled={line === 0}>Back</button>
            <button className="sr-primary" onClick={stop}>Stop</button>
          </>
        )}
      </div>
      {phase === "recording" && (
        <p style={{ margin: 0, fontSize: 12.5, color: T.inkDim }}>
          Pause a beat between lines. Fluffed one? Just read it again: the last read wins.
        </p>
      )}

      {phase === "recorded" && take && (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <audio src={take.url} controls style={{ width: "100%" }} aria-label="Your take" />
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
            <button className="sr-primary" onClick={() => onUse(take.blob)} disabled={busy}>Use this take</button>
            <button className="sr-btn" onClick={again} disabled={busy}>Record again</button>
            <span style={{ fontFamily: mono, fontSize: 12, color: T.inkDim }}>{clock(elapsed)} · {(take.blob.size / 1e6).toFixed(1)} MB</span>
          </div>
        </div>
      )}
    </div>
  );
}
