/**
 * Issue #84: stage dressing — the app should feel like one picture,
 * with the UI set inside it. Two fixed decorative layers live in the
 * gutters of wide (≥1024px) viewports:
 *  - a distant rimlit mountain + castle silhouette (inline SVG, dim
 *    parchment-on-night, opacity ≤ 0.12)
 *  - a lantern-carrying traveler walking in place bottom-right
 *    (4-frame sprite sheet driven by CSS steps(), #85 style motion)
 * Purely decorative: aria-hidden, pointer-events none, below the UI
 * in z-order. Hidden entirely under prefers-reduced-motion's walker
 * (stands still on frame 0) and below 1024px.
 */
import type { CSSProperties } from "react";
import { useEffect } from "react";
import SceneSprites from "./SceneSprites";
import type { SceneId } from "../app/sceneTheme";
import styles from "./StageDressing.module.css";

/* Nightfall palette rimlight silhouette (viewBox 400x120) */
const MOUNTAINS_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 120" preserveAspectRatio="none">
  <polygon points="0,120 40,74 70,96 110,52 150,90 190,60 230,100 260,80 300,110 340,66 400,120" fill="#131c30"/>
  <polyline points="0,120 40,74 70,96 110,52 150,90 190,60 230,100 260,80 300,110 340,66 400,120" fill="none" stroke="#31415f" stroke-width="1.5"/>
  <g stroke="#8a7233" stroke-width="1.5" fill="none">
    <path d="M205 60 v-14 M201 46 h8 M203 50 h4"/>
  </g>
</svg>`;

const mountainsUrl = `url("data:image/svg+xml,${encodeURIComponent(MOUNTAINS_SVG)}")`;

/* ------------------------------------------------------------------
   HD-2D backdrop (案Bの実装): 奥行きのある3層の稜線 + 月 + 光条 + 霧。
   遠景=淡くぼかす / 中景=輪郭 / 近景=強くぼかす（被写界深度）。
   これがHD-2Dの要で、UIはこの上に載る。すべて装飾（aria-hidden）。
------------------------------------------------------------------- */
const RIDGE_FAR_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 160" preserveAspectRatio="none">
  <path d="M0 160 L0 96 L52 62 L96 88 L150 44 L206 82 L262 52 L318 92 L372 60 L428 96 L486 58 L540 90 L600 70 L600 160 Z" fill="#0e1728"/>
  <path d="M0 96 L52 62 L96 88 L150 44 L206 82 L262 52 L318 92 L372 60 L428 96 L486 58 L540 90 L600 70" fill="none" stroke="#2b3d5e" stroke-width="1.2" opacity=".8"/>
</svg>`;

const RIDGE_MID_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 160" preserveAspectRatio="none">
  <path d="M0 160 L0 118 L44 92 L88 116 L140 78 L188 108 L236 74 L290 112 L338 86 L392 118 L446 84 L500 114 L556 90 L600 112 L600 160 Z" fill="#0a111e"/>
  <g stroke="#3a4c6b" stroke-width="1" fill="none" opacity=".55">
    <path d="M140 78 v-8 h6 v8"/><path d="M446 84 v-7 h5 v7"/>
  </g>
</svg>`;

const RIDGE_NEAR_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 120" preserveAspectRatio="none">
  <path d="M0 120 L0 92 L58 74 L112 96 L170 70 L228 98 L286 76 L344 100 L402 74 L462 98 L520 78 L578 96 L600 86 L600 120 Z" fill="#05080f"/>
</svg>`;

const ridgeFarUrl = `url("data:image/svg+xml,${encodeURIComponent(RIDGE_FAR_SVG)}")`;
const ridgeMidUrl = `url("data:image/svg+xml,${encodeURIComponent(RIDGE_MID_SVG)}")`;
const ridgeNearUrl = `url("data:image/svg+xml,${encodeURIComponent(RIDGE_NEAR_SVG)}")`;

/* Issue #93: firefly motes — deterministic positions/timings so SSR
   tests stay stable and reloads don't reshuffle the scene. Spread over
   the right-hand gutter where the traveler walks. */
