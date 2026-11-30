"use client";

// RubyBust3D - Ruby's figure: a 3D bust made of glowing contour lines, with a
// particle halo, light veins down the neck and particle mountains on both sides.
// Everything is generated in code (no artwork files):
//   - the body is a signed-distance shape (head, jaw, neck, shoulders); the
//     contour lines are horizontal slices of that shape
//   - the mountains are noise terrain drawn as points + a sparse line network,
//     with "rivers" traced downhill from the peaks
// States: idle (breathing), listening (rings brighten, ripples run inward),
// thinking (an accent scan band), speaking (voice waves run out along the lines).
// Voice level comes from lib/voiceEnergy.

import { useEffect, useRef, useState } from "react";
import { RubyVisualFallback } from "./RubyVisualBoundary";
import * as THREE from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { getVoiceEnergy } from "../lib/voiceEnergy";

// ---- colours: change these to re-theme Ruby ----
export const PALETTE = {
  blue: new THREE.Color("#18b4ff"),   // nano blue - rims, lines, particles
  deep: new THREE.Color("#0638a8"),   // shadow side of the lines
  accent: new THREE.Color("#ff2a6d"), // ruby - face glow, veins, rivers
};

// ---------- shape ----------
const smin = (a, b, k) => { const h = Math.max(k - Math.abs(a - b), 0) / k; return Math.min(a, b) - h * h * k * 0.25; };
const ell = (x, y, z, cx, cy, cz, rx, ry, rz) => {
  const qx = (x - cx) / rx, qy = (y - cy) / ry, qz = (z - cz) / rz;
  const k0 = Math.hypot(qx, qy, qz), k1 = Math.hypot(qx / rx, qy / ry, qz / rz);
  return k1 === 0 ? -Math.min(rx, ry, rz) : (k0 * (k0 - 1)) / k1;
};
const capsule = (x, y, z, ax, ay, az, bx, by, bz, r) => {
  const px = x - ax, py = y - ay, pz = z - az, dx = bx - ax, dy = by - ay, dz = bz - az;
  const h = Math.max(0, Math.min(1, (px * dx + py * dy + pz * dz) / (dx * dx + dy * dy + dz * dz)));
  return Math.hypot(px - dx * h, py - dy * h, pz - dz * h) - r;
};
function body(x, y, z) {
  const cranium = ell(x, y, z, 0, 1.58, -0.02, 0.35, 0.43, 0.41);
  const face = ell(x, y, z, 0, 1.32, 0.07, 0.29, 0.36, 0.33);
  const chin = ell(x, y, z, 0, 1.08, 0.1, 0.14, 0.12, 0.14);
  let head = smin(smin(cranium, face, 0.18), chin, 0.16);
  // brow ridge, cheekbones, nose, lips, ears
  head = smin(head, ell(x, y, z, 0, 1.47, 0.3, 0.2, 0.045, 0.07), 0.06);
  head = smin(head, ell(x, y, z, -0.15, 1.33, 0.27, 0.08, 0.05, 0.07), 0.07);
  head = smin(head, ell(x, y, z, 0.15, 1.33, 0.27, 0.08, 0.05, 0.07), 0.07);
  head = smin(head, capsule(x, y, z, 0, 1.43, 0.37, 0, 1.3, 0.43, 0.026), 0.05);
  head = smin(head, ell(x, y, z, 0, 1.28, 0.41, 0.045, 0.022, 0.03), 0.03);
  head = smin(head, ell(x, y, z, 0, 1.2, 0.385, 0.07, 0.018, 0.03), 0.025);
  head = smin(head, ell(x, y, z, 0, 1.165, 0.375, 0.06, 0.016, 0.03), 0.025);
  head = smin(head, ell(x, y, z, -0.345, 1.38, 0.0, 0.035, 0.09, 0.06), 0.04);
  head = smin(head, ell(x, y, z, 0.345, 1.38, 0.0, 0.035, 0.09, 0.06), 0.04);
  // eye sockets (carved in)
  for (const ex of [-0.12, 0.12]) head = -smin(-head, ell(x, y, z, ex, 1.4, 0.37, 0.075, 0.04, 0.05), 0.04);
  const neck = capsule(x, y, z, 0, 0.62, -0.03, 0, 1.2, 0.0, 0.165);
  const trapL = capsule(x, y, z, -0.1, 0.8, -0.05, -0.72, 0.42, -0.03, 0.13);
  const trapR = capsule(x, y, z, 0.1, 0.8, -0.05, 0.72, 0.42, -0.03, 0.13);
  const shoulderL = ell(x, y, z, -0.8, 0.26, -0.02, 0.26, 0.3, 0.25);
  const shoulderR = ell(x, y, z, 0.8, 0.26, -0.02, 0.26, 0.3, 0.25);
  const chest = ell(x, y, z, 0, -0.55, 0.02, 0.92, 1.0, 0.34);
  const armL = capsule(x, y, z, -0.84, 0.25, -0.03, -0.93, -0.7, -0.03, 0.21);
  const armR = capsule(x, y, z, 0.84, 0.25, -0.03, 0.93, -0.7, -0.03, 0.21);
  let torso = smin(smin(smin(smin(trapL, trapR, 0.1), chest, 0.35), smin(shoulderL, armL, 0.2), 0.22), smin(shoulderR, armR, 0.2), 0.22);
  return smin(head, smin(neck, torso, 0.32), 0.12);
}
function normal(x, y, z) {
  const e = 0.004;
  const n = new THREE.Vector3(
    body(x + e, y, z) - body(x - e, y, z),
    body(x, y + e, z) - body(x, y - e, z),
    body(x, y, z + e) - body(x, y, z - e));
  return n.normalize();
}
// distance from the body axis to the surface along angle a at height y
function radiusAt(y, a) {
  const c = Math.cos(a), s = Math.sin(a);
  if (body(0, y, 0) > 0) return null;
  let lo = 0, hi = 1.6;
  if (body(c * hi, y, s * hi) < 0) return null;
  for (let i = 0; i < 22; i++) { const m = (lo + hi) / 2; body(c * m, y, s * m) < 0 ? (lo = m) : (hi = m); }
  return (lo + hi) / 2;
}

