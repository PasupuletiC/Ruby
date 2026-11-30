// More of Ruby's skills: exact maths, PC status, clipboard and locking the PC.
import { spawn } from "child_process";
import os from "os";
import type { Ctx } from "./skills";

type Out = { result: unknown; verified: boolean };
type Input = Record<string, any>;

const fn = (name: string, description: string, properties: Record<string, any>, required: string[] = []) => ({
  type: "function" as const,
  function: {
    name, description,
    parameters: {
      type: "object", required,
      properties: Object.fromEntries(Object.entries(properties).map(([k, v]) => [k, required.includes(k) ? v : { ...v, type: [v.type, "null"] }])),
    },
  },
});

export const skillTools3 = [
  fn("calculate", "Exact arithmetic. Always use this for any sum, percentage, conversion maths or money calculation instead of working it out yourself. Supports + - * / ^ ( ) and % (remainder; write percentages as 15/100*2400), sqrt, abs, round, floor, ceil, log (base 10), ln, sin, cos, tan (degrees), pi, e.",
    { expression: { type: "string" } }, ["expression"]),
  fn("system_status", "This PC's battery, CPU load, memory, disk space and uptime.", {}),
  fn("clipboard", "Read the PC clipboard, or write text to it so the user can paste it.",
    { action: { type: "string", enum: ["read", "write"] }, text: { type: "string" } }, ["action"]),
  fn("lock_pc", "Lock this PC (the user's session stays open). Only when the user asks.", {}),
];

// ---------- calculator: a small parser, never eval ----------
function calc(src: string): number {
  const s = src.toLowerCase().replace(/×/g, "*").replace(/÷/g, "/").replace(/,/g, "");
  let i = 0;
  const peek = () => { while (s[i] === " ") i++; return s[i]; };
  const fns: Record<string, (x: number) => number> = {
    sqrt: Math.sqrt, abs: Math.abs, round: Math.round, floor: Math.floor, ceil: Math.ceil, log: Math.log10, ln: Math.log,
    sin: (x) => Math.sin((x * Math.PI) / 180), cos: (x) => Math.cos((x * Math.PI) / 180), tan: (x) => Math.tan((x * Math.PI) / 180),
  };
  const atom = (): number => {
    const c = peek();
    if (c === "(") { i++; const v = sum(); if (peek() !== ")") throw new Error("missing )"); i++; return v; }
    if (c === "-") { i++; return -power(); }
    if (c === "+") { i++; return power(); }
    const num = /^\d*\.?\d+(e[+-]?\d+)?/.exec(s.slice(i));
    if (num) { i += num[0].length; return parseFloat(num[0]); }
    const word = /^[a-z]+/.exec(s.slice(i));
    if (word) {
      i += word[0].length;
      if (word[0] === "pi") return Math.PI;
      if (word[0] === "e") return Math.E;
      const f = fns[word[0]];
      if (!f) throw new Error(`unknown word ${word[0]}`);
      return f(atom());
    }
    throw new Error(`unexpected ${c ?? "end"}`);
  };
  const power = (): number => { const b = atom(); if (peek() === "^") { i++; return b ** power(); } return b; };
  const product = (): number => {
    let v = power();
    for (let c = peek(); c === "*" || c === "/" || c === "%"; c = peek()) {
      i++;
      const r = power();
      v = c === "*" ? v * r : c === "/" ? v / r : v % r;
    }
    return v;
  };
  const sum = (): number => {
    let v = product();
    for (let c = peek(); c === "+" || c === "-"; c = peek()) { i++; v = c === "+" ? v + product() : v - product(); }
    return v;
  };
  const v = sum();
  if (peek() !== undefined) throw new Error(`unexpected ${peek()}`);
  return v;
}

// ---------- PC ----------
// Fixed scripts only; text for the clipboard goes in on stdin, never inside the script.
function powershell(script: string, stdin?: string, timeout = 15000): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolve) => {
    if (process.platform !== "win32") return resolve({ ok: false, out: "Windows only" });
    const p = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script], { windowsHide: true });
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (out += d));
    const t = setTimeout(() => p.kill(), timeout);
    p.on("close", (code) => { clearTimeout(t); resolve({ ok: code === 0, out: out.trim() }); });
    p.on("error", () => resolve({ ok: false, out: "powershell failed to start" }));
    p.stdin.end(stdin ?? "", "utf8");
  });
}

async function systemStatus(): Promise<Out> {
  const r = await powershell(`$b=Get-CimInstance Win32_Battery; $c=(Get-CimInstance Win32_Processor | Measure-Object LoadPercentage -Average).Average; $d=Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3" | % { @{drive=$_.DeviceID; freeGB=[math]::Round($_.FreeSpace/1GB,1); sizeGB=[math]::Round($_.Size/1GB,1)} }; @{battery=if($b){@{percent=$b.EstimatedChargeRemaining; charging=($b.BatteryStatus -eq 2)}}else{$null}; cpuPercent=$c; disks=@($d)} | ConvertTo-Json -Depth 4 -Compress`);
  let pc: any = {};
  try { pc = JSON.parse(r.out); } catch {}
  const gb = (n: number) => Math.round((n / 1073741824) * 10) / 10;
  return {
    result: {
      ...pc,
      battery: pc.battery ?? "no battery (desktop PC)",
      memory: { usedGB: gb(os.totalmem() - os.freemem()), totalGB: gb(os.totalmem()) },
      uptimeHours: Math.round(os.uptime() / 360) / 10,
    },
    verified: r.ok,
  };
}

async function clipboard(action: string, text?: string): Promise<Out> {
  if (action === "read") {
    const r = await powershell("[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-Clipboard -Raw");
    return { result: { text: r.out.slice(0, 3000) || "(clipboard is empty)" }, verified: r.ok };
  }
  if (!text) return { result: { error: "text is required to write" }, verified: false };
  const w = await powershell("[Console]::InputEncoding=[Text.Encoding]::UTF8; Set-Clipboard -Value ([Console]::In.ReadToEnd())", text);
  const r = await powershell("[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-Clipboard -Raw");
  return { result: { written: text.length + " characters" }, verified: w.ok && r.out.trim() === text.trim() };
}

async function lockPc(): Promise<Out> {
  const r = await powershell("rundll32.exe user32.dll,LockWorkStation");
  return { result: { locked: r.ok }, verified: r.ok };
}

export async function runSkill3(name: string, i: Input, _ctx: Ctx): Promise<Out | null> {
  switch (name) {
    case "calculate": {
      try {
        const v = calc(String(i.expression));
        if (!Number.isFinite(v)) return { result: { error: "the result is not a finite number" }, verified: false };
        return { result: { expression: i.expression, result: Number(v.toPrecision(12)) }, verified: true };
      } catch (e) {
        return { result: { error: (e as Error).message }, verified: false };
      }
    }
    case "system_status": return systemStatus();
    case "clipboard": return clipboard(String(i.action), i.text || undefined);
    case "lock_pc": return lockPc();
    default: return null;
  }
}
