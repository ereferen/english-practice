/**
 * 背景の「情景（シーン）」と「時間帯の配色」。
 *
 * - シーンは4種: 谷あいの街 / 水の都 / 砂漠の街 / 雪原。
 *   既定はランダム（読み込みごと）。`?scene=water` などで固定できる。
 * - 時間帯は4帯（夜 / 夜明け / 昼 / 夕暮れ）のキーフレームを線形補間し、
 *   空の上下色・光源色・星の見え方・天体の位置を返す。
 *
 * ここで計算した値をシェーダの uniform に渡す（GLSL 側では分岐だけ）。
 */

export const SCENES = ["valley", "water", "desert", "snow"] as const;
export type SceneId = (typeof SCENES)[number];

export const SCENE_LABELS: Record<SceneId, string> = {
  valley: "谷あいの街",
  water: "水の都",
  desert: "砂漠の街",
  snow: "雪原",
};

export function isSceneId(v: string | null): v is SceneId {
  return v !== null && (SCENES as readonly string[]).includes(v);
}

/** URL の ?scene= が有効ならそれ、無ければランダム。 */
export function pickScene(search?: string): SceneId {
  if (search !== undefined) {
    const v = new URLSearchParams(search).get("scene");
    if (isSceneId(v)) return v;
  }
  return SCENES[Math.floor(Math.random() * SCENES.length)];
}

export type RGB = [number, number, number];

export interface SkyPalette {
  /** 画面最上部の色 */
  top: RGB;
  /** 地平線付近の色 */
  bottom: RGB;
  /** 月／太陽の色 */
  light: RGB;
  /** 星の見え方（0=昼で見えない, 1=夜） */
  starVis: number;
  /** 天体の画面内位置（0..1） */
  body: [number, number];
  /** 天体の大きさ（半径） */
  bodySize: number;
  /** 霧の色 */
  haze: RGB;
}

interface Keyframe extends SkyPalette {
  hour: number;
}

const KF: Keyframe[] = [
  {
    hour: 0,
    top: [0.012, 0.018, 0.036],
    bottom: [0.070, 0.115, 0.190],
    light: [1.0, 0.93, 0.78],
    starVis: 1.0,
    body: [0.78, 0.90],
    bodySize: 0.058,
    haze: [0.34, 0.48, 0.66],
  },
  {
    hour: 5.5,
    top: [0.030, 0.040, 0.085],
    bottom: [0.240, 0.180, 0.230],
    light: [1.0, 0.85, 0.65],
    starVis: 0.55,
    body: [0.30, 0.34],
    bodySize: 0.050,
    haze: [0.45, 0.36, 0.40],
  },
  {
    hour: 7.5,
    top: [0.110, 0.180, 0.330],
    bottom: [0.760, 0.480, 0.330],
    light: [1.0, 0.72, 0.42],
    starVis: 0.10,
    body: [0.24, 0.42],
    bodySize: 0.062,
    haze: [0.70, 0.48, 0.38],
  },
  {
    hour: 9.5,
    top: [0.110, 0.220, 0.420],
    bottom: [0.780, 0.620, 0.500],
    light: [1.0, 0.86, 0.62],
    starVis: 0.02,
    body: [0.36, 0.52],
    bodySize: 0.060,
    haze: [0.72, 0.62, 0.56],
  },
  {
    hour: 12,
    top: [0.140, 0.300, 0.540],
    bottom: [0.640, 0.720, 0.800],
    light: [1.0, 0.97, 0.88],
    starVis: 0.0,
    body: [0.62, 0.80],
    bodySize: 0.055,
    haze: [0.70, 0.80, 0.92],
  },
  {
    hour: 16.5,
    top: [0.120, 0.170, 0.330],
    bottom: [0.780, 0.440, 0.260],
    light: [1.0, 0.70, 0.40],
    starVis: 0.15,
    body: [0.28, 0.46],
    bodySize: 0.064,
    haze: [0.72, 0.46, 0.34],
  },
  {
    hour: 18.5,
    top: [0.045, 0.050, 0.120],
    bottom: [0.360, 0.210, 0.220],
    light: [1.0, 0.78, 0.55],
    starVis: 0.55,
    body: [0.36, 0.30],
    bodySize: 0.052,
    haze: [0.42, 0.32, 0.36],
  },
  {
    hour: 20.5,
    top: [0.012, 0.018, 0.036],
    bottom: [0.070, 0.115, 0.190],
    light: [1.0, 0.93, 0.78],
    starVis: 1.0,
    body: [0.78, 0.90],
    bodySize: 0.058,
    haze: [0.34, 0.48, 0.66],
  },
  {
    hour: 24,
    top: [0.012, 0.018, 0.036],
    bottom: [0.070, 0.115, 0.190],
    light: [1.0, 0.93, 0.78],
    starVis: 1.0,
    body: [0.78, 0.90],
    bodySize: 0.058,
    haze: [0.34, 0.48, 0.66],
  },
];

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const mix3 = (a: RGB, b: RGB, t: number): RGB => [
  mix(a[0], b[0], t),
  mix(a[1], b[1], t),
  mix(a[2], b[2], t),
];

