/**
 * HD-2D スプライト層: 背景の「道」に沿って置いたキャラクターと小物。
 *
 * 素材: Kenney「Platformer Art Complete Pack」（CC0 1.0 / パブリックドメイン）。
 *   出典とライセンスは src/assets/kenney/CREDITS.md。
 *
 * 配置の方針（以前は%でバラ撒いていたのを、意味のある構図に直した）:
 *   - 小物はすべて **同じ地面の帯**（--ground）に載せる。上下に散らさない。
 *   - 左から「道しるべ → たいまつ → 旅人 → 草むら」と、道を歩く並びにする。
 *   - 遠近は *縦位置ではなく* サイズ・不透明度・ぼけで表す（同じ帯の上で）。
 *   - 左右反転（flip）で草の向きを散らし、同じ素材の繰り返しに見せない。
 *
 * 位置を変えたいときは ITEMS の x / scale / depth を編集するだけでよい。
 */

import type { CSSProperties } from "react";
import styles from "./SceneSprites.module.css";
import p3Walk from "../assets/kenney/p3_walk4.png";
import signPng from "../assets/kenney/sign.png";
import grassPng from "../assets/kenney/grass.png";
import torchPng from "../assets/kenney/torch.png";

type Kind = "trailSign" | "torch" | "grass" | "wanderer";

interface Item {
  kind: Kind;
  x: number; // 画面左からの %（要素の中心）
  scale: number; // 1 = 基準サイズ
  depth: "far" | "mid" | "near";
  flip?: boolean;
  glow?: boolean;
}

/* 道に沿った並び。x は 6%〜86% に収め、右端の「? ショートカット」と重ねない。 */
const ITEMS: Item[] = [
  { kind: "trailSign", x: 9, scale: 0.62, depth: "far" },
  { kind: "grass", x: 14, scale: 0.5, depth: "far", flip: true },
  { kind: "torch", x: 20, scale: 0.72, depth: "mid", glow: true },
  { kind: "grass", x: 25, scale: 0.7, depth: "mid" },
  { kind: "wanderer", x: 33, scale: 1, depth: "near" },
  { kind: "grass", x: 40, scale: 0.85, depth: "near", flip: true },
  { kind: "grass", x: 48, scale: 0.5, depth: "far", flip: true },
  { kind: "grass", x: 55, scale: 0.45, depth: "far" },
  { kind: "torch", x: 62, scale: 0.5, depth: "far", glow: true },
  { kind: "grass", x: 70, scale: 0.6, depth: "mid", flip: true },
  { kind: "trailSign", x: 78, scale: 0.42, depth: "far", flip: true },
  { kind: "grass", x: 84, scale: 0.4, depth: "far" },
];

const SPRITES: Record<Kind, string> = {
  trailSign: signPng,
  torch: torchPng,
  grass: grassPng,
  wanderer: p3Walk,
};

/* 基準サイズ（scale=1 のとき）。wanderer は歩行ストリップの1フレーム幅。 */
const BASE: Record<Kind, { w: number; h: number }> = {
  trailSign: { w: 46, h: 46 },
  torch: { w: 44, h: 44 },
  grass: { w: 52, h: 38 },
  wanderer: { w: 54, h: 73 },
};

function itemStyle(item: Item): CSSProperties {
  const base = BASE[item.kind];
  const w = Math.round(base.w * item.scale);
  const h = Math.round(base.h * item.scale);
  return {
    left: `calc(${item.x}% - ${Math.round(w / 2)}px)`,
    width: `${w}px`,
    height: `${h}px`,
    backgroundImage: `url(${SPRITES[item.kind]})`,
    ...(item.kind === "wanderer"
      ? { backgroundSize: `${w * 4}px ${h}px`, ["--fw" as string]: `${w}px` }
      : { backgroundSize: "contain" }),
    transform: item.flip ? "scaleX(-1)" : undefined,
    zIndex: item.depth === "near" ? -1 : -2,
  };
}

export default function SceneSprites() {
  return (
    <div aria-hidden="true" className={styles.band}>
      {/* 小物が立つ地面（道）。これがないと「浮いた飾り」に見える */}
      <div aria-hidden="true" className={styles.road} />
      {ITEMS.map((item, i) => (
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
