"use client";

// RubyHumanoid - Ruby's face: a bust drawn from glowing contour rings, long
// flowing hair and a faceted ruby gem at the heart. Original Ruby artwork.
//   assemble  - on load the rings rise from the chest up to the crown
//   idle      - slow breathing, gentle sway, the gem beats like a heart
//   listening - the figure leans in, the rings brighten, mic level ripples inward
//   thinking  - a gold scan band sweeps up and down the body
//   speaking  - voice level sends ripples out from the throat and pumps the gem
// Voice level comes from lib/voiceEnergy (output while speaking, input while listening).

import { useEffect, useRef } from "react";
import { getVoiceEnergy } from "../lib/voiceEnergy";

const RUBY = [224, 17, 95];
const ROSE = [255, 120, 160];
const GOLD = [255, 196, 110];

const smooth = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// Half-width (x) and half-depth (z) of the body at height y (-1 crown .. 1 chest bottom).
function profile(y) {
  let w;
  if (y < -0.34) {
    // head: round cranium, cheekbones, then a soft jaw to the chin
    const u = (y + 1) / 0.66;
    w = u < 0.5 ? 0.215 * Math.sqrt(Math.max(0, 1 - Math.pow((0.5 - u) / 0.5, 2)))
                : 0.215 - 0.09 * Math.pow(smooth(0.5, 1, u), 1.6);
    return [w, w * 1.15];
  }
  if (y < -0.2) { w = 0.118 + 0.006 * smooth(-0.34, -0.2, y); return [w, w * 1.05]; }          // neck
  if (y < 0.08) { w = 0.124 + 0.34 * Math.pow((y + 0.2) / 0.28, 0.62); return [w, 0.11 + 0.06 * smooth(-0.2, 0.08, y)]; } // trapezius slope
  if (y < 0.26) { w = 0.464 + 0.07 * Math.sin(((y - 0.08) / 0.18) * Math.PI / 2); return [w, 0.17]; } // shoulder cap
  return [0.534 - 0.03 * (y - 0.26), 0.17];                                                     // arms + chest
}

const RINGS = 78;
const SEG = 96;

function buildHair() {
  const strands = [];
  for (let i = 0; i < 70; i++) {
    const side = i % 2 ? 1 : -1;
    const a = Math.random();
    // root on the crown, flowing down behind the shoulders
    strands.push({
      x0: side * (0.04 + a * 0.15), y0: -0.98 + a * 0.1,
      x1: side * (0.235 + a * 0.05), y1: -0.66 + a * 0.08,
      x2: side * (0.21 + a * 0.16), y2: 0.0 + Math.random() * 0.4,
      phase: Math.random() * 6.28, z: -0.12 - Math.random() * 0.1,
    });
  }
  return strands;
}

