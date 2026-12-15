import React from 'react';
import {
  Droplets,
  Fan,
  Flame,
  Grid2x2,
  MousePointerClick,
  RotateCcw,
  Sun,
  Thermometer,
  Trash2,
  Wind,
} from 'lucide-react';
import { getWindowOpenMode, ventSizeCmToCells } from '../sim/physics';
import {
  CELLS_PER_METER,
  EnvironmentConfig,
  GRID_NX,
  GRID_NY,
  RoomElement,
  VentDirection,
  VentMode,
  WALL_THICKNESS,
  WindowInsulation,
  WindowOpenMode,
} from '../sim/types';

export type PanelTab = 'object' | 'room';

interface ControlPanelProps {
  activeTab: PanelTab;
  onTabChange: (tab: PanelTab) => void;
  env: EnvironmentConfig;
  onUpdateEnv: (patch: Partial<EnvironmentConfig>, coalesceKey?: string) => void;
  onResetAir: () => void;
  elements: RoomElement[];
  selectedId: string | null;
  onSelectElement: (id: string | null) => void;
  onUpdateElement: (
    id: string,
    updater: (el: RoomElement) => void,
    coalesceKey?: string
  ) => void;
  onDeleteElement: (id: string) => void;
}

function getElementIcon(el: RoomElement) {
  if (el.kind === 'stove') return Flame;
  if (el.kind === 'radiator') return Thermometer;
  if (el.kind === 'moisture') return Droplets;
  if (el.kind === 'window') return Grid2x2;
  return el.mode === 'passive' ? Wind : Fan;
}

function getElementIconColor(el: RoomElement, isSelected: boolean): string {
  if (!el.enabled) return 'text-slate-400';
  if (el.kind === 'radiator' || el.kind === 'stove') {
    return isSelected ? 'text-orange-600' : 'text-orange-500';
  }
  if (el.kind === 'moisture' || el.kind === 'window') {
    return isSelected ? 'text-[#0284C7]' : 'text-sky-600';
  }
  return isSelected ? 'text-[#0369A1]' : 'text-slate-500';
}

