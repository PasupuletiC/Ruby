"use client";
// Ruby's voice + chat loop.
//   speaking  - natural Groq voice (Orpheus) when available, else the browser's voice
//   listening - Whisper (records until you stop talking), else browser speech recognition
//   WAKE      - say "Hey Ruby" (optionally with the question) to start; talking over
//               Ruby while she speaks interrupts her
//   DOCS      - give Ruby PDFs / Word / text files to search
// The conversation lives on the server, so it survives closing the page.
// Two looks share one state: FIGURE (3D bust) and HUD (ring + core).
import { useCallback, useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { setVoiceEnergy } from "@/lib/voiceEnergy";
import { enterMira } from "@/lib/miraStage";
import { playTTS, stopTTS, outputLevel, recordSpeech, cancelRecording, Wake, watchBargeIn, audioCtx, SpeakQueue, scriptLang, speakBrowser } from "@/lib/voiceClient";
import RubyCamera, { type CameraHandle, type Gesture } from "./RubyCamera";
import RubyVisualBoundary from "./RubyVisualBoundary";

const MiraHud = dynamic(() => import("./MiraHud"), { ssr: false });
const RubyBust3D = dynamic(() => import("./RubyBust3D"), { ssr: false });

type State = "idle" | "listening" | "thinking" | "speaking";
type Line = { who: "you" | "ruby"; text: string };
type Mood = "calm" | "happy" | "excited" | "concerned" | "thinking";
const LANGS = ["Hindi", "Telugu", "Tamil", "Kannada", "Malayalam", "Bengali", "Marathi", "English", "Spanish", "French", "Arabic", "Japanese"];

// A short two-tone chime, made in the browser so no sound file is needed.
function chime(times = 3) {
  const ac = audioCtx();
  for (let i = 0; i < times; i++)
    [880, 660].forEach((f, j) => {
      const o = ac.createOscillator(), g = ac.createGain(), t = ac.currentTime + i * 0.9 + j * 0.22;
      o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.35, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.2);
      o.connect(g).connect(ac.destination);
      o.start(t);
      o.stop(t + 0.22);
    });
}

// The browser voice gives no audio level, so speaking with it uses a voice-like envelope.
function fakeVoice(t: number) {
  const phrase = Math.max(0, Math.sin(t * 0.9) * 0.6 + 0.55);
  const syll = Math.max(0, Math.sin(t * 11.3) * Math.sin(t * 7.1 + 1.7));
  return Math.min(1, phrase * (0.25 + syll * 0.9));
}