export default function RubyHumanoid({ state = "idle" }) {
  const canvas = useRef(null);
  const stateRef = useRef(state);
  stateRef.current = state;

  useEffect(() => {
    const c = canvas.current;
    const ctx = c.getContext("2d");
    const hair = buildHair();
    const dust = Array.from({ length: 520 }, () => ({
      y: Math.random() * 2 - 1, a: Math.random() * 6.28, r: 0.3 + Math.random() * 0.9,
      s: 0.2 + Math.random() * 0.8, gold: Math.random() < 0.25,
    }));
    const born = performance.now();
    let raf = 0, lean = 0, scan = 0, energy = 0, bright = 0;

    const frame = (now) => {
      const t = now / 1000;
      const age = (now - born) / 1000;
      const st = stateRef.current;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const W = c.clientWidth, H = c.clientHeight;
      if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) { c.width = Math.round(W * dpr); c.height = Math.round(H * dpr); }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, W, H);

      const raw = st === "speaking" ? getVoiceEnergy("output") : st === "listening" ? getVoiceEnergy("input") : 0;
      energy += (raw - energy) * 0.3;
      lean += ((st === "listening" ? 1 : 0) - lean) * 0.05;
      bright += ((st === "idle" ? 0 : 1) - bright) * 0.05;
      const build = smooth(0, 3.2, age); // assembly 0..1

      const S = Math.min(W * 0.85, H) * 0.44;
      const cx = W / 2, cy = H * 0.55;
      const breathe = Math.sin(t * 1.3) * 0.006;
      const yaw = Math.sin(t * 0.23) * 0.22 + lean * 0.1;
      const pitch = 0.18 + lean * 0.06;
      const cosY = Math.cos(yaw), sinY = Math.sin(yaw);

      // perspective projection of a body-space point
      const P = (x, y, z) => {
        const xr = x * cosY + z * sinY, zr = -x * sinY + z * cosY;
        const yr = y + zr * pitch * (y < -0.2 ? 1 + lean * 0.3 : 0.4);
        const k = 1 / (1 - zr * 0.25);
        return [cx + xr * S * k, cy + yr * S * k, zr];
      };

      if (st === "thinking") scan = (Math.sin(t * 1.6) + 1) / 2; // 0..1 up/down

      ctx.globalCompositeOperation = "lighter";
      ctx.lineCap = "round";

      // hair (behind the head)
      for (const h of hair) {
        const vis = smooth(0.25, 0.9, build);
        if (!vis) continue;
        const sway = Math.sin(t * 0.8 + h.phase) * 0.02 + energy * 0.015 * Math.sin(t * 9 + h.phase);
        ctx.beginPath();
        for (let i = 0; i <= 24; i++) {
          const u = i / 24, v = 1 - u;
          const x = v * v * h.x0 + 2 * v * u * h.x1 + u * u * (h.x2 + sway * u * 3);
          const y = v * v * h.y0 + 2 * v * u * h.y1 + u * u * h.y2;
          const [px, py] = P(x, y + breathe, h.z);
          i ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
        }
        ctx.strokeStyle = `rgba(${ROSE},${0.12 * vis + bright * 0.05})`;
        ctx.lineWidth = 0.8;
        ctx.stroke();
      }

      // contour rings, crown to chest
      for (let r = 0; r < RINGS; r++) {
        const y0 = -1 + (r / (RINGS - 1)) * 1.93;
        const reveal = smooth(1 - (r / RINGS) - 0.15, 1 - (r / RINGS), build * 1.15); // chest first, crown last
        if (reveal <= 0) continue;
        let [w, d] = profile(y0);
        if (w < 0.004) continue;
        // speaking ripples travel out from the throat; listening ripples travel in
        const dist = Math.abs(y0 + 0.2);
        const wave = Math.sin(dist * 22 - t * (st === "listening" ? -7 : 9)) * energy * 0.035 * Math.exp(-dist * 2.2);
        w *= 1 + breathe * 2 + wave; d *= 1 + wave;
        const y = y0 + breathe * (y0 > 0 ? 3 : 1);
        const band = st === "thinking" ? Math.exp(-Math.pow((y0 + 0.97) / 1.9 - (1 - scan), 2) * 220) : 0;
        const fade = 1 - smooth(0.4, 0.88, y0);

        // front half bright, back half faint, so the body reads as solid glass
        for (const front of [false, true]) {
          ctx.beginPath();
          for (let i = 0; i <= SEG / 2; i++) {
            const a = (front ? 0 : Math.PI) + (i / (SEG / 2)) * Math.PI;
            const [px, py] = P(Math.cos(a) * w, y, Math.sin(a) * d * (front ? 1 : -1) * -1);
            i ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
          }
          const base = (front ? 0.5 : 0.1) * reveal * fade * (0.75 + bright * 0.35 + energy * 0.4);
          const col = band > 0.05 ? GOLD.map((g, k) => Math.round(g * band + RUBY[k] * (1 - band))) : r % 6 === 0 ? ROSE : RUBY;
          ctx.strokeStyle = `rgba(${col},${Math.min(1, base + band * 0.6)})`;
          ctx.lineWidth = front ? 1.1 + band * 1.4 : 0.6;
          ctx.stroke();
        }
      }

      // silhouette rim light (two open sides, fading toward the chest)
      ctx.shadowColor = `rgb(${RUBY})`; ctx.shadowBlur = 16;
      for (const side of [-1, 1]) {
        for (let i = 0; i < 60; i++) {
          const ya = -1 + (i / 60) * 1.6, yb = -1 + ((i + 1) / 60) * 1.6;
          const [a1, a2] = P(side * profile(ya)[0] * (1 + breathe * 2), ya + breathe, 0);
          const [b1, b2] = P(side * profile(yb)[0] * (1 + breathe * 2), yb + breathe, 0);
          ctx.beginPath(); ctx.moveTo(a1, a2); ctx.lineTo(b1, b2);
          ctx.strokeStyle = `rgba(${ROSE},${0.6 * smooth(0.5, 1, build) * (1 - smooth(0.25, 0.6, ya))})`;
          ctx.lineWidth = 1.5;
          ctx.stroke();
        }
      }
      ctx.shadowBlur = 0;

      // ruby gem at the heart: beats when idle, pumps with the voice
      const beat = Math.pow(Math.max(0, Math.sin(t * 2.4)), 12) * 0.25;
      const gem = smooth(0.6, 1, build) * (0.8 + beat + energy * 0.9 + bright * 0.2);
      const [gx, gy] = P(0, 0.24, 0.17);
      const gr = S * 0.055 * (1 + energy * 0.25);
      const glow = ctx.createRadialGradient(gx, gy, 0, gx, gy, gr * 6);
      glow.addColorStop(0, `rgba(90, 200, 255,${0.55 * gem})`);
      glow.addColorStop(0.3, `rgba(${RUBY},${0.25 * gem})`);
      glow.addColorStop(1, "rgba(0,0,0,0)");
      ctx.fillStyle = glow;
      ctx.fillRect(gx - gr * 6, gy - gr * 6, gr * 12, gr * 12);
      const facets = 6, spin = t * 0.4;
      for (let f = 0; f < facets; f++) {
        const a0 = spin + (f / facets) * 6.283, a1 = spin + ((f + 1) / facets) * 6.283;
        ctx.beginPath();
        ctx.moveTo(gx, gy);
        ctx.lineTo(gx + Math.cos(a0) * gr, gy + Math.sin(a0) * gr * 1.2);
        ctx.lineTo(gx + Math.cos(a1) * gr, gy + Math.sin(a1) * gr * 1.2);
        ctx.closePath();
        ctx.fillStyle = `rgba(${f % 2 ? ROSE : RUBY},${0.35 * gem})`;
        ctx.fill();
        ctx.strokeStyle = `rgba(${GOLD},${0.5 * gem})`;
        ctx.lineWidth = 0.7;
        ctx.stroke();
      }

      // gold veins from the gem up into the throat
      for (let v = 0; v < 5; v++) {
        ctx.beginPath();
        for (let i = 0; i <= 20; i++) {
          const u = i / 20;
          const x = (v - 2) * 0.03 * (1 - u) + Math.sin(u * 9 + v + t * 0.6) * 0.012;
          const [px, py] = P(x, 0.24 - u * 0.48, 0.12 - u * 0.02);
          i ? ctx.lineTo(px, py) : ctx.moveTo(px, py);
        }
        ctx.strokeStyle = `rgba(${GOLD},${(0.18 + energy * 0.4 + bright * 0.1) * smooth(0.7, 1, build)})`;
        ctx.lineWidth = 0.9;
        ctx.stroke();
      }

      // star dust orbiting the figure, gathering in during assembly
      for (const p of dust) {
        p.a += 0.002 * p.s * (1 + energy * 3 + bright);
        const pull = 1 + (1 - build) * 2.5;
        const [px, py, z] = P(Math.cos(p.a) * p.r * pull, p.y * pull - 0.1, Math.sin(p.a) * p.r * 0.5);
        const al = (0.15 + 0.35 * p.s) * (z > 0 ? 1 : 0.4);
        ctx.fillStyle = `rgba(${p.gold ? GOLD : ROSE},${al})`;
        ctx.fillRect(px, py, 1.3, 1.3);
      }

      // bloom: a blurred copy of the frame added on top
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.filter = `blur(${Math.round(7 * dpr)}px)`;
      ctx.globalAlpha = 0.9 + energy * 0.5;
      ctx.drawImage(c, 0, 0);
      ctx.filter = "none";
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = "source-over";
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, []);

  return <canvas ref={canvas} role="img" aria-label={`Ruby, ${state}`} style={{ width: "100%", height: "100%", display: "block" }} />;
}