export const ControlPanel: React.FC<ControlPanelProps> = ({
  activeTab,
  onTabChange,
  env,
  onUpdateEnv,
  onResetAir,
  elements,
  selectedId,
  onSelectElement,
  onUpdateElement,
  onDeleteElement,
}) => {
  const selectedEl = elements.find((e) => e.id === selectedId) ?? null;

  return (
    <aside className="bg-white border border-slate-200 rounded-xl flex flex-col h-full min-h-0 overflow-hidden">
      {/* Segmented Local vs Global Switch */}
      <div className="p-2.5 border-b border-slate-200 bg-[#F8FAFC] shrink-0">
        <div className="grid grid-cols-2 gap-1 p-1 bg-slate-200/75 rounded-lg">
          <button
            type="button"
            onClick={() => onTabChange('object')}
            className={`px-3 py-1.5 text-sm font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeTab === 'object'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Объект
          </button>
          <button
            type="button"
            onClick={() => onTabChange('room')}
            className={`px-3 py-1.5 text-sm font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
              activeTab === 'room'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Помещение
          </button>
        </div>
      </div>

      {/* TAB 1: FIXED-LAYOUT LOCAL OBJECT INSPECTOR + PINNED OBJECT LIST */}
      {activeTab === 'object' && (
        <div className="flex-1 min-h-0 flex flex-col">
          {/* Upper Independent Inspector Area (scrolls internally, never shifts the list below) */}
          <div className="flex-1 min-h-0 overflow-y-auto px-4 py-4">
            {selectedEl ? (
              <div className="space-y-5">
                {/* Selected Object Header + Tactile Power Switch */}
                <div className="flex items-start justify-between gap-3 pb-3.5 border-b border-slate-100">
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-slate-400">Выбранный объект</div>
                    <h2 className="font-display text-lg font-bold text-slate-900 truncate mt-0.5 leading-snug">
                      {selectedEl.label}
                    </h2>
                  </div>

                  <div className="flex items-center gap-2 shrink-0 pt-1">
                    {/* Tactile On/Off Switch */}
                    <button
                      type="button"
                      role="switch"
                      aria-checked={selectedEl.enabled}
                      aria-label={selectedEl.enabled ? 'Выключить прибор' : 'Включить прибор'}
                      title={selectedEl.enabled ? 'Включён' : 'Выключен'}
                      onClick={() =>
                        onUpdateElement(selectedEl.id, (el) => {
                          el.enabled = !el.enabled;
                        })
                      }
                      className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0284C7] ${
                        selectedEl.enabled ? 'bg-emerald-600' : 'bg-slate-300'
                      }`}
                    >
                      <span
                        className={`inline-block h-4.5 w-4.5 transform rounded-full bg-white shadow-xs transition-transform ${
                          selectedEl.enabled ? 'translate-x-[22px]' : 'translate-x-[3px]'
                        }`}
                      />
                    </button>

                    <button
                      type="button"
                      onClick={() => onDeleteElement(selectedEl.id)}
                      title="Удалить объект"
                      aria-label="Удалить объект"
                      className="p-1.5 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                {/* RADIATOR CONTROLS */}
                {selectedEl.kind === 'radiator' && (
                  <div className="space-y-4">
                    <div className="space-y-2">
                      <div className="flex items-center justify-between text-sm">
                        <label htmlFor="rad-temp" className="font-medium text-slate-700">
                          Температура
                        </label>
                        <span className="font-mono font-bold text-slate-900">
                          +{selectedEl.targetTemp}°C
                        </span>
                      </div>
                      <input
                        id="rad-temp"
                        type="range"
                        min={40}
                        max={80}
                        step={2}
                        value={selectedEl.targetTemp}
                        onChange={(e) =>
                          onUpdateElement(
                            selectedEl.id,
                            (el) => {
                              if (el.kind === 'radiator') el.targetTemp = Number(e.target.value);
                            },
                            `el-${selectedEl.id}-temp`
                          )
                        }
                        className="instrument-slider"
                      />
                    </div>

                    <div className="space-y-2">
                      <div className="flex items-center justify-between text-sm">
                        <label htmlFor="rad-power" className="font-medium text-slate-700">
                          Мощность
                        </label>
                        <span className="font-mono font-bold text-slate-900">
                          {selectedEl.powerWatts} Вт
                        </span>
                      </div>
                      <input
                        id="rad-power"
                        type="range"
                        min={400}
                        max={2800}
                        step={100}
                        value={selectedEl.powerWatts}
                        onChange={(e) =>
                          onUpdateElement(
                            selectedEl.id,
                            (el) => {
                              if (el.kind === 'radiator') el.powerWatts = Number(e.target.value);
                            },
                            `el-${selectedEl.id}-power`
                          )
                        }
                        className="instrument-slider"
                      />
                    </div>
                  </div>
                )}

                {/* WOOD STOVE CONTROLS */}
                {selectedEl.kind === 'stove' && (
                  <div className="space-y-4">
                    <div className="space-y-1.5">
                      <div className="text-xs font-medium text-slate-500">Выход дымохода</div>
                      <div className="grid grid-cols-2 gap-1.5">
                        {(
                          [
                            { hasFlue: true, label: 'Труба вверх' },
                            { hasFlue: false, label: 'В стену (без трубы)' },
                          ] as const
                        ).map((opt) => {
                          const currentHasFlue = selectedEl.hasFlue !== false;
                          const isActive = currentHasFlue === opt.hasFlue;
                          return (
                            <button
                              key={opt.label}
                              type="button"
                              onClick={() =>
                                onUpdateElement(selectedEl.id, (el) => {
                                  if (el.kind === 'stove') el.hasFlue = opt.hasFlue;
                                })
                              }
                              className={`py-2 px-2 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap cursor-pointer ${
                                isActive
                                  ? 'border-[#0284C7] bg-[#0284C7]/10 text-[#0369A1] font-semibold'
                                  : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                              }`}
                            >
                              {opt.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="space-y-2">
                      <div className="flex items-center justify-between text-sm">
                        <label htmlFor="stove-temp" className="font-medium text-slate-700">
                          Температура корпуса
                        </label>
                        <span className="font-mono font-bold text-slate-900">
                          +{selectedEl.surfaceTemp}°C
                        </span>
                      </div>
                      <input
                        id="stove-temp"
                        type="range"
                        min={70}
                        max={145}
                        step={5}
                        value={selectedEl.surfaceTemp}
                        onChange={(e) =>
                          onUpdateElement(
                            selectedEl.id,
                            (el) => {
                              if (el.kind === 'stove') el.surfaceTemp = Number(e.target.value);
                            },
                            `el-${selectedEl.id}-temp`
                          )
                        }
                        className="instrument-slider"
                      />
                    </div>

                    <div className="space-y-2">
                      <div className="flex items-center justify-between text-sm">
                        <label htmlFor="stove-power" className="font-medium text-slate-700">
                          Мощность топки
                        </label>
                        <span className="font-mono font-bold text-slate-900">
                          {(selectedEl.powerWatts / 1000).toFixed(1)} кВт
                        </span>
                      </div>
                      <input
                        id="stove-power"
                        type="range"
                        min={1500}
                        max={7000}
                        step={250}
                        value={selectedEl.powerWatts}
                        onChange={(e) =>
                          onUpdateElement(
                            selectedEl.id,
                            (el) => {
                              if (el.kind === 'stove') el.powerWatts = Number(e.target.value);
                            },
                            `el-${selectedEl.id}-power`
                          )
                        }
                        className="instrument-slider"
                      />
                    </div>

                    <div className="space-y-2">
                      <div className="flex items-center justify-between text-sm">
                        <label htmlFor="stove-draft" className="font-medium text-slate-700">
                          Тяга дымохода
                        </label>
                        <span className="font-mono font-bold text-slate-900">
                          {selectedEl.chimneyDraft}%
                        </span>
                      </div>
                      <input
                        id="stove-draft"
                        type="range"
                        min={0}
                        max={100}
                        step={5}
                        value={selectedEl.chimneyDraft}
                        onChange={(e) =>
                          onUpdateElement(
                            selectedEl.id,
                            (el) => {
                              if (el.kind === 'stove') el.chimneyDraft = Number(e.target.value);
                            },
                            `el-${selectedEl.id}-draft`
                          )
                        }
                        className="instrument-slider"
                      />
                    </div>
                  </div>
                )}

                {/* VENT CONTROLS */}
                {selectedEl.kind === 'vent' && (
                  <div className="space-y-4">
                    <div className="grid grid-cols-3 gap-1.5">
                      {(
                        [
                          { id: 'passive', label: 'Отверстие' },
                          { id: 'exhaust', label: 'Вытяжка' },
                          { id: 'supply', label: 'Приток' },
                        ] as Array<{ id: VentMode; label: string }>
                      ).map((m) => (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() =>
                            onUpdateElement(selectedEl.id, (el) => {
                              if (el.kind === 'vent') el.mode = m.id;
                            })
                          }
                          className={`py-2 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap cursor-pointer ${
                            selectedEl.mode === m.id
                              ? 'border-[#0284C7] bg-[#0284C7]/10 text-[#0369A1] font-semibold'
                              : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                          }`}
                        >
                          {m.label}
                        </button>
                      ))}
                    </div>

                    <div className="space-y-2">
                      <div className="flex items-center justify-between text-sm">
                        <label htmlFor="vent-size" className="font-medium text-slate-700">
                          Диаметр канала
                        </label>
                        <span className="font-mono font-bold text-slate-900">
                          {selectedEl.sizeCm} см
                        </span>
                      </div>
                      <input
                        id="vent-size"
                        type="range"
                        min={6}
                        max={45}
                        step={1}
                        value={selectedEl.sizeCm}
                        onChange={(e) => {
                          const cm = Number(e.target.value);
                          onUpdateElement(
                            selectedEl.id,
                            (el) => {
                              if (el.kind === 'vent') {
                                el.sizeCm = cm;
                                const span = ventSizeCmToCells(cm);
                                if (el.placement === 'exterior-top') el.w = span;
                                else el.h = span;
                              }
                            },
                            `el-${selectedEl.id}-size`
                          );
                        }}
                        className="instrument-slider"
                      />
                      <div className="grid grid-cols-3 gap-1.5 pt-0.5">
                        {[10, 20, 35].map((cm) => (
                          <button
                            key={cm}
                            type="button"
                            onClick={() =>
                              onUpdateElement(selectedEl.id, (el) => {
                                if (el.kind === 'vent') {
                                  el.sizeCm = cm;
                                  const span = ventSizeCmToCells(cm);
                                  if (el.placement === 'exterior-top') el.w = span;
                                  else el.h = span;
                                }
                              })
                            }
                            className={`py-1.5 text-xs font-mono rounded-lg border transition-colors cursor-pointer ${
                              selectedEl.sizeCm === cm
                                ? 'border-[#0284C7] bg-[#0284C7]/10 text-[#0369A1] font-semibold'
                                : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                            }`}
                          >
                            Ø {cm} см
                          </button>
                        ))}
                      </div>
                    </div>

                    {selectedEl.mode !== 'passive' && (
                      <div className="space-y-2">
                        <div className="flex items-center justify-between text-sm">
                          <label htmlFor="vent-speed" className="font-medium text-slate-700">
                            Скорость потока
                          </label>
                          <span className="font-mono font-bold text-slate-900">
                            {selectedEl.flowStrength.toFixed(1)} м/с
                          </span>
                        </div>
                        <input
                          id="vent-speed"
                          type="range"
                          min={0.2}
                          max={2.0}
                          step={0.1}
                          value={selectedEl.flowStrength}
                          onChange={(e) =>
                            onUpdateElement(
                              selectedEl.id,
                              (el) => {
                                if (el.kind === 'vent') el.flowStrength = Number(e.target.value);
                              },
                              `el-${selectedEl.id}-speed`
                            )
                          }
                          className="instrument-slider"
                        />
                      </div>
                    )}

                    {selectedEl.placement === 'interior' && selectedEl.mode !== 'passive' && (
                      <div className="grid grid-cols-2 gap-1.5">
                        {(
                          [
                            { id: 'left', label: '← В комнату' },
                            { id: 'right', label: 'В санузел →' },
                          ] as Array<{ id: VentDirection; label: string }>
                        ).map((d) => (
                          <button
                            key={d.id}
                            type="button"
                            onClick={() =>
                              onUpdateElement(selectedEl.id, (el) => {
                                if (el.kind === 'vent') el.direction = d.id;
                              })
                            }
                            className={`py-2 px-2 text-xs font-medium rounded-lg border transition-colors cursor-pointer ${
                              selectedEl.direction === d.id
                                ? 'border-[#0284C7] bg-[#0284C7]/10 text-[#0369A1] font-semibold'
                                : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                            }`}
                          >
                            {d.label}
                          </button>
                        ))}
                      </div>
                    )}

                    {selectedEl.placement !== 'interior' && selectedEl.mode === 'supply' && (
                      <div className="flex items-center justify-between pt-1">
                        <span className="text-sm text-slate-700">Подогрев (+18°C)</span>
                        <button
                          type="button"
                          onClick={() =>
                            onUpdateElement(selectedEl.id, (el) => {
                              if (el.kind === 'vent') {
                                el.preheatTemp = el.preheatTemp === null ? 18 : null;
                              }
                            })
                          }
                          className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors cursor-pointer ${
                            selectedEl.preheatTemp !== null
                              ? 'border-[#0284C7] bg-[#0284C7]/10 text-[#0369A1]'
                              : 'border-slate-200 text-slate-600'
                          }`}
                        >
                          {selectedEl.preheatTemp !== null ? 'Включён' : 'Выключен'}
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {/* WINDOW CONTROLS */}
                {selectedEl.kind === 'window' && (
                  <div className="space-y-4">
                    <div className="space-y-1.5">
                      <div className="text-xs font-medium text-slate-500">Стеклопакет</div>
                      <div className="grid grid-cols-3 gap-1.5">
                        {(
                          [
                            { id: 'single', label: '1 стекло' },
                            { id: 'double', label: '2-кам.' },
                            { id: 'triple', label: 'Тёплый' },
                          ] as Array<{ id: WindowInsulation; label: string }>
                        ).map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() =>
                              onUpdateElement(selectedEl.id, (el) => {
                                if (el.kind === 'window') el.insulation = opt.id;
                              })
                            }
                            className={`py-2 text-xs font-medium rounded-lg border transition-colors cursor-pointer ${
                              selectedEl.insulation === opt.id
                                ? 'border-[#0284C7] bg-[#0284C7]/10 text-[#0369A1] font-semibold'
                                : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Window Height / Width Resize Control */}
                    {(() => {
                      const isTop = selectedEl.wallSide === 'top';
                      const curSpan = isTop ? selectedEl.w : selectedEl.h;
                      const minSpan = 6;
                      const maxSpan = isTop ? 64 : 42;
                      const presets = isTop
                        ? [
                            { cells: 12, label: '0.75 м' },
                            { cells: 24, label: '1.50 м' },
                            { cells: 40, label: '2.50 м' },
                          ]
                        : [
                            { cells: 12, label: '0.75 м' },
                            { cells: 20, label: '1.25 м' },
                            { cells: 36, label: '2.25 м' },
                          ];

                      const applyWindowSpan = (nextSpan: number, coalesceKey?: string) => {
                        onUpdateElement(
                          selectedEl.id,
                          (el) => {
                            if (el.kind !== 'window') return;
                            const clamped = Math.max(minSpan, Math.min(maxSpan, nextSpan));
                            if (el.wallSide === 'top') {
                              const centerX = el.x + el.w / 2;
                              el.w = clamped;
                              el.x = Math.max(
                                WALL_THICKNESS,
                                Math.min(
                                  GRID_NX - WALL_THICKNESS - clamped,
                                  Math.round(centerX - clamped / 2)
                                )
                              );
                            } else {
                              const centerY = el.y + el.h / 2;
                              el.h = clamped;
                              el.y = Math.max(
                                WALL_THICKNESS,
                                Math.min(
                                  GRID_NY - WALL_THICKNESS - clamped,
                                  Math.round(centerY - clamped / 2)
                                )
                              );
                            }
                          },
                          coalesceKey
                        );
                      };

                      return (
                        <div className="space-y-2">
                          <div className="flex items-center justify-between text-sm">
                            <label htmlFor="win-size" className="font-medium text-slate-700">
                              {isTop ? 'Ширина окна' : 'Высота окна'}
                            </label>
                            <span className="font-mono font-bold text-slate-900">
                              {(curSpan / CELLS_PER_METER).toFixed(2)} м
                            </span>
                          </div>
                          <input
                            id="win-size"
                            type="range"
                            min={minSpan}
                            max={maxSpan}
                            step={1}
                            value={curSpan}
                            onChange={(e) =>
                              applyWindowSpan(Number(e.target.value), `el-${selectedEl.id}-winspan`)
                            }
                            className="instrument-slider"
                          />
                          <div className="grid grid-cols-3 gap-1.5 pt-0.5">
                            {presets.map((p) => (
                              <button
                                key={p.cells}
                                type="button"
                                onClick={() => applyWindowSpan(p.cells)}
                                className={`py-1.5 text-xs font-mono rounded-lg border transition-colors cursor-pointer ${
                                  curSpan === p.cells
                                    ? 'border-[#0284C7] bg-[#0284C7]/10 text-[#0369A1] font-semibold'
                                    : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                                }`}
                              >
                                {p.label}
                              </button>
                            ))}
                          </div>
                        </div>
                      );
                    })()}

                    <div className="space-y-1.5 pt-1">
                      <div className="text-xs font-medium text-slate-500">Проветривание</div>
                      <div className="grid grid-cols-3 gap-1.5">
                        {(
                          [
                            { id: 'closed', label: 'Закрыто' },
                            { id: 'micro', label: 'Микро' },
                            { id: 'open', label: 'Открыто' },
                          ] as Array<{ id: WindowOpenMode; label: string }>
                        ).map((opt) => {
                          const curMode = getWindowOpenMode(selectedEl);
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              onClick={() =>
                                onUpdateElement(selectedEl.id, (el) => {
                                  if (el.kind === 'window') {
                                    el.openMode = opt.id;
                                    el.microVent = opt.id === 'micro';
                                  }
                                })
                              }
                              className={`py-2 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap cursor-pointer ${
                                curMode === opt.id
                                  ? 'border-[#0284C7] bg-[#0284C7]/10 text-[#0369A1] font-semibold'
                                  : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                              }`}
                            >
                              {opt.label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                )}

                {/* MOISTURE / SHOWER CONTROLS */}
                {selectedEl.kind === 'moisture' && (
                  <div className="space-y-4">
                    <div className="space-y-2">
                      <div className="flex items-center justify-between text-sm">
                        <label htmlFor="moist-int" className="font-medium text-slate-700">
                          Интенсивность пара
                        </label>
                        <span className="font-mono font-bold text-slate-900">
                          {selectedEl.intensity}%
                        </span>
                      </div>
                      <input
                        id="moist-int"
                        type="range"
                        min={10}
                        max={100}
                        step={5}
                        value={selectedEl.intensity}
                        onChange={(e) =>
                          onUpdateElement(
                            selectedEl.id,
                            (el) => {
                              if (el.kind === 'moisture') el.intensity = Number(e.target.value);
                            },
                            `el-${selectedEl.id}-intensity`
                          )
                        }
                        className="instrument-slider"
                      />
                    </div>
                    <div className="space-y-2">
                      <div className="flex items-center justify-between text-sm">
                        <label htmlFor="moist-temp" className="font-medium text-slate-700">
                          Температура воды
                        </label>
                        <span className="font-mono font-bold text-slate-900">
                          +{selectedEl.waterTemp}°C
                        </span>
                      </div>
                      <input
                        id="moist-temp"
                        type="range"
                        min={24}
                        max={42}
                        step={1}
                        value={selectedEl.waterTemp}
                        onChange={(e) =>
                          onUpdateElement(
                            selectedEl.id,
                            (el) => {
                              if (el.kind === 'moisture') el.waterTemp = Number(e.target.value);
                            },
                            `el-${selectedEl.id}-watertemp`
                          )
                        }
                        className="instrument-slider"
                      />
                    </div>
                  </div>
                )}
              </div>
            ) : (
              /* Calm Empty State — keeps fixed inspector height so bottom list never jumps */
              <div className="h-full min-h-[160px] flex flex-col items-center justify-center text-center px-4 py-6">
                <div className="w-10 h-10 rounded-xl bg-slate-100 text-slate-400 flex items-center justify-center mb-3">
                  <MousePointerClick className="w-5 h-5" />
                </div>
                <div className="text-sm font-semibold text-slate-800">Объект не выбран</div>
                <p className="text-[13px] text-slate-500 mt-1 leading-relaxed max-w-[240px]">
                  Кликните на прибор на схеме или выберите его в списке ниже.
                </p>
              </div>
            )}
          </div>

          {/* Lower Pinned Objects List — always anchored at bottom of Object tab */}
          <div className="shrink-0 border-t border-slate-200 bg-[#FAFBFD] px-4 py-3.5">
            <div className="flex items-center justify-between mb-2.5">
              <h3 className="font-display text-sm font-bold text-slate-900">
                Объекты ({elements.length})
              </h3>
              {selectedEl && (
                <button
                  type="button"
                  onClick={() => onSelectElement(null)}
                  className="text-xs font-medium text-slate-500 hover:text-slate-900 transition-colors cursor-pointer"
                >
                  Снять выбор
                </button>
              )}
            </div>

            {elements.length === 0 ? (
              <p className="text-[13px] text-slate-400 py-2">
                Добавьте окно, радиатор, печь или вентиляцию с панели слева.
              </p>
            ) : (
              <div className="space-y-1 max-h-[196px] overflow-y-auto pr-0.5">
                {elements.map((el) => {
                  const isSel = el.id === selectedId;
                  const Icon = getElementIcon(el);
                  const iconColor = getElementIconColor(el, isSel);
                  return (
                    <button
                      key={el.id}
                      type="button"
                      onClick={() => onSelectElement(el.id)}
                      className={`w-full flex items-center justify-between gap-2.5 px-3 py-2 text-left rounded-lg transition-colors cursor-pointer ${
                        isSel
                          ? 'bg-[#E0F2FE] text-[#0369A1] font-semibold'
                          : 'text-slate-700 hover:bg-slate-100/90 font-medium'
                      }`}
                    >
                      <span className="flex items-center gap-2.5 min-w-0">
                        <Icon className={`w-4 h-4 shrink-0 ${iconColor}`} />
                        <span className="truncate text-sm">{el.label}</span>
                      </span>
                      <span
                        className={`font-mono text-xs shrink-0 ${
                          isSel ? 'text-[#0369A1]' : 'text-slate-500'
                        }`}
                      >
                        {!el.enabled
                          ? 'выкл'
                          : el.kind === 'vent'
                          ? `${el.sizeCm} см`
                          : el.kind === 'radiator'
                          ? `${el.targetTemp}°C`
                          : el.kind === 'stove'
                          ? `${(el.powerWatts / 1000).toFixed(1)} кВт`
                          : el.kind === 'moisture'
                          ? `${el.intensity}%`
                          : getWindowOpenMode(el) === 'open'
                          ? 'открыто'
                          : getWindowOpenMode(el) === 'micro'
                          ? 'щель'
                          : `${(
                              (el.wallSide === 'top' ? el.w : el.h) / CELLS_PER_METER
                            ).toFixed(1)} м`}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 2: GLOBAL ROOM & CLIMATE SETTINGS */}
      {activeTab === 'room' && (
        <div className="flex-1 min-h-0 overflow-y-auto px-4 py-4 space-y-6">
          {/* Outdoor Climate */}
          <div className="space-y-4">
            <div className="font-display text-sm font-bold text-slate-900">Наружный климат</div>

            <div className="space-y-2">
              <div className="flex items-center justify-between text-sm">
                <label htmlFor="outdoor-temp" className="font-medium text-slate-700">
                  Улица
                </label>
                <span className="font-mono font-bold text-slate-900">
                  {env.outdoorTemp > 0 ? `+${env.outdoorTemp}°C` : `${env.outdoorTemp}°C`}
                </span>
              </div>
              <input
                id="outdoor-temp"
                type="range"
                min={-35}
                max={40}
                step={1}
                value={env.outdoorTemp}
                onChange={(e) =>
                  onUpdateEnv({ outdoorTemp: Number(e.target.value) }, 'env-outdoorTemp')
                }
                className="instrument-slider"
              />
              <div className="grid grid-cols-4 gap-1.5 pt-0.5">
                {[
                  { label: '−25°', val: -25 },
                  { label: '−10°', val: -10 },
                  { label: '+5°', val: 5 },
                  { label: '+28°', val: 28 },
                ].map((preset) => (
                  <button
                    key={preset.val}
                    type="button"
                    onClick={() => onUpdateEnv({ outdoorTemp: preset.val })}
                    className={`py-1.5 text-xs font-mono rounded-lg border transition-colors cursor-pointer ${
                      env.outdoorTemp === preset.val
                        ? 'border-[#0284C7] bg-[#0284C7]/10 text-[#0369A1] font-semibold'
                        : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between text-sm">
                <label htmlFor="outdoor-rh" className="font-medium text-slate-700">
                  Влажность на улице
                </label>
                <span className="font-mono font-bold text-slate-900">{env.outdoorRH}%</span>
              </div>
              <input
                id="outdoor-rh"
                type="range"
                min={15}
                max={95}
                step={5}
                value={env.outdoorRH}
                onChange={(e) =>
                  onUpdateEnv({ outdoorRH: Number(e.target.value) }, 'env-outdoorRH')
                }
                className="instrument-slider"
              />
            </div>

            <div className="space-y-2">
              <div className="text-sm font-medium text-slate-700">Теплоизоляция стен</div>
              <div className="grid grid-cols-3 gap-1.5">
                {(
                  [
                    { id: 'poor', label: 'Слабая' },
                    { id: 'standard', label: 'Стандарт' },
                    { id: 'good', label: 'Тёплая' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => onUpdateEnv({ wallInsulation: opt.id })}
                    className={`py-2 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap cursor-pointer ${
                      env.wallInsulation === opt.id
                        ? 'border-[#0284C7] bg-[#0284C7]/10 text-[#0369A1] font-semibold'
                        : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Solar Radiation through Windows */}
          {(() => {
            const solarInt = env.solarIntensity ?? 0;
            const solarAng = env.solarAngle ?? -40;
            const dirLabel =
              solarAng < -10
                ? `Слева ${Math.abs(solarAng)}° ↘`
                : solarAng > 10
                ? `Справа ${solarAng}° ↙`
                : `Сверху ${Math.abs(solarAng)}° ↓`;
            return (
              <div className="space-y-3 pt-4 border-t border-slate-100">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5 font-display text-sm font-bold text-slate-900">
                    <Sun
                      className={`w-4 h-4 ${solarInt > 0 ? 'text-amber-500' : 'text-slate-400'}`}
                    />
                    <span>Солнце в окна</span>
                  </div>
                  <span
                    className={`font-mono text-xs font-bold ${
                      solarInt > 0 ? 'text-amber-600' : 'text-slate-400'
                    }`}
                  >
                    {solarInt > 0 ? `${solarInt} Вт/м²` : 'Выкл'}
                  </span>
                </div>

                <div className="space-y-2">
                  <input
                    id="solar-intensity"
                    type="range"
                    min={0}
                    max={900}
                    step={25}
                    value={solarInt}
                    onChange={(e) =>
                      onUpdateEnv({ solarIntensity: Number(e.target.value) }, 'env-solarIntensity')
                    }
                    className="instrument-slider"
                  />
                  <div className="grid grid-cols-4 gap-1.5 pt-0.5">
                    {[
                      { label: 'Нет', val: 0 },
                      { label: 'Облака', val: 250 },
                      { label: 'Ясно', val: 550 },
                      { label: 'Зной', val: 850 },
                    ].map((preset) => (
                      <button
                        key={preset.val}
                        type="button"
                        onClick={() => onUpdateEnv({ solarIntensity: preset.val })}
                        className={`py-1.5 text-xs font-medium rounded-lg border transition-colors cursor-pointer ${
                          solarInt === preset.val
                            ? 'border-amber-500 bg-amber-50 text-amber-800 font-semibold'
                            : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                        }`}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>

                {solarInt > 0 && (
                  <div className="space-y-2 pt-1">
                    <div className="flex items-center justify-between text-sm">
                      <label htmlFor="solar-angle" className="font-medium text-slate-700">
                        Направление лучей
                      </label>
                      <span className="font-mono text-xs font-bold text-slate-900">{dirLabel}</span>
                    </div>
                    <input
                      id="solar-angle"
                      type="range"
                      min={-75}
                      max={75}
                      step={5}
                      value={solarAng}
                      onChange={(e) =>
                        onUpdateEnv({ solarAngle: Number(e.target.value) }, 'env-solarAngle')
                      }
                      className="instrument-slider"
                    />
                    <div className="grid grid-cols-3 gap-1.5 pt-0.5">
                      {[
                        { label: 'Слева ↘', val: -45 },
                        { label: 'Сверху ↓', val: 0 },
                        { label: 'Справа ↙', val: 45 },
                      ].map((preset) => (
                        <button
                          key={preset.val}
                          type="button"
                          onClick={() => onUpdateEnv({ solarAngle: preset.val })}
                          className={`py-1.5 text-xs font-medium rounded-lg border transition-colors cursor-pointer ${
                            solarAng === preset.val
                              ? 'border-amber-500 bg-amber-50 text-amber-800 font-semibold'
                              : 'border-slate-200 text-slate-600 hover:bg-slate-50'
                          }`}
                        >
                          {preset.label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            );
          })()}

          {/* Simulation Speed */}
          <div className="space-y-3 pt-4 border-t border-slate-100">
            <div className="space-y-2">
              <div className="flex items-center justify-between text-sm">
                <label htmlFor="sim-speed" className="font-medium text-slate-700">
                  Скорость симуляции
                </label>
                <span className="font-mono font-bold text-slate-900">
                  {env.simSpeed.toFixed(1)}×
                </span>
              </div>
              <input
                id="sim-speed"
                type="range"
                min={0.5}
                max={2.5}
                step={0.1}
                value={env.simSpeed}
                onChange={(e) =>
                  onUpdateEnv({ simSpeed: Number(e.target.value) }, 'env-simSpeed')
                }
                className="instrument-slider"
              />
            </div>
          </div>

          {/* Initial Room Conditions */}
          <div className="space-y-4 pt-4 border-t border-slate-100">
            <div className="font-display text-sm font-bold text-slate-900">
              Стартовый воздух в комнате
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between text-sm">
                <label htmlFor="init-temp" className="font-medium text-slate-700">
                  Температура старта
                </label>
                <span className="font-mono font-bold text-slate-900">+{env.initialRoomTemp}°C</span>
              </div>
              <input
                id="init-temp"
                type="range"
                min={10}
                max={28}
                step={1}
                value={env.initialRoomTemp}
                onChange={(e) =>
                  onUpdateEnv({ initialRoomTemp: Number(e.target.value) }, 'env-initTemp')
                }
                className="instrument-slider"
              />
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between text-sm">
                <label htmlFor="init-rh" className="font-medium text-slate-700">
                  Влажность старта
                </label>
                <span className="font-mono font-bold text-slate-900">{env.initialRoomRH}%</span>
              </div>
              <input
                id="init-rh"
                type="range"
                min={20}
                max={80}
                step={5}
                value={env.initialRoomRH}
                onChange={(e) =>
                  onUpdateEnv({ initialRoomRH: Number(e.target.value) }, 'env-initRH')
                }
                className="instrument-slider"
              />
            </div>

            <button
              type="button"
              onClick={onResetAir}
              className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-3 text-sm font-medium text-slate-700 bg-slate-100 hover:bg-slate-200/80 rounded-lg transition-colors cursor-pointer"
            >
              <RotateCcw className="w-4 h-4" />
              <span>Применить и сбросить воздух</span>
            </button>
          </div>
        </div>
      )}
    </aside>
  );
};
