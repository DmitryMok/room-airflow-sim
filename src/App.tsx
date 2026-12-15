import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BrickWall,
  ChevronDown,
  Droplets,
  Eraser,
  Fan,
  Flame,
  Grid2x2,
  HelpCircle,
  MousePointer2,
  Pause,
  Play,
  RotateCcw,
  SkipForward,
  Square,
  Thermometer,
  Undo2,
  Video,
} from 'lucide-react';
import { ControlPanel, PanelTab } from './components/ControlPanel';
import { MetricsStrip } from './components/MetricsStrip';
import { PhysicsGuideModal } from './components/PhysicsGuideModal';
import { ScenariosDrawer } from './components/ScenariosDrawer';
import {
  RecordingStatus,
  SimulationCanvas,
  SimulationCanvasHandle,
} from './components/SimulationCanvas';
import { ConvectionSolver } from './sim/physics';
import {
  deleteSavedLayout,
  getSavedLayouts,
  loadSavedLayoutIntoSolver,
  loadScenarioIntoSolver,
  saveLayoutToStorage,
  SCENARIOS,
} from './sim/presets';
import {
  EnvironmentConfig,
  RoomElement,
  RoomScenario,
  SavedLayout,
  SimulationMetrics,
  ToolMode,
  ViewLayer,
} from './sim/types';

interface ToolItem {
  id: ToolMode;
  label: string;
  hint: string;
  icon: React.FC<{ className?: string }>;
  accentClass?: string;
}

const TOOLS: ToolItem[] = [
  {
    id: 'select',
    label: 'Выбор',
    hint: 'Кликните прибор для настройки или перетаскивания · наведите на стену или воздух для замера',
    icon: MousePointer2,
  },
  {
    id: 'wall',
    label: 'Стена',
    hint: 'Зажмите кнопку мыши и нарисуйте внутреннюю перегородку',
    icon: BrickWall,
  },
  {
    id: 'erase',
    label: 'Проём / ластик',
    hint: 'Вырежьте проём в перегородке или удалите прибор кликом',
    icon: Eraser,
  },
  {
    id: 'window',
    label: 'Окно',
    hint: 'Кликните по наружной стене или потолку, чтобы поставить окно',
    icon: Grid2x2,
  },
  {
    id: 'radiator',
    label: 'Радиатор',
    hint: 'Кликните в комнате, чтобы поставить радиатор отопления',
    icon: Thermometer,
    accentClass: 'text-orange-600',
  },
  {
    id: 'stove',
    label: 'Печь',
    hint: 'Поставьте дровяную печь с дымоходом',
    icon: Flame,
    accentClass: 'text-orange-600',
  },
  {
    id: 'vent',
    label: 'Вентиляция',
    hint: 'Кликните по наружной стене, потолку или перегородке',
    icon: Fan,
  },
  {
    id: 'moisture',
    label: 'Душ / пар',
    hint: 'Добавьте источник пара и влажности',
    icon: Droplets,
    accentClass: 'text-[#0284C7]',
  },
];

interface UndoSnapshot {
  customWalls: Uint8Array;
  elements: RoomElement[];
  env: EnvironmentConfig;
  activeScenarioId: string | null;
  bathBounds: { x1: number; y1: number; x2: number; y2: number; label: string } | null;
  selectedId: string | null;
}

const MAX_UNDO_STEPS = 35;

function pickDefaultSelectedId(elements: RoomElement[]): string | null {
  const primary =
    elements.find((e) => e.kind === 'radiator') ??
    elements.find((e) => e.kind === 'stove') ??
    elements[0];
  return primary ? primary.id : null;
}

