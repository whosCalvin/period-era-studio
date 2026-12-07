import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Add } from 'reicon-react/icons/Add';
import { Ban } from 'reicon-react/icons/Ban';
import { Check } from 'reicon-react/icons/Check';
import { ChevronDown } from 'reicon-react/icons/ChevronDown';
import { Download } from 'reicon-react/icons/Download';
import { Minus } from 'reicon-react/icons/Minus';
import { Pipette } from 'reicon-react/icons/Pipette';
import { Sliders } from 'reicon-react/icons/Sliders';
import { Sparkle } from 'reicon-react/icons/Sparkle';
import { Upload } from 'reicon-react/icons/Upload';
import { CanvasEditor, TextTransform } from './components/CanvasEditor';
import { SpringSegmentedBar } from './components/SpringSegmentedBar';
import { ClashSwatch, recommendClashColors } from './engine/clashRecommender';
import { hexToOklch, maxChromaInGamut, oklchToHex } from './engine/colorSpace';
import { FONT_OPTIONS } from './engine/fonts';
import {
  ImageColorProfile,
  NormalizedBox,
  analyzeImageColors,
  sampleLocalRoi,
} from './engine/paletteAnalyzer';
import { drawStretchedGlyph, measureTightGlyph } from './engine/textGlyph';
import {
  ClashFilterRenderer,
  DEFAULT_FILTER_PARAMS,
  FilterParams,
} from './engine/webglFilter';

const DEFAULT_TRANSFORM: TextTransform = {
  cx: 0.5,
  cy: 0.52,
  scale: 0.24,
  stretchX: 0.78,
  stretchY: 1.54,
  rotation: 0,
};

const MIN_FONT_SIZE = 10;
const MAX_FONT_SIZE = 52;
const FONT_SIZE_STEP = 2;

type PanelTab = 'text' | 'color' | 'filter';
type FilterPresetId = 'film' | 'soft' | 'bold' | 'night';

const PANEL_TABS: Array<{ value: PanelTab; label: string }> = [
  { value: 'text', label: '文字' },
  { value: 'color', label: '颜色' },
  { value: 'filter', label: '滤镜' },
];

// Calibrated directly from the 4 reference Douyin examples (喵。/楼。/早。/食。/記。)
const RATIO_PRESETS: Array<{
  id: string;
  label: string;
  stretchX: number;
  stretchY: number;
  iconW: number;
  iconH: number;
}> = [
  { id: 'classic-tall', label: '标准竖拉', stretchX: 0.78, stretchY: 1.54, iconW: 8, iconH: 14 },
  { id: 'slim-tall', label: '高挑细长', stretchX: 0.62, stretchY: 1.76, iconW: 6, iconH: 15 },
  { id: 'wide-flat', label: '横扁压平', stretchX: 1.62, stretchY: 0.86, iconW: 15, iconH: 8 },
  { id: 'normal', label: '正常比例', stretchX: 1.0, stretchY: 1.0, iconW: 11, iconH: 11 },
];

const FILTER_PRESET_OPTIONS: Array<{ value: FilterPresetId; label: string }> = [
  { value: 'film', label: '轻胶片' },
  { value: 'soft', label: '柔撞色' },
  { value: 'bold', label: '强撞色' },
  { value: 'night', label: '暗夜压底' },
];

const FILTER_PRESET_CONFIG: Record<FilterPresetId, FilterParams> = {
  film: {
    enabled: true,
    clashStrength: 0.28,
    ccdStrength: 0.48,
    desatSameHue: 0.45,
    huePull: 0.22,
    splitTone: 0.35,
    grain: 0.28,
    skinProtect: true,
  },
  soft: {
    enabled: true,
    clashStrength: 0.52,
    ccdStrength: 0.38,
    desatSameHue: 0.68,
    huePull: 0.44,
    splitTone: 0.52,
    grain: 0.22,
    skinProtect: true,
  },
  bold: {
    enabled: true,
    clashStrength: 0.88,
    ccdStrength: 0.52,
    desatSameHue: 0.94,
    huePull: 0.78,
    splitTone: 0.84,
    grain: 0.28,
    skinProtect: true,
  },
  night: {
    enabled: true,
    clashStrength: 0.72,
    ccdStrength: 0.86,
    desatSameHue: 0.88,
    huePull: 0.36,
    splitTone: 0.76,
    grain: 0.42,
    skinProtect: true,
  },
};

