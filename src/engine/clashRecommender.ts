import {
  Oklch,
  apcaContrast,
  clamp,
  deltaEOk,
  hueNameZh,
  maxChromaInGamut,
  normalizeHue,
  oklchToHex,
  oklchToOklab,
  oklchToRgb,
  peakChromaLightnessForHue,
  rotateArtisticHue,
} from './colorSpace';
import { ImageColorProfile, RoiStats } from './paletteAnalyzer';

export interface ClashSwatch {
  id: string;
  hex: string;
  oklch: Oklch;
  label: string;
  strategy: string;
  reason: string;
  apcaLc: number;
  deltaE: number;
}

/**
 * Given a desired hue H and the local background ROI behind the text,
 * synthesize an electric, high-chroma "period-era" clash color in OKLCH that:
 *  1. Sits near the sRGB gamut ceiling (95%~100% max C) for crisp pop-poster snap
 *  2. Enforces |L_text - L_local| >= 0.22 to prevent harsh chromostereopsis vibration
 *  3. Maximizes APCA perceptual contrast |Lc| when achievable
 */
function craftElectricColorForHue(
  targetHue: number,
  roi: RoiStats,
  chromaRatio = 0.98
): { hex: string; oklch: Oklch; apcaLc: number; deltaE: number } {
  const H = normalizeHue(targetHue);
  const bgDark = roi.medianL < 0.52;

  const preferredMinL = bgDark ? clamp(roi.medianL + 0.24, 0.52, 0.78) : 0.26;
  const preferredMaxL = bgDark ? 0.94 : clamp(roi.medianL - 0.22, 0.38, 0.62);

  const naturalPeak = peakChromaLightnessForHue(H, 0.34, 0.93);

  const candidateLs: number[] = [];
  for (let i = 0; i <= 14; i++) {
    candidateLs.push(preferredMinL + ((preferredMaxL - preferredMinL) * i) / 14);
  }
  candidateLs.push(naturalPeak.L);
  candidateLs.push(bgDark ? 0.82 : 0.44);

  let bestScore = -Infinity;
  let bestResult = {
    hex: '#FFFFFF',
    oklch: { L: 0.8, C: 0.2, H },
    apcaLc: 60,
    deltaE: 0.4,
  };

  for (const L of candidateLs) {
    const safeL = clamp(L, 0.24, 0.95);
    const maxC = maxChromaInGamut(safeL, H);
    const C = maxC * chromaRatio;
    const oklch: Oklch = { L: safeL, C, H };
    const rgb = oklchToRgb(oklch);
    const lab = oklchToOklab(oklch);
    const lc = apcaContrast(rgb, roi.rgb);
    const absLc = Math.abs(lc);
    const dE = deltaEOk(lab, roi.meanLab);
    const lDiff = Math.abs(safeL - roi.medianL);

    const apcaBonus = Math.min(absLc, 85) / 85;
    const lowLcPenalty = absLc < 28 ? (28 - absLc) * 0.035 : 0;
    const lPenalty = lDiff < 0.22 ? (0.22 - lDiff) * 2.5 : 0;
    const lowChromaPenalty = C < 0.16 ? (0.16 - C) * 3.4 : 0;
    const score =
      C * 5.2 + apcaBonus * 1.25 + dE * 0.95 - lPenalty - lowChromaPenalty - lowLcPenalty;

    if (score > bestScore) {
      bestScore = score;
      bestResult = {
        hex: oklchToHex(oklch),
        oklch,
        apcaLc: lc,
        deltaE: dE,
      };
    }
  }

  return bestResult;
}

/**
 * Pure algorithmic 6-swatch generator (ZERO hardcoded hex color tables):
 * Every chromatic swatch is derived mathematically from the photo's Oklab clusters,
 * circular hue histogram, RYB artistic wheel, OKLCH sRGB gamut boundary, and APCA contrast.
 */
