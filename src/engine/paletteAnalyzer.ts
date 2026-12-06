import {
  Oklab,
  Oklch,
  Rgb,
  clamp,
  deltaEOk,
  hueDistance,
  hueNameZh,
  normalizeHue,
  oklabToOklch,
  oklabToRgb,
  rgbToHex,
  rgbToOklab,
} from './colorSpace';

export interface ColorCluster {
  lab: Oklab;
  oklch: Oklch;
  rgb: Rgb;
  hex: string;
  ratio: number;        // pixel area proportion 0..1
  centerWeight: number; // average centrality 0.4..1.0
  salience: number;     // chroma-weighted visual attention score
}

export interface RoiStats {
  medianL: number;
  meanLab: Oklab;
  oklch: Oklch;
  rgb: Rgb;
  sigmaL: number;
  dominantHue: number;
  meanChroma: number;
}

export interface ImageColorProfile {
  clusters: ColorCluster[];
  dominantBg: ColorCluster;
  salientFocus: ColorCluster;
  accentEchoes: ColorCluster[];
  hueGapDeg: number;
  hueHistogram: number[]; // 36 bins, normalized 0..1
  avgChroma: number;
  avgLightness: number;
  imageType: 'monochrome' | 'single-hue' | 'multi-hue';
  roi: RoiStats;
  diagnosis: string;
  sampleCanvas: HTMLCanvasElement;
}

export interface NormalizedBox {
  cx: number; // 0..1
  cy: number; // 0..1
  w: number;  // 0..1
  h: number;  // 0..1
}

interface SamplePixel {
  L: number;
  a: number;
  b: number;
  C: number;
  H: number;
  centerW: number;
}

/**
 * Downsample image to a small canvas (~180px max edge) for fast deterministic Oklab analysis.
 */
