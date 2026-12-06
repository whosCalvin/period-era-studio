import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Add } from 'reicon-react/icons/Add';
import { Eye } from 'reicon-react/icons/Eye';
import { Refresh } from 'reicon-react/icons/Refresh';
import { Oklch, clamp } from '../engine/colorSpace';
import { ClashFilterRenderer, FilterParams } from '../engine/webglFilter';
import { drawStretchedGlyph, measureTightGlyph } from '../engine/textGlyph';

export interface TextTransform {
  cx: number;
  cy: number;
  scale: number;
  stretchX: number;
  stretchY: number;
  rotation: number;
}

interface CanvasEditorProps {
  image: HTMLImageElement | null;
  text: string;
  fontFamily: string;
  fontWeight: number;
  textColor: string;
  textOklch: Oklch;
  transform: TextTransform;
  onTransformChange: (next: TextTransform) => void;
  onTransformCommit?: (next: TextTransform) => void;
  onResetTransform: () => void;
  filterParams: FilterParams;
  compareOriginal: boolean;
  onCompareChange: (active: boolean) => void;
  onRequestUpload: () => void;
  onDropFile: (file: File) => void;
}

type DragHandle =
  | 'move'
  | 'nw'
  | 'ne'
  | 'sw'
  | 'se'
  | 'n'
  | 's'
  | 'e'
  | 'w'
  | 'rotate';

interface DragSession {
  handle: DragHandle;
  startClientX: number;
  startClientY: number;
  startTransform: TextTransform;
  startBoxW: number;
  startBoxH: number;
  startCenterX: number;
  startCenterY: number;
  startAngle: number;
}