interface Mote {
  x: string;
  y: string;
  dur: string;
  delay: string;
}

const MOTES: Mote[] = [
  { x: "8%", y: "18%", dur: "9s", delay: "0s" },
  { x: "26%", y: "9%", dur: "12s", delay: "-3s" },
  { x: "44%", y: "24%", dur: "10.5s", delay: "-6s" },
  { x: "61%", y: "6%", dur: "13s", delay: "-2s" },
  { x: "75%", y: "30%", dur: "8.5s", delay: "-5.5s" },
  { x: "90%", y: "14%", dur: "11s", delay: "-8s" },
  { x: "18%", y: "38%", dur: "14s", delay: "-4s" },
];

function moteStyle(m: Mote): CSSProperties {
  return {
    "--x": m.x,
    "--y": m.y,
    "--dur": m.dur,
    "--delay": m.delay,
  } as CSSProperties;
}

export default function StageDressing({
  hd2d = false,
  scene = "valley",
}: {
  hd2d?: boolean;
  scene?: SceneId;
}) {
  // HD-2D: ポインタ位置で層をわずかにずらす（カメラのパンの代わり）。
  // reduced-motion では何もしない。値は CSS 変数に置くだけで再描画しない。
  useEffect(() => {
    if (typeof window === "undefined") return;
    const mq = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (mq?.matches) return;
    let raf = 0;
    const onMove = (e: PointerEvent) => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const x = (e.clientX / window.innerWidth - 0.5) * 2;
        const y = (e.clientY / window.innerHeight - 0.5) * 2;
        const root = document.documentElement.style;
        root.setProperty("--par-x", x.toFixed(3));
        root.setProperty("--par-y", y.toFixed(3));
      });
    };
    window.addEventListener("pointermove", onMove, { passive: true });
    return () => {
      window.removeEventListener("pointermove", onMove);
      cancelAnimationFrame(raf);
    };
  }, []);

  return (
    <>
      {/* HD-2D: 空・月・光条（最奥）。WebGL版が有効なときはそちらに任せる */}
      {!hd2d && (
        <>
          <div aria-hidden="true" className={styles.hdSky} />
          <div aria-hidden="true" className={styles.hdMoon} />
          <div aria-hidden="true" className={styles.hdShafts} />
          {/* HD-2D: 3層の稜線（遠→近）。近景ほど強くぼかして被写界深度を出す */}
          <div
            aria-hidden="true"
            className={styles.hdRidgeFar}
            style={{ backgroundImage: ridgeFarUrl }}
          />
          <div
            aria-hidden="true"
            className={styles.hdRidgeMid}
            style={{ backgroundImage: ridgeMidUrl }}
          />
          <div
            aria-hidden="true"
            className={styles.hdRidgeNear}
            style={{ backgroundImage: ridgeNearUrl }}
          />
          {/* HD-2D: 手前の靄（ボケ） */}
          <div aria-hidden="true" className={styles.hdHaze} />
        </>
      )}
      {!hd2d && (
        <div
          aria-hidden="true"
          className={styles.mountains}
          style={{ backgroundImage: mountainsUrl }}
        />
      )}
      {/* #97: time-of-day tone — one fixed veil gradient whose colour
          and alpha follow the --sky-* custom properties */}
      {/* HD-2D: 8bit のキャラクターと小物（CSS版・WebGL版のどちらでも出す） */}
      <SceneSprites scene={scene} />
      <div aria-hidden="true" className={styles.skyVeil} />
      {/* #93 ambient layers: star parallax, drifting mist, fireflies。
          WebGL版は星空・霧・稜線を自前で描くため、二重にならないよう CSS 側は出さない。
          （蛍のモートは WebGL 側に無いので残す） */}
      {!hd2d && (
        <>
          <div aria-hidden="true" className={styles.starsFar} />
          <div aria-hidden="true" className={styles.starsNear} />
          <div aria-hidden="true" className={styles.mist} />
        </>
      )}
      <div aria-hidden="true" className={styles.motes}>
        {MOTES.map((m, i) => (
          <span key={i} className={styles.mote} style={moteStyle(m)} />
        ))}
      </div>
    </>
  );
}