function createSampleCanvas(img: HTMLImageElement | HTMLCanvasElement, maxDim = 180): HTMLCanvasElement {
  const srcW = img instanceof HTMLImageElement ? img.naturalWidth : img.width;
  const srcH = img instanceof HTMLImageElement ? img.naturalHeight : img.height;
  const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
  const w = Math.max(24, Math.round(srcW * scale));
  const h = Math.max(24, Math.round(srcH * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (ctx) {
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, w, h);
  }
  return canvas;
}

/**
 * Deterministic Oklab K-Means++ clustering with chroma-aware seeding
 * so small high-chroma accents (yellow road stripe, pink flowers, green exit sign)
 * always earn their own cluster instead of getting swallowed by grey background.
 */
function clusterOklabPixels(pixels: SamplePixel[], k = 10): ColorCluster[] {
  const n = pixels.length;
  if (n === 0) {
    const fallback: Oklab = { L: 0.5, a: 0, b: 0 };
    return [
      {
        lab: fallback,
        oklch: { L: 0.5, C: 0, H: 0 },
        rgb: { r: 128, g: 128, b: 128 },
        hex: '#808080',
        ratio: 1,
        centerWeight: 1,
        salience: 0,
      },
    ];
  }

  // Subsample uniformly if > 4000 pixels for deterministic speed
  const stride = Math.max(1, Math.floor(n / 3600));
  const pts: SamplePixel[] = [];
  for (let i = 0; i < n; i += stride) pts.push(pixels[i]);
  const m = pts.length;
  const numK = Math.min(k, m);

  // Deterministic K-Means++ seeding:
  // Seed 0: median-ish pixel near center; subsequent seeds pick farthest point weighted by (1 + 4*C)
  const centroids: Oklab[] = [];
  const firstIdx = Math.floor(m * 0.5);
  centroids.push({ L: pts[firstIdx].L, a: pts[firstIdx].a, b: pts[firstIdx].b });

  const minDistSq = new Float32Array(m).fill(Infinity);
  for (let c = 1; c < numK; c++) {
    const prev = centroids[c - 1];
    let bestIdx = 0;
    let bestScore = -1;
    for (let i = 0; i < m; i++) {
      const p = pts[i];
      const dL = p.L - prev.L;
      const da = p.a - prev.a;
      const db = p.b - prev.b;
      const d2 = dL * dL + da * da + db * db;
      if (d2 < minDistSq[i]) minDistSq[i] = d2;
      // Boost chromatic pixels during seeding so accent clusters are guaranteed representation
      const score = minDistSq[i] * (1 + p.C * 6.5);
      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
      }
    }
    centroids.push({ L: pts[bestIdx].L, a: pts[bestIdx].a, b: pts[bestIdx].b });
  }

  // Run 10 K-Means iterations
  const assignments = new Uint8Array(m);
  const sumL = new Float64Array(numK);
  const sumA = new Float64Array(numK);
  const sumB = new Float64Array(numK);
  const sumCenter = new Float64Array(numK);
  const counts = new Uint32Array(numK);

  for (let iter = 0; iter < 10; iter++) {
    sumL.fill(0);
    sumA.fill(0);
    sumB.fill(0);
    sumCenter.fill(0);
    counts.fill(0);

    for (let i = 0; i < m; i++) {
      const p = pts[i];
      let bestK = 0;
      let bestD = Infinity;
      for (let c = 0; c < numK; c++) {
        const cen = centroids[c];
        const dL = p.L - cen.L;
        const da = p.a - cen.a;
        const db = p.b - cen.b;
        const d2 = dL * dL + da * da + db * db;
        if (d2 < bestD) {
          bestD = d2;
          bestK = c;
        }
      }
      assignments[i] = bestK;
      sumL[bestK] += p.L;
      sumA[bestK] += p.a;
      sumB[bestK] += p.b;
      sumCenter[bestK] += p.centerW;
      counts[bestK] += 1;
    }

    for (let c = 0; c < numK; c++) {
      if (counts[c] > 0) {
        centroids[c] = {
          L: sumL[c] / counts[c],
          a: sumA[c] / counts[c],
          b: sumB[c] / counts[c],
        };
      }
    }
  }

  const rawClusters: ColorCluster[] = [];
  for (let c = 0; c < numK; c++) {
    if (counts[c] === 0) continue;
    const ratio = counts[c] / m;
    const centerWeight = sumCenter[c] / counts[c];
    const lab = centroids[c];
    const oklch = oklabToOklch(lab);
    const rgb = oklabToRgb(lab);
    // Salience formula: rewards vivid accents even at moderate area, plus spatial centrality
    const salience =
      Math.pow(ratio, 0.52) * Math.pow(oklch.C + 0.015, 1.55) * (0.65 + 0.5 * centerWeight);

    rawClusters.push({
      lab,
      oklch,
      rgb,
      hex: rgbToHex(rgb),
      ratio,
      centerWeight,
      salience,
    });
  }

  // Merge clusters that are perceptually almost identical
  rawClusters.sort((a, b) => b.ratio - a.ratio);
  const merged: ColorCluster[] = [];
  for (const cl of rawClusters) {
    const existing = merged.find((mCl) => deltaEOk(mCl.lab, cl.lab) < 0.045);
    if (existing) {
      const total = existing.ratio + cl.ratio;
      existing.lab = {
        L: (existing.lab.L * existing.ratio + cl.lab.L * cl.ratio) / total,
        a: (existing.lab.a * existing.ratio + cl.lab.a * cl.ratio) / total,
        b: (existing.lab.b * existing.ratio + cl.lab.b * cl.ratio) / total,
      };
      existing.oklch = oklabToOklch(existing.lab);
      existing.rgb = oklabToRgb(existing.lab);
      existing.hex = rgbToHex(existing.rgb);
      existing.ratio = total;
      existing.salience = Math.max(existing.salience, cl.salience);
    } else {
      merged.push(cl);
    }
  }

  return merged;
}

/**
 * Sample the local Region-of-Interest right behind the text bounding box.
 */
