"use client";

// RubyFigure - animates Ruby's artwork with WebGL2.
//
// Artwork lives in public/ruby/ (black background, figure centred, same framing in every file):
//   idle.webp       required - the base look
//   listening.webp  optional - shown while listening   (falls back to idle)
//   thinking.webp   optional - shown while thinking    (falls back to idle)
//   speaking.webp   optional - shown while speaking    (falls back to idle)
//   hair.png        optional - hair alone on transparent, sways as its own layer
//
// What the code adds on top of the pictures:
//   assembly  - the picture breaks into particles sampled from its own pixels,
//               which fly in (chest first) and settle into Ruby, then the picture fades up
//   states    - a smooth crossfade between the state pictures
//   breathing - a slow rise and fall of the upper body
//   shimmer   - light drifting through the bright threads
//   voice     - a glow around the heart and throat that follows the voice level
//   sparkles  - a few particles keep twinkling on the brightest threads

import { useEffect, useRef } from "react";
import { getVoiceEnergy } from "../lib/voiceEnergy";

const STATES = ["idle", "listening", "thinking", "speaking"];
// Where the heart and throat sit in the artwork (0..1, from top-left). Tune for your art.
const HEART = [0.5, 0.62];
const THROAT = [0.5, 0.45];

const VS_QUAD = `#version 300 es
in vec2 p; out vec2 uv;
void main(){ uv = p * 0.5 + 0.5; uv.y = 1.0 - uv.y; gl_Position = vec4(p, 0.0, 1.0); }`;

const FS_IMAGE = `#version 300 es
precision highp float;
in vec2 uv; out vec4 o;
uniform sampler2D a, b, hair;
uniform float mixAB, t, energy, reveal, hasHair, aspect, imgAspect, listening, thinking;
uniform vec2 heart, throat;

float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float noise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);
  return mix(mix(hash(i), hash(i+vec2(1,0)), f.x), mix(hash(i+vec2(0,1)), hash(i+vec2(1,1)), f.x), f.y); }

// screen uv -> image uv, "contain" fit
vec2 fit(vec2 s){
  vec2 q = s - 0.5;
  if (aspect > imgAspect) q.x *= aspect / imgAspect; else q.y *= imgAspect / aspect;
  return q + 0.5;
}

void main(){
  vec2 q = fit(uv);
  // breathing: the upper body rises a touch, anchored at the bottom edge
  float breathe = sin(t * 1.3) * 0.004 * (1.0 - q.y);
  // listening: lean in a little (slight zoom toward the face)
  q = mix(q, vec2(0.5, 0.35), listening * 0.02);
  vec2 qi = q + vec2(0.0, breathe);
  if (qi.x < 0.0 || qi.x > 1.0 || qi.y < 0.0 || qi.y > 1.0) { o = vec4(0); return; }

  vec3 col = mix(texture(a, qi).rgb, texture(b, qi).rgb, mixAB);

  // hair: its own layer, swaying more the further down it hangs
  if (hasHair > 0.5) {
    float hang = smoothstep(0.15, 0.9, q.y);
    vec2 hq = qi + vec2(sin(t * 0.9 + q.y * 6.0) * 0.006 + sin(t * 7.0 + q.y * 20.0) * energy * 0.002, 0.0) * hang;
    vec4 h = texture(hair, hq);
    col = col * (1.0 - h.a * 0.85) + h.rgb * h.a;
  }

  float lum = dot(col, vec3(0.299, 0.587, 0.114));
  // shimmer: light drifting up through the bright threads
  float sh = noise(q * vec2(9.0, 4.0) + vec2(0.0, -t * 0.35)) * noise(q * 23.0 + t * 0.2);
  col += col * sh * (0.6 + energy * 1.2 + thinking * 0.5) * smoothstep(0.08, 0.5, lum);
  // thinking: a gold band sweeping up and down
  float band = exp(-pow((q.y - (0.5 + 0.38 * sin(t * 1.6))) * 18.0, 2.0)) * thinking;
  col += vec3(1.0, 0.75, 0.4) * band * smoothstep(0.05, 0.4, lum) * 1.2;
  // voice glow at the heart and throat
  float dh = length((q - heart) * vec2(1.0, 1.2)), dt = length((q - throat) * vec2(1.0, 1.4));
  col += vec3(0.180, 0.727, 1.000) * (exp(-dh * 9.0) * (0.25 + energy * 1.3) + exp(-dt * 14.0) * energy * 0.8);

  col *= reveal;
  o = vec4(col, clamp(max(col.r, max(col.g, col.b)), 0.0, 1.0)); // light on black: black stays see-through
}`;

