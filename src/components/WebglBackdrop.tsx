/**
 * HD-2D (α): WebGL2 のフルスクリーンシェーダで背景を描く。
 *
 * 位置づけ:
 *  - **既定では無効**。`?hd2d=webgl` を一度開くと localStorage に保存され、
 *    以降ずっと有効。`?hd2d=css` または画面左下の「α」バッジで即座に戻せる。
 *  - 失敗時（WebGL2が無い・コンパイル失敗・コンテキストロスト）は何も描かず、
 *    呼び出し側の CSS 背景がそのまま見える（＝見た目は壊れない）。
 *  - 依存パッケージなし。three.js / pixi.js は使わない。
 *
 * 描いているもの: 夜空 / 月とその光暈 / 3層の稜線（奥ほど淡い）/
 * 斜めの光条 / 流れる霧 / 粒状感 / ビネット。ポインタで層がわずかにずれる。
 */

import { useEffect, useRef } from "react";
import styles from "./WebglBackdrop.module.css";

const VERT = `#version 300 es
in vec2 a_pos;
void main() { gl_Position = vec4(a_pos, 0.0, 1.0); }
`;

const FRAG = `#version 300 es
precision highp float;
out vec4 outColor;

uniform vec2  u_res;
uniform float u_time;
uniform vec2  u_par;

float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash(i);
  float b = hash(i + vec2(1.0, 0.0));
  float c = hash(i + vec2(0.0, 1.0));
  float d = hash(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 4; i++) {
    v += a * noise(p);
    p *= 2.02;
    a *= 0.5;
  }
  return v;
}

// 稜線の高さ（0..1）。層ごとに周波数と位相を変える。
float ridge(vec2 uv, float seed, float freq, float amp) {
  float n = fbm(vec2(uv.x * freq + seed, seed * 3.1));
  float n2 = fbm(vec2(uv.x * freq * 2.3 + seed * 7.0, seed));
  return 0.06 + amp * (0.65 * n + 0.35 * n2);
}

void main() {
  vec2 uv = gl_FragCoord.xy / u_res;
  float t = u_time;

  // --- 夜空 ---
  vec3 col = mix(vec3(0.055, 0.10, 0.17), vec3(0.016, 0.024, 0.043), uv.y);

  // --- 月 ---
  vec2 mpos = vec2(0.84, 0.86);
  vec2 md = (uv - mpos) * vec2(u_res.x / u_res.y, 1.0);
  float mdist = length(md);
  float moon = smoothstep(0.075, 0.070, mdist);
  float glow = exp(-mdist * 5.0) * 0.95 + exp(-mdist * 2.2) * 0.26;
  col += vec3(1.0, 0.93, 0.78) * moon * 0.85;
  col += vec3(1.0, 0.88, 0.66) * glow;

  // --- 光条（ゆっくり横に流れる） ---
  float shaft = fbm(vec2(uv.x * 3.0 + t * 0.02, uv.y * 1.2));
  shaft = pow(max(0.0, shaft - 0.35), 2.2);
  col += vec3(0.55, 0.72, 0.95) * shaft * 0.16;

  // --- 星 ---
  vec2 sp = uv * vec2(180.0, 110.0);
  vec2 cell = floor(sp);
  vec2 f = fract(sp) - 0.5;
  float rnd = hash(cell);
  float dot = smoothstep(0.16, 0.0, length(f)) * step(0.9965, rnd);
  float twinkle = 0.65 + 0.35 * sin(t * 0.9 + rnd * 40.0);
  col += vec3(0.92, 0.96, 1.0) * dot * twinkle * 0.7;

  // --- 3層の稜線（奥→手前） ---
  vec2 par = u_par * 0.012;

  float hFar = ridge(uv + par * 0.5, 1.7, 2.2, 0.16);
  float farBand = smoothstep(hFar + 0.004, hFar - 0.004, uv.y);
  col = mix(col, vec3(0.075, 0.108, 0.175), farBand * 0.55);

  float hMid = ridge(uv + par * 1.0, 4.3, 3.1, 0.13);
  float midBand = smoothstep(hMid + 0.004, hMid - 0.004, uv.y);
  col = mix(col, vec3(0.040, 0.060, 0.098), midBand * 0.85);
  // 中景の稜線に当たる月のリムライト（HD-2Dの「縁が光る」表現）
  // 月（右側）に面した稜線ほど強く光らせる＝光源の向きを感じさせる
  float rim = smoothstep(0.010, 0.0, abs(uv.y - hMid));
  float litSide = mix(0.25, 1.0, smoothstep(0.15, 0.95, uv.x));
  col += vec3(0.55, 0.72, 1.0) * rim * 0.30 * litSide;

  // 近景はピントを外す: 輪郭を5タップ平均して輪郭をぼかす（簡易DoF）
  float nb = 0.0;
  for (int i = 0; i < 5; i++) {
    float o = (float(i) - 2.0) * 0.007;
    float hn = ridge(uv + par * 1.9 + vec2(0.0, o), 9.1 + float(i) * 0.41, 4.5, 0.10);
    nb += smoothstep(hn + 0.007, hn - 0.007, uv.y + o * 0.45);
  }
  nb /= 5.0;
  col = mix(col, vec3(0.016, 0.024, 0.040), nb);

  // --- 霧（手前ほど濃く、ゆっくり流れる） ---
  float fogA = fbm(vec2(uv.x * 2.1 + t * 0.030, uv.y * 2.4 - t * 0.010));
  float fogB = fbm(vec2(uv.x * 5.3 - t * 0.018, uv.y * 4.1 + t * 0.008));
  float fog = mix(fogA, fogB, 0.45);
  fog = smoothstep(0.38, 0.92, fog) * smoothstep(0.80, 0.10, uv.y);
  col += vec3(0.34, 0.48, 0.66) * fog * 0.16;

  // --- 粒状感・ビネット ---
  col += (hash(gl_FragCoord.xy + t) - 0.5) * 0.022;
  float vig = smoothstep(1.25, 0.35, length((uv - 0.5) * vec2(1.12, 1.0)));
  col *= mix(0.72, 1.0, vig);

  outColor = vec4(col, 1.0);
}
`;