export function sampleLocalRoi(
  sampleCanvas: HTMLCanvasElement,
  box: NormalizedBox
): RoiStats {
  const ctx = sampleCanvas.getContext('2d', { willReadFrequently: true });
  const w = sampleCanvas.width;
  const h = sampleCanvas.height;
  if (!ctx) {
    return {
      medianL: 0.5,
      meanLab: { L: 0.5, a: 0, b: 0 },
      oklch: { L: 0.5, C: 0, H: 0 },
      rgb: { r: 128, g: 128, b: 128 },
      sigmaL: 0.1,
      dominantHue: 0,
      meanChroma: 0,
    };
  }

  const x0 = clamp(Math.floor((box.cx - box.w * 0.55) * w), 0, w - 1);
  const y0 = clamp(Math.floor((box.cy - box.h * 0.55) * h), 0, h - 1);
  const x1 = clamp(Math.ceil((box.cx + box.w * 0.55) * w), x0 + 1, w);
  const y1 = clamp(Math.ceil((box.cy + box.h * 0.55) * h), y0 + 1, h);

  const imgData = ctx.getImageData(x0, y0, x1 - x0, y1 - y0).data;
  const ls: number[] = [];
  let sumL = 0;
  let sumA = 0;
  let sumB = 0;
  let sumC = 0;
  let hueCos = 0;
  let hueSin = 0;
  const count = imgData.length / 4;

  for (let i = 0; i < imgData.length; i += 4) {
    const lab = rgbToOklab({
      r: imgData[i],
      g: imgData[i + 1],
      b: imgData[i + 2],
    });
    const C = Math.hypot(lab.a, lab.b);
    ls.push(lab.L);
    sumL += lab.L;
    sumA += lab.a;
    sumB += lab.b;
    sumC += C;
    if (C > 0.02) {
      const wHue = C * C;
      hueCos += (lab.a / C) * wHue;
      hueSin += (lab.b / C) * wHue;
    }
  }

  ls.sort((a, b) => a - b);
  const medianL = ls[Math.floor(ls.length * 0.5)] ?? 0.5;
  const meanL = sumL / Math.max(1, count);
  let varL = 0;
  for (let i = 0; i < ls.length; i++) {
    const d = ls[i] - meanL;
    varL += d * d;
  }
  const sigmaL = Math.sqrt(varL / Math.max(1, ls.length));
  const meanLab: Oklab = {
    L: meanL,
    a: sumA / Math.max(1, count),
    b: sumB / Math.max(1, count),
  };
  const oklch = oklabToOklch(meanLab);
  const dominantHue =
    Math.hypot(hueCos, hueSin) > 1e-5
      ? normalizeHue((Math.atan2(hueSin, hueCos) * 180) / Math.PI)
      : oklch.H;

  return {
    medianL,
    meanLab,
    oklch,
    rgb: oklabToRgb(meanLab),
    sigmaL,
    dominantHue,
    meanChroma: sumC / Math.max(1, count),
  };
}

/**
 * Compute 36-bin (10° per bin) chroma-weighted circular hue histogram,
 * apply circular Gaussian smoothing, and find the hue-gap valley.
 */
function computeHueHistogramAndGap(pixels: SamplePixel[]): {
  histogram: number[];
  hueGapDeg: number;
  spreadScore: number;
} {
  const BINS = 36;
  const raw = new Float64Array(BINS);
  let totalEnergy = 0;

  for (let i = 0; i < pixels.length; i++) {
    const p = pixels[i];
    if (p.C < 0.025) continue;
    const w = p.C * p.C;
    const bin = Math.floor(normalizeHue(p.H) / 10) % BINS;
    raw[bin] += w;
    totalEnergy += w;
  }

  // Circular Gaussian smoothing (sigma ~ 2.2 bins = 22°)
  const smooth = new Float64Array(BINS);
  const kernel = [0.05, 0.12, 0.2, 0.26, 0.2, 0.12, 0.05];
  const half = 3;
  for (let i = 0; i < BINS; i++) {
    let acc = 0;
    for (let k = -half; k <= half; k++) {
      const idx = (i + k + BINS) % BINS;
      acc += raw[idx] * kernel[k + half];
    }
    smooth[i] = acc;
  }

  let maxVal = 0;
  let minVal = Infinity;
  let minIdx = 0;
  for (let i = 0; i < BINS; i++) {
    if (smooth[i] > maxVal) maxVal = smooth[i];
    if (smooth[i] < minVal) {
      minVal = smooth[i];
      minIdx = i;
    }
  }

  const normalized = Array.from(smooth, (v) => (maxVal > 1e-6 ? v / maxVal : 0));

  // Measure how spread out the hues are (number of bins > 35% of peak)
  const activeBins = normalized.filter((v) => v > 0.35).length;
  const spreadScore = totalEnergy < 1e-4 ? 0 : activeBins / BINS;

  return {
    histogram: normalized,
    hueGapDeg: normalizeHue(minIdx * 10 + 5),
    spreadScore,
  };
}

