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
import {
  paletteForHour,
  paletteFromLocalTime,
  type SceneId,
  type SkyPalette,
} from "../app/sceneTheme";

const SCENE_INDEX: Record<SceneId, number> = {
  valley: 0,
  water: 1,
  desert: 2,
  snow: 3,
};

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
uniform vec3  u_skyTop;    // 空の上端
uniform vec3  u_skyBot;    // 地平線付近
uniform vec3  u_light;     // 月／太陽の色
uniform vec3  u_haze;      // 霧の色
uniform vec2  u_body;      // 天体の位置
uniform float u_bodySize;  // 天体の半径
uniform float u_star;      // 星の見え方（0=昼, 1=夜）
uniform int   u_scene;     // 0=谷 1=水の都 2=砂漠 3=雪原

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

void main() {
  vec2 uv = gl_FragCoord.xy / u_res;
  float t = u_time;

  // --- 空（時間帯の配色） ---
  vec3 col = mix(u_skyBot, u_skyTop, smoothstep(0.0, 1.0, uv.y));

  // --- 天の川（夜だけ。水の都では控えめ） ---
  float bandY = 0.58 + 0.16 * sin(uv.x * 2.1 + 0.8);
  float band = exp(-pow((uv.y - bandY) * 7.0, 2.0));
  float mw = fbm(uv * vec2(3.2, 5.4) + 11.0);
  float dust = fbm(uv * vec2(7.0, 9.0) - 4.0);
  mw = smoothstep(0.35, 0.95, mw) * band * (0.55 + 0.45 * smoothstep(0.2, 0.8, dust));
  float mwAmt = (u_scene == 1) ? 0.18 : 0.30;
  col += vec3(0.42, 0.50, 0.82) * mw * mwAmt * u_star;

  // --- 星（3層） ---
  float horizonFade = smoothstep(-0.02, 0.20, uv.y);
  col += starLayer(uv, 220.0, 140.0, 0.020, 0.35, t, vec3(0.82, 0.88, 1.0)) * u_star * horizonFade;
  col += starLayer(uv, 130.0, 82.0, 0.012, 0.70, t, vec3(0.92, 0.95, 1.0)) * u_star * horizonFade;
  col += starLayer(uv, 74.0, 46.0, 0.006, 1.30, t, vec3(1.0, 0.97, 0.90)) * u_star * horizonFade;

  // --- 月／太陽 ---
  vec2 md = (uv - u_body) * vec2(u_res.x / u_res.y, 1.0);
  float mdist = length(md);
  float disc = smoothstep(u_bodySize, u_bodySize * 0.94, mdist);
  float maria = smoothstep(0.32, 0.72, fbm(md * 30.0)) * (1.0 - smoothstep(0.25, 0.6, u_star));
  float glow = exp(-mdist * 9.0) * 0.40 + exp(-mdist * 2.8) * 0.14;
  float halo = exp(-pow((mdist - u_bodySize * 1.8) * 26.0, 2.0)) * 0.22;
  float limb = 0.86 + 0.14 * smoothstep(u_bodySize * 1.07, 0.0, mdist);
  col += u_light * disc * limb * (1.06 - maria * 0.46);
  col += u_light * (glow + halo * 0.6) * (0.45 + 0.55 * u_star);

  // --- 光条（ゆっくり横に流れる） ---
  float shaft = fbm(vec2(uv.x * 3.0 + t * 0.02, uv.y * 1.2));
  shaft = pow(max(0.0, shaft - 0.35), 2.2);
  col += u_light * shaft * 0.14;

  // --- 雲（地平線近くをゆっくり流れる） ---
  float cl = fbm(vec2(uv.x * 2.4 + t * 0.008, uv.y * 7.0 - t * 0.004));
  cl = smoothstep(0.52, 0.95, cl) * smoothstep(0.52, 0.30, uv.y) * smoothstep(0.16, 0.30, uv.y);
  col = mix(col, mix(u_haze, vec3(0.75, 0.72, 0.68), 0.30), cl * 0.20);

  vec2 par = u_par * 0.012;

  if (u_scene == 1) {
    /* ===== 水の都 ===== */
    // 対岸（低い建物のシルエット）
    float hShore = 0.150 + 0.020 * sin(uv.x * 9.0 + 1.3) + 0.010 * sin(uv.x * 23.0);
    float shore = smoothstep(hShore + 0.003, hShore - 0.003, uv.y);
    col = mix(col, mix(u_skyTop, vec3(0.02, 0.03, 0.06), 0.55), shore * 0.7);

    // 水面
    float waterTop = hShore - 0.004;
    float water = smoothstep(waterTop + 0.002, waterTop - 0.002, uv.y);
    float ripple = 0.5 + 0.5 * sin(uv.y * 220.0 + t * 1.6 + sin(uv.x * 12.0) * 2.0);
    vec3 waterCol = mix(vec3(0.020, 0.035, 0.070), vec3(0.045, 0.075, 0.130), ripple * 0.6);
    col = mix(col, waterCol, water);

    // 灯り（岸に沿って並ぶ街灯）
    vec2 tp = vec2(uv.x * 240.0, uv.y * 340.0);
    float tr = hash(floor(tp));
    float lamp = smoothstep(0.42, 0.0, length(fract(tp) - 0.5)) * step(0.72, tr);
    float tw0 = exp(-pow((uv.y - (hShore + 0.012)) * 60.0, 2.0));
    col += vec3(1.0, 0.80, 0.52) * lamp * tw0 * 0.9 * (0.2 + 0.8 * u_star);

    // 対岸の建物（シルエット + 窓明かり）
    float bx = floor(uv.x * 30.0);
    float bh = 0.012 + 0.055 * hash(vec2(bx, 7.0));
    float bld = step(hShore, uv.y) * step(uv.y, hShore + bh);
    col = mix(col, vec3(0.018, 0.026, 0.048), bld * 0.95);
    vec2 wp = vec2(uv.x * 420.0, uv.y * 700.0);
    float winRnd = hash(floor(wp));
    col += vec3(1.0, 0.82, 0.50) * step(0.90, winRnd) * bld * 0.9 * (0.2 + 0.8 * u_star);

    // 月の照り返し: 縦に伸びる光の柱（横縞にならないよう x で絞る）
    float refCol = exp(-pow((uv.x - u_body.x) * 26.0, 2.0));
    float refLen = smoothstep(waterTop, waterTop - 0.13, uv.y) * water;
    float shimmer = 0.45 + 0.55 * sin(uv.y * 340.0 + sin(uv.x * 30.0) * 3.0 + t * 1.5);
    col += u_light * refCol * refLen * shimmer * 0.42;

    // 近景の岸（手前の桟橋）
    float hNearW = 0.045 + 0.012 * sin(uv.x * 5.0);
    float nearW = smoothstep(hNearW + 0.003, hNearW - 0.003, uv.y);
    col = mix(col, vec3(0.014, 0.020, 0.034), nearW);

  } else if (u_scene == 2) {
    /* ===== 砂漠の街 ===== */
    float hD1 = 0.150 + 0.055 * sin(uv.x * 3.1 + 0.6) + 0.020 * sin(uv.x * 7.7);
    vec3 duneFar = mix(mix(u_haze, vec3(0.10, 0.08, 0.07), 0.55),
                       vec3(0.52, 0.42, 0.30), (1.0 - u_star) * 0.7);
    col = mix(col, duneFar, smoothstep(hD1 + 0.004, hD1 - 0.004, uv.y) * 0.85);
    float hD2 = 0.075 + 0.040 * sin(uv.x * 2.2 + 2.1) + 0.015 * sin(uv.x * 6.3);
    vec3 duneCol = mix(vec3(0.055, 0.042, 0.038), vec3(0.46, 0.35, 0.22), (1.0 - u_star) * 0.8);
    col = mix(col, duneCol, smoothstep(hD2 + 0.004, hD2 - 0.004, uv.y) * 0.95);
    // 砂紋（風紋）
    float sand = sin(uv.x * 60.0 + sin(uv.y * 30.0) * 2.0) * 0.5 + 0.5;
    float sandBand = smoothstep(hD2 + 0.05, hD2, uv.y) * smoothstep(0.0, 0.02, hD2 - uv.y);
    col += u_haze * sand * sandBand * 0.05;
    // オアシスの街（低い家並み + ドーム）
    float dBase = hD1 - 0.006;
    float near = exp(-pow((uv.x - 0.34) * 7.0, 2.0));
    float houseH = 0.018 + 0.042 * hash(vec2(floor(uv.x * 70.0), 2.0));
    float house = step(dBase, uv.y) * step(uv.y, dBase + houseH) * step(0.30, near);
    col = mix(col, vec3(0.030, 0.024, 0.030), house * 0.95);
    // 窓明かり
    vec2 dwp = vec2(uv.x * 480.0, uv.y * 800.0);
    col += vec3(1.0, 0.74, 0.42) * step(0.88, hash(floor(dwp))) * house * 0.9 * (0.2 + 0.8 * u_star);
    // ドーム（モスクの屋根）
    float dome = smoothstep(0.026, 0.0, length(vec2((uv.x - 0.34) * 3.4, uv.y - (dBase + 0.006))));
    col += vec3(1.0, 0.62, 0.36) * dome * 0.26;
    // 尖塔（ミナレット）
    float towerX = 0.395;
    float tower = step(abs(uv.x - towerX), 0.004) * step(dBase, uv.y) * step(uv.y, dBase + 0.115);
    col = mix(col, vec3(0.030, 0.024, 0.030), tower * 0.95);
    col += vec3(1.0, 0.72, 0.40) * smoothstep(0.012, 0.0, length(vec2((uv.x - towerX) * 6.0, uv.y - (dBase + 0.118)))) * 0.35;
    // 砂のきらめき
    col += vec3(0.95, 0.85, 0.70) * step(0.9965, hash(floor(uv * vec2(360.0, 300.0)))) * sandBand * 0.8;

  } else if (u_scene == 3) {
    /* ===== 雪原 ===== */
    // オーロラ（夜だけ）
    float aur = fbm(vec2(uv.x * 1.6 + t * 0.01, uv.y * 2.4 - t * 0.004));
    aur = smoothstep(0.42, 0.85, aur) * exp(-pow((uv.y - 0.72) * 3.2, 2.0));
    col += vec3(0.25, 0.95, 0.70) * aur * 0.22 * u_star;
    col += vec3(0.55, 0.45, 0.95) * aur * 0.10 * u_star;

    float hS1 = 0.140 + 0.050 * sin(uv.x * 2.6 + 1.1) + 0.020 * sin(uv.x * 6.1);
    float s1 = smoothstep(hS1 + 0.004, hS1 - 0.004, uv.y);
    col = mix(col, mix(vec3(0.16, 0.22, 0.34), u_skyBot, 0.35), s1 * 0.9);
    // 雪の照り返し（稜線の上端）
    col += vec3(0.80, 0.90, 1.0) * smoothstep(0.014, 0.0, abs(uv.y - hS1)) * 0.35;

    float hS2 = 0.070 + 0.035 * sin(uv.x * 1.8 + 2.4) + 0.014 * sin(uv.x * 5.3);
    float s2 = smoothstep(hS2 + 0.004, hS2 - 0.004, uv.y);
    col = mix(col, vec3(0.10, 0.14, 0.22), s2 * 0.95);

    // 針葉樹のシルエット（雪原の手前）
    float tx = floor(uv.x * 44.0);
    float txPos = fract(uv.x * 44.0) - 0.5;
    float th = 0.020 + 0.030 * hash(vec2(tx, 5.0));
    float hAbove = (uv.y - hS2) / th;
    float halfW = 0.30 * (1.0 - hAbove);
    float tree = step(abs(txPos), halfW) * step(0.0, hAbove) * step(hAbove, 1.0);
    col = mix(col, vec3(0.035, 0.055, 0.075), tree * 0.9);
    // 枝の雪
    col += vec3(0.80, 0.90, 1.0) * tree * step(0.55, hash(floor(uv * vec2(300.0, 300.0)))) * 0.10;

    // 雪面のきらめき
    col += vec3(0.85, 0.93, 1.0) * step(0.9968, hash(floor(uv * vec2(420.0, 340.0)))) * s2 * 0.9;

  } else {
    /* ===== 谷あいの街（既定） ===== */
    float hFar = ridge(uv + par * 0.5, 1.7, 2.2, 0.16);
    float farBand = smoothstep(hFar + 0.004, hFar - 0.004, uv.y);
    col = mix(col, vec3(0.075, 0.108, 0.175), farBand * 0.55);
    float snow = smoothstep(0.012, 0.0, abs(uv.y - hFar)) * smoothstep(0.22, 0.55, hFar);
    col += vec3(0.72, 0.82, 1.0) * snow * 0.22 * smoothstep(0.1, 0.95, uv.x);

    float hMid = ridge(uv + par * 1.0, 4.3, 3.1, 0.13);
    float midBand = smoothstep(hMid + 0.004, hMid - 0.004, uv.y);
    col = mix(col, vec3(0.040, 0.060, 0.098), midBand * 0.85);
    float rim = smoothstep(0.010, 0.0, abs(uv.y - hMid));
    float litSide = mix(0.25, 1.0, smoothstep(0.15, 0.95, uv.x));
    col += vec3(0.55, 0.72, 1.0) * rim * 0.30 * litSide * (0.4 + 0.6 * u_star);

    // 街明かり（地平線に沿わせる）
    float townY = hMid + 0.010;
    float tw0 = exp(-pow((uv.y - townY) * 38.0, 2.0));
    vec2 tp = vec2(uv.x * 320.0, uv.y * 480.0);
    float tr = hash(floor(tp));
    float lamp = smoothstep(0.42, 0.0, length(fract(tp) - 0.5)) * step(0.78, tr);
    float townMask = smoothstep(0.08, 0.55, fbm(vec2(uv.x * 4.5, 2.0)));
    col += vec3(1.0, 0.82, 0.55) * lamp * tw0 * townMask * 0.75 * (0.3 + 0.7 * u_star);
    col += vec3(0.60, 0.45, 0.28) * tw0 * townMask * 0.16 * (0.3 + 0.7 * u_star);

    float hNear = ridge(uv + par * 1.9, 9.1, 4.5, 0.10);
    float nearBand = smoothstep(hNear + 0.004, hNear - 0.004, uv.y);
    col = mix(col, vec3(0.016, 0.024, 0.040), nearBand);
    float groundLit = smoothstep(hNear, hNear + 0.10, uv.y) * nearBand;
    col += vec3(0.16, 0.22, 0.34) * groundLit * 0.25 * smoothstep(0.2, 0.9, uv.x);
  }

  // --- 霧（手前ほど濃い） ---
  float fogA = fbm(vec2(uv.x * 2.1 + t * 0.030, uv.y * 2.4 - t * 0.010));
  float fogB = fbm(vec2(uv.x * 5.3 - t * 0.018, uv.y * 4.1 + t * 0.008));
  float fog = mix(fogA, fogB, 0.45);
  fog = smoothstep(0.38, 0.92, fog) * smoothstep(0.80, 0.10, uv.y);
  col += u_haze * fog * 0.16;

  // 昼は地表にも光を回す（夜の露出のままだと「青空の夜景」に見える）
  float day = 1.0 - u_star;
  col = mix(col, col * 2.1 + vec3(0.075, 0.082, 0.098), day * 0.75);

  // --- 粒状感・ビネット ---
  col += (hash(gl_FragCoord.xy + t) - 0.5) * 0.020;
  float vig = smoothstep(1.28, 0.35, length((uv - 0.5) * vec2(1.12, 1.0)));
  col *= mix(0.70, 1.0, vig);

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
uniform float u_bloom;   // 明るい部分のにじみ（0で無効）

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
  vec4 base = sum / total;

  // --- ブルーム: 明るいところだけを広く集めて足す（HD-2Dの光り方） ---
  vec3 bloom = vec3(0.0);
  for (int j = 0; j < 8; j++) {
    float fj = float(j);
    float ang = fj * 0.7853982;                       // 45度ずつ
    vec2 off = vec2(cos(ang), sin(ang)) * (7.0 + 9.0 * fract(fj * 0.31)) * u_texel;
    vec3 c = texture(u_tex, uv + off).rgb;
    bloom += max(c - 0.55, vec3(0.0));
  }
  bloom /= 8.0;
  outColor = vec4(base.rgb + bloom * u_bloom, 1.0);
}
`;

function compile(gl: WebGL2RenderingContext, type: number, src: string) {
  const sh = gl.createShader(type);
  if (!sh) return null;
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    // 開発時の切り分け用（本番でも害はない）
    const log = gl.getShaderInfoLog(sh) ?? "";
    (window as unknown as { __shaderErr?: string }).__shaderErr = log;
    console.error("[hd2d] shader compile failed:", log);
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

export default function WebglBackdrop({
  onFail,
  scene = "valley",
  hour = null,
}: {
  onFail?: () => void;
  scene?: SceneId;
  hour?: number | null;
}) {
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
    const uSkyTop = gl.getUniformLocation(progScene, "u_skyTop");
    const uSkyBot = gl.getUniformLocation(progScene, "u_skyBot");
    const uLight = gl.getUniformLocation(progScene, "u_light");
    const uHaze = gl.getUniformLocation(progScene, "u_haze");
    const uBody = gl.getUniformLocation(progScene, "u_body");
    const uBodySize = gl.getUniformLocation(progScene, "u_bodySize");
    const uStar = gl.getUniformLocation(progScene, "u_star");
    const uScene = gl.getUniformLocation(progScene, "u_scene");
    const uTex = gl.getUniformLocation(progPost, "u_tex");
    const uTexel = gl.getUniformLocation(progPost, "u_texel");
    const uFocus = gl.getUniformLocation(progPost, "u_focus");
    const uAmount = gl.getUniformLocation(progPost, "u_amount");
    const uBloom = gl.getUniformLocation(progPost, "u_bloom");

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

    // 情景と時間帯の配色（App から受け取る）
    const sceneIndex = SCENE_INDEX[scene];
    // 動作確認用（どの情景・配色で描いているかをDOMから読める）
    canvas.dataset.scene = scene;
    // 手動指定があれば固定、無ければ端末の時計に従う
    const readPalette = () =>
      hour === null ? paletteFromLocalTime(new Date()) : paletteForHour(hour);
    let palette: SkyPalette = readPalette();
    let paletteAt = performance.now();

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
      if (now - paletteAt > 60_000) {
        palette = readPalette();
        paletteAt = now;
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
      gl.uniform3f(uSkyTop, ...palette.top);
      gl.uniform3f(uSkyBot, ...palette.bottom);
      gl.uniform3f(uLight, ...palette.light);
      gl.uniform3f(uHaze, ...palette.haze);
      gl.uniform2f(uBody, ...palette.body);
      gl.uniform1f(uBodySize, palette.bodySize);
      gl.uniform1f(uStar, palette.starVis);
      gl.uniform1i(uScene, sceneIndex);
      canvas.dataset.palette = palette.bottom.map((v) => v.toFixed(2)).join(",") + "|" + palette.starVis.toFixed(2);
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
      // 夜は灯りが映えるよう強め、昼は控えめ
      gl.uniform1f(uBloom, 1.05 - 0.45 * (1.0 - palette.starVis));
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
  }, [onFail, scene, hour]);

  return (
    <canvas
      ref={ref}
      aria-hidden="true"
      className={styles.canvas}
      data-testid="hd2d-canvas"
    />
  );
}
