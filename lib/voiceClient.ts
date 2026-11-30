// Ruby's voice in the browser:
//   playTTS        natural voice (Groq Orpheus via /api/tts), with the real audio
//                  level exposed for the visuals; returns false if unavailable
//   recordSpeech   records until you stop talking, then Whisper (/api/stt) turns it into text
//   Wake           "Hey Ruby" wake word (browser speech recognition, always listening)
//   watchBargeIn   notices you talking over Ruby so she can stop and listen

let ctx: AudioContext | null = null;
export function audioCtx() {
  ctx ??= new AudioContext();
  if (ctx.state === "suspended") ctx.resume().catch(() => {});
  return ctx;
}

const rms = (a: AnalyserNode, buf: Float32Array<ArrayBuffer>) => {
  a.getFloatTimeDomainData(buf);
  let s = 0;
  for (let i = 0; i < buf.length; i++) s += buf[i] * buf[i];
  return Math.sqrt(s / buf.length);
};

// ---------- speaking ----------
let outLevel: number | null = null;
export const outputLevel = () => outLevel;
let stopCurrent: (() => void) | null = null;
let ttsUnavailable = false;

function chunks(text: string, max = 380) {
  const out: string[] = [];
  let cur = "";
  for (const s of text.match(/[^.!?]+[.!?]*\s*/g) ?? [text]) {
    if ((cur + s).length > max && cur) { out.push(cur.trim()); cur = ""; }
    cur += s;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

async function fetchAudio(text: string): Promise<AudioBuffer | null> {
  const res = await fetch("/api/tts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text }) }).catch(() => null);
  if (!res?.ok) {
    if (res?.status === 503) ttsUnavailable = true;
    return null;
  }
  return audioCtx().decodeAudioData(await res.arrayBuffer());
}

export async function playTTS(text: string, onStart: () => void): Promise<boolean> {
  if (ttsUnavailable || !text) return false;
  stopTTS();
  const parts = chunks(text);
  let stopped = false;
  let next = fetchAudio(parts[0]);
  const first = await next;
  if (!first) return false;
  const ac = audioCtx();
  const analyser = ac.createAnalyser();
  analyser.fftSize = 1024;
  analyser.connect(ac.destination);
  const buf = new Float32Array(analyser.fftSize);
  let raf = 0;
  const meter = () => { outLevel = Math.min(1, rms(analyser, buf) * 5); raf = requestAnimationFrame(meter); };
  let src: AudioBufferSourceNode | null = null;
  stopCurrent = () => { stopped = true; try { src?.stop(); } catch {} };
  onStart();
  meter();
  try {
    for (let i = 0; i < parts.length && !stopped; i++) {
      const audio = i === 0 ? first : await next;
      if (i + 1 < parts.length) next = fetchAudio(parts[i + 1]); // fetch ahead while this part plays
      if (!audio || stopped) break;
      src = ac.createBufferSource();
      src.buffer = audio;
      src.connect(analyser);
      await new Promise<void>((r) => { src!.onended = () => r(); src!.start(); });
    }
  } finally {
    cancelAnimationFrame(raf);
    outLevel = null;
    stopCurrent = null;
    analyser.disconnect();
  }
  return true;
}

export function stopTTS() {
  stopCurrent?.();
}

// ---------- listening (Whisper) ----------
let cancelRec: (() => void) | null = null;
export const cancelRecording = () => cancelRec?.();

export async function recordSpeech(onLevel: (v: number) => void, { maxMs = 15000, silenceMs = 1100, noSpeechMs = 7000 } = {}): Promise<string | null> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  const ac = audioCtx();
  const srcNode = ac.createMediaStreamSource(stream);
  const analyser = ac.createAnalyser();
  analyser.fftSize = 1024;
  srcNode.connect(analyser);
  const buf = new Float32Array(analyser.fftSize);
  const mime = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg"].find((m) => MediaRecorder.isTypeSupported(m)) || "";
  const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
  const parts: Blob[] = [];
  rec.ondataavailable = (e) => e.data.size && parts.push(e.data);

  const started = performance.now();
  let noise = 0.006, heard = false, lastLoud = started, cancelled = false;
  const done = new Promise<void>((resolve) => {
    rec.onstop = () => resolve();
    cancelRec = () => { cancelled = true; if (rec.state !== "inactive") rec.stop(); };
    const tick = () => {
      if (rec.state === "inactive") return;
      const now = performance.now(), v = rms(analyser, buf);
      onLevel(Math.min(1, v * 8));
      if (!heard && now - started < 400) noise = Math.max(noise, v); // learn the room's noise
      const loud = v > Math.max(0.014, noise * 2.2);
      if (loud) { heard = true; lastLoud = now; }
      if ((heard && now - lastLoud > silenceMs) || now - started > maxMs || (!heard && now - started > noSpeechMs)) rec.stop();
      else requestAnimationFrame(tick);
    };
    rec.start(250);
    requestAnimationFrame(tick);
  });
  await done;
  cancelRec = null;
  stream.getTracks().forEach((t) => t.stop());
  srcNode.disconnect();
  onLevel(0);
  if (cancelled || !heard) return null;
  const blob = new Blob(parts, { type: rec.mimeType || "audio/webm" });
  const res = await fetch("/api/stt", { method: "POST", headers: { "Content-Type": blob.type }, body: blob });
  if (!res.ok) throw new Error("speech-to-text unavailable");
  return ((await res.json()).text || "").trim();
}

// ---------- "Hey Ruby" ----------
const WAKE_RE = /\b(?:hey|hi|hello|ok|okay)?[\s,]*(?:ruby|rubi|rubie|roobie|ruby's)\b[\s,.!?]*(.*)$/i;

export class Wake {
  private rec: any = null;
  private on = false;
  private paused = false;
  constructor(private onWake: (rest: string) => void, private onError: (m: string) => void) {}

  start() {
    const w = window as any;
    const SR = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!SR) return this.onError("The wake word needs Chrome or Edge.");
    this.on = true;
    this.paused = false;
    this.run(SR);
  }
  private run(SR: any) {
    if (!this.on || this.paused) return;
    const r = new SR();
    r.continuous = true;
    r.interimResults = false;
    r.lang = navigator.language || "en-US";
    r.onresult = (e: any) => {
      const said = e.results[e.results.length - 1][0].transcript as string;
      const m = said.match(WAKE_RE);
      if (m) { this.pause(); this.onWake(m[1].trim()); }
    };
    r.onerror = (e: any) => {
      if (e.error === "not-allowed" || e.error === "service-not-allowed") { this.on = false; this.onError("Microphone permission is needed for the wake word."); }
    };
    r.onend = () => { if (this.rec === r) setTimeout(() => this.run(SR), 250); };
    this.rec = r;
    try { r.start(); } catch {}
  }
  pause() {
    this.paused = true;
    const r = this.rec;
    this.rec = null;
    try { r?.stop(); } catch {}
  }
  resume() {
    if (!this.on || !this.paused) return;
    this.paused = false;
    const w = window as any;
    this.run(w.SpeechRecognition || w.webkitSpeechRecognition);
  }
  stop() {
    this.on = false;
    this.pause();
  }
  get active() { return this.on; }
}

// ---------- talking over Ruby ----------
export async function watchBargeIn(onInterrupt: () => void): Promise<() => void> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
  const ac = audioCtx();
  const src = ac.createMediaStreamSource(stream);
  const analyser = ac.createAnalyser();
  analyser.fftSize = 1024;
  src.connect(analyser);
  const buf = new Float32Array(analyser.fftSize);
  let raf = 0, loudSince = 0, done = false;
  const stop = () => { done = true; cancelAnimationFrame(raf); src.disconnect(); stream.getTracks().forEach((t) => t.stop()); };
  const start = performance.now();
  const tick = () => {
    if (done) return;
    const now = performance.now(), v = rms(analyser, buf);
    // ignore the first moment (speaker echo settling); then sustained loud voice = interrupt
    if (now - start > 600 && v > 0.05) {
      loudSince ||= now;
      if (now - loudSince > 280) { stop(); onInterrupt(); return; }
    } else loudSince = 0;
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
  return stop;
}

// ---------- speaking while the reply is still being written ----------
// Sentences are pushed in as they arrive; each is voiced in order, the next one
// fetched while the current one plays. Indian-language (and other non-Latin)
// text goes to the browser's voice for that language, since Orpheus is English.
const SCRIPTS: [RegExp, string][] = [
  [/[ऀ-ॿ]/, "hi-IN"], [/[ఀ-౿]/, "te-IN"], [/[஀-௿]/, "ta-IN"], [/[ಀ-೿]/, "kn-IN"],
  [/[ഀ-ൿ]/, "ml-IN"], [/[ঀ-৿]/, "bn-IN"], [/[઀-૿]/, "gu-IN"], [/[਀-੿]/, "pa-IN"],
  [/[؀-ۿ]/, "ar"], [/[぀-ヿ]/, "ja-JP"], [/[一-鿿]/, "zh-CN"], [/[가-힯]/, "ko-KR"],
];
export const scriptLang = (t: string) => SCRIPTS.find(([re]) => re.test(t))?.[1] ?? null;

export function browserVoice(lang: string) {
  const voices = speechSynthesis.getVoices();
  const short = lang.slice(0, 2);
  const pool = voices.filter((v) => v.lang.replace("_", "-").startsWith(short));
  if (!pool.length) return null;
  return (
    pool.find((v) => /natural|online/i.test(v.name) && /female|aria|jenny|emma|ava|sonia|libby|swara|shruti|neerja|kalpana|heera/i.test(v.name)) ||
    pool.find((v) => /natural|online|google/i.test(v.name)) ||
    pool[0]
  );
}

let keepAlive: SpeechSynthesisUtterance | null = null; // Chrome drops utterances it garbage-collects
export function speakBrowser(text: string, lang: string): Promise<void> {
  return new Promise((resolve) => {
    if (!("speechSynthesis" in window)) return resolve();
    const u = new SpeechSynthesisUtterance(text);
    const v = browserVoice(lang);
    if (v) u.voice = v;
    u.lang = v?.lang ?? lang;
    u.rate = 1.02;
    u.onend = u.onerror = () => resolve();
    keepAlive = u;
    speechSynthesis.speak(u);
  });
}

type Item = { text: string; lang: string | null; audio?: Promise<AudioBuffer | null> };

export class SpeakQueue {
  private items: Item[] = [];
  private ended = false;
  private stopped = false;
  private wakeUp: (() => void) | null = null;
  private started = false;
  readonly done: Promise<void>;

  constructor(private onStart: () => void, private defaultLang = navigator.language || "en-US") {
    this.done = this.run();
  }

  push(text: string) {
    text = text.trim();
    if (!text || this.stopped) return;
    const lang = scriptLang(text);
    const item: Item = { text, lang };
    // fetch the natural voice right away, so it is ready when its turn comes
    if (!lang && !ttsUnavailable) item.audio = fetchAudio(text).catch(() => null);
    this.items.push(item);
    this.wakeUp?.();
  }
  end() { this.ended = true; this.wakeUp?.(); }
  stop() {
    this.stopped = true;
    stopCurrent?.();
    if ("speechSynthesis" in window) speechSynthesis.cancel();
    this.wakeUp?.();
  }

  private async run() {
    const ac = audioCtx();
    const analyser = ac.createAnalyser();
    analyser.fftSize = 1024;
    analyser.connect(ac.destination);
    const buf = new Float32Array(analyser.fftSize);
    let raf = 0;
    const meter = () => { outLevel = Math.min(1, rms(analyser, buf) * 5); raf = requestAnimationFrame(meter); };
    try {
      for (;;) {
        if (this.stopped) break;
        const item = this.items.shift();
        if (!item) {
          if (this.ended) break;
          await new Promise<void>((r) => (this.wakeUp = r));
          this.wakeUp = null;
          continue;
        }
        const audio = item.audio ? await item.audio : null;
        if (this.stopped) break;
        if (!this.started) { this.started = true; this.onStart(); }
        if (audio) {
          meter();
          const src = ac.createBufferSource();
          src.buffer = audio;
          src.connect(analyser);
          stopCurrent = () => { try { src.stop(); } catch {} };
          await new Promise<void>((r) => { src.onended = () => r(); src.start(); });
          cancelAnimationFrame(raf);
          outLevel = null;
        } else {
          await speakBrowser(item.text, item.lang ?? this.defaultLang);
        }
      }
    } finally {
      cancelAnimationFrame(raf);
      outLevel = null;
      stopCurrent = null;
      analyser.disconnect();
    }
  }
}