export function analyzeImageColors(
  img: HTMLImageElement | HTMLCanvasElement,
  roiBox: NormalizedBox = { cx: 0.5, cy: 0.5, w: 0.28, h: 0.34 }
): ImageColorProfile {
  const sampleCanvas = createSampleCanvas(img, 180);
  const ctx = sampleCanvas.getContext('2d', { willReadFrequently: true });
  const w = sampleCanvas.width;
  const h = sampleCanvas.height;
  const data = ctx ? ctx.getImageData(0, 0, w, h).data : new Uint8ClampedArray();

  const pixels: SamplePixel[] = [];
  let sumC = 0;
  let sumL = 0;

  for (let y = 0; y < h; y++) {
    const ny = (y + 0.5) / h - 0.5;
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      const lab = rgbToOklab({
        r: data[idx],
        g: data[idx + 1],
        b: data[idx + 2],
      });
      const C = Math.hypot(lab.a, lab.b);
      const H = C < 1e-5 ? 0 : normalizeHue((Math.atan2(lab.b, lab.a) * 180) / Math.PI);
      const nx = (x + 0.5) / w - 0.5;
      const dist = Math.hypot(nx, ny);
      const centerW = clamp(1.0 - dist * 0.9, 0.35, 1.0);

      pixels.push({ L: lab.L, a: lab.a, b: lab.b, C, H, centerW });
      sumC += C;
      sumL += lab.L;
    }
  }

  const totalPx = Math.max(1, pixels.length);
  const avgChroma = sumC / totalPx;
  const avgLightness = sumL / totalPx;

  const clusters = clusterOklabPixels(pixels, 10);
  const dominantBg = clusters[0];
  const salientFocus = [...clusters].sort((a, b) => b.salience - a.salience)[0] ?? dominantBg;
  const roi = sampleLocalRoi(sampleCanvas, roiBox);
  const { histogram, hueGapDeg, spreadScore } = computeHueHistogramAndGap(pixels);

  let imageType: 'monochrome' | 'single-hue' | 'multi-hue' = 'single-hue';
  if (avgChroma < 0.042 && salientFocus.oklch.C < 0.09) {
    imageType = 'monochrome';
  } else if (spreadScore > 0.38) {
    imageType = 'multi-hue';
  }

  // Identify secondary "Accent Echo" clusters (e.g. pink flowers, green exit sign, blue cloth)
  const accentEchoes = clusters
    .filter((cl) => {
      if (cl === dominantBg) return false;
      if (cl.ratio < 0.008 || cl.ratio > 0.28) return false;
      if (cl.oklch.C < 0.048) return false;
      const farFromRoi =
        roi.meanChroma < 0.035 || hueDistance(cl.oklch.H, roi.dominantHue) > 48;
      const farFromDom =
        dominantBg.oklch.C < 0.035 || hueDistance(cl.oklch.H, dominantBg.oklch.H) > 42;
      return farFromRoi && farFromDom;
    })
    .sort((a, b) => b.oklch.C * Math.sqrt(b.ratio) - a.oklch.C * Math.sqrt(a.ratio));

  // Build concise algorithmic diagnosis string
  const toneDesc =
    avgLightness < 0.38 ? '暗调' : avgLightness > 0.68 ? '亮调' : '中调';
  const satDesc =
    imageType === 'monochrome'
      ? '低饱和中性底'
      : imageType === 'multi-hue'
        ? '多色复杂底'
        : `${hueNameZh(dominantBg.oklch.H, dominantBg.oklch.C, dominantBg.oklch.L)}主调`;
  const focusDesc =
    salientFocus.oklch.C > 0.075
      ? `焦点色偏${hueNameZh(salientFocus.oklch.H, salientFocus.oklch.C, salientFocus.oklch.L)}`
      : '无明显强色焦点';
  const echoDesc =
    accentEchoes.length > 0
      ? `检测到${hueNameZh(accentEchoes[0].oklch.H, accentEchoes[0].oklch.C, accentEchoes[0].oklch.L)}点缀可呼应`
      : '适合高纯电光跳色';

  const diagnosis = `${toneDesc}${satDesc} · ${focusDesc} · ${echoDesc}`;

  return {
    clusters,
    dominantBg,
    salientFocus,
    accentEchoes,
    hueGapDeg,
    hueHistogram: histogram,
    avgChroma,
    avgLightness,
    imageType,
    roi,
    diagnosis,
    sampleCanvas,
  };
}