export default function App() {
  const solverRef = useRef<ConvectionSolver | null>(null);
  if (!solverRef.current) {
    const initial = SCENARIOS[0];
    const s = new ConvectionSolver(initial.env);
    loadScenarioIntoSolver(s, initial);
    for (let k = 0; k < 10; k++) {
      s.step(0.03);
    }
    solverRef.current = s;
  }
  const solver = solverRef.current;

  const [activeScenarioId, setActiveScenarioId] = useState<string | null>(SCENARIOS[0].id);
  const [isPlaying, setIsPlaying] = useState(true);
  const [stepSignal, setStepSignal] = useState(0);
  const [activeLayer, setActiveLayer] = useState<ViewLayer>('thermal');
  const [showVectors, setShowVectors] = useState(false);
  const [showGrid, setShowGrid] = useState(true);
  const [tool, setTool] = useState<ToolMode>('select');
  const [selectedId, setSelectedId] = useState<string | null>(() =>
    pickDefaultSelectedId(solver.elements)
  );
  const [panelTab, setPanelTab] = useState<PanelTab>('object');
  const [scenariosOpen, setScenariosOpen] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);

  const canvasHandleRef = useRef<SimulationCanvasHandle | null>(null);
  const recPopoverRef = useRef<HTMLDivElement | null>(null);
  const [recPopoverOpen, setRecPopoverOpen] = useState(false);
  const [recDuration, setRecDuration] = useState<number | null>(20);
  const [recTimelapse, setRecTimelapse] = useState(false);
  const [recStatus, setRecStatus] = useState<RecordingStatus>({
    isRecording: false,
    elapsedSec: 0,
    targetDurationSec: null,
    timelapse2x: false,
    error: null,
    supported: true,
  });

  const [envState, setEnvState] = useState<EnvironmentConfig>({ ...solver.env });
  const [, setGeomVersion] = useState(0);
  const [metrics, setMetrics] = useState<SimulationMetrics>(() => solver.getMetrics());
  const [savedLayouts, setSavedLayouts] = useState<SavedLayout[]>(() => getSavedLayouts());

  const undoStackRef = useRef<UndoSnapshot[]>([]);
  const lastUndoCoalesceRef = useRef<{ key: string | null; atMs: number }>({
    key: null,
    atMs: 0,
  });
  const [undoCount, setUndoCount] = useState(0);

  const activeScenarioIdRef = useRef(activeScenarioId);
  activeScenarioIdRef.current = activeScenarioId;
  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;

  const pushUndoSnapshot = useCallback(
    (coalesceKey?: string) => {
      const now = performance.now();
      if (
        coalesceKey &&
        lastUndoCoalesceRef.current.key === coalesceKey &&
        now - lastUndoCoalesceRef.current.atMs < 500
      ) {
        lastUndoCoalesceRef.current.atMs = now;
        return;
      }
      lastUndoCoalesceRef.current = { key: coalesceKey ?? null, atMs: now };

      const snap: UndoSnapshot = {
        customWalls: solver.customWalls.slice(),
        elements: solver.elements.map((e) => ({ ...e })),
        env: { ...solver.env },
        activeScenarioId: activeScenarioIdRef.current,
        bathBounds: solver.bathBounds ? { ...solver.bathBounds } : null,
        selectedId: selectedIdRef.current,
      };
      const stack = undoStackRef.current;
      stack.push(snap);
      if (stack.length > MAX_UNDO_STEPS) {
        stack.shift();
      }
      setUndoCount(stack.length);
    },
    [solver]
  );

  const handleUndo = useCallback(() => {
    const stack = undoStackRef.current;
    const snap = stack.pop();
    if (!snap) return;

    lastUndoCoalesceRef.current = { key: null, atMs: 0 };
    solver.customWalls.set(snap.customWalls);
    solver.elements = snap.elements.map((e) => ({ ...e }));
    solver.env = { ...snap.env };
    solver.bathBounds = snap.bathBounds ? { ...snap.bathBounds } : null;
    solver.rebuildGeometry();

    setActiveScenarioId(snap.activeScenarioId);
    setEnvState({ ...solver.env });
    setSelectedId(snap.selectedId);
    setGeomVersion((v) => v + 1);
    setMetrics(solver.getMetrics());
    setUndoCount(stack.length);
  }, [solver]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isTextEditing =
        target !== null &&
        (target.tagName === 'TEXTAREA' ||
          target.isContentEditable ||
          (target.tagName === 'INPUT' &&
            !['range', 'checkbox', 'radio', 'button'].includes(
              (target as HTMLInputElement).type
            )));

      if (e.key === 'Escape') {
        if (isTextEditing) return;
        setSelectedId(null);
        setTool('select');
        setScenariosOpen(false);
        setRecPopoverOpen(false);
        if (document.activeElement instanceof HTMLElement) {
          document.activeElement.blur();
        }
        return;
      }

      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return;
      if (e.code !== 'KeyZ' && e.key.toLowerCase() !== 'z') return;
      if (isTextEditing) return;
      if (undoStackRef.current.length > 0) {
        e.preventDefault();
        handleUndo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleUndo]);

  useEffect(() => {
    if (!recPopoverOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (recPopoverRef.current && !recPopoverRef.current.contains(e.target as Node)) {
        setRecPopoverOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setRecPopoverOpen(false);
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [recPopoverOpen]);

  const handleStartRecording = useCallback(() => {
    setRecPopoverOpen(false);
    setIsPlaying(true);
    canvasHandleRef.current?.startRecording({
      durationSec: recDuration,
      timelapse2x: recTimelapse,
    });
  }, [recDuration, recTimelapse]);

  const handleStopRecording = useCallback(() => {
    canvasHandleRef.current?.stopRecording();
  }, []);

  const formatTimer = (sec: number) => {
    const total = Math.max(0, Math.floor(sec));
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };

  const activeScenario = useMemo(
    () => SCENARIOS.find((s) => s.id === activeScenarioId) ?? null,
    [activeScenarioId]
  );

  const handleMetricsTick = useCallback((nextMetrics: SimulationMetrics) => {
    setMetrics(nextMetrics);
  }, []);

  const handleGeometryChanged = useCallback(() => {
    setGeomVersion((v) => v + 1);
  }, []);

  const handleSelectScenario = useCallback(
    (scenario: RoomScenario) => {
      pushUndoSnapshot();
      loadScenarioIntoSolver(solver, scenario);
      for (let k = 0; k < 8; k++) solver.step(0.025);
      setActiveScenarioId(scenario.id);
      setEnvState({ ...solver.env });
      setSelectedId(pickDefaultSelectedId(solver.elements));
      setPanelTab('object');
      setTool('select');
      setGeomVersion((v) => v + 1);
      setMetrics(solver.getMetrics());
    },
    [solver, pushUndoSnapshot]
  );

  const handleClearRoom = useCallback(() => {
    pushUndoSnapshot();
    solver.customWalls.fill(0);
    solver.elements = [];
    solver.bathBounds = null;
    solver.resetFields();
    setActiveScenarioId(null);
    setSelectedId(null);
    setTool('wall');
    setGeomVersion((v) => v + 1);
    setMetrics(solver.getMetrics());
  }, [solver, pushUndoSnapshot]);

  const handleUpdateEnv = useCallback(
    (patch: Partial<EnvironmentConfig>, coalesceKey?: string) => {
      pushUndoSnapshot(coalesceKey);
      solver.env = { ...solver.env, ...patch };
      setEnvState({ ...solver.env });
    },
    [solver, pushUndoSnapshot]
  );

  const handleResetAir = useCallback(() => {
    solver.resetFields();
    setMetrics(solver.getMetrics());
  }, [solver]);

  const handleSelectElement = useCallback((id: string | null) => {
    setSelectedId(id);
    if (id) {
      setPanelTab('object');
    }
  }, []);

  const handleUpdateElement = useCallback(
    (id: string, updater: (el: RoomElement) => void, coalesceKey?: string) => {
      const target = solver.elements.find((e) => e.id === id);
      if (!target) return;
      pushUndoSnapshot(coalesceKey);
      updater(target);
      solver.rebuildGeometry();
      setGeomVersion((v) => v + 1);
    },
    [solver, pushUndoSnapshot]
  );

  const handleDeleteElement = useCallback(
    (id: string) => {
      pushUndoSnapshot();
      solver.elements = solver.elements.filter((e) => e.id !== id);
      if (selectedId === id) setSelectedId(null);
      solver.rebuildGeometry();
      setGeomVersion((v) => v + 1);
    },
    [solver, selectedId, pushUndoSnapshot]
  );

  const handleSaveLayout = useCallback(
    (name: string) => {
      const next = saveLayoutToStorage(name, solver);
      setSavedLayouts(next);
    },
    [solver]
  );

  const handleLoadSavedLayout = useCallback(
    (layout: SavedLayout) => {
      pushUndoSnapshot();
      loadSavedLayoutIntoSolver(solver, layout);
      for (let k = 0; k < 8; k++) solver.step(0.025);
      setActiveScenarioId(null);
      setEnvState({ ...solver.env });
      setSelectedId(pickDefaultSelectedId(solver.elements));
      setPanelTab('object');
      setGeomVersion((v) => v + 1);
      setMetrics(solver.getMetrics());
    },
    [solver, pushUndoSnapshot]
  );

  const handleDeleteSavedLayout = useCallback((id: string) => {
    setSavedLayouts(deleteSavedLayout(id));
  }, []);

  const activeToolHint = TOOLS.find((t) => t.id === tool)?.hint ?? '';

  return (
    <div className="min-h-screen lg:h-screen lg:overflow-hidden flex flex-col bg-[#F1F5F9] text-slate-900">
      {/* Unified Top Bar: Brand + Scenarios Drawer Trigger + Single Simulation Control Cluster */}
      <header className="shrink-0 z-30 bg-white border-b border-slate-200 px-3 sm:px-5 py-2 md:py-0 md:h-14 flex flex-wrap md:flex-nowrap items-center justify-between gap-x-3 gap-y-2">
        {/* Left: Brand Wordmark + Scenarios Drawer Trigger + Current Scenario Name */}
        <div className="flex items-center justify-between md:justify-start gap-2.5 sm:gap-4 min-w-0 w-full md:w-auto">
          <span className="font-display text-base sm:text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
            АэроКонвекция
          </span>

          <button
            type="button"
            onClick={() => setScenariosOpen(true)}
            className="inline-flex items-center gap-1.5 px-3 sm:px-3.5 py-1.5 text-sm font-medium text-slate-800 bg-slate-100 hover:bg-slate-200/80 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <span>Сценарии</span>
            <ChevronDown className="w-4 h-4 text-slate-500" />
          </button>

          <span className="hidden lg:block text-sm font-medium text-slate-500 truncate">
            {activeScenario ? activeScenario.shortTitle : 'Пользовательская схема'}
          </span>
        </div>

        {/* Right: Single Unified Simulation Control Bar */}
        <div className="flex items-center justify-between md:justify-end gap-1.5 sm:gap-2 w-full md:w-auto shrink-0">
          {/* Physics Guide */}
          <button
            type="button"
            onClick={() => setGuideOpen(true)}
            title="Справка по физике модели"
            aria-label="Справка по физике модели"
            className="p-2 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
          >
            <HelpCircle className="w-4.5 h-4.5" />
          </button>

          {/* Video Recording Popover / Active Stop Timer */}
          <div ref={recPopoverRef} className="relative">
            {recStatus.isRecording ? (
              <button
                type="button"
                onClick={handleStopRecording}
                title="Остановить и сохранить видео"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium text-white bg-red-600 hover:bg-red-700 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Square className="w-3.5 h-3.5 fill-current" />
                <span className="font-mono tabular-nums">
                  {recStatus.targetDurationSec !== null
                    ? `${formatTimer(recStatus.elapsedSec)}/${formatTimer(
                        recStatus.targetDurationSec
                      )}`
                    : formatTimer(recStatus.elapsedSec)}
                </span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setRecPopoverOpen((o) => !o)}
                title="Записать анимацию в видеофайл"
                aria-label="Записать видео"
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  recPopoverOpen
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-700 bg-slate-100 hover:bg-slate-200/80'
                }`}
              >
                <Video className="w-4 h-4" />
                <span className="hidden sm:inline">Видео</span>
              </button>
            )}

            {recPopoverOpen && !recStatus.isRecording && (
              <div className="absolute right-0 top-full mt-2 w-64 bg-white border border-slate-200 rounded-xl shadow-xl p-3.5 z-40 space-y-3">
                <div className="text-sm font-semibold text-slate-900">
                  Запись видео со схемы
                </div>

                <div className="space-y-1.5">
                  <div className="text-xs text-slate-500">Длительность</div>
                  <div className="grid grid-cols-4 gap-1 bg-slate-100 p-1 rounded-lg">
                    {[
                      { val: null, label: 'Вручную' },
                      { val: 10, label: '10 с' },
                      { val: 20, label: '20 с' },
                      { val: 30, label: '30 с' },
                    ].map((opt) => (
                      <button
                        key={opt.label}
                        type="button"
                        onClick={() => setRecDuration(opt.val)}
                        className={`py-1 px-1 text-xs font-medium rounded-md transition-colors cursor-pointer whitespace-nowrap ${
                          recDuration === opt.val
                            ? 'bg-white text-slate-900 shadow-xs'
                            : 'text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={recTimelapse}
                    onChange={(e) => setRecTimelapse(e.target.checked)}
                    className="accent-[#0284C7] rounded"
                  />
                  <span>Ускорить время 2× (таймлапс)</span>
                </label>

                {recStatus.error && (
                  <div className="text-xs text-red-600 leading-snug">{recStatus.error}</div>
                )}

                <button
                  type="button"
                  onClick={handleStartRecording}
                  className="w-full inline-flex items-center justify-center gap-1.5 py-2 px-3 text-sm font-medium text-white bg-[#0284C7] hover:bg-[#0369A1] rounded-lg transition-colors cursor-pointer"
                >
                  <Video className="w-4 h-4" />
                  <span>Начать запись</span>
                </button>

                <div className="text-[11px] text-slate-400 leading-snug">
                  После остановки файл WebM/MP4 скачается автоматически.
                </div>
              </div>
            )}
          </div>

          {/* Step Forward */}
          <button
            type="button"
            onClick={() => {
              setIsPlaying(false);
              setStepSignal((s) => s + 1);
            }}
            title="Шаг вперёд"
            aria-label="Шаг вперёд"
            className="p-2 text-slate-700 bg-slate-100 hover:bg-slate-200/80 rounded-lg transition-colors cursor-pointer"
          >
            <SkipForward className="w-4 h-4" />
          </button>

          {/* Undo Last Action (Ctrl+Z) */}
          <button
            type="button"
            onClick={handleUndo}
            disabled={undoCount === 0}
            title={
              undoCount > 0
                ? `Отменить последнее действие (Ctrl+Z · шагов: ${undoCount})`
                : 'Нечего отменять (Ctrl+Z)'
            }
            aria-label="Отменить последнее действие"
            className={`inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap shrink-0 ${
              undoCount > 0
                ? 'text-slate-800 bg-slate-100 hover:bg-slate-200/80 cursor-pointer'
                : 'text-slate-400 bg-slate-100/70 cursor-not-allowed'
            }`}
          >
            <Undo2 className="w-4 h-4" />
            <span className="hidden md:inline">Отменить</span>
          </button>

          {/* Reset Air */}
          <button
            type="button"
            onClick={handleResetAir}
            title="Сбросить температуру и потоки воздуха"
            className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 text-sm font-medium text-slate-800 bg-slate-100 hover:bg-slate-200/80 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RotateCcw className="w-4 h-4" />
            <span className="hidden sm:inline">Сброс</span>
          </button>

          {/* Primary Play / Pause CTA */}
          <button
            type="button"
            onClick={() => setIsPlaying((p) => !p)}
            className="inline-flex items-center gap-1.5 sm:gap-2 px-3 sm:px-4 py-1.5 text-sm font-semibold text-white bg-[#0284C7] hover:bg-[#0369A1] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {isPlaying ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 fill-current" />}
            <span>{isPlaying ? 'Пауза' : 'Запустить'}</span>
          </button>
        </div>
      </header>

      {/* Full-Viewport Workspace: 3-Column Middle + Compact Bottom Telemetry */}
      <main className="lg:flex-1 lg:min-h-0 flex flex-col gap-3 p-3">
        <div className="lg:flex-1 lg:min-h-0 flex flex-col lg:flex-row gap-3">
          {/* Column 1: Vertical Icon Toolbar (horizontal scroll strip on small screens) */}
          <nav
            aria-label="Инструменты построения схемы"
            className="bg-white border border-slate-200 rounded-xl p-1.5 flex lg:flex-col items-center justify-start gap-1.5 shrink-0 overflow-x-auto lg:overflow-visible"
          >
            {TOOLS.map((t) => {
              const Icon = t.icon;
              const active = tool === t.id;
              return (
                <div key={t.id} className="relative group shrink-0">
                  <button
                    type="button"
                    onClick={(e) => {
                      setTool(t.id);
                      if (e.detail > 0) e.currentTarget.blur();
                    }}
                    aria-label={t.label}
                    aria-pressed={active}
                    title={`${t.label} — ${t.hint}`}
                    className={`w-11 h-11 rounded-xl flex items-center justify-center transition-colors cursor-pointer focus:outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0284C7] ${
                      active
                        ? 'bg-[#0F172A] text-white shadow-xs'
                        : 'bg-slate-50 text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                    }`}
                  >
                    <Icon
                      className={`w-5 h-5 ${
                        active ? 'text-white' : t.accentClass ?? 'text-slate-600'
                      }`}
                    />
                  </button>

                  {/* Crisp Desktop Right-Side Tooltip on Hover */}
                  <div className="pointer-events-none hidden lg:group-hover:flex items-center absolute left-full top-1/2 -translate-y-1/2 ml-2.5 z-40 bg-[#0F172A] text-white text-xs font-medium px-2.5 py-1.5 rounded-lg shadow-lg whitespace-nowrap">
                    {t.label}
                  </div>
                </div>
              );
            })}
          </nav>

          {/* Column 2: Dark Full-Height Simulation Stage */}
          <section className="w-full lg:flex-1 lg:min-w-0 lg:min-h-0">
            <SimulationCanvas
              ref={canvasHandleRef}
              solver={solver}
              isPlaying={isPlaying}
              stepSignal={stepSignal}
              layer={activeLayer}
              onLayerChange={setActiveLayer}
              showVectors={showVectors}
              onToggleVectors={() => setShowVectors((v) => !v)}
              showGrid={showGrid}
              onToggleGrid={() => setShowGrid((g) => !g)}
              outdoorTemp={envState.outdoorTemp}
              outdoorRH={envState.outdoorRH}
              activeToolHint={activeToolHint}
              tool={tool}
              selectedId={selectedId}
              onSelectElement={handleSelectElement}
              onGeometryChanged={handleGeometryChanged}
              onBeforeMutate={() => pushUndoSnapshot()}
              onMetricsTick={handleMetricsTick}
              onRecordingChange={setRecStatus}
            />
          </section>

          {/* Column 3: Independent Fixed-Width Inspector (Объект / Помещение) */}
          <div className="w-full lg:w-[320px] xl:w-[344px] shrink-0 min-h-0">
            <ControlPanel
              activeTab={panelTab}
              onTabChange={setPanelTab}
              env={envState}
              onUpdateEnv={handleUpdateEnv}
              onResetAir={handleResetAir}
              elements={solver.elements}
              selectedId={selectedId}
              onSelectElement={handleSelectElement}
              onUpdateElement={handleUpdateElement}
              onDeleteElement={handleDeleteElement}
            />
          </div>
        </div>

        {/* Compact Always-Visible Bottom Telemetry Strip */}
        <MetricsStrip metrics={metrics} history={solver.history} />
      </main>

      {/* Slide-Over Scenarios & Saved Layouts Drawer */}
      <ScenariosDrawer
        open={scenariosOpen}
        onClose={() => setScenariosOpen(false)}
        activeScenarioId={activeScenarioId}
        onSelectScenario={handleSelectScenario}
        onClearRoom={handleClearRoom}
        savedLayouts={savedLayouts}
        onSaveLayout={handleSaveLayout}
        onLoadSavedLayout={handleLoadSavedLayout}
        onDeleteSavedLayout={handleDeleteSavedLayout}
      />

      <PhysicsGuideModal open={guideOpen} onClose={() => setGuideOpen(false)} />
    </div>
  );
}
