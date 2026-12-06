export interface Rgb {
  r: number; // 0..255
  g: number; // 0..255
  b: number; // 0..255
}

export interface Oklab {
  L: number; // 0..1
  a: number; // ~ -0.4..0.4
  b: number; // ~ -0.4..0.4
}

export interface Oklch {
  L: number; // 0..1
  C: number; // 0..~0.37
  H: number; // 0..360
}

export function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

export function normalizeHue(h: number): number {
  const m = h % 360;
  return m < 0 ? m + 360 : m;
}

export function hueDistance(h1: number, h2: number): number {
  const d = Math.abs(normalizeHue(h1) - normalizeHue(h2));
  return d > 180 ? 360 - d : d;
}

export function srgbChannelToLinear(c255: number): number {
  const c = clamp(c255 / 255, 0, 1);
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

export function linearToSrgbChannel(c: number): number {
  const clamped = clamp(c, 0, 1);
  const s =
    clamped <= 0.0031308
      ? 12.92 * clamped
      : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
  return Math.round(clamp(s, 0, 1) * 255);
}

export function rgbToOklab(rgb: Rgb): Oklab {
  const r = srgbChannelToLinear(rgb.r);
  const g = srgbChannelToLinear(rgb.g);
  const b = srgbChannelToLinear(rgb.b);

  const l = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b;
  const m = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b;
  const s = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b;

  const l_ = Math.cbrt(l);
  const m_ = Math.cbrt(m);
  const s_ = Math.cbrt(s);

  return {
    L: 0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_,
    a: 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_,
    b: 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_,
  };
}

export function oklabToLinearRgb(lab: Oklab): [number, number, number] {
  const l_ = lab.L + 0.3963377774 * lab.a + 0.2158037573 * lab.b;
  const m_ = lab.L - 0.1055613458 * lab.a - 0.0638541728 * lab.b;
  const s_ = lab.L - 0.0894841775 * lab.a - 1.291485548 * lab.b;

  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;

  const r = +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  const g = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  const b = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s;
  return [r, g, b];
}

export function isInSrgbGamut(lab: Oklab, eps = 0.0005): boolean {
  const [r, g, b] = oklabToLinearRgb(lab);
  return (
    r >= -eps && r <= 1 + eps &&
    g >= -eps && g <= 1 + eps &&
    b >= -eps && b <= 1 + eps
  );
}

export function oklabToRgb(lab: Oklab): Rgb {
  const [r, g, b] = oklabToLinearRgb(lab);
  return {
    r: linearToSrgbChannel(r),
    g: linearToSrgbChannel(g),
    b: linearToSrgbChannel(b),
  };
}

export function oklabToOklch(lab: Oklab): Oklch {
  const C = Math.hypot(lab.a, lab.b);
  const H = C < 1e-5 ? 0 : normalizeHue((Math.atan2(lab.b, lab.a) * 180) / Math.PI);
  return { L: lab.L, C, H };
}

export function oklchToOklab(lch: Oklch): Oklab {
  const rad = (lch.H * Math.PI) / 180;
  return {
    L: lch.L,
    a: lch.C * Math.cos(rad),
    b: lch.C * Math.sin(rad),
  };
}

export function rgbToOklch(rgb: Rgb): Oklch {
  return oklabToOklch(rgbToOklab(rgb));
}

export function oklchToRgb(lch: Oklch): Rgb {
  return oklabToRgb(oklchToOklab(lch));
}

/**
 * Binary-search the exact maximum sRGB-displayable chroma at a given (L, H).
 */
export function maxChromaInGamut(L: number, H: number): number {
  const clampedL = clamp(L, 0.001, 0.999);
  const rad = (normalizeHue(H) * Math.PI) / 180;
  const cosH = Math.cos(rad);
  const sinH = Math.sin(rad);

  let lo = 0;
  let hi = 0.4;
  for (let i = 0; i < 18; i++) {
    const mid = (lo + hi) * 0.5;
    if (isInSrgbGamut({ L: clampedL, a: mid * cosH, b: mid * sinH }, 0.0002)) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  return lo;
}

/**
 * Find the lightness L in [minL, maxL] that yields peak chroma for hue H,
 * useful for getting electric Klein blue (L~0.46) vs neon yellow (L~0.92).
 */
export function peakChromaLightnessForHue(
  H: number,
  minL = 0.35,
  maxL = 0.94
): { L: number; maxC: number } {
  let bestL = (minL + maxL) * 0.5;
  let bestC = 0;
  const steps = 20;
  for (let i = 0; i <= steps; i++) {
    const L = minL + ((maxL - minL) * i) / steps;
    const c = maxChromaInGamut(L, H);
    if (c > bestC) {
      bestC = c;
      bestL = L;
    }
  }
  return { L: bestL, maxC: bestC };
}

export function rgbToHex(rgb: Rgb): string {
  const toHex = (n: number) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0');
  return `#${toHex(rgb.r)}${toHex(rgb.g)}${toHex(rgb.b)}`.toUpperCase();
}

export function hexToRgb(hex: string): Rgb {
  const clean = hex.replace('#', '').trim();
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((ch) => ch + ch)
          .join('')
      : clean.padEnd(6, '0');
  const num = parseInt(full.slice(0, 6), 16);
  return {
    r: (num >> 16) & 255,
    g: (num >> 8) & 255,
    b: num & 255,
  };
}

export function hexToOklch(hex: string): Oklch {
  return rgbToOklch(hexToRgb(hex));
}

export function oklchToHex(lch: Oklch): string {
  const maxC = maxChromaInGamut(lch.L, lch.H);
  const safeLch: Oklch = {
    L: clamp(lch.L, 0, 1),
    C: Math.min(lch.C, maxC),
    H: normalizeHue(lch.H),
  };
  return rgbToHex(oklchToRgb(safeLch));
}

export function deltaEOk(a: Oklab, b: Oklab): number {
  return Math.hypot(a.L - b.L, a.a - b.a, a.b - b.b);
}

/**
 * Piecewise linear mapping between OKLCH hue and artistic RYB color wheel.
 * Ensures graphic-design complements:
 *   Red (~29°)   <-> Vivid Green (~144°)
 *   Orange (~56°) <-> Klein/Cobalt Blue (~264°)
 *   Yellow (~108°)<-> Electric Purple (~306°)
 */
const OKLCH_RYB_STOPS: Array<[number, number]> = [
  [0, 345],
  [29, 0],     // Red
  [56, 60],    // Orange
  [108, 120],  // Yellow
  [144, 180],  // Green
  [210, 215],  // Teal/Cyan
  [264, 240],  // Blue
  [306, 300],  // Purple/Violet
  [345, 330],  // Magenta
  [360, 345],
];

function oklchToRyb(okHue: number): number {
  const h = normalizeHue(okHue);
  // Build unwrapped monotonic table starting at Red=29° -> RYB 0°
  const pts: Array<[number, number]> = [
    [29, 0],
    [56, 60],
    [108, 120],
    [144, 180],
    [210, 215],
    [264, 240],
    [306, 300],
    [345, 335],
    [389, 360],
  ];
  const shifted = h < 29 ? h + 360 : h;
  for (let i = 0; i < pts.length - 1; i++) {
    const [x0, y0] = pts[i];
    const [x1, y1] = pts[i + 1];
    if (shifted >= x0 && shifted <= x1) {
      const t = (shifted - x0) / (x1 - x0);
      return normalizeHue(y0 + t * (y1 - y0));
    }
  }
  return normalizeHue(h);
}

function rybToOklch(rybHue: number): number {
  const r = normalizeHue(rybHue);
  const pts: Array<[number, number]> = [
    [0, 29],
    [60, 56],
    [120, 108],
    [180, 144],
    [215, 210],
    [240, 264],
    [300, 306],
    [335, 345],
    [360, 389],
  ];
  for (let i = 0; i < pts.length - 1; i++) {
    const [x0, y0] = pts[i];
    const [x1, y1] = pts[i + 1];
    if (r >= x0 && r <= x1) {
      const t = (r - x0) / (x1 - x0);
      return normalizeHue(y0 + t * (y1 - y0));
    }
  }
  void OKLCH_RYB_STOPS;
  return normalizeHue(r);
}

/**
 * Rotate a hue in artistic RYB space (e.g., +180 for artistic complement, ±145 for split complement).
 */
export function rotateArtisticHue(oklchHue: number, rybDeltaDeg: number): number {
  const ryb = oklchToRyb(oklchHue);
  return rybToOklch(normalizeHue(ryb + rybDeltaDeg));
}

/**
 * APCA W3 0.0.98G-4g perceptual lightness contrast (Lc in -108..+106).
 * Positive Lc: dark text on light background; Negative Lc: light text on dark background.
 */
export function apcaContrast(textRgb: Rgb, bgRgb: Rgb): number {
  const sRco = 0.2126729;
  const sGco = 0.7151522;
  const sBco = 0.072175;
  const mainTRC = 2.4;

  const yFromRgb = (c: Rgb) =>
    Math.pow(clamp(c.r / 255, 0, 1), mainTRC) * sRco +
    Math.pow(clamp(c.g / 255, 0, 1), mainTRC) * sGco +
    Math.pow(clamp(c.b / 255, 0, 1), mainTRC) * sBco;

  let Ytxt = yFromRgb(textRgb);
  let Ybg = yFromRgb(bgRgb);

  const blkThrs = 0.022;
  const blkClmp = 1.414;
  if (Ytxt < blkThrs) Ytxt += Math.pow(blkThrs - Ytxt, blkClmp);
  if (Ybg < blkThrs) Ybg += Math.pow(blkThrs - Ybg, blkClmp);

  if (Math.abs(Ybg - Ytxt) < 0.0005) return 0;

  let SAPC = 0;
  let outputContrast = 0;
  if (Ybg > Ytxt) {
    // Dark text on light background
    SAPC = (Math.pow(Ybg, 0.56) - Math.pow(Ytxt, 0.57)) * 1.14;
    outputContrast = SAPC < 0.1 ? 0 : (SAPC - 0.027) * 100;
  } else {
    // Light text on dark background
    SAPC = (Math.pow(Ybg, 0.65) - Math.pow(Ytxt, 0.62)) * 1.14;
    outputContrast = SAPC > -0.1 ? 0 : (SAPC + 0.027) * 100;
  }
  return outputContrast;
}

export function hueNameZh(hue: number, chroma: number, lightness: number): string {
  if (chroma < 0.03) {
    if (lightness < 0.28) return '暗炭灰';
    if (lightness > 0.76) return '浅雾灰';
    return '中性灰';
  }
  const h = normalizeHue(hue);
  if (h < 20 || h >= 348) return '玫红';
  if (h < 42) return '暖红';
  if (h < 72) return '暖橙';
  if (h < 115) return '明黄';
  if (h < 158) return '翠绿';
  if (h < 205) return '青蓝';
  if (h < 252) return '天蓝';
  if (h < 285) return '宝蓝';
  if (h < 322) return '电紫';
  return '洋红';
}
