export interface GlyphMetrics {
  inkWidth: number;
  inkHeight: number;
  offsetX: number;
  offsetY: number;
  baseFontSize: number;
  parts: Array<{ char: string; x: number }>;
}

const EMPTY_METRICS: GlyphMetrics = {
  inkWidth: 0,
  inkHeight: 0,
  offsetX: 0,
  offsetY: 0,
  baseFontSize: 200,
  parts: [],
};

const metricsCache = new Map<string, GlyphMetrics>();
let scratchCanvas: HTMLCanvasElement | null = null;

function getScratchCanvas(): HTMLCanvasElement {
  if (!scratchCanvas) {
    scratchCanvas = document.createElement('canvas');
  }
  return scratchCanvas;
}

function layoutGlyphParts(
  ctx: CanvasRenderingContext2D,
  text: string,
  fontSize: number,
  periodTightness: number
): Array<{ char: string; x: number }> {
  const chars = Array.from(text);
  const parts: Array<{ char: string; x: number }> = [];
  let cursorX = 0;

  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    if (i > 0 && (ch === '。' || ch === '.')) {
      cursorX -= fontSize * periodTightness;
    }
    parts.push({ char: ch, x: cursorX });
    cursorX += ctx.measureText(ch).width;
  }
  return parts;
}

/**
 * Measure exact non-transparent ink bounding box of the rendered text.
 * Returns EMPTY_METRICS when text is empty (no hardcoded fallback character).
 */
export function measureTightGlyph(
  text: string,
  fontFamily: string,
  fontWeight: number,
  periodTightness = 0.14
): GlyphMetrics {
  if (!text) return EMPTY_METRICS;

  const baseFontSize = 200;
  const cacheKey = `${text}|${fontFamily}|${fontWeight}|${periodTightness.toFixed(2)}`;
  const cached = metricsCache.get(cacheKey);
  if (cached) return cached;

  const canvas = getScratchCanvas();
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  const fontSpec = `${fontWeight} ${baseFontSize}px ${fontFamily}`;
  ctx.font = fontSpec;

  const parts = layoutGlyphParts(ctx, text, baseFontSize, periodTightness);
  const lastPart = parts[parts.length - 1];
  const approxWidth = Math.ceil(
    (lastPart ? lastPart.x + ctx.measureText(lastPart.char).width : baseFontSize) +
      baseFontSize * 0.8
  );
  const padX = Math.round(baseFontSize * 0.35);
  const padY = Math.round(baseFontSize * 0.35);
  const cw = Math.max(240, approxWidth + padX);
  const ch = Math.round(baseFontSize * 1.9);

  canvas.width = cw;
  canvas.height = ch;
  ctx.clearRect(0, 0, cw, ch);
  ctx.font = fontSpec;
  ctx.fillStyle = '#ffffff';
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';

  const baselineY = Math.round(padY + baseFontSize * 0.92);
  for (const p of parts) {
    ctx.fillText(p.char, padX + p.x, baselineY);
  }

  const data = ctx.getImageData(0, 0, cw, ch).data;
  let minX = cw;
  let minY = ch;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < ch; y++) {
    const rowOff = y * cw * 4;
    for (let x = 0; x < cw; x++) {
      if (data[rowOff + x * 4 + 3] > 8) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) {
    return EMPTY_METRICS;
  }

  const inkWidth = Math.max(10, maxX - minX + 1);
  const inkHeight = Math.max(10, maxY - minY + 1);
  const inkCenterX = (minX + maxX) * 0.5;
  const inkCenterY = (minY + maxY) * 0.5;

  const metrics: GlyphMetrics = {
    inkWidth,
    inkHeight,
    offsetX: padX - inkCenterX,
    offsetY: baselineY - inkCenterY,
    baseFontSize,
    parts,
  };

  if (metricsCache.size > 80) {
    metricsCache.clear();
  }
  metricsCache.set(cacheKey, metrics);
  return metrics;
}

export interface DrawGlyphOptions {
  text: string;
  fontFamily: string;
  fontWeight: number;
  color: string;
  opacity?: number;
  periodTightness?: number;
  cx: number;
  cy: number;
  boxWidth: number;
  boxHeight: number;
  rotationDeg: number;
}

export function drawStretchedGlyph(ctx: CanvasRenderingContext2D, opts: DrawGlyphOptions) {
  if (!opts.text) return;

  const m = measureTightGlyph(
    opts.text,
    opts.fontFamily,
    opts.fontWeight,
    opts.periodTightness ?? 0.14
  );
  if (m.inkWidth <= 0 || m.inkHeight <= 0) return;

  const sx = opts.boxWidth / m.inkWidth;
  const sy = opts.boxHeight / m.inkHeight;

  ctx.save();
  ctx.translate(opts.cx, opts.cy);
  if (Math.abs(opts.rotationDeg) > 0.01) {
    ctx.rotate((opts.rotationDeg * Math.PI) / 180);
  }
  ctx.scale(sx, sy);

  ctx.font = `${opts.fontWeight} ${m.baseFontSize}px ${opts.fontFamily}`;
  ctx.fillStyle = opts.color;
  ctx.globalAlpha = opts.opacity ?? 1;
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';

  for (const p of m.parts) {
    ctx.fillText(p.char, m.offsetX + p.x, m.offsetY);
  }
  ctx.restore();
}
