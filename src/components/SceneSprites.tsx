/**
 * HD-2D スプライト層: 背景の「道」に沿って置いたキャラクターと小物。
 *
 * 素材: Kenney「Platformer Art Complete Pack」（CC0 1.0 / パブリックドメイン）。
 *   出典とライセンスは src/assets/kenney/CREDITS.md。
 *
 * 配置の方針:
 *   - 小物はすべて **同じ地面の帯**（--ground）に載せる。上下に散らさない。
 *   - 遠近は *縦位置ではなく* サイズ・不透明度・ぼけで表す。
 *   - 左右反転（flip）で向きを散らし、同じ素材の繰り返しに見せない。
 *   - **情景（scene）ごとに小物のセットを変える**（水の都=橋/柵、砂漠=サボテン/枯れ木、雪原=針葉樹/イグルー）。
 */

import type { CSSProperties } from "react";
import styles from "./SceneSprites.module.css";
import type { SceneId } from "../app/sceneTheme";

import p3Walk from "../assets/kenney/p3_walk4.png";
import signPng from "../assets/kenney/sign.png";
import grassPng from "../assets/kenney/grass.png";
import torchPng from "../assets/kenney/torch.png";
import bushPng from "../assets/kenney/bush.png";
import rockPng from "../assets/kenney/rock.png";
import cactusPng from "../assets/kenney/cactus.png";
import deadTreePng from "../assets/kenney/deadTree.png";
import pinePng from "../assets/kenney/pineSapling.png";
import iglooPng from "../assets/kenney/igloo.png";
import bridgePng from "../assets/kenney/bridge.png";
import fencePng from "../assets/kenney/fence.png";
import boxPng from "../assets/kenney/box.png";

type Kind =
  | "trailSign"
  | "torch"
  | "grass"
  | "bush"
  | "rock"
  | "cactus"
  | "deadTree"
  | "pine"
  | "igloo"
  | "bridge"
  | "fence"
  | "box"
  | "wanderer";

interface Item {
  kind: Kind;
  x: number; // 画面左からの %（要素の中心）
  scale: number; // 1 = 基準サイズ
  depth: "far" | "mid" | "near";
  flip?: boolean;
  glow?: boolean;
}

/* 画像と基準サイズ（scale=1 のとき）。wanderer は歩行ストリップの1フレーム幅。 */
const SPRITES: Record<Kind, { src: string; w: number; h: number }> = {
  trailSign: { src: signPng, w: 46, h: 46 },
  torch: { src: torchPng, w: 34, h: 58 },
  grass: { src: grassPng, w: 52, h: 38 },
  bush: { src: bushPng, w: 54, h: 22 },
  rock: { src: rockPng, w: 46, h: 28 },
  cactus: { src: cactusPng, w: 34, h: 50 },
  deadTree: { src: deadTreePng, w: 52, h: 64 },
  pine: { src: pinePng, w: 42, h: 54 },
  igloo: { src: iglooPng, w: 62, h: 44 },
  bridge: { src: bridgePng, w: 96, h: 28 },
  fence: { src: fencePng, w: 72, h: 58 },
  box: { src: boxPng, w: 34, h: 34 },
  wanderer: { src: p3Walk, w: 54, h: 73 },
};

