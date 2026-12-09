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
 *
 * **2パス構成（本物の被写界深度）**:
 *   1) シーンを FBO に描く
 *   2) ピント面からの距離に応じて 9 タップの円形ブラーをかけて画面へ出す
 *   → 手前（画面下）と空（画面上）がボケ、地平線付近にピントが合う。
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

  // 近景（輪郭のぼけはポストプロセスの DoF が担当する）
  float hNear = ridge(uv + par * 1.9, 9.1, 4.5, 0.10);
  float nearBand = smoothstep(hNear + 0.004, hNear - 0.004, uv.y);
  col = mix(col, vec3(0.016, 0.024, 0.040), nearBand);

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

/* ポストプロセス: ピント面からの距離でブラー量を変える 9 タップの円形ブラー */
const BLUR_FRAG = `#version 300 es
precision highp float;
out vec4 outColor;

uniform sampler2D u_tex;
uniform vec2  u_texel;   // 1/res
uniform float u_focus;   // ピントが合う高さ（0=画面下, 1=画面上）
uniform float u_amount;  // 最大ブラー半径（px）

void main() {
  vec2 uv = gl_FragCoord.xy * u_texel;

  // ピント面から離れるほど強くぼかす（下=手前、上=遠景）
  // 手前（ピント面より下）は強めに、空は控えめにぼかす
  float d = abs(uv.y - u_focus);
  if (uv.y < u_focus) d *= 1.45;
  float blur = smoothstep(0.05, 0.42, d) * u_amount;

  vec4 sum = vec4(0.0);
  float total = 0.0;
  for (int i = 0; i < 9; i++) {
    float fi = float(i);
    float ang = fi * 0.6981317;                 // 40度ずつ回す
    float r = (i == 0) ? 0.0 : (0.55 + 0.45 * fract(fi * 0.37));
    vec2 off = vec2(cos(ang), sin(ang)) * r * blur * u_texel;
    float w = 1.0 - r * 0.35;
    sum += texture(u_tex, uv + off) * w;
    total += w;
  }
  outColor = sum / total;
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

function linkProgram(
  gl: WebGL2RenderingContext,
  vs: WebGLShader,
  fsSrc: string,
) {
  const fs = compile(gl, gl.FRAGMENT_SHADER, fsSrc);
  if (!fs) return null;
  const prog = gl.createProgram();
  if (!prog) return null;
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null;
  return prog;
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

    // シーンプログラムとポストプロセスプログラム（頂点シェーダは共有）
    const vs = compile(gl, gl.VERTEX_SHADER, VERT);
    if (!vs) {
      onFail?.();
      return;
    }
    const progScene = linkProgram(gl, vs, FRAG);
    const progPost = linkProgram(gl, vs, BLUR_FRAG);
    if (!progScene || !progPost) {
      onFail?.();
      return;
    }

    // フルスクリーン三角形
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 3, -1, -1, 3]),
      gl.STATIC_DRAW,
    );
    const locScene = gl.getAttribLocation(progScene, "a_pos");
    const locPost = gl.getAttribLocation(progPost, "a_pos");

    const uRes = gl.getUniformLocation(progScene, "u_res");
    const uTime = gl.getUniformLocation(progScene, "u_time");
    const uPar = gl.getUniformLocation(progScene, "u_par");
    const uTex = gl.getUniformLocation(progPost, "u_tex");
    const uTexel = gl.getUniformLocation(progPost, "u_texel");
    const uFocus = gl.getUniformLocation(progPost, "u_focus");
    const uAmount = gl.getUniformLocation(progPost, "u_amount");

    // シーンを描く先（FBO + テクスチャ）
    const sceneTex = gl.createTexture();
    const fbo = gl.createFramebuffer();
    if (!sceneTex || !fbo) {
      onFail?.();
      return;
    }
    gl.bindTexture(gl.TEXTURE_2D, sceneTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

    let parX = 0;
    let parY = 0;
    let raf = 0;
    let running = true;
    let texW = 0;
    let texH = 0;

    const dpr = () => Math.min(window.devicePixelRatio || 1, 1.5);
    const resize = () => {
      const d = dpr();
      const w = Math.floor(canvas.clientWidth * d) || 1;
      const h = Math.floor(canvas.clientHeight * d) || 1;
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      if (texW !== w || texH !== h) {
        texW = w;
        texH = h;
        gl.bindTexture(gl.TEXTURE_2D, sceneTex);
        gl.texImage2D(
          gl.TEXTURE_2D,
          0,
          gl.RGBA,
          w,
          h,
          0,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          null,
        );
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
        gl.framebufferTexture2D(
          gl.FRAMEBUFFER,
          gl.COLOR_ATTACHMENT0,
          gl.TEXTURE_2D,
          sceneTex,
          0,
        );
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      }
    };

    const t0 = performance.now();
    const render = () => {
      if (!running) return;
      resize();
      const w = canvas.width;
      const h = canvas.height;
      const d = dpr();

      // --- パス1: シーンを FBO へ ---
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.viewport(0, 0, w, h);
      gl.useProgram(progScene);
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.enableVertexAttribArray(locScene);
      gl.vertexAttribPointer(locScene, 2, gl.FLOAT, false, 0, 0);
      gl.uniform2f(uRes, w, h);
      gl.uniform1f(uTime, (performance.now() - t0) / 1000);
      gl.uniform2f(uPar, parX, parY);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      // --- パス2: ピント面から離れた領域をぼかして画面へ ---
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, w, h);
      gl.useProgram(progPost);
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.enableVertexAttribArray(locPost);
      gl.vertexAttribPointer(locPost, 2, gl.FLOAT, false, 0, 0);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, sceneTex);
      gl.uniform1i(uTex, 0);
      gl.uniform2f(uTexel, 1 / w, 1 / h);
      // 地平線あたり（下から 0.42）にピント。手前と空はぼける。
      gl.uniform1f(uFocus, 0.22);
      gl.uniform1f(uAmount, 6.6 * d);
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
      gl.deleteFramebuffer(fbo);
      gl.deleteTexture(sceneTex);
      gl.deleteProgram(progScene);
      gl.deleteProgram(progPost);
      gl.deleteShader(vs);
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