export const CanvasEditor: React.FC<CanvasEditorProps> = ({
  image,
  text,
  fontFamily,
  fontWeight,
  textColor,
  textOklch,
  transform,
  onTransformChange,
  onTransformCommit,
  onResetTransform,
  filterParams,
  compareOriginal,
  onCompareChange,
  onRequestUpload,
  onDropFile,
}) => {
  const stageRef = useRef<HTMLDivElement>(null);
  const photoCanvasRef = useRef<HTMLCanvasElement>(null);
  const textCanvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<ClashFilterRenderer | null>(null);

  const [selected, setSelected] = useState(true);
  const [dragging, setDragging] = useState(false);
  const [snapState, setSnapState] = useState<{ x: boolean; y: boolean }>({ x: false, y: false });
  const [displaySize, setDisplaySize] = useState<{ w: number; h: number }>({ w: 320, h: 400 });
  const [dragOver, setDragOver] = useState(false);

  const dragRef = useRef<DragSession | null>(null);

  const imgW = image ? image.naturalWidth : 0;
  const imgH = image ? image.naturalHeight : 0;
  const imgAspect = imgW > 0 && imgH > 0 ? imgW / imgH : 0.8;
  const hasText = text.length > 0;

  // Automatically show handles when user enters text
  useEffect(() => {
    if (hasText) setSelected(true);
  }, [hasText]);

  const glyphMetrics = useMemo(
    () => measureTightGlyph(text, fontFamily, fontWeight, 0.14),
    [text, fontFamily, fontWeight]
  );

  // Fit photo inside the fixed upper 2/3 stage with clean padding
  useEffect(() => {
    const el = stageRef.current;
    if (!el || !image) return;

    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      const padX = rect.width < 560 ? 32 : 64;
      const padY = rect.width < 560 ? 28 : 44;
      const availW = Math.max(160, rect.width - padX);
      const availH = Math.max(160, rect.height - padY);
      let w = availW;
      let h = w / imgAspect;
      if (h > availH) {
        h = availH;
        w = h * imgAspect;
      }
      setDisplaySize({ w: Math.round(w), h: Math.round(h) });
    };

    updateSize();
    const ro = new ResizeObserver(updateSize);
    ro.observe(el);
    return () => ro.disconnect();
  }, [image, imgAspect]);

  // Mount WebGL2 renderer whenever photoCanvasRef appears
  useEffect(() => {
    if (!image) {
      rendererRef.current?.dispose();
      rendererRef.current = null;
      return;
    }
    const canvas = photoCanvasRef.current;
    if (!canvas) return;
    const renderer = new ClashFilterRenderer(canvas);
    rendererRef.current = renderer;
    return () => {
      renderer.dispose();
      rendererRef.current = null;
    };
  }, [image]);

  useEffect(() => {
    if (!image || !rendererRef.current) return;
    const effectiveParams: FilterParams = compareOriginal
      ? { ...filterParams, enabled: false }
      : filterParams;
    rendererRef.current.render(image, textOklch, effectiveParams);
  }, [image, textOklch, filterParams, compareOriginal]);

  const boxMetrics = useMemo(() => {
    if (!hasText || glyphMetrics.inkWidth <= 0 || glyphMetrics.inkHeight <= 0) {
      return { boxW: 0, boxH: 0, cx: displaySize.w * 0.5, cy: displaySize.h * 0.5 };
    }
    const minSide = Math.min(displaySize.w, displaySize.h);
    const baseHeight = minSide * transform.scale;
    const naturalAspect = glyphMetrics.inkWidth / glyphMetrics.inkHeight;
    const boxW = Math.max(18, baseHeight * naturalAspect * transform.stretchX);
    const boxH = Math.max(18, baseHeight * transform.stretchY);
    const cx = transform.cx * displaySize.w;
    const cy = transform.cy * displaySize.h;
    return { boxW, boxH, cx, cy };
  }, [hasText, displaySize, transform, glyphMetrics]);

  useEffect(() => {
    if (!image) return;
    const canvas = textCanvasRef.current;
    if (!canvas) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const targetW = Math.round(displaySize.w * dpr);
    const targetH = Math.round(displaySize.h * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, displaySize.w, displaySize.h);

    if (compareOriginal || !hasText) return;

    drawStretchedGlyph(ctx, {
      text,
      fontFamily,
      fontWeight,
      color: textColor,
      periodTightness: 0.14,
      cx: boxMetrics.cx,
      cy: boxMetrics.cy,
      boxWidth: boxMetrics.boxW,
      boxHeight: boxMetrics.boxH,
      rotationDeg: transform.rotation,
    });
  }, [
    image,
    hasText,
    displaySize,
    text,
    fontFamily,
    fontWeight,
    textColor,
    boxMetrics,
    transform.rotation,
    compareOriginal,
  ]);

  const startDrag = (handle: DragHandle, e: React.PointerEvent) => {
    e.stopPropagation();
    e.preventDefault();
    setSelected(true);
    setDragging(true);

    const frameRect = textCanvasRef.current?.getBoundingClientRect();
    const centerClientX = (frameRect?.left ?? 0) + boxMetrics.cx;
    const centerClientY = (frameRect?.top ?? 0) + boxMetrics.cy;
    const startAngle =
      (Math.atan2(e.clientY - centerClientY, e.clientX - centerClientX) * 180) / Math.PI;

    dragRef.current = {
      handle,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startTransform: { ...transform },
      startBoxW: boxMetrics.boxW,
      startBoxH: boxMetrics.boxH,
      startCenterX: boxMetrics.cx,
      startCenterY: boxMetrics.cy,
      startAngle,
    };

    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    const sess = dragRef.current;
    if (!sess) return;

    const dx = e.clientX - sess.startClientX;
    const dy = e.clientY - sess.startClientY;
    const { startTransform } = sess;

    if (sess.handle === 'move') {
      let nextCx = clamp(startTransform.cx + dx / displaySize.w, 0.04, 0.96);
      let nextCy = clamp(startTransform.cy + dy / displaySize.h, 0.04, 0.96);
      const snapX = Math.abs(nextCx - 0.5) < 0.018;
      const snapY = Math.abs(nextCy - 0.5) < 0.018;
      if (snapX) nextCx = 0.5;
      if (snapY) nextCy = 0.5;
      setSnapState({ x: snapX, y: snapY });
      onTransformChange({ ...startTransform, cx: nextCx, cy: nextCy });
      return;
    }

    if (sess.handle === 'rotate') {
      const frameRect = textCanvasRef.current?.getBoundingClientRect();
      const centerClientX = (frameRect?.left ?? 0) + sess.startCenterX;
      const centerClientY = (frameRect?.top ?? 0) + sess.startCenterY;
      const curAngle =
        (Math.atan2(e.clientY - centerClientY, e.clientX - centerClientX) * 180) / Math.PI;
      let nextRot = startTransform.rotation + (curAngle - sess.startAngle);
      while (nextRot > 180) nextRot -= 360;
      while (nextRot < -180) nextRot += 360;
      for (const snapDeg of [0, 90, -90, 180, -180]) {
        if (Math.abs(nextRot - snapDeg) < 3.5) {
          nextRot = snapDeg === -180 ? 180 : snapDeg;
          break;
        }
      }
      onTransformChange({ ...startTransform, rotation: Math.round(nextRot * 10) / 10 });
      return;
    }

    const rad = (-startTransform.rotation * Math.PI) / 180;
    const localDx = dx * Math.cos(rad) - dy * Math.sin(rad);
    const localDy = dx * Math.sin(rad) + dy * Math.cos(rad);

    if (sess.handle === 'e' || sess.handle === 'w') {
      const sign = sess.handle === 'e' ? 1 : -1;
      const newBoxW = Math.max(20, sess.startBoxW + sign * localDx);
      const ratio = newBoxW / Math.max(1, sess.startBoxW);
      const nextStretchX = clamp(startTransform.stretchX * ratio, 0.3, 3.2);
      const actualDeltaW = (nextStretchX / startTransform.stretchX - 1) * sess.startBoxW;
      const shiftLocalX = sign * actualDeltaW * 0.5;
      const fwdRad = (startTransform.rotation * Math.PI) / 180;
      onTransformChange({
        ...startTransform,
        stretchX: Math.round(nextStretchX * 100) / 100,
        cx: clamp(
          startTransform.cx + (shiftLocalX * Math.cos(fwdRad)) / displaySize.w,
          0.04,
          0.96
        ),
        cy: clamp(
          startTransform.cy + (shiftLocalX * Math.sin(fwdRad)) / displaySize.h,
          0.04,
          0.96
        ),
      });
      return;
    }

    if (sess.handle === 'n' || sess.handle === 's') {
      const sign = sess.handle === 's' ? 1 : -1;
      const newBoxH = Math.max(20, sess.startBoxH + sign * localDy);
      const ratio = newBoxH / Math.max(1, sess.startBoxH);
      const nextStretchY = clamp(startTransform.stretchY * ratio, 0.3, 3.4);
      const actualDeltaH = (nextStretchY / startTransform.stretchY - 1) * sess.startBoxH;
      const shiftLocalY = sign * actualDeltaH * 0.5;
      const fwdRad = (startTransform.rotation * Math.PI) / 180;
      onTransformChange({
        ...startTransform,
        stretchY: Math.round(nextStretchY * 100) / 100,
        cx: clamp(
          startTransform.cx + (-shiftLocalY * Math.sin(fwdRad)) / displaySize.w,
          0.04,
          0.96
        ),
        cy: clamp(
          startTransform.cy + (shiftLocalY * Math.cos(fwdRad)) / displaySize.h,
          0.04,
          0.96
        ),
      });
      return;
    }

    const signX = sess.handle === 'ne' || sess.handle === 'se' ? 1 : -1;
    const signY = sess.handle === 'sw' || sess.handle === 'se' ? 1 : -1;
    const proj =
      (signX * localDx * sess.startBoxW + signY * localDy * sess.startBoxH) /
      Math.max(1, Math.hypot(sess.startBoxW, sess.startBoxH));
    const startDiag = Math.hypot(sess.startBoxW, sess.startBoxH);
    const scaleFactor = clamp((startDiag + proj * 1.45) / Math.max(1, startDiag), 0.25, 4.0);
    const nextScale = clamp(startTransform.scale * scaleFactor, 0.06, 0.72);
    onTransformChange({
      ...startTransform,
      scale: Math.round(nextScale * 1000) / 1000,
    });
  };

  const endDrag = (e: React.PointerEvent) => {
    if (!dragRef.current) return;
    try {
      (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    dragRef.current = null;
    setDragging(false);
    setSnapState({ x: false, y: false });
    onTransformCommit?.(transform);
  };

  return (
    <div
      ref={stageRef}
      className={`canvas-stage ${dragOver ? 'is-drag-over' : ''}`}
      onPointerDown={() => setSelected(false)}
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        const file = e.dataTransfer.files?.[0];
        if (file && file.type.startsWith('image/')) {
          onDropFile(file);
        }
      }}
    >
      {!image ? (
        <button
          type="button"
          className="empty-upload-trigger"
          onClick={(e) => {
            e.stopPropagation();
            onRequestUpload();
          }}
          aria-label="上传照片"
        >
          <span className="empty-plus-ring">
            <span className="reicon-box">
              <Add size={18} strokeWidth={1.5} />
            </span>
          </span>
          <span className="empty-upload-label">上传照片</span>
        </button>
      ) : (
        <>
          <div
            className="photo-frame"
            style={{ width: displaySize.w, height: displaySize.h }}
          >
            <canvas
              ref={photoCanvasRef}
              className="photo-layer"
              style={{ width: displaySize.w, height: displaySize.h }}
            />
            <canvas
              ref={textCanvasRef}
              className="text-layer"
              style={{ width: displaySize.w, height: displaySize.h }}
            />

            {dragging && snapState.x && <div className="guide-line guide-v" />}
            {dragging && snapState.y && <div className="guide-line guide-h" />}

            {compareOriginal && <div className="compare-pill">原图</div>}

            {!compareOriginal && hasText && boxMetrics.boxW > 0 && (
              <div
                className={`glyph-bbox ${selected ? 'is-selected' : ''}`}
                style={{
                  width: boxMetrics.boxW,
                  height: boxMetrics.boxH,
                  left: boxMetrics.cx,
                  top: boxMetrics.cy,
                  transform: `translate(-50%, -50%) rotate(${transform.rotation}deg)`,
                }}
                onPointerDown={(e) => startDrag('move', e)}
                onPointerMove={handlePointerMove}
                onPointerUp={endDrag}
                onPointerCancel={endDrag}
              >
                {selected && (
                  <>
                    {(['nw', 'ne', 'sw', 'se'] as const).map((h) => (
                      <button
                        key={h}
                        type="button"
                        aria-label={`等比缩放 ${h}`}
                        className={`handle handle-corner handle-${h}`}
                        onPointerDown={(e) => startDrag(h, e)}
                        onPointerMove={handlePointerMove}
                        onPointerUp={endDrag}
                        onPointerCancel={endDrag}
                      />
                    ))}
                    {(['n', 's', 'e', 'w'] as const).map((h) => (
                      <button
                        key={h}
                        type="button"
                        aria-label={h === 'n' || h === 's' ? '纵向拉伸' : '横向拉伸'}
                        className={`handle handle-edge handle-${h}`}
                        onPointerDown={(e) => startDrag(h, e)}
                        onPointerMove={handlePointerMove}
                        onPointerUp={endDrag}
                        onPointerCancel={endDrag}
                      />
                    ))}
                    <div className="rotate-stem" />
                    <button
                      type="button"
                      aria-label="旋转"
                      className="handle handle-rotate"
                      onPointerDown={(e) => startDrag('rotate', e)}
                      onPointerMove={handlePointerMove}
                      onPointerUp={endDrag}
                      onPointerCancel={endDrag}
                    />
                  </>
                )}
              </div>
            )}
          </div>

          {/* Bottom-right icon-only corner tools */}
          <div
            className="stage-corner-actions"
            onPointerDown={(e) => e.stopPropagation()}
          >
            {hasText && (
              <button
                type="button"
                className="corner-icon-btn"
                aria-label="重置文字变形"
                onClick={onResetTransform}
              >
                <span className="reicon-box">
                  <Refresh size={18} strokeWidth={1.5} />
                </span>
              </button>
            )}
            <button
              type="button"
              className={`corner-icon-btn ${compareOriginal ? 'is-active' : ''}`}
              aria-label="按住查看原图"
              onPointerDown={() => onCompareChange(true)}
              onPointerUp={() => onCompareChange(false)}
              onPointerLeave={() => onCompareChange(false)}
              onPointerCancel={() => onCompareChange(false)}
            >
              <span className="reicon-box">
                <Eye size={18} strokeWidth={1.5} />
              </span>
            </button>
          </div>
        </>
      )}
    </div>
  );
};
