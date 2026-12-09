/**
 * HD-2D: WebGL2 のフルスクリーンシェーダで背景を描く。
 *
 * 位置づけ:
 *  - **既定で有効**。`?hd2d=css` を開くか、画面左下の「HD-2D を終了」で
 *    従来の CSS 背景に戻せる（設定は localStorage に保存）。
 *  - 失敗時（WebGL2が無い・コンパイル失敗・コンテキストロスト）は何も描かず、
 *    呼び出し側の CSS 背景がそのまま見える（＝見た目は壊れない）。
 *  - 依存パッケージなし。three.js / pixi.js は使わない。
 *
 * 描いているもの:
 *   空のグラデーション / 天の川 / 星（3層・またたき）/ 月と暈と海 / 雲 /
 *   谷あいの街明かり / 峰の雪 / 3層の稜線（リムライト付き）/ 霧 / 粒状感 / ビネット。
 *   時間帯（skyTint）の色調は CSS filter 相当の行列でシェーダ内でも適用する。
 *
 * **2パス構成（被写界深度）**:
 *   1) シーンを FBO に描く
 *   2) ピント面からの距離に応じて 9 タップの円形ブラーをかけて画面へ出す
 */

import { useEffect, useRef } from "react";
import styles from "./WebglBackdrop.module.css";
import { tintFromLocalTime } from "../app/skyTint";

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
uniform vec3  u_tint;   // x=hueShift(deg) y=sat z=bright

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

// 星を1層ぶん。sx/sy が大きいほど細かく、density が大きいほど密。
vec3 starLayer(vec2 uv, float sx, float sy, float density, float bright, float t, vec3 tintCol) {
  vec2 sp = uv * vec2(sx, sy);
  vec2 cell = floor(sp);
  vec2 f = fract(sp) - 0.5;
  float rnd = hash(cell);
  float on = step(1.0 - density, rnd);
  float core = pow(smoothstep(0.30, 0.0, length(f)), 1.8);
  float tw = 0.55 + 0.45 * sin(t * (0.7 + rnd * 1.8) + rnd * 60.0);
  return tintCol * core * on * tw * bright;
}

// CSS filter 相当（hue-rotate → saturate → brightness）
vec3 applyTint(vec3 c) {
  float a = radians(u_tint.x);
  float cs = cos(a);
  float sn = sin(a);
  mat3 m = mat3(
    0.213 + cs * 0.787 - sn * 0.213,
    0.213 - cs * 0.213 + sn * 0.143,
    0.213 - cs * 0.213 - sn * 0.787,
    0.715 - cs * 0.715 - sn * 0.715,
    0.715 + cs * 0.285 + sn * 0.140,
    0.715 - cs * 0.715 + sn * 0.715,
    0.072 - cs * 0.072 + sn * 0.928,
    0.072 - cs * 0.072 - sn * 0.283,
    0.072 + cs * 0.928 + sn * 0.072
  );
  vec3 g = m * c;
  float luma = dot(g, vec3(0.2126, 0.7152, 0.0722));
  g = mix(vec3(luma), g, u_tint.y);
  return g * u_tint.z;
}

