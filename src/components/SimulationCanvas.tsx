import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import { ConvectionSolver, ventSizeCmToCells } from '../sim/physics';
import { SimulationRenderer } from '../sim/renderer';
import {
  GRID_NX,
  GRID_NY,
  ProbeReading,
  RoomElement,
  SimulationMetrics,
  ToolMode,
  ViewLayer,
  WALL_THICKNESS,
} from '../sim/types';

export interface RecordingStatus {
  isRecording: boolean;
  elapsedSec: number;
  targetDurationSec: number | null;
  timelapse2x: boolean;
  error: string | null;
  supported: boolean;
}

export interface SimulationCanvasHandle {
  startRecording: (options: { durationSec: number | null; timelapse2x: boolean }) => void;
  stopRecording: () => void;
}

interface SimulationCanvasProps {
  solver: ConvectionSolver;
  isPlaying: boolean;
  stepSignal: number;
  layer: ViewLayer;
  onLayerChange: (layer: ViewLayer) => void;
  showVectors: boolean;
  onToggleVectors: () => void;
  showGrid: boolean;
  onToggleGrid: () => void;
  outdoorTemp: number;
  outdoorRH: number;
  activeToolHint: string;
  tool: ToolMode;
  selectedId: string | null;
  onSelectElement: (id: string | null) => void;
  onGeometryChanged: () => void;
  onBeforeMutate?: () => void;
  onMetricsTick: (metrics: SimulationMetrics) => void;
  onRecordingChange?: (status: RecordingStatus) => void;
}

interface HoverState {
  probe: ProbeReading;
  cursorX: number; // px relative to canvas wrapper
  cursorY: number;
  stageW: number;
  stageH: number;
}

function formatMMSS(sec: number): string {
  const total = Math.max(0, Math.floor(sec));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function checkRecordingSupport(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof MediaRecorder !== 'undefined' &&
    typeof HTMLCanvasElement !== 'undefined' &&
    typeof HTMLCanvasElement.prototype.captureStream === 'function'
  );
}

function pickSupportedMimeType(): { mimeType: string; ext: 'mp4' | 'webm' } {
  if (typeof MediaRecorder === 'undefined') return { mimeType: '', ext: 'webm' };
  const candidates: Array<{ mime: string; ext: 'mp4' | 'webm' }> = [
    { mime: 'video/mp4;codecs=avc1.42E01E', ext: 'mp4' },
    { mime: 'video/mp4', ext: 'mp4' },
    { mime: 'video/webm;codecs=vp9', ext: 'webm' },
    { mime: 'video/webm;codecs=vp8', ext: 'webm' },
    { mime: 'video/webm', ext: 'webm' },
  ];
  for (const c of candidates) {
    try {
      if (MediaRecorder.isTypeSupported(c.mime)) {
        return { mimeType: c.mime, ext: c.ext };
      }
    } catch {
      // ignore unsupported check errors
    }
  }
  return { mimeType: '', ext: 'webm' };
}

function isPlacementTool(tool: ToolMode): boolean {
  return (
    tool === 'window' ||
    tool === 'radiator' ||
    tool === 'stove' ||
    tool === 'vent' ||
    tool === 'moisture'
  );
}