/* 情景ごとの並び。x は 6%〜86%（右端の「? ショートカット」と重ねない）。 */
const SCENE_ITEMS: Record<SceneId, Item[]> = {
  // 谷あいの街: 道しるべ → たいまつ → 旅人 → 草むら
  valley: [
    { kind: "trailSign", x: 9, scale: 0.62, depth: "far" },
    { kind: "grass", x: 14, scale: 0.5, depth: "far", flip: true },
    { kind: "torch", x: 20, scale: 0.72, depth: "mid", glow: true },
    { kind: "grass", x: 25, scale: 0.7, depth: "mid" },
    { kind: "wanderer", x: 33, scale: 1, depth: "near" },
    { kind: "grass", x: 40, scale: 0.85, depth: "near", flip: true },
    { kind: "bush", x: 48, scale: 0.6, depth: "far", flip: true },
    { kind: "grass", x: 55, scale: 0.45, depth: "far" },
    { kind: "torch", x: 62, scale: 0.5, depth: "far", glow: true },
    { kind: "grass", x: 70, scale: 0.6, depth: "mid", flip: true },
    { kind: "trailSign", x: 78, scale: 0.42, depth: "far", flip: true },
    { kind: "rock", x: 84, scale: 0.4, depth: "far" },
  ],

  // 水の都: 橋・柵・荷箱・街灯。水面際に並べる
  water: [
    { kind: "fence", x: 12, scale: 0.7, depth: "far" },
    { kind: "bridge", x: 27, scale: 0.85, depth: "mid" },
    { kind: "torch", x: 36, scale: 0.8, depth: "mid", glow: true },
    { kind: "box", x: 43, scale: 0.7, depth: "near" },
    { kind: "wanderer", x: 50, scale: 0.9, depth: "near" },
    { kind: "grass", x: 58, scale: 0.5, depth: "far", flip: true },
    { kind: "bridge", x: 70, scale: 0.55, depth: "far" },
    { kind: "torch", x: 79, scale: 0.5, depth: "far", glow: true },
    { kind: "fence", x: 86, scale: 0.45, depth: "far", flip: true },
  ],

  // 砂漠の街: サボテン・枯れ木・岩・焚き火
  desert: [
    { kind: "deadTree", x: 11, scale: 0.8, depth: "far" },
    { kind: "rock", x: 17, scale: 0.5, depth: "far" },
    { kind: "cactus", x: 24, scale: 0.85, depth: "mid" },
    { kind: "torch", x: 31, scale: 0.7, depth: "mid", glow: true },
    { kind: "wanderer", x: 38, scale: 0.95, depth: "near" },
    { kind: "cactus", x: 47, scale: 0.55, depth: "far", flip: true },
    { kind: "rock", x: 54, scale: 0.6, depth: "mid" },
    { kind: "deadTree", x: 64, scale: 0.5, depth: "far", flip: true },
    { kind: "cactus", x: 73, scale: 0.65, depth: "mid" },
    { kind: "rock", x: 82, scale: 0.4, depth: "far" },
  ],

  // 雪原: 針葉樹・イグルー・岩・雪の茂み
  snow: [
    { kind: "pine", x: 10, scale: 0.75, depth: "far" },
    { kind: "rock", x: 16, scale: 0.45, depth: "far" },
    { kind: "pine", x: 22, scale: 0.95, depth: "mid" },
    { kind: "igloo", x: 31, scale: 0.75, depth: "mid" },
    { kind: "wanderer", x: 39, scale: 0.95, depth: "near" },
    { kind: "pine", x: 48, scale: 0.6, depth: "far", flip: true },
    { kind: "bush", x: 55, scale: 0.55, depth: "mid" },
    { kind: "pine", x: 64, scale: 0.85, depth: "mid", flip: true },
    { kind: "rock", x: 72, scale: 0.5, depth: "far" },
    { kind: "pine", x: 82, scale: 0.45, depth: "far" },
  ],
};

function itemStyle(item: Item): CSSProperties {
  const base = SPRITES[item.kind];
  const w = Math.round(base.w * item.scale);
  const h = Math.round(base.h * item.scale);
  return {
    left: `calc(${item.x}% - ${Math.round(w / 2)}px)`,
    width: `${w}px`,
    height: `${h}px`,
    backgroundImage: `url(${base.src})`,
    ...(item.kind === "wanderer"
      ? { backgroundSize: `${w * 4}px ${h}px`, ["--fw" as string]: `${w}px` }
      : { backgroundSize: "contain" }),
    transform: item.flip ? "scaleX(-1)" : undefined,
    zIndex: item.depth === "near" ? -1 : -2,
  };
}

/* 情景ごとの地面の高さ。小物はこの線に立つ。 */
const GROUND: Record<SceneId, string> = {
  valley: "7.5vh",
  water: "6vh", // 手前の岸（画面下端に張り付かない高さ）
  desert: "7vh",
  snow: "7vh",
};

export default function SceneSprites({ scene = "valley" }: { scene?: SceneId }) {
  const items = SCENE_ITEMS[scene] ?? SCENE_ITEMS.valley;
  return (
    <div
      aria-hidden="true"
      className={styles.band}
      data-scene={scene}
      style={{ "--ground": GROUND[scene] } as CSSProperties}
    >
      {/* 小物が立つ地面（道）。これがないと「浮いた飾り」に見える */}
      <div aria-hidden="true" className={styles.road} />
      {items.map((item, i) => (
        <div
          key={`${item.kind}-${i}`}
          aria-hidden="true"
          data-sprite={`${item.kind}-${item.depth}`}
          className={`${styles.sprite} ${styles[item.depth]} ${
            item.kind === "wanderer" ? styles.walker : ""
          } ${item.flip ? styles.flipped : ""}`}
          style={itemStyle(item)}
        >
          {item.glow && <i className={styles.torchGlow} aria-hidden="true" />}
        </div>
      ))}
    </div>
  );
}