void main() {
  vec2 uv = gl_FragCoord.xy / u_res;
  float t = u_time;

  // --- 空 ---
  vec3 col = mix(vec3(0.070, 0.115, 0.190), vec3(0.012, 0.018, 0.036), uv.y);

  // --- 天の川（斜めの帯 + 塵のすじ） ---
  float bandY = 0.58 + 0.16 * sin(uv.x * 2.1 + 0.8);
  float band = exp(-pow((uv.y - bandY) * 7.0, 2.0));
  float mw = fbm(uv * vec2(3.2, 5.4) + 11.0);
  float dust = fbm(uv * vec2(7.0, 9.0) - 4.0);
  mw = smoothstep(0.35, 0.95, mw) * band * (0.55 + 0.45 * smoothstep(0.2, 0.8, dust));
  col += vec3(0.42, 0.50, 0.82) * mw * 0.30;

  // --- 月の照り返し（谷あいの水面に落ちる光の帯） ---
  float reflX = exp(-pow((uv.x - 0.78) * 22.0, 2.0));
  float reflY = smoothstep(0.235, 0.085, uv.y) * smoothstep(0.02, 0.10, uv.y);
  float shimmer = 0.65 + 0.35 * sin(uv.y * 90.0 + u_time * 1.2);
  col += vec3(0.55, 0.68, 0.92) * reflX * reflY * shimmer * 0.16;

  // --- 星（3層: 密集した微光 / 中 / 明るい星） ---
  float horizonFade = smoothstep(-0.02, 0.20, uv.y);
  col += starLayer(uv, 220.0, 140.0, 0.020, 0.35, t, vec3(0.82, 0.88, 1.0)) * horizonFade;
  col += starLayer(uv, 130.0, 82.0, 0.012, 0.70, t, vec3(0.92, 0.95, 1.0)) * horizonFade;
  col += starLayer(uv, 74.0, 46.0, 0.006, 1.30, t, vec3(1.0, 0.97, 0.90)) * horizonFade;

  // --- 月（本体 + 海 + 暈） ---
  vec2 mpos = vec2(0.78, 0.90);
  vec2 md = (uv - mpos) * vec2(u_res.x / u_res.y, 1.0);
  float mdist = length(md);
  float disc = smoothstep(0.058, 0.054, mdist);
  float maria = smoothstep(0.32, 0.72, fbm(md * 30.0));
  // 光暈は控えめに。中心を飛ばさないと「月」ではなく「眩しさ」に見える
  float glow = exp(-mdist * 9.0) * 0.40 + exp(-mdist * 2.8) * 0.14;
  float halo = exp(-pow((mdist - 0.100) * 26.0, 2.0)) * 0.22;   // 薄い輪
  float limb = 0.86 + 0.14 * smoothstep(0.062, 0.0, mdist);
  col += vec3(1.0, 0.95, 0.84) * disc * limb * (1.06 - maria * 0.46);
  col += vec3(1.0, 0.88, 0.66) * (glow + halo * 0.6);

  // --- 光条（ゆっくり横に流れる） ---
  float shaft = fbm(vec2(uv.x * 3.0 + t * 0.02, uv.y * 1.2));
  shaft = pow(max(0.0, shaft - 0.35), 2.2);
  col += vec3(0.55, 0.72, 0.95) * shaft * 0.16;

  // --- 雲（地平線近くをゆっくり流れる） ---
  float cl = fbm(vec2(uv.x * 2.4 + t * 0.008, uv.y * 7.0 - t * 0.004));
  cl = smoothstep(0.52, 0.95, cl)
       * smoothstep(0.52, 0.30, uv.y)
       * smoothstep(0.16, 0.30, uv.y);
  vec3 cloudCol = mix(vec3(0.30, 0.40, 0.58), vec3(0.72, 0.66, 0.56), 0.35);
  col = mix(col, cloudCol, cl * 0.18);

  // --- 遠景の稜線 ---
  vec2 par = u_par * 0.012;

  float hFar = ridge(uv + par * 0.5, 1.7, 2.2, 0.16);
  float farBand = smoothstep(hFar + 0.004, hFar - 0.004, uv.y);
  col = mix(col, vec3(0.075, 0.108, 0.175), farBand * 0.55);
  // 峰の雪（月明かりを受けた稜線）
  float snow = smoothstep(0.012, 0.0, abs(uv.y - hFar)) * smoothstep(0.22, 0.55, hFar);
  col += vec3(0.72, 0.82, 1.0) * snow * 0.22 * smoothstep(0.1, 0.95, uv.x);

  // --- 谷あいの街明かり ---

  // --- 中景の稜線 + リムライト ---
  float hMid = ridge(uv + par * 1.0, 4.3, 3.1, 0.13);
  float midBand = smoothstep(hMid + 0.004, hMid - 0.004, uv.y);
  col = mix(col, vec3(0.040, 0.060, 0.098), midBand * 0.85);
  float rim = smoothstep(0.010, 0.0, abs(uv.y - hMid));
  float litSide = mix(0.25, 1.0, smoothstep(0.15, 0.95, uv.x));
  col += vec3(0.55, 0.72, 1.0) * rim * 0.30 * litSide;

  // --- 稜線の向こうに広がる街明かり（見えている地平線に沿わせる） ---
  float townY = hMid + 0.010;
  float tw0 = exp(-pow((uv.y - townY) * 38.0, 2.0));
  vec2 tp = vec2(uv.x * 320.0, uv.y * 480.0);
  float tr = hash(floor(tp));
  float lamp = smoothstep(0.42, 0.0, length(fract(tp) - 0.5)) * step(0.78, tr);
  float townMask = smoothstep(0.08, 0.55, fbm(vec2(uv.x * 4.5, 2.0)));
  col += vec3(1.0, 0.82, 0.55) * lamp * tw0 * townMask * 0.75;
  col += vec3(0.60, 0.45, 0.28) * tw0 * townMask * 0.16;   // 光害の靄

  // --- 近景（輪郭のぼけはポストプロセスの DoF が担当） ---
  float hNear = ridge(uv + par * 1.9, 9.1, 4.5, 0.10);
  float nearBand = smoothstep(hNear + 0.004, hNear - 0.004, uv.y);
  col = mix(col, vec3(0.016, 0.024, 0.040), nearBand);

  // 近景の地面に落ちる月明かり
  float groundLit = smoothstep(hNear, hNear + 0.10, uv.y) * nearBand;
  col += vec3(0.16, 0.22, 0.34) * groundLit * 0.25 * smoothstep(0.2, 0.9, uv.x);

  // --- 霧（手前ほど濃い） ---
  float fogA = fbm(vec2(uv.x * 2.1 + t * 0.030, uv.y * 2.4 - t * 0.010));
  float fogB = fbm(vec2(uv.x * 5.3 - t * 0.018, uv.y * 4.1 + t * 0.008));
  float fog = mix(fogA, fogB, 0.45);
  fog = smoothstep(0.38, 0.92, fog) * smoothstep(0.80, 0.10, uv.y);
  col += vec3(0.34, 0.48, 0.66) * fog * 0.16;

  // --- 粒状感・ビネット ---
  col += (hash(gl_FragCoord.xy + t) - 0.5) * 0.020;
  float vig = smoothstep(1.28, 0.35, length((uv - 0.5) * vec2(1.12, 1.0)));
  col *= mix(0.70, 1.0, vig);

  // --- 時間帯の色調（CSS filter と同じ変換） ---
  col = applyTint(col);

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

  // 手前（ピント面より下）は強めに、空は控えめにぼかす
  float d = abs(uv.y - u_focus);
  if (uv.y < u_focus) d *= 1.45;   // 手前は強く
  else d *= 0.55;                  // 空は控えめ（星を潰さない）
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
export const HD2D_OFF = "css";

/**
 * URL パラメータがあれば localStorage に反映する（?hd2d=webgl / ?hd2d=css）。
 * WebGL が既定なので、`?hd2d=webgl` は明示的に戻すためだけに使う。
 */
export function syncHd2dFromUrl(): boolean {
  if (typeof window === "undefined") return false;
  try {
    const v = new URLSearchParams(window.location.search).get(HD2D_KEY);
    if (v === HD2D_VALUE) localStorage.setItem(HD2D_KEY, HD2D_VALUE);
    if (v === HD2D_OFF || v === "off") localStorage.setItem(HD2D_KEY, HD2D_OFF);
    return hd2dEnabled();
  } catch {
    return false;
  }
}

/** 既定で有効。`css` を選んだ人だけが従来の背景になる。 */
export function hd2dEnabled(): boolean {
  if (typeof window === "undefined") return true;
  try {
    return localStorage.getItem(HD2D_KEY) !== HD2D_OFF;
  } catch {
    return true;
  }
}

/** 明示的にオフにする（次の訪問でも CSS 背景のまま）。 */
export function disableHd2d() {
  try {
    localStorage.setItem(HD2D_KEY, HD2D_OFF);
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
    const uTint = gl.getUniformLocation(progScene, "u_tint");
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

    // 時間帯の色調（1分ごとに更新。CSS側の skyTint と同じ計算）
    let tint = tintFromLocalTime(new Date());
    let tintAt = performance.now();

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

      const now = performance.now();
      if (now - tintAt > 60_000) {
        tint = tintFromLocalTime(new Date());
        tintAt = now;
      }

      // --- パス1: シーンを FBO へ ---
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.viewport(0, 0, w, h);
      gl.useProgram(progScene);
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.enableVertexAttribArray(locScene);
      gl.vertexAttribPointer(locScene, 2, gl.FLOAT, false, 0, 0);
      gl.uniform2f(uRes, w, h);
      gl.uniform1f(uTime, (now - t0) / 1000);
      gl.uniform2f(uPar, parX, parY);
      gl.uniform3f(uTint, tint.hueShift, tint.sat, tint.bright);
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
      // 小物の高さ（下から 0.22）にピント。手前と空はぼける。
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