function buildPlacementElement(
  tool: ToolMode,
  gx: number,
  gy: number,
  id: string
): RoomElement | null {
  if (tool === 'window') {
    const distLeft = gx;
    const distRight = GRID_NX - 1 - gx;
    const distTop = gy;
    if (distTop < Math.min(distLeft, distRight) && distTop < 10) {
      const wx = Math.max(WALL_THICKNESS + 2, Math.min(GRID_NX - WALL_THICKNESS - 14, gx - 6));
      return {
        id,
        kind: 'window',
        label: 'Мансардное окно',
        x: wx,
        y: 0,
        w: 12,
        h: WALL_THICKNESS,
        wallSide: 'top',
        insulation: 'double',
        microVent: false,
        enabled: true,
      };
    }
    if (distLeft <= distRight) {
      const wy = Math.max(WALL_THICKNESS + 2, Math.min(GRID_NY - WALL_THICKNESS - 18, gy - 8));
      return {
        id,
        kind: 'window',
        label: 'Окно (слева)',
        x: 0,
        y: wy,
        w: WALL_THICKNESS,
        h: 16,
        wallSide: 'left',
        insulation: 'double',
        microVent: false,
        enabled: true,
      };
    }
    const wy = Math.max(WALL_THICKNESS + 2, Math.min(GRID_NY - WALL_THICKNESS - 18, gy - 8));
    return {
      id,
      kind: 'window',
      label: 'Окно (справа)',
      x: GRID_NX - WALL_THICKNESS,
      y: wy,
      w: WALL_THICKNESS,
      h: 16,
      wallSide: 'right',
      insulation: 'double',
      microVent: false,
      enabled: true,
    };
  }

  if (tool === 'radiator') {
    const rx = Math.max(WALL_THICKNESS, Math.min(GRID_NX - WALL_THICKNESS - 2, gx - 1));
    const ry = Math.max(WALL_THICKNESS + 2, Math.min(GRID_NY - WALL_THICKNESS - 8, gy - 4));
    return {
      id,
      kind: 'radiator',
      label: 'Радиатор',
      x: rx,
      y: ry,
      w: 2,
      h: 8,
      powerWatts: 1600,
      targetTemp: 60,
      enabled: true,
    };
  }

  if (tool === 'stove') {
    const sx = Math.max(WALL_THICKNESS + 2, Math.min(GRID_NX - WALL_THICKNESS - 11, gx - 4));
    const sy = Math.max(WALL_THICKNESS + 12, Math.min(GRID_NY - WALL_THICKNESS - 12, gy - 6));
    return {
      id,
      kind: 'stove',
      label: 'Дровяная печь',
      x: sx,
      y: sy,
      w: 9,
      h: 12,
      powerWatts: 4500,
      surfaceTemp: 110,
      chimneyDraft: 60,
      hasFlue: true,
      enabled: true,
    };
  }

  if (tool === 'vent') {
    const sizeCm = 20;
    const span = ventSizeCmToCells(sizeCm);
    if (gx <= WALL_THICKNESS + 4) {
      const vy = Math.max(WALL_THICKNESS + 1, Math.min(GRID_NY - WALL_THICKNESS - span - 1, gy - 1));
      return {
        id,
        kind: 'vent',
        label: 'Отверстие (левая стена)',
        x: 0,
        y: vy,
        w: WALL_THICKNESS,
        h: span,
        placement: 'exterior-left',
        mode: 'passive',
        sizeCm,
        flowStrength: 0.9,
        direction: 'right',
        preheatTemp: null,
        enabled: true,
      };
    }
    if (gx >= GRID_NX - WALL_THICKNESS - 5) {
      const vy = Math.max(WALL_THICKNESS + 1, Math.min(GRID_NY - WALL_THICKNESS - span - 1, gy - 1));
      return {
        id,
        kind: 'vent',
        label: 'Отверстие на улицу',
        x: GRID_NX - WALL_THICKNESS,
        y: vy,
        w: WALL_THICKNESS,
        h: span,
        placement: 'exterior-right',
        mode: 'passive',
        sizeCm,
        flowStrength: 0.9,
        direction: 'right',
        preheatTemp: null,
        enabled: true,
      };
    }
    if (gy <= WALL_THICKNESS + 4) {
      const vx = Math.max(WALL_THICKNESS + 2, Math.min(GRID_NX - WALL_THICKNESS - span - 2, gx - 1));
      return {
        id,
        kind: 'vent',
        label: 'Вытяжка в потолке',
        x: vx,
        y: 0,
        w: span,
        h: WALL_THICKNESS,
        placement: 'exterior-top',
        mode: 'exhaust',
        sizeCm: 15,
        flowStrength: 1.0,
        direction: 'up',
        preheatTemp: null,
        enabled: true,
      };
    }
    const vx = Math.max(WALL_THICKNESS + 1, Math.min(GRID_NX - WALL_THICKNESS - 3, gx - 1));
    const vy = Math.max(WALL_THICKNESS + 1, Math.min(GRID_NY - WALL_THICKNESS - span - 1, gy - 1));
    return {
      id,
      kind: 'vent',
      label: 'Переточная решётка',
      x: vx,
      y: vy,
      w: 2,
      h: span,
      placement: 'interior',
      mode: 'passive',
      sizeCm,
      flowStrength: 0.8,
      direction: 'left',
      preheatTemp: null,
      enabled: true,
    };
  }

  if (tool === 'moisture') {
    const mx = Math.max(WALL_THICKNESS, Math.min(GRID_NX - WALL_THICKNESS - 12, gx - 6));
    const my = Math.max(WALL_THICKNESS + 2, Math.min(GRID_NY - WALL_THICKNESS - 30, gy - 15));
    return {
      id,
      kind: 'moisture',
      label: 'Источник влаги (Душ)',
      x: mx,
      y: my,
      w: 12,
      h: 30,
      intensity: 75,
      waterTemp: 36,
      enabled: true,
    };
  }

  return null;
}