const FONT_SEGMENT_OPTIONS = FONT_OPTIONS.map((f) => ({
  value: f.id,
  label: f.label,
}));

const FILTER_TIPS = {
  clash: '整体控制背景迎合字色的撞色力度。',
  ccd: '微降杂色、柔化暗部并加轻暗角，还原 CCD 氛围。',
  desatSame: '降低背景中与文字同色区域的饱和度，避免抢戏。',
  huePull: '把背景色调轻轻拉向文字的互补色，加大色彩反差。',
  splitTone: '为暗部注入相反色调，让单字更有浮出层次感。',
  grain: '叠加细腻胶片噪点，反衬锐利扁平的文字边缘。',
  skin: '自动保护人像肤色区域，避免人脸被滤镜调偏色。',
} as const;

export const App: React.FC = () => {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const swipeStartXRef = useRef<number | null>(null);

  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const [imageName, setImageName] = useState<string>('');

  const [activeTab, setActiveTab] = useState<PanelTab>('text');

  // Empty by default — zero hardcoded characters
  const [rawText, setRawText] = useState<string>('');
  const [autoPeriod, setAutoPeriod] = useState<boolean>(true);
  const [fontId, setFontId] = useState<string>(FONT_OPTIONS[0].id);

  const [transform, setTransform] = useState<TextTransform>(DEFAULT_TRANSFORM);
  const [sizeDraft, setSizeDraft] = useState<string | null>(null);
  const [profile, setProfile] = useState<ImageColorProfile | null>(null);
  const [swatches, setSwatches] = useState<ClashSwatch[]>([]);
  const [selectedColor, setSelectedColor] = useState<string>('#181818');
  const [activeSwatchId, setActiveSwatchId] = useState<string | null>(null);
  const [hoveredSwatchId, setHoveredSwatchId] = useState<string | null>(null);

  const [filterPreset, setFilterPreset] = useState<FilterPresetId | null>('soft');
  const [filterParams, setFilterParams] = useState<FilterParams>(DEFAULT_FILTER_PARAMS);
  const [showAdvancedFilter, setShowAdvancedFilter] = useState<boolean>(false);
  const [compareOriginal, setCompareOriginal] = useState<boolean>(false);
  const [exportState, setExportState] = useState<'idle' | 'done'>('idle');

  const activeFont = useMemo(
    () => FONT_OPTIONS.find((f) => f.id === fontId) ?? FONT_OPTIONS[0],
    [fontId]
  );

  const displayText = useMemo(() => {
    const trimmed = rawText.trim();
    if (!trimmed) return '';
    if (!autoPeriod) return trimmed;
    if (trimmed.endsWith('。') || trimmed.endsWith('.')) return trimmed;
    return `${trimmed}。`;
  }, [rawText, autoPeriod]);

  const textOklch = useMemo(() => hexToOklch(selectedColor), [selectedColor]);

  const canPurify = useMemo(() => {
    if (textOklch.C < 0.015) return false;
    const maxC = maxChromaInGamut(textOklch.L, textOklch.H);
    return maxC - textOklch.C > 0.018;
  }, [textOklch]);

  const computeRoiBox = useCallback(
    (img: HTMLImageElement, tr: TextTransform): NormalizedBox => {
      const imgW = img.naturalWidth;
      const imgH = img.naturalHeight;
      if (!displayText) {
        return { cx: tr.cx, cy: tr.cy, w: 0.28, h: 0.34 };
      }
      const minSide = Math.min(imgW, imgH);
      const gm = measureTightGlyph(displayText, activeFont.family, activeFont.weight, 0.14);
      const natAspect =
        gm.inkWidth > 0 && gm.inkHeight > 0 ? gm.inkWidth / gm.inkHeight : 1;
      const baseH = minSide * tr.scale;
      const wPx = baseH * natAspect * tr.stretchX;
      const hPx = baseH * tr.stretchY;
      return {
        cx: tr.cx,
        cy: tr.cy,
        w: Math.min(0.9, Math.max(0.08, wPx / Math.max(1, imgW))),
        h: Math.min(0.9, Math.max(0.08, hPx / Math.max(1, imgH))),
      };
    },
    [displayText, activeFont]
  );

  useEffect(() => {
    if (!image) {
      setProfile(null);
      setSwatches([]);
      setActiveSwatchId(null);
      return;
    }
    const roiBox = computeRoiBox(image, DEFAULT_TRANSFORM);
    const nextProfile = analyzeImageColors(image, roiBox);
    const nextSwatches = recommendClashColors(nextProfile);
    setProfile(nextProfile);
    setSwatches(nextSwatches);
    if (nextSwatches.length > 0) {
      setSelectedColor(nextSwatches[0].hex);
      setActiveSwatchId(nextSwatches[0].id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [image]);

  const handleTransformCommit = useCallback(
    (committed: TextTransform) => {
      if (!image || !profile) return;
      const nextRoi = sampleLocalRoi(profile.sampleCanvas, computeRoiBox(image, committed));
      const updatedProfile: ImageColorProfile = { ...profile, roi: nextRoi };
      setProfile(updatedProfile);
      const nextSwatches = recommendClashColors(updatedProfile, nextRoi);
      setSwatches(nextSwatches);
      if (activeSwatchId) {
        const sameStrategy = nextSwatches.find((s) => s.id === activeSwatchId);
        if (sameStrategy) {
          setSelectedColor(sameStrategy.hex);
        }
      }
    },
    [image, profile, computeRoiBox, activeSwatchId]
  );

  const loadImageFile = useCallback((file: File) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      setImage(img);
      setImageName(file.name.replace(/\.[^.]+$/, ''));
      setTransform(DEFAULT_TRANSFORM);
      URL.revokeObjectURL(url);
    };
    img.onerror = () => URL.revokeObjectURL(url);
    img.src = url;
  }, []);

  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of items) {
        if (item.type.startsWith('image/')) {
          const file = item.getAsFile();
          if (file) {
            loadImageFile(file);
            break;
          }
        }
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [loadImageFile]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Space' && image && document.activeElement?.tagName !== 'INPUT') {
        e.preventDefault();
        setCompareOriginal(true);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') setCompareOriginal(false);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [image]);

  const handleSelectFilterPreset = (preset: FilterPresetId) => {
    setFilterPreset(preset);
    setFilterParams({ ...FILTER_PRESET_CONFIG[preset] });
  };

  const handleClearFilter = () => {
    setFilterPreset(null);
    setFilterParams((p) => ({ ...p, enabled: false }));
  };

  const handleApplyRatio = (stretchX: number, stretchY: number) => {
    const next: TextTransform = {
      ...transform,
      stretchX,
      stretchY,
      rotation: 0,
    };
    setTransform(next);
    handleTransformCommit(next);
  };

  const fontSizeValue = Math.round(transform.scale * 100);

  const handleSetFontSize = (size: number) => {
    const clamped = Math.max(MIN_FONT_SIZE, Math.min(MAX_FONT_SIZE, Math.round(size)));
    const next: TextTransform = {
      ...transform,
      scale: Math.round(clamped) / 100,
    };
    setTransform(next);
    handleTransformCommit(next);
  };

  const handleStepFontSize = (delta: number) => {
    setSizeDraft(null);
    handleSetFontSize(fontSizeValue + delta);
  };

  const commitSizeDraft = (raw: string) => {
    setSizeDraft(null);
    const parsed = parseInt(raw.trim(), 10);
    if (!Number.isNaN(parsed)) {
      handleSetFontSize(parsed);
    }
  };

  const handlePurifyColor = () => {
    if (textOklch.C < 0.015) return;
    const boosted = oklchToHex({
      L: textOklch.L,
      C: 0.38,
      H: textOklch.H,
    });
    setSelectedColor(boosted);
    setActiveSwatchId(null);
  };

  const handleExportPng = () => {
    if (!image) return;
    const imgW = image.naturalWidth;
    const imgH = image.naturalHeight;
    if (imgW === 0 || imgH === 0) return;

    const exportGlCanvas = document.createElement('canvas');
    exportGlCanvas.width = imgW;
    exportGlCanvas.height = imgH;
    const renderer = new ClashFilterRenderer(exportGlCanvas);
    renderer.render(image, textOklch, filterParams);

    const outCanvas = document.createElement('canvas');
    outCanvas.width = imgW;
    outCanvas.height = imgH;
    const ctx = outCanvas.getContext('2d');
    if (!ctx) {
      renderer.dispose();
      return;
    }

    ctx.drawImage(exportGlCanvas, 0, 0, imgW, imgH);
    renderer.dispose();

    if (displayText) {
      const gm = measureTightGlyph(displayText, activeFont.family, activeFont.weight, 0.14);
      if (gm.inkWidth > 0 && gm.inkHeight > 0) {
        const minSide = Math.min(imgW, imgH);
        const baseHeight = minSide * transform.scale;
        const naturalAspect = gm.inkWidth / gm.inkHeight;
        const boxW = baseHeight * naturalAspect * transform.stretchX;
        const boxH = baseHeight * transform.stretchY;

        drawStretchedGlyph(ctx, {
          text: displayText,
          fontFamily: activeFont.family,
          fontWeight: activeFont.weight,
          color: selectedColor,
          periodTightness: 0.14,
          cx: transform.cx * imgW,
          cy: transform.cy * imgH,
          boxWidth: boxW,
          boxHeight: boxH,
          rotationDeg: transform.rotation,
        });
      }
    }

    outCanvas.toBlob((blob) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const safeChar = displayText.replace(/[\\/:*?"<>|]/g, '');
      const stem = imageName || 'export';
      a.download = safeChar ? `${stem}-${safeChar}.png` : `${stem}.png`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      setExportState('done');
      setTimeout(() => setExportState('idle'), 1800);
    }, 'image/png');
  };

  const handleTouchStart = (e: React.TouchEvent) => {
    if ((e.target as HTMLElement).tagName === 'INPUT') return;
    swipeStartXRef.current = e.touches[0]?.clientX ?? null;
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    if (swipeStartXRef.current === null) return;
    const endX = e.changedTouches[0]?.clientX ?? swipeStartXRef.current;
    const delta = endX - swipeStartXRef.current;
    swipeStartXRef.current = null;
    if (Math.abs(delta) < 48) return;
    const order: PanelTab[] = ['text', 'color', 'filter'];
    const idx = order.indexOf(activeTab);
    if (delta < 0 && idx < order.length - 1) setActiveTab(order[idx + 1]);
    if (delta > 0 && idx > 0) setActiveTab(order[idx - 1]);
  };

  const inspectedSwatch =
    swatches.find((s) => s.id === hoveredSwatchId) ??
    swatches.find((s) => s.id === activeSwatchId) ??
    null;

  const activeColorInk = textOklch.L > 0.65 ? '#181818' : '#FFFFFF';
  const isFilterOff = !filterParams.enabled || filterPreset === null;

  return (
    <div className="mobile-studio">
      {/* Compact Top Bar */}
      <header className="topbar">
        <div className="topbar-left">
          <span className="brand-title">句。</span>

          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            className="sr-only"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) loadImageFile(file);
              e.target.value = '';
            }}
          />

          {image && (
            <button
              type="button"
              className="btn-neutral"
              onClick={() => fileInputRef.current?.click()}
            >
              <span className="reicon-box">
                <Upload size={18} strokeWidth={1.5} />
              </span>
              <span>换图</span>
            </button>
          )}
        </div>

        <button
          type="button"
          className="btn-accent"
          disabled={!image}
          onClick={handleExportPng}
        >
          <span className="reicon-box">
            {exportState === 'done' ? (
              <Check size={18} strokeWidth={1.5} />
            ) : (
              <Download size={18} strokeWidth={1.5} />
            )}
          </span>
          <span>{exportState === 'done' ? '已保存' : '导出'}</span>
        </button>
      </header>

      {/* Fixed Upper ~2/3 Photo Stage */}
      <main className="stage-region">
        <CanvasEditor
          image={image}
          text={displayText}
          fontFamily={activeFont.family}
          fontWeight={activeFont.weight}
          textColor={selectedColor}
          textOklch={textOklch}
          transform={transform}
          onTransformChange={setTransform}
          onTransformCommit={handleTransformCommit}
          onResetTransform={() => {
            setTransform(DEFAULT_TRANSFORM);
            handleTransformCommit(DEFAULT_TRANSFORM);
          }}
          filterParams={filterParams}
          compareOriginal={compareOriginal}
          onCompareChange={setCompareOriginal}
          onRequestUpload={() => fileInputRef.current?.click()}
          onDropFile={loadImageFile}
        />
      </main>

      {/* Fixed Bottom ~1/3 Darkroom Workbench */}
      <section
        className="bottom-workbench"
        aria-label="编辑工具"
        onTouchStart={handleTouchStart}
        onTouchEnd={handleTouchEnd}
      >
        <div className="workbench-inner">
          {/* Primary Navigation Rail (Flat Underline Style) */}
          <nav className="primary-tab-rail" role="tablist" aria-label="主功能导航">
            <div
              className="rail-indicator"
              aria-hidden="true"
              style={{
                transform: `translateX(${
                  Math.max(0, PANEL_TABS.findIndex((t) => t.value === activeTab)) * 100
                }%)`,
              }}
            >
              <span className="rail-indicator-bar" />
            </div>

            {PANEL_TABS.map((tab) => {
              const isActive = tab.value === activeTab;
              return (
                <button
                  key={tab.value}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  className={`rail-tab ${isActive ? 'is-active' : ''}`}
                  onClick={() => setActiveTab(tab.value)}
                >
                  {tab.label}
                </button>
              );
            })}
          </nav>

          <div className="workbench-body">
            {/* Module 1: 文字 */}
            {activeTab === 'text' && (
              <div className="tab-pane">
                <div className="text-row">
                  <input
                    type="text"
                    value={rawText}
                    maxLength={12}
                    placeholder="输入文字"
                    aria-label="文字内容"
                    className="text-input"
                    onChange={(e) => setRawText(e.target.value)}
                  />
                  <button
                    type="button"
                    className={`pill-toggle ${autoPeriod ? 'is-on' : ''}`}
                    onClick={() => setAutoPeriod((v) => !v)}
                  >
                    +句号。
                  </button>
                  <div className="size-stepper" role="group" aria-label="字号大小">
                    <button
                      type="button"
                      className="size-step-btn"
                      aria-label="减小字号"
                      disabled={fontSizeValue <= MIN_FONT_SIZE}
                      onClick={() => handleStepFontSize(-FONT_SIZE_STEP)}
                    >
                      <span className="reicon-box">
                        <Minus size={18} strokeWidth={1.5} />
                      </span>
                    </button>
                    <input
                      type="text"
                      inputMode="numeric"
                      pattern="[0-9]*"
                      maxLength={3}
                      className="size-step-input"
                      aria-label="字号数值"
                      value={sizeDraft !== null ? sizeDraft : String(fontSizeValue)}
                      onFocus={(e) => {
                        setSizeDraft(String(fontSizeValue));
                        e.currentTarget.select();
                      }}
                      onChange={(e) => {
                        const digitsOnly = e.target.value.replace(/[^\d]/g, '');
                        setSizeDraft(digitsOnly);
                      }}
                      onBlur={() => {
                        if (sizeDraft !== null) commitSizeDraft(sizeDraft);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          if (sizeDraft !== null) commitSizeDraft(sizeDraft);
                          e.currentTarget.blur();
                        } else if (e.key === 'Escape') {
                          setSizeDraft(null);
                          e.currentTarget.blur();
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="size-step-btn"
                      aria-label="增大字号"
                      disabled={fontSizeValue >= MAX_FONT_SIZE}
                      onClick={() => handleStepFontSize(FONT_SIZE_STEP)}
                    >
                      <span className="reicon-box">
                        <Add size={18} strokeWidth={1.5} />
                      </span>
                    </button>
                  </div>
                </div>

                <SpringSegmentedBar
                  options={FONT_SEGMENT_OPTIONS}
                  value={fontId}
                  onChange={setFontId}
                  ariaLabel="字体"
                />

                {/* Douyin-Calibrated Aspect Ratio Presets (Zero Sliders) */}
                <div className="ratio-grid" role="group" aria-label="推荐宽高比例">
                  {RATIO_PRESETS.map((p) => {
                    const isActive =
                      Math.abs(transform.stretchX - p.stretchX) < 0.05 &&
                      Math.abs(transform.stretchY - p.stretchY) < 0.05;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        className={`ratio-chip ${isActive ? 'is-active' : ''}`}
                        onClick={() => handleApplyRatio(p.stretchX, p.stretchY)}
                      >
                        <span
                          className="ratio-glyph"
                          aria-hidden="true"
                          style={{ width: p.iconW, height: p.iconH }}
                        />
                        <span>{p.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Module 2: 颜色 */}
            {activeTab === 'color' && (
              <div className="tab-pane">
                <div className="active-color-stage">
                  <label
                    className="active-color-hero"
                    style={{ backgroundColor: selectedColor, color: activeColorInk }}
                  >
                    <input
                      type="color"
                      value={selectedColor}
                      className="native-color-overlay"
                      aria-label="点击选择自定义颜色"
                      onChange={(e) => {
                        setSelectedColor(e.target.value.toUpperCase());
                        setActiveSwatchId(null);
                      }}
                    />
                    <span className="active-hex">{selectedColor}</span>
                    <span className="reicon-box" aria-hidden="true">
                      <Pipette size={18} strokeWidth={1.5} />
                    </span>
                  </label>

                  <button
                    type="button"
                    className={`purify-btn ${canPurify ? 'is-ready' : 'is-maxed'}`}
                    disabled={!canPurify}
                    onClick={handlePurifyColor}
                  >
                    <span className="reicon-box">
                      <Sparkle size={18} strokeWidth={1.5} />
                    </span>
                    <span>{canPurify ? '提纯' : '已极纯'}</span>
                  </button>
                </div>

                {swatches.length > 0 ? (
                  <>
                    <div
                      className="swatch-strip"
                      role="group"
                      aria-label="推荐撞色"
                      onMouseLeave={() => setHoveredSwatchId(null)}
                    >
                      {swatches.map((sw) => {
                        const isSelected =
                          selectedColor.toUpperCase() === sw.hex.toUpperCase();
                        return (
                          <button
                            key={sw.id}
                            type="button"
                            aria-label={`${sw.label} ${sw.hex}`}
                            className={`swatch-dot ${isSelected ? 'is-selected' : ''}`}
                            style={{ backgroundColor: sw.hex }}
                            onMouseEnter={() => setHoveredSwatchId(sw.id)}
                            onFocus={() => setHoveredSwatchId(sw.id)}
                            onBlur={() => setHoveredSwatchId(null)}
                            onClick={() => {
                              setSelectedColor(sw.hex);
                              setActiveSwatchId(sw.id);
                            }}
                          />
                        );
                      })}
                    </div>

                    <div className="color-explain">
                      {inspectedSwatch ? (
                        <>
                          <span className="explain-strong">{inspectedSwatch.label}</span>
                          <span className="explain-sep">·</span>
                          <span>{inspectedSwatch.strategy}</span>
                          <span className="explain-sep">·</span>
                          <span>{inspectedSwatch.reason}</span>
                          <span className="explain-sep">·</span>
                          <span className="explain-num">
                            Lc {Math.round(Math.abs(inspectedSwatch.apcaLc))}
                          </span>
                        </>
                      ) : (
                        profile && <span>{profile.diagnosis}</span>
                      )}
                    </div>
                  </>
                ) : (
                  <p className="color-empty-note">上传照片后自动分析色彩分布并推荐撞色</p>
                )}
              </div>
            )}

            {/* Module 3: 滤镜 */}
            {activeTab === 'filter' && (
              <div className="tab-pane">
                <div className="filter-bar-row">
                  <button
                    type="button"
                    className={`filter-clear-btn ${isFilterOff ? 'is-active' : ''}`}
                    aria-label="关闭滤镜"
                    title="关闭滤镜"
                    onClick={handleClearFilter}
                  >
                    <span className="reicon-box">
                      <Ban size={18} strokeWidth={1.5} />
                    </span>
                  </button>

                  <div className="filter-bar-flex">
                    <SpringSegmentedBar
                      options={FILTER_PRESET_OPTIONS}
                      value={isFilterOff ? null : filterPreset}
                      onChange={handleSelectFilterPreset}
                      ariaLabel="滤镜风格"
                    />
                  </div>
                </div>

                {!isFilterOff && (
                  <div className="filter-controls">
                    <label className="slider-row">
                      <span className="slider-label tip-anchor" tabIndex={0}>
                        撞色强度
                        <span className="tip-bubble" role="tooltip">
                          {FILTER_TIPS.clash}
                        </span>
                      </span>
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.02}
                        value={filterParams.clashStrength}
                        onChange={(e) =>
                          setFilterParams((p) => ({
                            ...p,
                            clashStrength: parseFloat(e.target.value),
                          }))
                        }
                      />
                      <span className="slider-val">
                        {Math.round(filterParams.clashStrength * 100)}
                      </span>
                    </label>

                    <label className="slider-row">
                      <span className="slider-label tip-anchor" tabIndex={0}>
                        胶片质感
                        <span className="tip-bubble" role="tooltip">
                          {FILTER_TIPS.ccd}
                        </span>
                      </span>
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.02}
                        value={filterParams.ccdStrength}
                        onChange={(e) =>
                          setFilterParams((p) => ({
                            ...p,
                            ccdStrength: parseFloat(e.target.value),
                          }))
                        }
                      />
                      <span className="slider-val">
                        {Math.round(filterParams.ccdStrength * 100)}
                      </span>
                    </label>

                    <button
                      type="button"
                      className={`detail-trigger ${showAdvancedFilter ? 'is-open' : ''}`}
                      onClick={() => setShowAdvancedFilter((v) => !v)}
                    >
                      <span className="reicon-box">
                        <Sliders size={18} strokeWidth={1.5} />
                      </span>
                      <span>细项</span>
                      <span className="reicon-box chevron-box">
                        <ChevronDown size={18} strokeWidth={1.5} />
                      </span>
                    </button>

                    {showAdvancedFilter && (
                      <div className="filter-details">
                        <label className="slider-row">
                          <span className="slider-label tip-anchor" tabIndex={0}>
                            淡化同色
                            <span className="tip-bubble" role="tooltip">
                              {FILTER_TIPS.desatSame}
                            </span>
                          </span>
                          <input
                            type="range"
                            min={0}
                            max={1}
                            step={0.02}
                            value={filterParams.desatSameHue}
                            onChange={(e) =>
                              setFilterParams((p) => ({
                                ...p,
                                desatSameHue: parseFloat(e.target.value),
                              }))
                            }
                          />
                          <span className="slider-val">
                            {Math.round(filterParams.desatSameHue * 100)}
                          </span>
                        </label>

                        <label className="slider-row">
                          <span className="slider-label tip-anchor" tabIndex={0}>
                            背景补色
                            <span className="tip-bubble" role="tooltip">
                              {FILTER_TIPS.huePull}
                            </span>
                          </span>
                          <input
                            type="range"
                            min={0}
                            max={1}
                            step={0.02}
                            value={filterParams.huePull}
                            onChange={(e) =>
                              setFilterParams((p) => ({
                                ...p,
                                huePull: parseFloat(e.target.value),
                              }))
                            }
                          />
                          <span className="slider-val">
                            {Math.round(filterParams.huePull * 100)}
                          </span>
                        </label>

                        <label className="slider-row">
                          <span className="slider-label tip-anchor" tabIndex={0}>
                            暗部衬色
                            <span className="tip-bubble" role="tooltip">
                              {FILTER_TIPS.splitTone}
                            </span>
                          </span>
                          <input
                            type="range"
                            min={0}
                            max={1}
                            step={0.02}
                            value={filterParams.splitTone}
                            onChange={(e) =>
                              setFilterParams((p) => ({
                                ...p,
                                splitTone: parseFloat(e.target.value),
                              }))
                            }
                          />
                          <span className="slider-val">
                            {Math.round(filterParams.splitTone * 100)}
                          </span>
                        </label>

                        <label className="slider-row">
                          <span className="slider-label tip-anchor" tabIndex={0}>
                            胶片颗粒
                            <span className="tip-bubble" role="tooltip">
                              {FILTER_TIPS.grain}
                            </span>
                          </span>
                          <input
                            type="range"
                            min={0}
                            max={1}
                            step={0.02}
                            value={filterParams.grain}
                            onChange={(e) =>
                              setFilterParams((p) => ({
                                ...p,
                                grain: parseFloat(e.target.value),
                              }))
                            }
                          />
                          <span className="slider-val">
                            {Math.round(filterParams.grain * 100)}
                          </span>
                        </label>

                        <label className="skin-toggle">
                          <input
                            type="checkbox"
                            checked={filterParams.skinProtect}
                            onChange={(e) =>
                              setFilterParams((p) => ({
                                ...p,
                                skinProtect: e.target.checked,
                              }))
                            }
                          />
                          <span className="tip-anchor" tabIndex={0}>
                            肤色保护
                            <span className="tip-bubble" role="tooltip">
                              {FILTER_TIPS.skin}
                            </span>
                          </span>
                        </label>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </section>
    </div>
  );
};

export default App;
