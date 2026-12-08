/**
 * HD-2D スプライト層: 背景の稜線に立つ 8bit キャラクターと小物。
 *
 * 画像アセットを持たず、ピクセルマップ（文字列）から SVG の <rect> を組み立てる。
 *  - ライセンス汚染なし・バンドル増分ほぼ0・色をシーンのパレットに合わせられる
 *  - すべて装飾（aria-hidden / pointer-events:none）
 *  - 月の方向に合わせたリムライト（drop-shadow）と、灯りのブルームを付ける
 *  - prefers-reduced-motion では静止
 *
 * 差し替えたいときは下の PIXELS / PALETTE を変えるだけでよい
 * （フリー素材に差し替える場合も、同じグリッドに描けばこの層はそのまま使える）。
 */

import styles from "./SceneSprites.module.css";

type Sprite = { rows: string[]; palette: Record<string, string> };

/* 旅人（12x14）。'.' は透明。 */
const WANDERER: Sprite = {
  rows: [
    "....hhhh....",
    "...hhhhhh...",
    "..hhhhhhhh..",
    "....ssss....",
    "....s..s....",
    "...cccccc...",
    "..cccccccc..",
    ".cccccccccc.",
    ".cc.cccc.cc.",
    ".cc.cccc.cc.",
    "....cccc....",
    "....c..c....",
    "...cc..cc...",
    "..ccc..ccc..",
  ],
  palette: { h: "#3a2f1e", s: "#e8c58f", c: "#2b3a56" },
};

/* 道しるべ（10x12） */
const SIGNPOST: Sprite = {
  rows: [
    "..........",
    ".wwwwwwww.",
    ".w.bbbb.w.",
    ".wwwwwwww.",
    ".w.bbbb.w.",
    ".wwwwwwww.",
    "....pp....",
    "....pp....",
    "....pp....",
    "....pp....",
    "...pppp...",
    "..pppppp..",
  ],
  palette: { w: "#6b5636", b: "#20180e", p: "#2a2114" },
};

/* 草むら（7x4） */
const GRASS: Sprite = {
  rows: ["...g...", ".g.g.g.", "g.ggg.g", "ggggggg"],
  palette: { g: "#1d2b1c" },
};

function toRects(sprite: Sprite, keyPrefix: string) {
  const rects: React.ReactElement[] = [];
  sprite.rows.forEach((row, y) => {
    row.split("").forEach((ch, x) => {
      const fill = sprite.palette[ch];
      if (!fill) return;
      rects.push(
        <rect
          key={`${keyPrefix}-${x}-${y}`}
          x={x}
          y={y}
          width={1}
          height={1}
          fill={fill}
        />,
      );
    });
  });
  return rects;
}

function SpriteSvg({ sprite, name }: { sprite: Sprite; name: string }) {
  const w = sprite.rows[0].length;
  const h = sprite.rows.length;
  return (
    <svg
      viewBox={`0 0 ${w} ${h}`}
      width="100%"
      height="100%"
      shapeRendering="crispEdges"
      aria-hidden="true"
      data-sprite={name}
    >
      {toRects(sprite, name)}
    </svg>
  );
}

export default function SceneSprites() {
  return (
    <>
      {/* 遠景: 小さく淡い */}
      <div aria-hidden="true" className={`${styles.sprite} ${styles.far1}`}>
        <SpriteSvg sprite={SIGNPOST} name="signpost" />
      </div>
      <div aria-hidden="true" className={`${styles.sprite} ${styles.far2}`}>
        <SpriteSvg sprite={GRASS} name="grass-far" />
      </div>

      {/* 中景: 道しるべと草 */}
      <div aria-hidden="true" className={`${styles.sprite} ${styles.mid1}`}>
        <SpriteSvg sprite={SIGNPOST} name="signpost-2" />
      </div>
      <div aria-hidden="true" className={`${styles.sprite} ${styles.mid2}`}>
        <SpriteSvg sprite={GRASS} name="grass-mid" />
      </div>

      {/* 近景: 旅人（いちばん大きく、灯りを持つ） */}
      <div aria-hidden="true" className={`${styles.sprite} ${styles.hero}`}>
        <SpriteSvg sprite={WANDERER} name="wanderer" />
        <i className={styles.lantern} aria-hidden="true" />
      </div>
      <div aria-hidden="true" className={`${styles.sprite} ${styles.nearGrass}`}>
        <SpriteSvg sprite={GRASS} name="grass-near" />
      </div>
    </>
  );
}
