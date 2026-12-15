import React, { useEffect, useState } from 'react';
import { Bookmark, Check, Eraser, Save, Trash2, X } from 'lucide-react';
import { SCENARIOS } from '../sim/presets';
import { RoomScenario, SavedLayout } from '../sim/types';

interface ScenariosDrawerProps {
  open: boolean;
  onClose: () => void;
  activeScenarioId: string | null;
  onSelectScenario: (scenario: RoomScenario) => void;
  onClearRoom: () => void;
  savedLayouts: SavedLayout[];
  onSaveLayout: (name: string) => void;
  onLoadSavedLayout: (layout: SavedLayout) => void;
  onDeleteSavedLayout: (id: string) => void;
}

const categoryLabels: Record<RoomScenario['category'], string> = {
  bathroom: 'Санузел и влажность',
  heating: 'Отопление и окно',
  stove: 'Дровяная печь',
};

export const ScenariosDrawer: React.FC<ScenariosDrawerProps> = ({
  open,
  onClose,
  activeScenarioId,
  onSelectScenario,
  onClearRoom,
  savedLayouts,
  onSaveLayout,
  onLoadSavedLayout,
  onDeleteSavedLayout,
}) => {
  const [layoutName, setLayoutName] = useState('');

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const handleSaveSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!layoutName.trim()) return;
    onSaveLayout(layoutName.trim());
    setLayoutName('');
  };

  return (
    <div
      className="fixed inset-0 z-50 flex"
      role="dialog"
      aria-modal="true"
      aria-label="Выбор сценария и сохранённых схем"
    >
      {/* Backdrop */}
      <div
        onClick={onClose}
        className="fixed inset-0 bg-slate-900/40 backdrop-blur-[1px] transition-opacity"
      />

      {/* Left Slide-Over Panel */}
      <div className="relative z-10 w-full max-w-[420px] h-full bg-white border-r border-slate-200 shadow-2xl flex flex-col">
        {/* Drawer Header */}
        <div className="flex items-center justify-between gap-4 px-5 py-4 border-b border-slate-200 shrink-0">
          <div>
            <h2 className="font-display text-lg font-bold text-slate-900 leading-tight">
              Сценарии и схемы
            </h2>
            <p className="text-[13px] text-slate-500 mt-0.5">
              Готовые физические ситуации и ваши планировки
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Закрыть панель сценариев"
            className="p-2 text-slate-400 hover:text-slate-900 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-6">
          {/* Quick Empty Room Action */}
          <button
            type="button"
            onClick={() => {
              onClearRoom();
              onClose();
            }}
            className="w-full flex items-center justify-between gap-3 px-4 py-3 text-left bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-xl transition-colors cursor-pointer"
          >
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-9 h-9 rounded-lg bg-white border border-slate-200 flex items-center justify-center text-slate-600 shrink-0">
                <Eraser className="w-4 h-4" />
              </div>
              <div className="min-w-0">
                <div className="text-sm font-semibold text-slate-900">Пустая комната</div>
                <div className="text-xs text-slate-500">
                  Начать с чистого листа и собрать свою схему
                </div>
              </div>
            </div>
          </button>

          {/* Built-in Scenarios */}
          <div className="space-y-2.5">
            <div className="text-xs font-semibold text-slate-500">Готовые сценарии</div>
            <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden">
              {SCENARIOS.map((sc) => {
                const isActive = sc.id === activeScenarioId;
                return (
                  <button
                    key={sc.id}
                    type="button"
                    onClick={() => {
                      onSelectScenario(sc);
                      onClose();
                    }}
                    className={`w-full text-left px-4 py-3.5 transition-colors cursor-pointer ${
                      isActive
                        ? 'bg-[#0284C7]/8 text-slate-950'
                        : 'bg-white hover:bg-slate-50 text-slate-800'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className={`text-sm font-semibold leading-snug ${
                            isActive ? 'text-[#0369A1]' : 'text-slate-900'
                          }`}
                        >
                          {sc.shortTitle}
                        </span>
                        {isActive && <Check className="w-4 h-4 text-[#0284C7] shrink-0" />}
                      </div>
                      <span className="font-mono text-xs font-medium text-slate-500 shrink-0">
                        {sc.env.outdoorTemp > 0
                          ? `+${sc.env.outdoorTemp}°C`
                          : `${sc.env.outdoorTemp}°C`}
                      </span>
                    </div>
                    <div className="text-xs text-slate-500 mt-1">
                      {categoryLabels[sc.category]} · {sc.dimensionsNote}
                    </div>
                    <p className="text-[13px] text-slate-600 leading-relaxed mt-1.5">
                      {sc.summary}
                    </p>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Saved Custom Layouts */}
          <div className="space-y-3 pt-1">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold text-slate-500">Мои сохранённые схемы</h3>
              <span className="text-xs text-slate-400 font-mono">{savedLayouts.length}/8</span>
            </div>

            <form onSubmit={handleSaveSubmit} className="flex gap-2">
              <input
                type="text"
                value={layoutName}
                onChange={(e) => setLayoutName(e.target.value)}
                placeholder="Название текущей схемы..."
                className="flex-1 min-w-0 px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:border-[#0284C7]"
              />
              <button
                type="submit"
                disabled={!layoutName.trim()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-40 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Save className="w-4 h-4" />
                <span>Сохранить</span>
              </button>
            </form>

            {savedLayouts.length > 0 && (
              <div className="divide-y divide-slate-100 border border-slate-200 rounded-xl overflow-hidden">
                {savedLayouts.map((layout) => (
                  <div
                    key={layout.id}
                    className="flex items-center justify-between gap-2 px-3.5 py-2.5 text-sm bg-white hover:bg-slate-50 transition-colors"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        onLoadSavedLayout(layout);
                        onClose();
                      }}
                      className="flex items-center gap-2.5 text-left text-slate-800 hover:text-[#0284C7] min-w-0 flex-1 cursor-pointer"
                    >
                      <Bookmark className="w-4 h-4 text-slate-400 shrink-0" />
                      <span className="truncate font-medium">{layout.name}</span>
                      <span className="text-xs text-slate-400 shrink-0">{layout.savedAt}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeleteSavedLayout(layout.id)}
                      aria-label={`Удалить ${layout.name}`}
                      className="p-1.5 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-md transition-colors cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