function compile(gl: WebGL2RenderingContext, type: number, src: string) {
  const sh = gl.createShader(type);
  if (!sh) return null;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    gl.deleteShader(sh);
    return null;
  }
  return sh;
}

export const HD2D_KEY = "hd2d";
export const HD2D_VALUE = "webgl";

/** URL パラメータがあれば localStorage に反映する（?hd2d=webgl / ?hd2d=css）。 */
export function syncHd2dFromUrl(): boolean {
  if (typeof window === "undefined") return false;
  try {
    const v = new URLSearchParams(window.location.search).get(HD2D_KEY);
    if (v === HD2D_VALUE) localStorage.setItem(HD2D_KEY, HD2D_VALUE);
    if (v === "css" || v === "off") localStorage.removeItem(HD2D_KEY);
    return localStorage.getItem(HD2D_KEY) === HD2D_VALUE;
  } catch {
    return false;
  }
}

export function hd2dEnabled(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return localStorage.getItem(HD2D_KEY) === HD2D_VALUE;
  } catch {
    return false;
  }
}

export function disableHd2d() {
  try {
    localStorage.removeItem(HD2D_KEY);
  } catch {
    /* noop */
  }
}

export default function WebglBackdrop({ onFail }: { onFail?: () => void }) {
  const ref = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const reduce =
      typeof window !== "undefined" &&
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

    const gl = canvas.getContext("webgl2", {
      antialias: false,
      alpha: false,
      powerPreference: "low-power",
    });
    if (!gl) {
      onFail?.();
      return;
    }

    const vs = compile(gl, gl.VERTEX_SHADER, VERT);
    const fs = compile(gl, gl.FRAGMENT_SHADER, FRAG);
    if (!vs || !fs) {
      onFail?.();
      return;
    }
    const prog = gl.createProgram();
    if (!prog) {
      onFail?.();
      return;
    }
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      onFail?.();
      return;
    }
    gl.useProgram(prog);

    // フルスクリーン三角形
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 3, -1, -1, 3]),
      gl.STATIC_DRAW,
    );
    const loc = gl.getAttribLocation(prog, "a_pos");
    gl.enableVertexAttribArray(loc);
    gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);

    const uRes = gl.getUniformLocation(prog, "u_res");
    const uTime = gl.getUniformLocation(prog, "u_time");
    const uPar = gl.getUniformLocation(prog, "u_par");

    let parX = 0;
    let parY = 0;
    let raf = 0;
    let running = true;

    const dpr = () => Math.min(window.devicePixelRatio || 1, 1.5);
    const resize = () => {
      const d = dpr();
      const w = Math.floor(canvas.clientWidth * d);
      const h = Math.floor(canvas.clientHeight * d);
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
        gl.viewport(0, 0, w, h);
      }
    };

    const t0 = performance.now();
    const render = () => {
      if (!running) return;
      resize();
      // パララックスはイベントで更新された値をそのまま使う
      gl.uniform2f(uRes, canvas.width, canvas.height);
      gl.uniform1f(uTime, (performance.now() - t0) / 1000);
      gl.uniform2f(uPar, parX, parY);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      if (!reduce) raf = requestAnimationFrame(render);
    };

    const onMove = (e: PointerEvent) => {
      parX = (e.clientX / window.innerWidth - 0.5) * 2;
      parY = (e.clientY / window.innerHeight - 0.5) * 2;
    };
    const onVisibility = () => {
      if (document.hidden) {
        running = false;
        cancelAnimationFrame(raf);
      } else if (!reduce) {
        running = true;
        raf = requestAnimationFrame(render);
      }
    };

    window.addEventListener("pointermove", onMove, { passive: true });
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("resize", resize);

    render();

    const onLost = (e: Event) => {
      e.preventDefault();
      running = false;
      cancelAnimationFrame(raf);
      onFail?.();
    };
    canvas.addEventListener("webglcontextlost", onLost);

    return () => {
      running = false;
      cancelAnimationFrame(raf);
      window.removeEventListener("pointermove", onMove);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("resize", resize);
      canvas.removeEventListener("webglcontextlost", onLost);
      gl.deleteBuffer(buf);
      gl.deleteProgram(prog);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
    };
  }, [onFail]);

  return (
    <canvas
      ref={ref}
      aria-hidden="true"
      className={styles.canvas}
      data-testid="hd2d-canvas"
    />
  );
}