// ---------- noise ----------
function hash(x, y) { const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return s - Math.floor(s); }
function vnoise(x, y) {
  const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  const a = hash(xi, yi), b = hash(xi + 1, yi), c = hash(xi, yi + 1), d = hash(xi + 1, yi + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
function ridged(x, y) {
  let f = 0, amp = 0.55, fr = 1;
  for (let o = 0; o < 5; o++) { f += (1 - Math.abs(vnoise(x * fr, y * fr) * 2 - 1)) ** 2 * amp; amp *= 0.5; fr *= 2.05; }
  return f;
}

// ---------- shaders ----------
// Lip sync: while Ruby speaks, the jaw and lower lip drop with the real loudness
// of her voice (uTalk), and the upper lip lifts a little. Only the mouth area of
// the face moves (lips at y ~1.17-1.2, chin ~1.08, front of the face z > 0.05).
const MOUTH = `
vec3 mouth(vec3 p, float talk){
  float front = smoothstep(0.26, 0.0, abs(p.x)) * smoothstep(0.05, 0.25, p.z);
  float jaw = smoothstep(1.195, 1.17, p.y) * smoothstep(0.93, 1.06, p.y) * front;
  float lip = smoothstep(1.17, 1.19, p.y) * smoothstep(1.25, 1.205, p.y) * front;
  p.y -= jaw * talk * 0.05;
  p.z -= jaw * talk * 0.012;
  p.y += lip * talk * 0.009;
  return p;
}`;
const LINE_VS = `
attribute vec3 nrm; attribute float tag;
uniform float uTime, uEnergy, uListen, uReveal, uScan, uThink, uTalk;
${MOUTH}
varying float vFacing; varying float vY; varying float vTag; varying float vFront; varying vec3 vPos;
void main(){
  vec3 p = mouth(position, uTalk);
  float d = abs(p.y - 1.0);
  float dir = uListen > 0.5 ? -1.0 : 1.0;
  p += nrm * sin(d * 18.0 - uTime * 8.0 * dir) * uEnergy * 0.025 * exp(-d * 1.2);
  p.y += sin(uTime * 1.3) * 0.006 * smoothstep(0.0, 1.8, p.y);
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  vec3 n = normalize(normalMatrix * nrm);
  vFacing = dot(n, normalize(-mv.xyz));
  vFront = nrm.z; vY = p.y; vTag = tag; vPos = p;
  gl_Position = projectionMatrix * mv;
}`;
const LINE_FS = `
uniform vec3 cBlue, cDeep, cAccent;
uniform float uTime, uEnergy, uReveal, uScan, uThink, uListen;
varying float vFacing; varying float vY; varying float vTag; varying float vFront; varying vec3 vPos;
void main(){
  if (vFacing < -0.05) discard;
  float reveal = 1.0 - smoothstep(uReveal - 0.25, uReveal, 2.2 - vY);
  if (reveal <= 0.0) discard;
  float rim = pow(1.0 - clamp(vFacing, 0.0, 1.0), 2.2);
  vec3 col = mix(cDeep * 0.55, cBlue, 0.25 + rim * 0.9);
  // warm core glow in the face
  float face = exp(-pow(length((vPos.xy - vec2(0.0, 1.36)) * vec2(4.2, 3.4)), 2.0)) * smoothstep(0.2, 0.8, vFacing);
  col = mix(col, cAccent, face * (0.7 + uEnergy * 0.3));
  float scan = exp(-pow((vY - uScan) * 9.0, 2.0)) * uThink;
  col += cAccent * scan * 1.4;
  float a = (0.6 + rim * 0.9 + face * 0.4) * reveal * (0.85 + uEnergy * 0.5 + uListen * 0.25);
  a *= smoothstep(-0.12, 0.25, vY);              // fade out at the bottom edge
  gl_FragColor = vec4(col * a, 1.0);
}`;
const PTS_VS = `
attribute float size; attribute float seed; attribute vec3 tint;
uniform float uTime, uEnergy, uReveal, uPix, uFly, uTalk;
varying vec3 vTint; varying float vA;
${MOUTH}
void main(){
  vec3 p = mouth(position, uTalk);
  float t = clamp((uReveal - (2.2 - p.y) * 0.4 - seed * 0.3) / 0.6, 0.0, 1.0);
  t = 1.0 - pow(1.0 - t, 3.0);
  vec3 from = p + vec3(sin(seed * 91.0), cos(seed * 57.0), sin(seed * 33.0)) * 3.0 * uFly;
  p = mix(from, p, t);
  p += vec3(sin(uTime * 0.7 + seed * 40.0), cos(uTime * 0.6 + seed * 30.0), 0.0) * 0.01 * (1.0 + uEnergy * 3.0);
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  float tw = 0.55 + 0.45 * sin(uTime * (1.0 + seed * 3.0) + seed * 60.0);
  vA = t * tw; vTint = tint;
  gl_PointSize = size * uPix * (1.0 + uEnergy * 0.6) / -mv.z;
  gl_Position = projectionMatrix * mv;
}`;
const PTS_FS = `
varying vec3 vTint; varying float vA;
void main(){
  float d = length(gl_PointCoord - 0.5);
  float a = smoothstep(0.5, 0.0, d);
  gl_FragColor = vec4(vTint * a * vA, 1.0);
}`;

function lineMaterial(u) {
  return new THREE.ShaderMaterial({
    uniforms: u, vertexShader: LINE_VS, fragmentShader: LINE_FS,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  });
}

// ---------- builders ----------
function buildBust() {
  const pos = [], nrm = [], tag = [], dust = [];
  const LEVELS = 104, SEG = 300;
  const rings = [];
  for (let l = 0; l < LEVELS; l++) {
    const y = -0.15 + (l / (LEVELS - 1)) * 2.17;
    const ring = [];
    for (let i = 0; i < SEG; i++) {
      const a = (i / SEG) * Math.PI * 2;
      const r = radiusAt(y, a);
      const wy = y + Math.sin(a * 5 + y * 9) * 0.008 + Math.sin(a * 11 - y * 4) * 0.004;
      ring.push(r == null ? null : [Math.cos(a) * r, wy, Math.sin(a) * r]);
    }
    rings.push(ring);
    for (let i = 0; i < SEG; i++) {
      const p = ring[i], q = ring[(i + 1) % SEG];
      if (!p || !q) continue;
      for (const v of [p, q]) {
        pos.push(...v);
        const n = normal(...v);
        nrm.push(n.x, n.y, n.z);
        tag.push(l);
      }
    }
  }
  // surface sparkles + halo dust spraying off the crown
  for (let k = 0; k < 11000; k++) {
    const ring = rings[(Math.random() * rings.length) | 0], p = ring[(Math.random() * SEG) | 0];
    if (!p) continue;
    const n = normal(...p);
    const top = Math.max(0, p[1] - 1.45);
    const out = Math.random() < 0.45 ? Math.pow(Math.random(), 2.4) * (0.04 + top * 1.1) : 0;
    dust.push([p[0] + n.x * out, p[1] + n.y * out + out * 0.3, p[2] + n.z * out, out > 0.02 ? 0.6 : 1]);
  }
  return { pos, nrm, tag, dust };
}

// veins: random walks down the front of the neck and chest, kept on the surface
function buildVeins() {
  const segs = [];
  const walk = (x, y, z, steps, depth, dir) => {
    let px = x, py = y;
    for (let i = 0; i < steps; i++) {
      const nx = px + (Math.random() - 0.5) * 0.045 + dir * 0.006, ny = py - 0.018 - Math.random() * 0.012;
      const r1 = radiusAt(py, Math.atan2(0.9, px)), r2 = radiusAt(ny, Math.atan2(0.9, nx));
      if (!r1 || !r2) break;
      const a1 = Math.atan2(Math.sqrt(Math.max(0, r1 * r1 - px * px)), px), a2 = Math.atan2(Math.sqrt(Math.max(0, r2 * r2 - nx * nx)), nx);
      const p1 = [Math.cos(a1) * r1, py, Math.sin(a1) * r1], p2 = [Math.cos(a2) * r2, ny, Math.sin(a2) * r2];
      segs.push(p1, p2);
      px = nx; py = ny;
      if (depth < 3 && Math.random() < 0.09) walk(px, py, 0, steps - i, depth + 1, dir + (Math.random() - 0.5) * 2);
      if (py < 0.05 || Math.abs(px) > 0.36) break;
    }
  };
  for (let v = 0; v < 9; v++) walk((v - 4) * 0.022, 0.98 - Math.random() * 0.06, 0, 55, 0, (v - 4) * 0.45 + (Math.random() - 0.5));
  return segs;
}

function buildMountains() {
  const pts = [], lines = [], rivers = [];
  const NX = 340, NZ = 130;
  for (const side of [-1, 1]) {
    const grid = [];
    for (let i = 0; i < NX; i++) {
      grid.push([]);
      for (let j = 0; j < NZ; j++) {
        const gx = i / (NX - 1), gz = j / (NZ - 1);
        const x = side * (1.2 + gx * 6.5), z = -6 + gz * 5.0;
        const mask = Math.min(1, Math.max(0, (Math.abs(x) - 1.0) / 1.4));
        const h = Math.max(-0.4, (ridged(x * 0.45 + side * 3, z * 0.45) - 0.3) * 2.6 * mask) - 0.25;
        grid[i].push([x, h, z]);
      }
    }
    const H = (i, j) => grid[i][j][1];
    for (let i = 1; i < NX - 1; i++) for (let j = 1; j < NZ - 1; j++) {
      const p = grid[i][j];
      // crest: higher than the neighbours across the slope
      const crest = (H(i, j) - (H(i - 1, j) + H(i + 1, j) + H(i, j - 1) + H(i, j + 1)) / 4) * 260;
      p.crest = Math.max(0, Math.min(1, crest)) * Math.min(1, Math.max(0, p[1] + 0.2) * 2);
      if (Math.random() < 0.04 + Math.max(0, p[1] + 0.25) * 0.22 + p.crest * 0.8) {
        pts.push([p[0] + (Math.random() - 0.5) * 0.02, p[1], p[2] + (Math.random() - 0.5) * 0.03, p.crest]);
      }
      // join neighbouring crest points into ridge lines
      if (p.crest > 0.3) for (const [di, dj] of [[1, 0], [0, 1], [1, 1], [1, -1]]) {
        const q = grid[i + di]?.[j + dj];
        if (q && q.crest > 0.3) lines.push(p, q);
      }
    }
    // rivers: from high ground, flow down the steepest way, sometimes splitting
    const flow = (i, j, n, depth) => {
      for (let k = 0; k < n; k++) {
        let best = null, bh = H(i, j);
        for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]]) {
          const a = i + di, b = j + dj;
          if (a < 0 || a >= NX || b < 0 || b >= NZ) continue;
          const h = H(a, b) + Math.random() * 0.01 - Math.abs(di) * 0.006;
          if (h < bh) { bh = h; best = [a, b]; }
        }
        if (!best) break;
        rivers.push(grid[i][j], grid[best[0]][best[1]]);
        [i, j] = best;
        // a branch starts one step over, so only where that is still on the grid
        if (depth < 2 && i + 1 < NX && Math.random() < 0.03) flow(i + 1, j, n - k, depth + 1);
      }
    };
    for (let r = 0; r < 70; r++) {
      const i = (Math.random() * (NX - 2) + 1) | 0, j = (Math.random() * (NZ - 2) + 1) | 0;
      if (H(i, j) > 0.25) flow(i, j, 220, 0);
    }
  }
  return { pts, lines, rivers };
}