/** 0..24 の時刻から配色を補間して返す。 */
export function paletteForHour(hour: number): SkyPalette {
  const h = ((hour % 24) + 24) % 24;
  for (let i = 0; i < KF.length - 1; i++) {
    const a = KF[i];
    const b = KF[i + 1];
    if (h >= a.hour && h <= b.hour) {
      const t = b.hour === a.hour ? 0 : (h - a.hour) / (b.hour - a.hour);
      return {
        top: mix3(a.top, b.top, t),
        bottom: mix3(a.bottom, b.bottom, t),
        light: mix3(a.light, b.light, t),
        starVis: mix(a.starVis, b.starVis, t),
        body: [mix(a.body[0], b.body[0], t), mix(a.body[1], b.body[1], t)],
        bodySize: mix(a.bodySize, b.bodySize, t),
        haze: mix3(a.haze, b.haze, t),
      };
    }
  }
  const last = KF[KF.length - 1];
  return {
    top: last.top,
    bottom: last.bottom,
    light: last.light,
    starVis: last.starVis,
    body: last.body,
    bodySize: last.bodySize,
    haze: last.haze,
  };
}

export function paletteFromLocalTime(date: Date): SkyPalette {
  return paletteForHour(date.getHours() + date.getMinutes() / 60);
}

/* ------------------------------------------------------------------
   時間帯の手動指定（スライダー）
   - ?hour=22 が最優先
   - 次に localStorage（ユーザーがスライダーで選んだ値）
   - どちらも無ければ null = 端末の時計に従う
------------------------------------------------------------------- */

export const HOUR_KEY = "hd2d-hour";

const wrap24 = (n: number) => ((n % 24) + 24) % 24;

export function resolveHour(search?: string): number | null {
  if (search !== undefined) {
    const raw = new URLSearchParams(search).get("hour");
    if (raw !== null) {
      const n = Number(raw);
      if (Number.isFinite(n)) return wrap24(n);
    }
  }
  try {
    const v = localStorage.getItem(HOUR_KEY);
    if (v !== null && v !== "") {
      const n = Number(v);
      if (Number.isFinite(n)) return wrap24(n);
    }
  } catch {
    /* localStorage 不可でも動く */
  }
  return null;
}

/** null を渡すと「自動（端末の時計）」に戻す。 */
export function storeHour(hour: number | null) {
  try {
    if (hour === null) localStorage.removeItem(HOUR_KEY);
    else localStorage.setItem(HOUR_KEY, String(wrap24(hour)));
  } catch {
    /* noop */
  }
}

/** 22.5 -> "22:30" */
export function formatHour(h: number): string {
  const hh = Math.floor(h) % 24;
  const mm = Math.round((h - Math.floor(h)) * 60);
  return `${String(hh).padStart(2, "0")}:${String(mm === 60 ? 0 : mm).padStart(2, "0")}`;
}
