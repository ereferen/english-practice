/**
 * HD-2D スプライト層: 背景の稜線に立つキャラクターと小物。
 *
 * 素材: Kenney「Platformer Art Complete Pack」（CC0 1.0 / パブリックドメイン）。
 *   src/assets/kenney/ に必要な PNG だけを置いてある（合計 20KB 未満）。
 *   出典とライセンスは src/assets/kenney/CREDITS.md を参照。
 *
 *  - すべて装飾（aria-hidden / pointer-events:none）
 *  - 夜のパレットに寄せるため CSS filter で色を落とし、月の方向にリムライトを付ける
 *  - 歩行は 4 フレームのスプライトストリップ + steps() で、ドット感を保つ
 *  - prefers-reduced-motion では静止、1024px 未満では非表示
 */

import styles from "./SceneSprites.module.css";
import p3Walk from "../assets/kenney/p3_walk4.png";
import signPng from "../assets/kenney/sign.png";
import grassPng from "../assets/kenney/grass.png";
import torchPng from "../assets/kenney/torch.png";

export default function SceneSprites() {
  return (
    <>
      {/* 遠景: 小さく淡い道しるべ */}
      <div
        aria-hidden="true"
        data-sprite="sign-far"
        className={`${styles.sprite} ${styles.farSign}`}
        style={{ backgroundImage: `url(${signPng})` }}
      />

      {/* 中景: たいまつ（灯り）と草 */}
      <div
        aria-hidden="true"
        data-sprite="torch"
        className={`${styles.sprite} ${styles.midTorch}`}
        style={{ backgroundImage: `url(${torchPng})` }}
      >
        <i className={styles.torchGlow} aria-hidden="true" />
      </div>
      <div
        aria-hidden="true"
        data-sprite="grass-mid"
        className={`${styles.sprite} ${styles.midGrass}`}
        style={{ backgroundImage: `url(${grassPng})` }}
      />

      {/* 近景: 歩く旅人 */}
      <div
        aria-hidden="true"
        data-sprite="wanderer"
        className={`${styles.sprite} ${styles.hero}`}
        style={{ backgroundImage: `url(${p3Walk})` }}
      />

      {/* 近景: 草（強めにボケさせて奥行きを出す） */}
      <div
        aria-hidden="true"
        data-sprite="grass-near"
        className={`${styles.sprite} ${styles.nearGrass}`}
        style={{ backgroundImage: `url(${grassPng})` }}
      />
    </>
  );
}