const VS_PARTS = `#version 300 es
in vec2 target; in vec3 info; // info: start angle, start radius, colour lum
uniform float progress, t, aspect, imgAspect, sparkle;
uniform float energy;
out float alpha; out float lum;
float ease(float x){ return 1.0 - pow(1.0 - clamp(x, 0.0, 1.0), 3.0); }
void main(){
  // chest first, crown last
  float delay = (1.0 - target.y) * 0.55 + info.x * 0.04;
  float k = ease((progress - delay) / 0.45);
  vec2 start = vec2(0.5) + vec2(cos(info.x * 6.283), sin(info.x * 6.283)) * info.y;
  vec2 p = mix(start, target, k);
  p += vec2(sin(t * 2.0 + info.x * 40.0), cos(t * 1.7 + info.y * 30.0)) * 0.003 * (1.0 - k + energy);
  vec2 q = p - 0.5;
  if (aspect > imgAspect) q.x /= aspect / imgAspect; else q.y /= imgAspect / aspect;
  gl_Position = vec4(q.x * 2.0, -q.y * 2.0, 0.0, 1.0);
  float settled = smoothstep(0.85, 1.0, progress);
  float tw = pow(max(0.0, sin(t * (1.5 + info.y * 3.0) + info.x * 50.0)), 16.0);
  alpha = mix(min(1.0, 0.35 + k) * 1.6, tw * sparkle * step(0.97, fract(info.x * 91.0)), settled);
  lum = info.z;
  gl_PointSize = mix(2.6, 1.6, k) + tw * 2.0 * settled;
}`;

const FS_PARTS = `#version 300 es
precision highp float;
in float alpha; in float lum; out vec4 o;
void main(){
  vec2 d = gl_PointCoord - 0.5;
  float r = 1.0 - smoothstep(0.2, 0.5, length(d));
  vec3 c = mix(vec3(0.050, 0.617, 0.900), vec3(1.0, 0.85, 0.75), lum);
  o = vec4(c * r * alpha, r * alpha);
}`;

function compile(gl, vs, fs) {
  const p = gl.createProgram();
  for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    gl.attachShader(p, s);
  }
  gl.linkProgram(p);
  return p;
}

function loadImage(src) {
  return new Promise((res) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => res(null); i.src = src; });
}

function texture(gl, img) {
  const tx = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tx);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img || new ImageData(1, 1));
  return tx;
}

// Particle targets: bright pixels of the artwork, sampled with probability ~ brightness.
function sampleParticles(img, count) {
  const w = 320, h = Math.round((320 * img.height) / img.width);
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  const g = c.getContext("2d");
  g.drawImage(img, 0, 0, w, h);
  const px = g.getImageData(0, 0, w, h).data;
  const tgt = [], info = [];
  for (let tries = 0; tgt.length < count * 2 && tries < count * 60; tries++) {
    const x = Math.random() * w | 0, y = Math.random() * h | 0, i = (y * w + x) * 4;
    const l = (px[i] * 0.299 + px[i + 1] * 0.587 + px[i + 2] * 0.114) / 255;
    if (Math.random() < l * l * 1.5) {
      tgt.push((x + Math.random()) / w, (y + Math.random()) / h);
      info.push(Math.random(), 0.35 + Math.random() * 0.5, Math.min(1, l * 1.2));
    }
  }
  return { tgt: new Float32Array(tgt), info: new Float32Array(info) };
}