export function recommendClashColors(
  profile: ImageColorProfile,
  roiOverride?: RoiStats
): ClashSwatch[] {
  const roi = roiOverride ?? profile.roi;
  const picked: ClashSwatch[] = [];

  const isTooClose = (oklch: Oklch, minDist = 0.14): boolean => {
    const lab = oklchToOklab(oklch);
    return picked.some((p) => deltaEOk(oklchToOklab(p.oklch), lab) < minDist);
  };

  const pushIfDistinct = (swatch: ClashSwatch, minDist = 0.14): boolean => {
    if (!isTooClose(swatch.oklch, minDist)) {
      picked.push(swatch);
      return true;
    }
    return false;
  };

  // 1. 焦点击撞 (Salient Focus RYB Complement)
  const focusCluster =
    profile.salientFocus.oklch.C > 0.05 ? profile.salientFocus : profile.dominantBg;
  if (focusCluster.oklch.C > 0.04) {
    const compHue = rotateArtisticHue(focusCluster.oklch.H, 180);
    const crafted = craftElectricColorForHue(compHue, roi, 0.99);
    const focusName = hueNameZh(
      focusCluster.oklch.H,
      focusCluster.oklch.C,
      focusCluster.oklch.L
    );
    pushIfDistinct({
      id: 'salient-complement',
      ...crafted,
      label: '焦点击撞',
      strategy: 'RYB 艺术补色',
      reason: `直撞画面${focusName}焦点`,
    });
  }

  // 2. 细节呼应 (Secondary Accent Echo — lift edge/minor color cluster to peak chroma)
  if (profile.accentEchoes.length > 0) {
    for (const echo of profile.accentEchoes) {
      const crafted = craftElectricColorForHue(echo.oklch.H, roi, 0.98);
      const echoName = hueNameZh(echo.oklch.H, echo.oklch.C, echo.oklch.L);
      if (
        pushIfDistinct({
          id: 'accent-echo',
          ...crafted,
          label: '细节呼应',
          strategy: '点缀色提纯',
          reason: `提纯画面${echoName}点缀，撞主体又呼应`,
        })
      ) {
        break;
      }
    }
  }

  // 3. 分裂 / 三原撞色 (Split-Complementary or Triadic rotation)
  if (focusCluster.oklch.C > 0.04) {
    const splitAngles = [142, -142, 120, -120];
    for (const ang of splitAngles) {
      const splitHue = rotateArtisticHue(focusCluster.oklch.H, ang);
      const crafted = craftElectricColorForHue(splitHue, roi, 0.98);
      if (
        pushIfDistinct({
          id: `split-${ang}`,
          ...crafted,
          label: Math.abs(ang) === 120 ? '三原撞色' : '分裂撞色',
          strategy: `色相偏转 ${ang > 0 ? '+' : ''}${ang}°`,
          reason: '偏转互补，保留张力且更耐看',
        })
      ) {
        break;
      }
    }
  }

  // 4. 空洞破局 (Hue-Gap valley from 360° image hue histogram)
  {
    const crafted = craftElectricColorForHue(profile.hueGapDeg, roi, 0.99);
    const gapName = hueNameZh(crafted.oklch.H, crafted.oklch.C, crafted.oklch.L);
    pushIfDistinct({
      id: 'hue-gap',
      ...crafted,
      label: '空洞破局',
      strategy: '色相直方图谷底',
      reason: `画面最稀缺的${gapName}，视觉跳出感最强`,
    });
  }

  // 5. 纯算法 360° OKLCH 色域极值扫描（零硬编码色表，按感知色差与 APCA 选最高张力剩余色相）
  const sweepCandidates: Array<{
    hue: number;
    crafted: ReturnType<typeof craftElectricColorForHue>;
    score: number;
  }> = [];

  for (let deg = 0; deg < 360; deg += 15) {
    const crafted = craftElectricColorForHue(deg, roi, 1.0);
    const absLc = Math.abs(crafted.apcaLc);
    const score =
      crafted.oklch.C * 3.8 +
      crafted.deltaE * 1.45 +
      (Math.min(absLc, 90) / 90) * 1.05;
    sweepCandidates.push({ hue: deg, crafted, score });
  }
  sweepCandidates.sort((a, b) => b.score - a.score);

  let extIndex = 1;
  for (const cand of sweepCandidates) {
    if (picked.length >= 5) break;
    const colorName = hueNameZh(
      cand.crafted.oklch.H,
      cand.crafted.oklch.C,
      cand.crafted.oklch.L
    );
    if (
      pushIfDistinct(
        {
          id: `gamut-peak-${extIndex}`,
          ...cand.crafted,
          label: `极值${colorName}`,
          strategy: 'OKLCH 色域极值',
          reason: `全色相扫描最高感知反差（ΔE ${cand.crafted.deltaE.toFixed(2)}）`,
        },
        0.16
      )
    ) {
      extIndex += 1;
    }
  }

  // 6. 极简黑白锚点 (Pure #FFFFFF or #000000 chosen purely by APCA contrast)
  const whiteLc = apcaContrast({ r: 255, g: 255, b: 255 }, roi.rgb);
  const blackLc = apcaContrast({ r: 0, g: 0, b: 0 }, roi.rgb);
  const preferWhite = Math.abs(whiteLc) >= Math.abs(blackLc);
  const monoHex = preferWhite ? '#FFFFFF' : '#000000';
  const monoOklch: Oklch = preferWhite
    ? { L: 1, C: 0, H: 0 }
    : { L: 0, C: 0, H: 0 };
  const monoLc = preferWhite ? whiteLc : blackLc;
  const monoDE = deltaEOk(oklchToOklab(monoOklch), roi.meanLab);

  picked.push({
    id: 'minimal-mono',
    hex: monoHex,
    oklch: monoOklch,
    label: preferWhite ? '极简纯白' : '极简纯黑',
    strategy: '无彩极简锚点',
    reason: preferWhite ? '暗底高反差纯白' : '亮底高反差纯黑',
    apcaLc: monoLc,
    deltaE: monoDE,
  });

  return picked.slice(0, 6);
}