export const SimulationCanvas = forwardRef<SimulationCanvasHandle, SimulationCanvasProps>(
  (
    {
      solver,
      isPlaying,
      stepSignal,
      layer,
      onLayerChange,
      showVectors,
      onToggleVectors,
      showGrid,
      onToggleGrid,
      outdoorTemp,
      outdoorRH,
      activeToolHint,
      tool,
      selectedId,
      onSelectElement,
      onGeometryChanged,
      onBeforeMutate,
      onMetricsTick,
      onRecordingChange,
    },
    ref
  ) => {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const rendererRef = useRef<SimulationRenderer | null>(null);

    const [hover, setHover] = useState<HoverState | null>(null);
    const hoverRef = useRef<HoverState | null>(null);
    const [hoveredElementId, setHoveredElementId] = useState<string | null>(null);
    const hoveredElementIdRef = useRef<string | null>(null);
    const ghostElementRef = useRef<RoomElement | null>(null);
    const [isMovingElement, setIsMovingElement] = useState(false);

    const onRecordingChangeRef = useRef(onRecordingChange);
    onRecordingChangeRef.current = onRecordingChange;

    const recSummaryRef = useRef<{ tempC: number; rhPercent: number }>({
      tempC: solver.env.initialRoomTemp,
      rhPercent: solver.env.initialRoomRH,
    });

    const recRef = useRef<{
      active: boolean;
      recorder: MediaRecorder | null;
      stream: MediaStream | null;
      chunks: Blob[];
      startedAtMs: number;
      targetDurationSec: number | null;
      timelapse2x: boolean;
      ext: 'mp4' | 'webm';
      lastUiPushMs: number;
    }>({
      active: false,
      recorder: null,
      stream: null,
      chunks: [],
      startedAtMs: 0,
      targetDurationSec: null,
      timelapse2x: false,
      ext: 'webm',
      lastUiPushMs: 0,
    });

    const stopRecordingInternal = useCallback(() => {
      const rec = recRef.current;
      if (!rec.active) return;
      rec.active = false;
      try {
        if (rec.recorder && rec.recorder.state !== 'inactive') {
          rec.recorder.stop();
        }
      } catch {
        // ignore stop errors if already stopped
      }
      if (rec.stream) {
        for (const track of rec.stream.getTracks()) {
          track.stop();
        }
        rec.stream = null;
      }
      onRecordingChangeRef.current?.({
        isRecording: false,
        elapsedSec: 0,
        targetDurationSec: null,
        timelapse2x: false,
        error: null,
        supported: checkRecordingSupport(),
      });
    }, []);

    const startRecordingInternal = useCallback(
      (options: { durationSec: number | null; timelapse2x: boolean }) => {
        const supported = checkRecordingSupport();
        if (!supported) {
          onRecordingChangeRef.current?.({
            isRecording: false,
            elapsedSec: 0,
            targetDurationSec: null,
            timelapse2x: false,
            error: 'Браузер не поддерживает запись видео с холста.',
            supported: false,
          });
          return;
        }
        const canvas = canvasRef.current;
        if (!canvas) return;

        // Stop any existing recording cleanly first
        if (recRef.current.active) {
          stopRecordingInternal();
        }

        try {
          const stream = canvas.captureStream(30);
          const { mimeType, ext } = pickSupportedMimeType();
          const recorderOptions: MediaRecorderOptions = {
            videoBitsPerSecond: 4_000_000,
          };
          if (mimeType) {
            recorderOptions.mimeType = mimeType;
          }
          const recorder = new MediaRecorder(stream, recorderOptions);
          const chunks: Blob[] = [];

          recorder.ondataavailable = (ev: BlobEvent) => {
            if (ev.data && ev.data.size > 0) {
              chunks.push(ev.data);
            }
          };

          recorder.onstop = () => {
            if (chunks.length > 0) {
              const finalMime = recorder.mimeType || mimeType || 'video/webm';
              const finalExt = finalMime.includes('mp4') ? 'mp4' : ext;
              const blob = new Blob(chunks, { type: finalMime });
              const url = URL.createObjectURL(blob);
              const now = new Date();
              const stamp = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(
                now.getDate()
              ).padStart(2, '0')}_${String(now.getHours()).padStart(2, '0')}-${String(
                now.getMinutes()
              ).padStart(2, '0')}-${String(now.getSeconds()).padStart(2, '0')}`;
              const a = document.createElement('a');
              a.href = url;
              a.download = `aeroconvection_${stamp}.${finalExt}`;
              document.body.appendChild(a);
              a.click();
              document.body.removeChild(a);
              window.setTimeout(() => URL.revokeObjectURL(url), 5000);
            }
          };

          recorder.onerror = () => {
            stopRecordingInternal();
            onRecordingChangeRef.current?.({
              isRecording: false,
              elapsedSec: 0,
              targetDurationSec: null,
              timelapse2x: false,
              error: 'Не удалось записать видео. Попробуйте ещё раз.',
              supported: true,
            });
          };

          const metricsNow = solver.getMetrics();
          recSummaryRef.current = {
            tempC: metricsNow.mainZone.avgTemp,
            rhPercent: metricsNow.mainZone.avgRH,
          };

          const startedAtMs = performance.now();
          recRef.current = {
            active: true,
            recorder,
            stream,
            chunks,
            startedAtMs,
            targetDurationSec: options.durationSec,
            timelapse2x: options.timelapse2x,
            ext,
            lastUiPushMs: startedAtMs,
          };

          recorder.start(250);
          onRecordingChangeRef.current?.({
            isRecording: true,
            elapsedSec: 0,
            targetDurationSec: options.durationSec,
            timelapse2x: options.timelapse2x,
            error: null,
            supported: true,
          });
        } catch {
          onRecordingChangeRef.current?.({
            isRecording: false,
            elapsedSec: 0,
            targetDurationSec: null,
            timelapse2x: false,
            error: 'Ошибка запуска записи видео в этом браузере.',
            supported: checkRecordingSupport(),
          });
        }
      },
      [solver, stopRecordingInternal]
    );

    useImperativeHandle(
      ref,
      () => ({
        startRecording: startRecordingInternal,
        stopRecording: stopRecordingInternal,
      }),
      [startRecordingInternal, stopRecordingInternal]
    );

    useEffect(() => {
      return () => {
        const rec = recRef.current;
        if (rec.active) {
          rec.active = false;
          try {
            if (rec.recorder && rec.recorder.state !== 'inactive') {
              rec.recorder.ondataavailable = null;
              rec.recorder.onstop = null;
              rec.recorder.stop();
            }
          } catch {
            // ignore unmount cleanup error
          }
          if (rec.stream) {
            for (const track of rec.stream.getTracks()) {
              track.stop();
            }
            rec.stream = null;
          }
        }
      };
    }, []);

  const dragStateRef = useRef<{
    mode: 'none' | 'wall' | 'erase' | 'move';
    elementId?: string;
    offsetX?: number;
    offsetY?: number;
    undoSaved?: boolean;
  }>({ mode: 'none' });

  const propsRef = useRef({
    isPlaying,
    layer,
    showVectors,
    showGrid,
    selectedId,
  });
  propsRef.current = { isPlaying, layer, showVectors, showGrid, selectedId };

  const lastStepSignalRef = useRef(stepSignal);
  useEffect(() => {
    if (stepSignal !== lastStepSignalRef.current) {
      lastStepSignalRef.current = stepSignal;
      for (let k = 0; k < 4; k++) {
        solver.step(0.025);
      }
      onMetricsTick(solver.getMetrics());
    }
  }, [stepSignal, solver, onMetricsTick]);

  // Main requestAnimationFrame loop
  useEffect(() => {
    if (!rendererRef.current) {
      rendererRef.current = new SimulationRenderer();
    }
    const renderer = rendererRef.current;

    let rafId = 0;
    let lastTime = performance.now();
    let lastMetricsPush = 0;
    let animPhase = 0;

    const frame = (now: number) => {
      const dtSec = Math.min(0.05, Math.max(0.008, (now - lastTime) / 1000));
      lastTime = now;

      const { isPlaying: playing, layer: curLayer, showVectors: vec, showGrid: grd, selectedId: sel } =
        propsRef.current;

      const rec = recRef.current;
      const recSpeedMult = rec.active && rec.timelapse2x ? 2 : 1;

      if (playing) {
        animPhase += dtSec * recSpeedMult;
        // Equal CFL-safe substeps summing to exact dtSec * recSpeedMult
        const substeps = recSpeedMult === 2 ? 4 : 2;
        for (let s = 0; s < substeps; s++) {
          solver.step(dtSec * 0.5);
        }
      }

      // Refresh React metrics & floating cursor card at ~6 Hz (single shared getMetrics call)
      if (now - lastMetricsPush > 160) {
        lastMetricsPush = now;
        const m = solver.getMetrics();
        onMetricsTick(m);
        if (rec.active) {
          recSummaryRef.current = {
            tempC: m.mainZone.avgTemp,
            rhPercent: m.mainZone.avgRH,
          };
        }
        if (hoverRef.current) {
          const freshProbe = solver.probe(hoverRef.current.probe.gx, hoverRef.current.probe.gy);
          const updated = { ...hoverRef.current, probe: freshProbe };
          hoverRef.current = updated;
          setHover(updated);
        }
      }

      // Compute live recording caption and auto-stop when timed duration finishes
      let recordingCaption: string | null = null;
      if (rec.active) {
        const elapsedSec = (now - rec.startedAtMs) / 1000;
        const timePart =
          rec.targetDurationSec !== null
            ? `${formatMMSS(Math.min(elapsedSec, rec.targetDurationSec))}/${formatMMSS(
                rec.targetDurationSec
              )}`
            : formatMMSS(elapsedSec);
        const simSec = Math.round(solver.simTimeSec);
        const tVal = recSummaryRef.current.tempC;
        const rhVal = Math.round(recSummaryRef.current.rhPercent);
        const tStr = `${tVal > 0 ? '+' : ''}${tVal.toFixed(1)}°C`;
        const speedTag = rec.timelapse2x ? ' 2×' : '';
        recordingCaption = `REC ${timePart}${speedTag} · t=${simSec}с · ${tStr} · ${rhVal}%`;

        if (now - rec.lastUiPushMs >= 250) {
          rec.lastUiPushMs = now;
          onRecordingChangeRef.current?.({
            isRecording: true,
            elapsedSec,
            targetDurationSec: rec.targetDurationSec,
            timelapse2x: rec.timelapse2x,
            error: null,
            supported: true,
          });
        }

        if (rec.targetDurationSec !== null && elapsedSec >= rec.targetDurationSec) {
          stopRecordingInternal();
          recordingCaption = null;
        }
      }

      const canvas = canvasRef.current;
      const container = containerRef.current;
      if (canvas && container) {
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        const cssW = Math.max(260, container.clientWidth);
        const isDesktopSplit = window.innerWidth >= 1024;
        // Exact snug height for the 2:1 room cross-section + ruler margins (padX=78, padY=68)
        const idealH = Math.max(185, Math.round((Math.max(220, cssW) - 78) * 0.5 + 68));
        const cssH = isDesktopSplit && container.clientHeight >= 220 ? container.clientHeight : idealH;

        // Lock backing buffer size while MediaRecorder is actively capturing
        const desiredStyleH = isDesktopSplit ? '100%' : `${cssH}px`;
        if (
          !recRef.current.active &&
          (canvas.width !== Math.round(cssW * dpr) ||
            canvas.height !== Math.round(cssH * dpr) ||
            canvas.style.height !== desiredStyleH)
        ) {
          canvas.width = Math.round(cssW * dpr);
          canvas.height = Math.round(cssH * dpr);
          canvas.style.width = `${cssW}px`;
          canvas.style.height = desiredStyleH;
        }

        const renderW = canvas.width / dpr;
        const renderH = canvas.height / dpr;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.save();
          ctx.scale(dpr, dpr);
          renderer.render(ctx, renderW, renderH, solver, {
            layer: curLayer,
            showVectors: vec,
            showGrid: grd,
            selectedId: sel,
            hoveredElementId: recRef.current.active ? null : hoveredElementIdRef.current,
            ghostElement: recRef.current.active ? null : ghostElementRef.current,
            hoverProbe:
              recRef.current.active || ghostElementRef.current
                ? null
                : hoverRef.current?.probe ?? null,
            animPhase,
            recordingCaption,
          });
          ctx.restore();
        }
      }

      rafId = requestAnimationFrame(frame);
    };

    rafId = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(rafId);
  }, [solver, onMetricsTick, stopRecordingInternal]);

  const pointerToGrid = useCallback(
    (
      clientX: number,
      clientY: number
    ): { gx: number; gy: number; lx: number; ly: number; w: number; h: number } | null => {
      const canvas = canvasRef.current;
      const renderer = rendererRef.current;
      if (!canvas || !renderer) return null;
      const bounds = canvas.getBoundingClientRect();
      const lx = clientX - bounds.left;
      const ly = clientY - bounds.top;
      const stage = renderer.getStageRect(bounds.width, bounds.height);
      const gx = Math.floor((lx - stage.x) / stage.cellW);
      const gy = Math.floor((ly - stage.y) / stage.cellH);
      if (gx < 0 || gx >= GRID_NX || gy < 0 || gy >= GRID_NY) return null;
      return { gx, gy, lx, ly, w: bounds.width, h: bounds.height };
    },
    []
  );

  const findElementAt = useCallback(
    (gx: number, gy: number): RoomElement | null => {
      for (let i = solver.elements.length - 1; i >= 0; i--) {
        const el = solver.elements[i];
        const pad = el.kind === 'vent' || el.kind === 'window' || el.kind === 'radiator' ? 1 : 0;
        if (
          gx >= el.x - pad &&
          gx < el.x + el.w + pad &&
          gy >= el.y - pad &&
          gy < el.y + el.h + pad
        ) {
          return el;
        }
      }
      return null;
    },
    [solver]
  );

  const paintWallAt = useCallback(
    (gx: number, gy: number, value: 0 | 1) => {
      for (let dy = 0; dy <= 1; dy++) {
        for (let dx = 0; dx <= 1; dx++) {
          const cx = gx + dx;
          const cy = gy + dy;
          if (
            cx >= WALL_THICKNESS &&
            cx < GRID_NX - WALL_THICKNESS &&
            cy >= WALL_THICKNESS &&
            cy < GRID_NY - WALL_THICKNESS
          ) {
            solver.customWalls[solver.idx(cx, cy)] = value;
          }
        }
      }
      solver.rebuildGeometry();
      onGeometryChanged();
    },
    [solver, onGeometryChanged]
  );

  // Sync ghost preview immediately if tool changes while cursor is already on canvas
  useEffect(() => {
    if (!isPlacementTool(tool)) {
      ghostElementRef.current = null;
      return;
    }
    const curHover = hoverRef.current;
    if (curHover && dragStateRef.current.mode === 'none') {
      const hitEl = findElementAt(curHover.probe.gx, curHover.probe.gy);
      if (hitEl) {
        ghostElementRef.current = null;
        if (hoveredElementIdRef.current !== hitEl.id) {
          hoveredElementIdRef.current = hitEl.id;
          setHoveredElementId(hitEl.id);
        }
      } else {
        ghostElementRef.current = buildPlacementElement(
          tool,
          curHover.probe.gx,
          curHover.probe.gy,
          'ghost-preview'
        );
      }
    }
  }, [tool, findElementAt]);

  const placeElementAt = useCallback(
    (gx: number, gy: number): RoomElement | null => {
      const id = `${tool}-${Date.now()}`;
      const created = buildPlacementElement(tool, gx, gy, id);
      if (!created) return null;
      onBeforeMutate?.();
      solver.elements.push(created);
      solver.rebuildGeometry();
      onSelectElement(created.id);
      onGeometryChanged();
      return created;
    },
    [tool, solver, onBeforeMutate, onSelectElement, onGeometryChanged]
  );

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const pos = pointerToGrid(e.clientX, e.clientY);
    if (!pos) return;
    (e.target as HTMLCanvasElement).setPointerCapture(e.pointerId);

    if (tool === 'wall') {
      onBeforeMutate?.();
      dragStateRef.current = { mode: 'wall', undoSaved: true };
      paintWallAt(pos.gx, pos.gy, 1);
      return;
    }

    if (tool === 'erase') {
      const hitEl = findElementAt(pos.gx, pos.gy);
      if (hitEl) {
        onBeforeMutate?.();
        solver.elements = solver.elements.filter((el) => el.id !== hitEl.id);
        if (selectedId === hitEl.id) onSelectElement(null);
        if (hoveredElementIdRef.current === hitEl.id) {
          hoveredElementIdRef.current = null;
          setHoveredElementId(null);
        }
        solver.rebuildGeometry();
        onGeometryChanged();
        return;
      }
      onBeforeMutate?.();
      dragStateRef.current = { mode: 'erase', undoSaved: true };
      paintWallAt(pos.gx, pos.gy, 0);
      return;
    }

    // In both 'select' and any placement tool: hovering/clicking over an existing object grabs it
    // instead of placing a duplicate on top!
    const hitEl = findElementAt(pos.gx, pos.gy);
    if (hitEl) {
      onSelectElement(hitEl.id);
      ghostElementRef.current = null;
      hoveredElementIdRef.current = hitEl.id;
      setHoveredElementId(hitEl.id);
      setIsMovingElement(true);
      dragStateRef.current = {
        mode: 'move',
        elementId: hitEl.id,
        offsetX: pos.gx - hitEl.x,
        offsetY: pos.gy - hitEl.y,
        undoSaved: false,
      };
      return;
    }

    if (tool === 'select') {
      onSelectElement(null);
      dragStateRef.current = { mode: 'none' };
      return;
    }

    // Empty space with a placement tool: place exact ghost element and allow immediate drag adjustment
    const placed = placeElementAt(pos.gx, pos.gy);
    if (placed) {
      ghostElementRef.current = null;
      hoveredElementIdRef.current = placed.id;
      setHoveredElementId(placed.id);
      setIsMovingElement(true);
      dragStateRef.current = {
        mode: 'move',
        elementId: placed.id,
        offsetX: pos.gx - placed.x,
        offsetY: pos.gy - placed.y,
        undoSaved: true, // placement already pushed undo snapshot
      };
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const pos = pointerToGrid(e.clientX, e.clientY);
    if (!pos) {
      hoverRef.current = null;
      ghostElementRef.current = null;
      if (hoveredElementIdRef.current !== null) {
        hoveredElementIdRef.current = null;
        setHoveredElementId(null);
      }
      setHover(null);
      return;
    }

    const reading = solver.probe(pos.gx, pos.gy);
    const nextHover: HoverState = {
      probe: reading,
      cursorX: pos.lx,
      cursorY: pos.ly,
      stageW: pos.w,
      stageH: pos.h,
    };
    hoverRef.current = nextHover;
    setHover(nextHover);

    const drag = dragStateRef.current;
    if (drag.mode === 'wall') {
      paintWallAt(pos.gx, pos.gy, 1);
      return;
    }
    if (drag.mode === 'erase') {
      paintWallAt(pos.gx, pos.gy, 0);
      return;
    }
    if (drag.mode === 'move' && drag.elementId) {
      ghostElementRef.current = null;
      const el = solver.elements.find((item) => item.id === drag.elementId);
      if (!el) return;

      const nx = pos.gx - (drag.offsetX ?? 0);
      const ny = pos.gy - (drag.offsetY ?? 0);
      let nextX = el.x;
      let nextY = el.y;

      if (el.kind === 'window') {
        if (el.wallSide === 'top') {
          nextX = Math.max(WALL_THICKNESS, Math.min(GRID_NX - WALL_THICKNESS - el.w, nx));
        } else {
          nextY = Math.max(WALL_THICKNESS, Math.min(GRID_NY - WALL_THICKNESS - el.h, ny));
        }
      } else if (el.kind === 'vent' && el.placement !== 'interior') {
        if (el.placement === 'exterior-top') {
          nextX = Math.max(WALL_THICKNESS + 1, Math.min(GRID_NX - WALL_THICKNESS - el.w - 1, nx));
        } else {
          nextY = Math.max(WALL_THICKNESS + 1, Math.min(GRID_NY - WALL_THICKNESS - el.h - 1, ny));
        }
      } else {
        nextX = Math.max(WALL_THICKNESS, Math.min(GRID_NX - WALL_THICKNESS - el.w, nx));
        nextY = Math.max(WALL_THICKNESS, Math.min(GRID_NY - WALL_THICKNESS - el.h, ny));
      }

      if (nextX !== el.x || nextY !== el.y) {
        if (!drag.undoSaved) {
          onBeforeMutate?.();
          drag.undoSaved = true;
        }
        el.x = nextX;
        el.y = nextY;
        solver.rebuildGeometry();
        onGeometryChanged();
      }
      return;
    }

    // Idle hover: detect existing object under cursor vs live placement ghost
    const hitEl = tool === 'wall' ? null : findElementAt(pos.gx, pos.gy);
    const nextHoveredId = hitEl ? hitEl.id : null;
    if (hoveredElementIdRef.current !== nextHoveredId) {
      hoveredElementIdRef.current = nextHoveredId;
      setHoveredElementId(nextHoveredId);
    }

    if (isPlacementTool(tool) && !hitEl) {
      ghostElementRef.current = buildPlacementElement(tool, pos.gx, pos.gy, 'ghost-preview');
    } else {
      ghostElementRef.current = null;
    }
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if ((e.target as HTMLCanvasElement).hasPointerCapture(e.pointerId)) {
      (e.target as HTMLCanvasElement).releasePointerCapture(e.pointerId);
    }
    dragStateRef.current = { mode: 'none' };
    setIsMovingElement(false);
  };

  const handlePointerLeave = () => {
    hoverRef.current = null;
    ghostElementRef.current = null;
    if (hoveredElementIdRef.current !== null) {
      hoveredElementIdRef.current = null;
      setHoveredElementId(null);
    }
    setHover(null);
    setIsMovingElement(false);
    dragStateRef.current = { mode: 'none' };
  };

  const cursorClass = isMovingElement
    ? 'cursor-grabbing'
    : hoveredElementId && tool !== 'erase' && tool !== 'wall'
    ? 'cursor-grab'
    : tool === 'select'
    ? 'cursor-default'
    : tool === 'wall' || tool === 'erase'
    ? 'cursor-crosshair'
    : 'cursor-copy';

  // Compact floating mini-card next to the cursor (flips near right/bottom edge)
  const isWallOrWindowProbe =
    hover !== null &&
    hover.probe.surfaceKind !== 'air' &&
    hover.probe.surfaceKind !== 'other-solid';
  const showIrRow = isWallOrWindowProbe && hover !== null && hover.probe.irFluxWm2 >= 8;
  const showSolarRow = isWallOrWindowProbe && hover !== null && hover.probe.solarFluxWm2 >= 12;
  const showDewRow =
    isWallOrWindowProbe &&
    hover !== null &&
    hover.probe.adjDewPointC !== null &&
    (hover.probe.surfaceCondensation || hover.probe.tempC <= hover.probe.adjDewPointC + 2.5);

  const cardW = isWallOrWindowProbe ? 150 : 122;
  const cardH = isWallOrWindowProbe
    ? 44 + (showIrRow ? 15 : 0) + (showSolarRow ? 15 : 0) + (showDewRow ? 15 : 0)
    : 60;
  const offset = 14;
  const tooltipPos = hover
    ? {
        left:
          hover.cursorX + offset + cardW > hover.stageW - 8
            ? Math.max(8, hover.cursorX - offset - cardW)
            : hover.cursorX + offset,
        top:
          hover.cursorY + offset + cardH > hover.stageH - 8
            ? Math.max(8, hover.cursorY - offset - cardH)
            : hover.cursorY + offset,
      }
    : null;

  const showFloatingProbe =
    hover &&
    tooltipPos &&
    (!hover.probe.isSolid || isWallOrWindowProbe) &&
    !isMovingElement &&
    !isPlacementTool(tool) &&
    tool !== 'wall' &&
    tool !== 'erase';

  return (
    <div className="flex flex-col lg:h-full lg:min-h-0 bg-[#0B1220] rounded-xl overflow-hidden border border-[#1E293B]">
      {/* Integrated Dark Stage Top Bar: View Modes + Overlay Toggles + Outdoor Readout */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 bg-[#0F172A] border-b border-[#1E293B] shrink-0">
        {/* 3-State Physical View Mode Tabs (matches concept: Температура | Влажность | Потоки) */}
        <div className="flex items-center gap-1 p-0.5 bg-[#162033] rounded-lg">
          {(
            [
              { id: 'thermal', label: 'Температура' },
              { id: 'humidity', label: 'Влажность' },
              { id: 'airflow', label: 'Потоки' },
            ] as Array<{ id: ViewLayer; label: string }>
          ).map((mode) => {
            const active = layer === mode.id;
            return (
              <button
                key={mode.id}
                type="button"
                onClick={() => onLayerChange(mode.id)}
                className={`px-3.5 py-1.5 text-[13px] font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  active
                    ? 'bg-[#2B394F] text-white shadow-xs'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {mode.label}
              </button>
            );
          })}
        </div>

        {/* Right: Clean Overlay Toggles + Live Outdoor Climate Summary */}
        <div className="flex items-center gap-4 text-[13px] text-slate-300 shrink-0">
          <div className="flex items-center gap-3">
            <label className="inline-flex items-center gap-1.5 cursor-pointer select-none whitespace-nowrap text-slate-300 hover:text-white transition-colors">
              <input
                type="checkbox"
                checked={showVectors}
                onChange={onToggleVectors}
                className="accent-[#0EA5E9] rounded"
              />
              <span>Стрелки</span>
            </label>
            <label className="inline-flex items-center gap-1.5 cursor-pointer select-none whitespace-nowrap text-slate-300 hover:text-white transition-colors">
              <input
                type="checkbox"
                checked={showGrid}
                onChange={onToggleGrid}
                className="accent-[#0EA5E9] rounded"
              />
              <span>Сетка</span>
            </label>
          </div>

          <span className="hidden sm:inline-block h-4 w-px bg-slate-700/80" aria-hidden="true" />

          <div
            className="hidden sm:flex items-center gap-1.5 font-mono text-[13px] text-slate-300 whitespace-nowrap"
            title="Климат снаружи помещения"
          >
            <span className={outdoorTemp <= 0 ? 'text-sky-300' : 'text-orange-300'}>
              {outdoorTemp > 0 ? `+${outdoorTemp}°C` : `${outdoorTemp}°C`}
            </span>
            <span className="text-slate-500">·</span>
            <span>{outdoorRH}%</span>
          </div>
        </div>
      </div>

      {/* Main Fluid Stage + Compact Floating Cursor Mini-Table */}
      <div
        ref={containerRef}
        className="relative w-full lg:flex-1 lg:min-h-0 select-none overflow-hidden"
      >
        <canvas
          ref={canvasRef}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerLeave={handlePointerLeave}
          className={`block w-full lg:h-full touch-none ${cursorClass}`}
        />

        {/* Compact Floating Mini-Table (air cells + wall/floor/ceiling/window surface temperature) */}
        {showFloatingProbe && (
          <div
            style={{
              transform: `translate3d(${Math.round(tooltipPos.left)}px, ${Math.round(tooltipPos.top)}px, 0)`,
              width: `${cardW}px`,
            }}
            className="pointer-events-none absolute top-0 left-0 z-20 bg-[#0F172A]/92 backdrop-blur-xs border border-slate-700/80 rounded-md px-2 py-1.5 shadow-md text-[11px] text-slate-200"
          >
            {isWallOrWindowProbe ? (
              <div className="space-y-0.5 leading-tight">
                <div className="text-[10.5px] font-medium text-slate-300 truncate border-b border-slate-700/70 pb-0.5 mb-0.5">
                  {hover.probe.zoneLabel}
                </div>
                <div className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5">
                  <span className="text-slate-400">T</span>
                  <span
                    className={`font-mono font-semibold text-right ${
                      hover.probe.tempC < 14
                        ? 'text-sky-300'
                        : hover.probe.tempC > 26
                        ? 'text-orange-300'
                        : 'text-white'
                    }`}
                  >
                    {hover.probe.tempC > 0 ? '+' : ''}
                    {hover.probe.tempC.toFixed(1)}°C
                  </span>

                  {showSolarRow && (
                    <>
                      <span className="text-slate-400">Солнце</span>
                      <span className="font-mono font-semibold text-right text-yellow-300">
                        +{Math.round(hover.probe.solarFluxWm2)} Вт/м²
                      </span>
                    </>
                  )}

                  {showIrRow && (
                    <>
                      <span className="text-slate-400">ИК</span>
                      <span className="font-mono font-semibold text-right text-amber-300">
                        +{Math.round(hover.probe.irFluxWm2)} Вт/м²
                      </span>
                    </>
                  )}

                  {showDewRow && hover.probe.adjDewPointC !== null && (
                    <>
                      <span className="text-slate-400">Роса</span>
                      <span
                        className={`font-mono font-semibold text-right ${
                          hover.probe.surfaceCondensation ? 'text-sky-200' : 'text-sky-300/80'
                        }`}
                      >
                        {hover.probe.surfaceCondensation
                          ? 'конденсат'
                          : `Тр ${hover.probe.adjDewPointC > 0 ? '+' : ''}${hover.probe.adjDewPointC.toFixed(1)}°`}
                      </span>
                    </>
                  )}
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 leading-tight">
                <span className="text-slate-400">T</span>
                <span
                  className={`font-mono font-semibold text-right ${
                    hover.probe.tempC < 14
                      ? 'text-sky-300'
                      : hover.probe.tempC > 26
                      ? 'text-orange-300'
                      : 'text-white'
                  }`}
                >
                  {hover.probe.tempC > 0 ? '+' : ''}
                  {hover.probe.tempC.toFixed(1)}°C
                </span>

                <span className="text-slate-400">RH</span>
                <span
                  className={`font-mono font-semibold text-right ${
                    hover.probe.rhPercent >= 90 ? 'text-sky-200' : 'text-white'
                  }`}
                >
                  {Math.round(hover.probe.rhPercent)}%
                </span>

                <span className="text-slate-400">V</span>
                <span className="font-mono font-semibold text-right text-white">
                  {hover.probe.speedMs.toFixed(2)} м/с
                </span>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Integrated Dark Stage Footer: Color Scale + Active Tool Hint */}
      <div className="flex flex-wrap items-center justify-between gap-4 px-4 py-2 bg-[#0F172A] border-t border-[#1E293B] text-xs text-slate-300 shrink-0">
        <div className="flex items-center gap-2.5 shrink-0">
          {layer === 'humidity' ? (
            <div className="flex items-center gap-2 font-mono text-xs">
              <span className="text-slate-400">20%</span>
              <div
                className="w-32 h-2.5 rounded-full"
                style={{
                  background:
                    'linear-gradient(90deg, #221D24 0%, #162030 28%, #133654 52%, #0E6C9E 75%, #1CA2D6 90%, #94E2FC 100%)',
                }}
              />
              <span className="text-sky-200">100% роса</span>
            </div>
          ) : layer === 'thermal' ? (
            <div className="flex items-center gap-2 font-mono text-xs">
              <span className="text-sky-300">−20°</span>
              <div
                className="w-36 h-2.5 rounded-full"
                style={{
                  background:
                    'linear-gradient(90deg, #0A3491 0%, #166CC4 24%, #1892BA 40%, #141F31 54%, #BA5C20 78%, #F88A38 100%)',
                }}
              />
              <span className="text-orange-300">+45°</span>
            </div>
          ) : (
            <div className="flex items-center gap-2.5 text-xs">
              <span className="text-sky-300">Холодный</span>
              <span className="text-slate-600">·</span>
              <span className="text-slate-200">Комнатный</span>
              <span className="text-slate-600">·</span>
              <span className="text-orange-300">Тёплый</span>
            </div>
          )}
        </div>

        <div className="text-xs text-slate-400 truncate hidden sm:block">
          {activeToolHint}
        </div>
      </div>
    </div>
  );
  }
);

SimulationCanvas.displayName = 'SimulationCanvas';