export default function RubyFigure({ state = "idle", base = "/ruby" }) {
  const canvas = useRef(null);
  const stateRef = useRef(state);
  stateRef.current = state;

  useEffect(() => {
    const c = canvas.current;
    const gl = c.getContext("webgl2", { premultipliedAlpha: true, antialias: false });
    if (!gl) return;
    let raf = 0, dead = false;

    (async () => {
      const imgs = await Promise.all([...STATES.map((s) => loadImage(`${base}/${s}.webp`)), loadImage(`${base}/hair.png`)]);
      if (dead || !imgs[0]) return;
      const idle = imgs[0];
      const tex = STATES.map((_, i) => texture(gl, imgs[i] || idle));
      const hairTex = texture(gl, imgs[4]);

      const pImg = compile(gl, VS_QUAD, FS_IMAGE);
      const pParts = compile(gl, VS_PARTS, FS_PARTS);
      const quad = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, quad);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);

      const { tgt, info } = sampleParticles(idle, 30000);
      const nParts = tgt.length / 2;
      const vao = gl.createVertexArray();
      gl.bindVertexArray(vao);
      for (const [name, data, size] of [["target", tgt, 2], ["info", info, 3]]) {
        const buf = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, buf);
        gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
        const loc = gl.getAttribLocation(pParts, name);
        gl.enableVertexAttribArray(loc);
        gl.vertexAttribPointer(loc, size, gl.FLOAT, false, 0, 0);
      }
      gl.bindVertexArray(null);

      const U = (p, n) => gl.getUniformLocation(p, n);
      const imgAspect = idle.width / idle.height;
      const born = performance.now();
      let cur = 0, next = 0, mixAB = 1, energy = 0, listening = 0, thinking = 0;

      const frame = (now) => {
        const t = now / 1000, age = (now - born) / 1000;
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const W = c.clientWidth, H = c.clientHeight;
        if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) { c.width = Math.round(W * dpr); c.height = Math.round(H * dpr); }
        gl.viewport(0, 0, c.width, c.height);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);

        const st = stateRef.current;
        const want = Math.max(0, STATES.indexOf(st));
        if (want !== next && mixAB >= 1) { cur = next; next = want; mixAB = 0; }
        mixAB = Math.min(1, mixAB + 0.04);
        const raw = st === "speaking" ? getVoiceEnergy("output") : st === "listening" ? getVoiceEnergy("input") : 0;
        energy += (raw - energy) * 0.3;
        listening += ((st === "listening" ? 1 : 0) - listening) * 0.05;
        thinking += ((st === "thinking" ? 1 : 0) - thinking) * 0.05;

        const progress = Math.min(1, age / 3.2);
        const reveal = Math.min(1, Math.max(0, (age - 2.2) / 1.4));
        const aspect = W / H;

        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE); // additive: the art is light on black

        if (reveal > 0) {
          gl.useProgram(pImg);
          const loc = gl.getAttribLocation(pImg, "p");
          gl.bindBuffer(gl.ARRAY_BUFFER, quad);
          gl.enableVertexAttribArray(loc);
          gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
          [[tex[cur], "a"], [tex[next], "b"], [hairTex, "hair"]].forEach(([tx, n], i) => {
            gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, tx); gl.uniform1i(U(pImg, n), i);
          });
          const ease = mixAB * mixAB * (3 - 2 * mixAB);
          gl.uniform1f(U(pImg, "mixAB"), ease);
          gl.uniform1f(U(pImg, "t"), t);
          gl.uniform1f(U(pImg, "energy"), energy);
          gl.uniform1f(U(pImg, "reveal"), reveal);
          gl.uniform1f(U(pImg, "hasHair"), imgs[4] ? 1 : 0);
          gl.uniform1f(U(pImg, "aspect"), aspect);
          gl.uniform1f(U(pImg, "imgAspect"), imgAspect);
          gl.uniform1f(U(pImg, "listening"), listening);
          gl.uniform1f(U(pImg, "thinking"), thinking);
          gl.uniform2fv(U(pImg, "heart"), HEART);
          gl.uniform2fv(U(pImg, "throat"), THROAT);
          gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        }

        gl.useProgram(pParts);
        gl.bindVertexArray(vao);
        gl.uniform1f(U(pParts, "progress"), progress);
        gl.uniform1f(U(pParts, "t"), t);
        gl.uniform1f(U(pParts, "aspect"), aspect);
        gl.uniform1f(U(pParts, "imgAspect"), imgAspect);
        gl.uniform1f(U(pParts, "energy"), energy);
        gl.uniform1f(U(pParts, "sparkle"), 1);
        gl.drawArrays(gl.POINTS, 0, nParts);
        gl.bindVertexArray(null);

        raf = requestAnimationFrame(frame);
      };
      raf = requestAnimationFrame(frame);
    })();

    return () => { dead = true; cancelAnimationFrame(raf); };
  }, [base]);

  return <canvas ref={canvas} role="img" aria-label={`Ruby, ${state}`} style={{ width: "100%", height: "100%", display: "block" }} />;
}