// Mood colours and motion: the figure's light shifts with how Ruby feels.
const MOODS = {
  calm: { color: PALETTE.blue, sway: 0.25, tilt: 0, glow: 0 },
  happy: { color: new THREE.Color("#2ef2d0"), sway: 0.35, tilt: -0.02, glow: 0.15 },
  excited: { color: new THREE.Color("#b678ff"), sway: 0.6, tilt: -0.03, glow: 0.35 },
  concerned: { color: new THREE.Color("#ffb02e"), sway: 0.15, tilt: 0.05, glow: 0.05 },
  thinking: { color: new THREE.Color("#5f7dff"), sway: 0.12, tilt: 0.02, glow: 0.1 },
};

export default function RubyBust3D({ state = "idle", mood = "calm" }) {
  const [unavailable, setUnavailable] = useState(false);
  const moodRef = useRef(mood);
  moodRef.current = mood;
  const mount = useRef(null);
  const stateRef = useRef(state);
  stateRef.current = state;

  useEffect(() => {
    const el = mount.current;
    let renderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    } catch {
      setUnavailable(true);
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
    renderer.setClearColor(0x000000, 0);
    el.appendChild(renderer.domElement);
    Object.assign(renderer.domElement.style, { width: "100%", height: "100%", display: "block" });

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 100);
    camera.position.set(0, 1.5, 4.6);
    camera.lookAt(0, 0.98, 0);

    const U = {
      uTime: { value: 0 }, uEnergy: { value: 0 }, uListen: { value: 0 }, uReveal: { value: 0 },
      uScan: { value: 1 }, uThink: { value: 0 }, uTalk: { value: 0 }, uPix: { value: 300 }, uFly: { value: 1 },
      cBlue: { value: PALETTE.blue.clone() }, cDeep: { value: PALETTE.deep }, cAccent: { value: PALETTE.accent },
    };

    const figure = new THREE.Group();
    scene.add(figure);

    // contour lines
    const bust = buildBust();
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(bust.pos, 3));
    g.setAttribute("nrm", new THREE.Float32BufferAttribute(bust.nrm, 3));
    g.setAttribute("tag", new THREE.Float32BufferAttribute(bust.tag, 1));
    figure.add(new THREE.LineSegments(g, lineMaterial(U)));

    // points helper
    const points = (list, colourOf, sizeOf, fly) => {
      const pos = [], size = [], seed = [], tint = [];
      for (const p of list) {
        pos.push(p[0], p[1], p[2]);
        size.push(sizeOf(p));
        seed.push(Math.random());
        const c = colourOf(p);
        tint.push(c.r, c.g, c.b);
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
      geo.setAttribute("size", new THREE.Float32BufferAttribute(size, 1));
      geo.setAttribute("seed", new THREE.Float32BufferAttribute(seed, 1));
      geo.setAttribute("tint", new THREE.Float32BufferAttribute(tint, 3));
      const mat = new THREE.ShaderMaterial({
        uniforms: { ...U, uFly: { value: fly } }, vertexShader: PTS_VS, fragmentShader: PTS_FS,
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
      });
      return { obj: new THREE.Points(geo, mat), mat };
    };
    const bright = PALETTE.blue.clone().multiplyScalar(1.3);
    const dust = points(bust.dust, (p) => (p[3] < 1 ? bright : PALETTE.blue.clone().multiplyScalar(0.8)), (p) => (p[3] < 1 ? 1.25 : 0.7), 1);
    figure.add(dust.obj);

    // veins
    const veinGeo = new THREE.BufferGeometry().setFromPoints(buildVeins().map((p) => new THREE.Vector3(...p)));
    const veinMat = new THREE.LineBasicMaterial({ color: PALETTE.accent, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false });
    figure.add(new THREE.LineSegments(veinGeo, veinMat));

    // mountains
    const m = buildMountains();
    const mpts = points(m.pts, (p) => PALETTE.blue.clone().multiplyScalar(0.12 + Math.pow(Math.max(0, p[1] + 0.25), 2) * 0.35 + p[3] * 0.9), (p) => 0.6 + p[3] * 1.1, 0.4);
    scene.add(mpts.obj);
    const netMat = new THREE.LineBasicMaterial({ color: PALETTE.blue, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false });
    scene.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(m.lines.map((p) => new THREE.Vector3(...p))), netMat));
    const riverMat = new THREE.LineBasicMaterial({ color: PALETTE.accent, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false });
    scene.add(new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(m.rivers.map((p) => new THREE.Vector3(...p))), riverMat));

    // bloom
    const composer = new EffectComposer(renderer);
    composer.addPass(new RenderPass(scene, camera));
    const bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.9, 0.45, 0.05);
    composer.addPass(bloom);
    composer.addPass(new OutputPass());

    const resize = () => {
      const w = el.clientWidth, h = el.clientHeight;
      renderer.setSize(w, h, false);
      composer.setSize(w, h);
      camera.aspect = w / h;
      // keep the whole bust in view on narrow screens
      camera.position.z = w / h < 1 ? 4.6 / Math.max(0.5, w / h) : 4.6;
      camera.updateProjectionMatrix();
      U.uPix.value = h * 0.012;
    };
    resize();
    const ro = new ResizeObserver(resize);
    ro.observe(el);

    const born = performance.now();
    let raf = 0, energy = 0, talk = 0, listen = 0, think = 0, sway = 0.25, tilt = 0, glow = 0, phase = 0, lastT = 0;
    const frame = (now) => {
      const t = now / 1000, age = (now - born) / 1000;
      const st = stateRef.current;
      const raw = st === "speaking" ? getVoiceEnergy("output") : st === "listening" ? getVoiceEnergy("input") : 0;
      energy += (raw - energy) * 0.25;
      listen += ((st === "listening" ? 1 : 0) - listen) * 0.06;
      think += ((st === "thinking" ? 1 : 0) - think) * 0.06;

      const md = MOODS[moodRef.current] ?? MOODS.calm;
      U.cBlue.value.lerp(md.color, 0.03);
      sway += (md.sway - sway) * 0.03;
      tilt += (md.tilt - tilt) * 0.03;
      glow += (md.glow - glow) * 0.03;
      phase += (t - lastT) * sway; // sway speed follows the mood without jumping
      lastT = t;
      U.uTime.value = t;
      U.uEnergy.value = energy;
      // the mouth follows her voice closely (faster than the glow), and only while she speaks
      talk += ((st === "speaking" ? Math.min(1, raw * 1.4) : 0) - talk) * 0.45;
      U.uTalk.value = talk;
      U.uListen.value = listen;
      U.uThink.value = think;
      U.uScan.value = 1.0 + Math.sin(t * 1.6) * 0.9;
      U.uReveal.value = Math.min(2.6, age * 0.85);           // build from chest to crown
      const settled = Math.min(1, Math.max(0, (age - 2) / 1.5));
      veinMat.opacity = settled * (0.16 + energy * 0.3);
      netMat.opacity = settled * 0.35;
      riverMat.opacity = settled * (0.4 + energy * 0.3);
      figure.rotation.y = Math.sin(phase) * 0.12 + listen * 0.05;
      figure.rotation.x = listen * 0.04 + tilt;
      bloom.strength = 0.85 + energy * 0.5 + think * 0.15 + glow;

      composer.render();
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);

    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      renderer.dispose();
      composer.dispose?.();
      scene.traverse((o) => { o.geometry?.dispose(); o.material?.dispose?.(); });
      el.removeChild(renderer.domElement);
    };
  }, []);

  return unavailable ? <RubyVisualFallback /> : <div ref={mount} role="img" aria-label={`Ruby, ${state}`} style={{ width: "100%", height: "100%" }} />;
}