// Models sometimes reply with markdown anyway; it reads badly and sounds worse.
const plain = (t: string) => t.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, "$1 $2").replace(/\*\*|__|`/g, "").replace(/^\s*#+\s*/gm, "").replace(/^\s*[-*•]\s+/gm, "").replace(/^\s*(\d+)\.\s+/gm, "$1) ").trim();

// A phone/PC notification, only while Ruby's page is in the background.
// Phones allow notifications only through the service worker.
function notifyIfAway(body: string, tag: string) {
  if (!document.hidden || !("Notification" in window) || Notification.permission !== "granted") return;
  navigator.serviceWorker?.ready.then((r) => r.showNotification("Ruby", { body: body.slice(0, 300), icon: "/icon-192.png", tag })).catch(() => {});
}

// Links are shown in the chat but never read aloud.
const URL_RE = /https?:\/\/[^\s<>"')\]]+/g;
const unlinked = (t: string) => t.replace(URL_RE, "").replace(/\(\s*\)|\s+[-–:|]\s*$/gm, "").replace(/[ 	]{2,}/g, " ");
function Linked({ text }: { text: string }) {
  const out: React.ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(URL_RE)) {
    out.push(text.slice(last, m.index));
    let host = m[0];
    try { host = new URL(m[0]).hostname.replace(/^www\./, ""); } catch {}
    out.push(<a key={m.index} href={m[0]} target="_blank" rel="noopener noreferrer" className="ruby-link">{host} ↗</a>);
    last = m.index! + m[0].length;
  }
  out.push(text.slice(last));
  return <>{out}</>;
}

export default function RubyAssistant() {
  const [state, setState] = useState<State>("idle");
  const [view, setView] = useState<"figure" | "hud">("figure");
  const [lines, setLines] = useState<Line[]>([]);
  const [input, setInput] = useState("");
  const [camOn, setCamOn] = useState(false);
  const [wakeOn, setWakeOn] = useState(false);
  const [mood, setMood] = useState<Mood>("calm");
  const [translateTo, setTranslateTo] = useState("");
  // conversation mode: after a spoken answer Ruby listens again by herself
  const [talkOn, setTalkOn] = useState(false);
  const talkRef = useRef(false);
  talkRef.current = talkOn;
  const fromVoice = useRef(false);
  // presence: the camera recognises the owner (face, on this PC), greets them when
  // they come back, and lets sensitive actions through while they are here
  const [presenceOn, setPresenceOn] = useState(false);
  const [faceEnrolled, setFaceEnrolled] = useState<boolean | null>(null);
  const queue = useRef<SpeakQueue | null>(null);
  const [chatOpen, setChatOpen] = useState(true);
  const [pcStatus, setPcStatus] = useState<"connected" | "offline" | "setup" | null>(null);
  useEffect(() => {
    let disposed = false;
    const refresh = async () => {
      if (document.hidden) return;
      try {
        const response = await fetch("/api/pc-status", { cache: "no-store" });
        if (!response.ok) return;
        const status = await response.json();
        if (!disposed) setPcStatus(status.cloud ? !status.configured ? "setup" : status.connected ? "connected" : "offline" : null);
      } catch { if (!disposed) setPcStatus(null); }
    };
    refresh();
    const timer = setInterval(refresh, 5000);
    return () => { disposed = true; clearInterval(timer); };
  }, []);
  const linesRef = useRef<HTMLDivElement>(null);
  // keep the newest message in view
  useEffect(() => { const el = linesRef.current; if (el) el.scrollTop = el.scrollHeight; }, [lines, chatOpen]);
  const cam = useRef<CameraHandle>(null);
  const wake = useRef<Wake | null>(null);
  const stopBargeIn = useRef<(() => void) | null>(null);
  const micLevelRef = useRef(0);
  const fileInput = useRef<HTMLInputElement>(null);
  const stateRef = useRef(state);
  stateRef.current = state;
  const say = (text: string) => setLines((l) => [...l, { who: "ruby", text }]);

  useEffect(() => {
    try { const v = localStorage.getItem("ruby-view"); if (v === "hud" || v === "figure") setView(v); } catch {}
    // pick up the saved conversation
    fetch("/api/history").then((r) => r.json()).then((d) => d.lines?.length && setLines(d.lines.map((l: Line) => ({ ...l, text: plain(l.text) })))).catch(() => {});
  }, []);
  const toggleView = () => {
    const v = view === "figure" ? "hud" : "figure";
    setView(v);
    try { localStorage.setItem("ruby-view", v); } catch {}
  };

  // The shared backdrop uses Ruby's palette from the first frame.
  useEffect(() => { enterMira({ instant: true }); }, []);

  // Feed the visuals every frame: real voice level when available.
  useEffect(() => {
    let raf = 0;
    const tick = () => {
      const s = stateRef.current, t = performance.now() / 1000;
      setVoiceEnergy("output", s === "speaking" ? outputLevel() ?? fakeVoice(t) : 0);
      setVoiceEnergy("input", s === "listening" ? micLevelRef.current : 0);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, []);

  // ---------- speaking ----------
  const pickVoice = () => {
    const voices = speechSynthesis.getVoices();
    const lang = (navigator.language || "en").slice(0, 2);
    const mine = voices.filter((v) => v.lang.startsWith(lang));
    const pool = mine.length ? mine : voices;
    return (
      pool.find((v) => /natural|online/i.test(v.name) && /female|aria|jenny|emma|ava|sonia|libby/i.test(v.name)) ||
      pool.find((v) => /natural|online/i.test(v.name)) ||
      pool.find((v) => /female|zira|aria|jenny|samantha|hazel|susan|google uk english female|google us english/i.test(v.name)) ||
      pool[0]
    );
  };
  useEffect(() => {
    if (!("speechSynthesis" in window)) return;
    speechSynthesis.getVoices();
    speechSynthesis.onvoiceschanged = () => speechSynthesis.getVoices();
    const id = setInterval(() => { if (speechSynthesis.speaking) speechSynthesis.resume(); }, 5000);
    return () => clearInterval(id);
  }, []);

  // Browser voice, worked around Chrome's quirks (late voices, ~15s cut-off,
  // cancel-then-speak drops, utterances garbage-collected mid-speech).
  const utterances = useRef<SpeechSynthesisUtterance[]>([]);
  const browserSpeak = (text: string) =>
    new Promise<void>((resolve) => {
      if (!("speechSynthesis" in window)) return resolve();
      const parts = text.match(/[^.!?]+[.!?]*\s*/g)?.map((p) => p.trim()).filter(Boolean) ?? [text];
      if (speechSynthesis.speaking || speechSynthesis.pending) speechSynthesis.cancel();
      const voice = pickVoice();
      const list = parts.map((part, i) => {
        const u = new SpeechSynthesisUtterance(part);
        if (voice) { u.voice = voice; u.lang = voice.lang; }
        u.rate = 1.02;
        if (i === 0) u.onstart = () => setState("speaking");
        if (i === parts.length - 1) u.onend = () => { utterances.current = []; resolve(); };
        u.onerror = () => resolve();
        return u;
      });
      utterances.current = list;
      setTimeout(() => list.forEach((u) => speechSynthesis.speak(u)), 60);
    });

  const afterSpeaking = () => {
    stopBargeIn.current?.();
    stopBargeIn.current = null;
    setState((s) => (s === "speaking" ? "idle" : s));
    wake.current?.resume();
  };

  const speak = async (shown: string) => {
    const text = unlinked(shown);
    if (!text) return afterSpeaking();
    wake.current?.pause();
    // With the wake word on, talking over Ruby stops her and listens.
    if (wake.current?.active) watchBargeIn(() => { stopSpeaking(); listen(); }).then((s) => (stopBargeIn.current = s)).catch(() => {});
    const lang = scriptLang(text);
    if (lang) { setState("speaking"); await speakBrowser(text, lang); return afterSpeaking(); }
    const natural = await playTTS(text, () => setState("speaking")).catch(() => false);
    if (!natural && stateRef.current !== "listening") await browserSpeak(text);
    afterSpeaking();
  };

  const stopSpeaking = () => {
    queue.current?.stop();
    stopTTS();
    if ("speechSynthesis" in window) speechSynthesis.cancel();
  };

  // ---------- reminders ----------
  const seen = useRef<Set<string> | null>(null);
  useEffect(() => {
    const check = async () => {
      try {
        const { tasks } = await (await fetch("/api/tasks")).json();
        const fresh = tasks.filter((t: any) => t.lastRunAt && !seen.current?.has(t.id + t.lastRunAt));
        if (seen.current)
          for (const t of fresh) {
            const text = String(t.lastResult).replace(/^⏰\s*/, "");
            say(`${t.alert ? "🔔" : "⏰"} ${text}`);
            if (t.alarm) chime();
            notifyIfAway(text, t.id);
            if (t.alarm) setTimeout(() => speak(text), 2700);
            else speak(text);
          }
        seen.current ??= new Set();
        fresh.forEach((t: any) => seen.current!.add(t.id + t.lastRunAt));
      } catch {}
    };
    check();
    const id = setInterval(check, 20000);
    return () => clearInterval(id);
  }, []);

  // ---------- talking to the brain ----------
  // The reply streams in: each finished sentence is spoken while the rest is
  // still being written, so Ruby starts talking almost at once.
  const send = async (raw: string) => {
    if (!raw.trim()) return;
    const voiceTurn = fromVoice.current;
    fromVoice.current = false;
    audioCtx(); // unlock audio on this user action
    if ("Notification" in window && Notification.permission === "default") Notification.requestPermission().catch(() => {});
    const text = translateTo ? `[Translator mode: translate this into ${translateTo}. Reply with only the translation, in ${translateTo} script.] ${raw}` : raw;
    setLines((l) => [...l, { who: "you", text: raw }, { who: "ruby", text: "" }]);
    setInput("");
    setState("thinking");
    setMood("thinking");
    wake.current?.pause();
    stopSpeaking();
    const q = new SpeakQueue(() => setState("speaking"));
    queue.current = q;
    if (wake.current?.active) watchBargeIn(() => { stopSpeaking(); listen(); }).then((st) => (stopBargeIn.current = st)).catch(() => {});
    let shown = "", pending = "", spoken = 0;
    const show = (t: string) => setLines((l) => [...l.slice(0, -1), { who: "ruby", text: t }]);
    // speak whole sentences; the first one may be short so she starts sooner
    const flush = (all = false) => {
      // end of each complete sentence (or line) in what has arrived so far
      const ends = [...pending.matchAll(/[.!?।]+["')\]]*\s+|\n+/g)].map((m) => m.index! + m[0].length);
      const cut = ends.reverse().find((e) => e >= (spoken ? 60 : 18));
      if (cut) { q.push(unlinked(plain(pending.slice(0, cut)))); pending = pending.slice(cut); spoken++; }
      if (all && pending.trim()) { q.push(unlinked(plain(pending))); pending = ""; }
    };
    try {
      const res = await fetch("/api/chat", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text, stream: true, image: cam.current?.snapshot(), tz: Intl.DateTimeFormat().resolvedOptions().timeZone }),
      });
      if (!res.ok || !res.body) throw new Error((await res.json().catch(() => ({}))).error || `error ${res.status}`);
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "", final: any = null;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let nl;
        while ((nl = buf.indexOf("\n")) >= 0) {
          const msg = JSON.parse(buf.slice(0, nl));
          buf = buf.slice(nl + 1);
          if (msg.error) throw new Error(msg.error);
          if (msg.mood) setMood(msg.mood);
          if (msg.text) { shown += msg.text; pending += msg.text; show(plain(shown)); flush(); }
          if (msg.done) final = msg;
        }
      }
      if (!final) throw new Error("the reply was cut off");
      setMood(final.mood || "calm");
      // not streamed (offline brain): show and speak the whole reply now
      if (!shown.trim()) { pending = final.reply; shown = final.reply; }
      show(plain(shown) + (final.provider === "ollama" ? " (offline brain)" : ""));
      // finished while you were in another app: tell you
      notifyIfAway(plain(shown), "reply");
      flush(true);
      q.end();
      await q.done;
    } catch (e) {
      q.stop();
      const m = (e as Error).message;
      show(/429|rate limit/i.test(m) ? "I'm a bit busy right now (free usage limit). Give me a minute and ask again." : `Error: ${m.slice(0, 200)}`);
      setMood("concerned");
    }
    if (queue.current === q) queue.current = null;
    afterSpeaking();
    // conversation mode: carry on listening after a spoken exchange
    if (talkRef.current && voiceTurn) setTimeout(() => { if (stateRef.current === "idle") listen(); }, 350);
    setState((st) => (st === "thinking" ? "idle" : st));
  };

  // ---------- listening ----------
  const browserListen = () => {
    const w = window as any;
    const SR = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!SR) { say("I couldn't use the microphone here. You can still type."); return setState("idle"); }
    const r = new SR();
    r.lang = navigator.language || "en-US";
    r.onstart = () => setState("listening");
    r.onresult = (e: any) => send(e.results[0][0].transcript);
    r.onend = () => { setState((s) => (s === "listening" ? "idle" : s)); wake.current?.resume(); };
    r.start();
  };

  const listen = async () => {
    if (stateRef.current === "listening") return cancelRecording();
    audioCtx();
    stopSpeaking();
    wake.current?.pause();
    setState("listening");
    try {
      const text = await recordSpeech((v) => (micLevelRef.current = v));
      if (text && talkRef.current && /^(that'?s all|that is all|stop( listening)?|bye|goodbye|nothing|no thanks?|ok(ay)? thanks?)[.!]?$/i.test(text.trim())) {
        setTalkOn(false);
        say("Okay, I'll stop listening.");
        setState("idle");
        wake.current?.resume();
        return;
      }
      if (text) { fromVoice.current = true; return send(text); }
      setState("idle");
      wake.current?.resume();
    } catch (e) {
      if ((e as Error).name === "NotAllowedError") { say("Microphone permission was refused."); setState("idle"); return; }
      browserListen(); // Whisper unavailable: fall back to the browser
    }
  };

  // ---------- wake word ----------
  const toggleWake = () => {
    if (wake.current?.active) { wake.current.stop(); setWakeOn(false); return; }
    audioCtx();
    wake.current = new Wake(
      (rest) => { if (rest.length > 2) { fromVoice.current = true; send(rest); } else listen(); },
      (m) => { say(m); setWakeOn(false); },
    );
    wake.current.start();
    setWakeOn(true);
    say('Say "Hey Ruby" any time.');
  };
  useEffect(() => () => wake.current?.stop(), []);

  // ---------- documents ----------
  const upload = async (files: FileList | null) => {
    for (const file of Array.from(files || [])) {
      say(`Reading ${file.name}…`);
      const form = new FormData();
      form.append("file", file);
      const res = await fetch("/api/docs", { method: "POST", body: form }).catch(() => null);
      const d = await res?.json().catch(() => null);
      say(res?.ok ? `Got it. I've read ${file.name} — ask me anything about it.` : `Couldn't read ${file.name}: ${d?.error || "upload failed"}`);
    }
    if (fileInput.current) fileInput.current.value = "";
  };

  // ---------- presence (face) ----------
  useEffect(() => {
    try { if (localStorage.getItem("ruby-presence") === "1") setPresenceOn(true); } catch {}
    fetch("/api/face").then((r) => r.json()).then((d) => setFaceEnrolled(!!d.enrolled)).catch(() => {});
  }, []);
  const togglePresence = () => {
    const next = !presenceOn;
    setPresenceOn(next);
    try { localStorage.setItem("ruby-presence", next ? "1" : "0"); } catch {}
    if (next) { setCamOn(true); if (faceEnrolled === false) say("Look at the camera and press ENROLL FACE, so I can recognise you."); }
  };
  useEffect(() => {
    if (!presenceOn) return;
    setCamOn(true);
    let stop = false, busy = false;
    const id = setInterval(async () => {
      const v = cam.current?.video();
      if (stop || busy || !v || document.hidden) return;
      busy = true;
      try {
        const { describe } = await import("@/lib/faceClient");
        const d = await describe(v);
        if (d) {
          const r = await (await fetch("/api/presence", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ descriptor: d }) })).json();
          if (r.greet && stateRef.current === "idle") { say(r.greet); speak(r.greet); }
        }
      } catch {} finally { busy = false; }
    }, 2500);
    return () => { stop = true; clearInterval(id); };
  }, [presenceOn]);
  const enrollFace = async () => {
    const v = cam.current?.video();
    if (!v) return say("Turn the camera on first.");
    say("Look at the camera... hold still.");
    const { describe } = await import("@/lib/faceClient");
    const looks: number[][] = [];
    for (let k = 0; k < 12 && looks.length < 6; k++) {
      const d = await describe(v).catch(() => null);
      if (d) looks.push(d);
      await new Promise((r) => setTimeout(r, 450));
    }
    const res = await fetch("/api/face", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ descriptors: looks }) }).catch(() => null);
    const d = await res?.json().catch(() => null);
    if (res?.ok) { setFaceEnrolled(true); say("Got it, I'll recognise you now. Sending, posting and PC control now need you here, or your PIN."); }
    else say(`I couldn't save your face: ${d?.error || "try again with more light"}.`);
  };

  // ---------- gestures ----------
  const stopAll = () => {
    stopSpeaking();
    cancelRecording();
    setState("idle");
  };
  const onGesture = (g: Gesture) => {
    if (g === "Open_Palm" && stateRef.current !== "listening") listen();
    else if (g === "Closed_Fist") stopAll();
    else if (g === "Victory") toggleView();
    else if (g === "Thumb_Up" && stateRef.current === "idle") send("yes");
  };
  const onCamError = useCallback((m: string) => { setCamOn(false); say(m); }, []);

  return (
    <>
      <RubyVisualBoundary key={view}>
      {view === "hud" ? (
        <MiraHud state={state} onTap={listen} />
      ) : (
        <>
          <div aria-hidden="true" style={{ position: "fixed", inset: 0, zIndex: 0, background: "radial-gradient(ellipse 80% 70% at 50% 40%, #04101f 0%, #020812 55%, #01040a 100%)" }} />
          <div style={{ position: "fixed", inset: 0, zIndex: 10 }}>
            <RubyBust3D state={state} mood={mood} />
          </div>
          <div className="ruby-status">STATUS: {state === "thinking" ? "PROCESSING" : state.toUpperCase()}{wakeOn && state === "idle" ? " · SAY “HEY RUBY”" : ""}</div>
        </>
      )}
      </RubyVisualBoundary>

      <button type="button" className="dial-pill ruby-view-pill" onClick={toggleView}>
        {view === "figure" ? "Show HUD" : "Show Ruby"}
      </button>

      <RubyCamera ref={cam} on={camOn} onGesture={onGesture} onError={onCamError} />
      <input ref={fileInput} type="file" accept=".pdf,.docx,.txt,.md,.csv" multiple hidden onChange={(e) => upload(e.target.files)} />

      <div className={`ruby-chat${chatOpen ? "" : " closed"}`}>
        <div className="ruby-chat-head">
          <span>CONVERSATION</span>
          <button type="button" onClick={() => setChatOpen((o) => !o)} aria-expanded={chatOpen}>{chatOpen ? "HIDE ▾" : "SHOW ▴"}</button>
        </div>
        <div className="ruby-lines" aria-live="polite" ref={linesRef} hidden={!chatOpen}>
          {lines.slice(-40).map((l, i) => (
            <div key={i} className={l.who === "you" ? "you" : "ruby"}>
              <b>{l.who === "you" ? "YOU" : "RUBY"}</b> <Linked text={l.text} />
            </div>
          ))}
        </div>
        <form onSubmit={(e) => { e.preventDefault(); send(input); }}>
          <input value={input} onChange={(e) => setInput(e.target.value)} placeholder="Talk to Ruby…" aria-label="Message Ruby" />
          <button type="button" onClick={listen} aria-label="Speak to Ruby" className={state === "listening" ? "on" : ""}>MIC</button>
          <button type="submit">SEND</button>
        </form>
        <div className="ruby-tools">
          {pcStatus && <span role="status" style={{ fontSize: "0.875rem", color: pcStatus === "connected" ? "#80e7be" : "#c2d8e5", padding: "6px 8px" }}>{pcStatus === "connected" ? "PC CONNECTED" : pcStatus === "setup" ? "PC SETUP NEEDED" : "PC OFFLINE"}</span>}
          <button type="button" onClick={toggleWake} className={wakeOn ? "on" : ""} aria-pressed={wakeOn}>WAKE WORD</button>
          <button type="button" onClick={togglePresence} className={presenceOn ? "on" : ""} aria-pressed={presenceOn} title="Recognise me with the camera">PRESENCE</button>
          {presenceOn && faceEnrolled === false && <button type="button" onClick={enrollFace}>ENROLL FACE</button>}
          <button type="button" onClick={() => setTalkOn((t) => !t)} className={talkOn ? "on" : ""} aria-pressed={talkOn} title="Keep talking back and forth without pressing MIC each time">TALK MODE</button>
          <button type="button" onClick={() => setCamOn((c) => !c)} className={camOn ? "on" : ""} aria-pressed={camOn}>CAMERA</button>
          <button type="button" onClick={() => fileInput.current?.click()}>DOCUMENTS</button>
          <select value={translateTo} onChange={(e) => setTranslateTo(e.target.value)} aria-label="Translator mode" className={translateTo ? "on" : ""}>
            <option value="">TRANSLATE: OFF</option>
            {LANGS.map((l) => <option key={l} value={l}>TO {l.toUpperCase()}</option>)}
          </select>
          {state === "speaking" && <button type="button" onClick={stopAll}>STOP</button>}
        </div>
      </div>
    </>
  );
}
