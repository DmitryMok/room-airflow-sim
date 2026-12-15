import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, BarChart3, CheckCircle2, ChevronUp, Info, X } from 'lucide-react';
import { HistoryPoint, SimulationMetrics } from '../sim/types';

interface MetricsStripProps {
  metrics: SimulationMetrics;
  history: HistoryPoint[];
}

const TrendChart: React.FC<{ history: HistoryPoint[]; hasBath: boolean }> = ({
  history,
  hasBath,
}) => {
  const w = 360;
  const h = 92;
  const padL = 30;
  const padR = 10;
  const padT = 8;
  const padB = 18;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;

  if (history.length < 2) {
    return (
      <div className="h-[92px] flex items-center justify-center text-[13px] text-slate-400">
        График влажности строится по мере моделирования...
      </div>
    );
  }

  const toX = (i: number) => padL + (i / (history.length - 1)) * plotW;
  const toY = (rh: number) => padT + plotH - (Math.max(0, Math.min(100, rh)) / 100) * plotH;

  const roomPath = history
    .map((pt, i) => `${i === 0 ? 'M' : 'L'}${toX(i).toFixed(1)},${toY(pt.roomRH).toFixed(1)}`)
    .join(' ');

  const bathPath = hasBath
    ? history
        .map((pt, i) =>
          pt.bathRH !== null
            ? `${i === 0 ? 'M' : 'L'}${toX(i).toFixed(1)},${toY(pt.bathRH).toFixed(1)}`
            : ''
        )
        .filter(Boolean)
        .join(' ')
    : '';

  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-[92px] overflow-visible">
      {[0, 50, 100].map((v) => {
        const y = toY(v);
        return (
          <g key={v}>
            <line
              x1={padL}
              y1={y}
              x2={w - padR}
              y2={y}
              stroke="#E2E8F0"
              strokeWidth="1"
              strokeDasharray={v === 50 ? '3 3' : undefined}
            />
            <text
              x={padL - 6}
              y={y + 3.5}
              textAnchor="end"
              className="fill-slate-400 font-mono text-[10px]"
            >
              {v}%
            </text>
          </g>
        );
      })}

      <path d={roomPath} fill="none" stroke="#0284C7" strokeWidth="2" />
      {hasBath && bathPath && (
        <path d={bathPath} fill="none" stroke="#EA580C" strokeWidth="2" />
      )}

      <text x={padL} y={h - 2} className="fill-slate-400 font-mono text-[10px]">
        0 с
      </text>
      <text x={w - padR} y={h - 2} textAnchor="end" className="fill-slate-400 font-mono text-[10px]">
        {history[history.length - 1].timeSec} с
      </text>
    </svg>
  );
};

export const MetricsStrip: React.FC<MetricsStripProps> = ({ metrics, history }) => {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const { mainZone, bathZone, condensationRisk, netAirExchangeM3h, insights } = metrics;

  useEffect(() => {
    if (!detailsOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setDetailsOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDetailsOpen(false);
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [detailsOpen]);

  const riskText =
    condensationRisk === 'high'
      ? 'Есть риск'
      : condensationRisk === 'moderate'
      ? 'Близко к росе'
      : 'Нет риска';

  const riskColor =
    condensationRisk === 'high'
      ? 'text-amber-600'
      : condensationRisk === 'moderate'
      ? 'text-amber-600'
      : 'text-emerald-700';

  return (
    <footer
      ref={popoverRef}
      className="relative shrink-0 bg-white border border-slate-200 rounded-xl px-3 sm:px-5 py-2.5"
    >
      {/* Expandable Upward Analytics Popover (Humidity Trend + Physical Insights) */}
      {detailsOpen && (
        <div className="absolute left-0 right-0 bottom-full mb-2.5 bg-white border border-slate-200 rounded-xl shadow-xl p-4 sm:p-5 z-40">
          <div className="flex items-center justify-between gap-4 pb-3 mb-4 border-b border-slate-100">
            <h3 className="font-display text-sm font-bold text-slate-900">
              Динамика влажности и наблюдения по потокам
            </h3>
            <button
              type="button"
              onClick={() => setDetailsOpen(false)}
              aria-label="Скрыть аналитику"
              className="p-1 text-slate-400 hover:text-slate-900 hover:bg-slate-100 rounded-md transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
            {/* Humidity Trend SVG Chart */}
            <div className="lg:col-span-5">
              <div className="flex items-center justify-between text-xs mb-2">
                <span className="font-semibold text-slate-700">Влажность (RH%)</span>
                <div className="flex items-center gap-3 text-xs text-slate-500">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-0.5 bg-[#0284C7] inline-block" />
                    Комната
                  </span>
                  {bathZone && (
                    <span className="inline-flex items-center gap-1.5">
                      <span className="w-2.5 h-0.5 bg-[#EA580C] inline-block" />
                      Санузел
                    </span>
                  )}
                </div>
              </div>
              <TrendChart history={history} hasBath={Boolean(bathZone)} />
            </div>

            {/* Live Physical Observations */}
            <div className="lg:col-span-7 lg:border-l lg:border-slate-100 lg:pl-5">
              {insights.length === 0 ? (
                <div className="text-sm text-slate-500 py-4">
                  Параметры микроклимата стабильны. Меняйте приборы, вентиляцию или климат снаружи,
                  чтобы увидеть изменения потоков.
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  {insights.map((item) => (
                    <div key={item.id} className="flex items-start gap-2.5">
                      {item.severity === 'warning' ? (
                        <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                      ) : item.severity === 'good' ? (
                        <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                      ) : (
                        <Info className="w-4 h-4 text-[#0284C7] shrink-0 mt-0.5" />
                      )}
                      <div className="min-w-0">
                        <div className="text-[13px] font-semibold text-slate-900 leading-snug">
                          {item.title}
                        </div>
                        <p className="text-xs text-slate-600 leading-relaxed mt-0.5">
                          {item.detail}
                        </p>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Compact Always-Visible 4-KPI Bottom Telemetry Bar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 lg:gap-4">
        <div className="w-full lg:flex-1 min-w-0 grid grid-cols-2 md:grid-cols-4 gap-x-3 gap-y-2.5 sm:gap-x-5 items-center">
          {/* KPI 1: Main Room */}
          <div className="min-w-0">
            <div className="text-xs font-medium text-slate-500 truncate">Комната</div>
            <div className="font-mono text-sm sm:text-base lg:text-lg font-bold text-slate-900 leading-tight mt-0.5 flex flex-wrap items-baseline gap-x-1">
              <span>
                {mainZone.avgTemp > 0 ? '+' : ''}
                {mainZone.avgTemp.toFixed(1)}°C
              </span>
              <span className="text-slate-400 font-normal">·</span>
              <span>{Math.round(mainZone.avgRH)}%</span>
            </div>
          </div>

          {/* KPI 2: Bathroom Zone OR Convection Speed */}
          {bathZone ? (
            <div className="min-w-0">
              <div className="text-xs font-medium text-slate-500 truncate">{bathZone.name}</div>
              <div className="font-mono text-sm sm:text-base lg:text-lg font-bold text-slate-900 leading-tight mt-0.5 flex flex-wrap items-baseline gap-x-1">
                <span>
                  {bathZone.avgTemp > 0 ? '+' : ''}
                  {bathZone.avgTemp.toFixed(1)}°C
                </span>
                <span className="text-slate-400 font-normal">·</span>
                <span className={bathZone.avgRH >= 80 ? 'text-orange-600' : 'text-slate-900'}>
                  {Math.round(bathZone.avgRH)}%
                </span>
              </div>
            </div>
          ) : (
            <div className="min-w-0">
              <div className="text-xs font-medium text-slate-500 truncate">Конвекция</div>
              <div className="font-mono text-sm sm:text-base lg:text-lg font-bold text-slate-900 leading-tight mt-0.5 flex flex-wrap items-baseline gap-x-1">
                <span>{mainZone.avgSpeed.toFixed(2)} м/с</span>
                <span className="text-slate-400 font-normal">·</span>
                <span className="text-xs sm:text-sm font-medium text-slate-600">
                  до {Math.round(mainZone.maxRH)}%
                </span>
              </div>
            </div>
          )}

          {/* KPI 3: Air Exchange */}
          <div className="min-w-0">
            <div className="text-xs font-medium text-slate-500 truncate">Воздухообмен</div>
            <div className="font-mono text-sm sm:text-base lg:text-lg font-bold text-slate-900 leading-tight mt-0.5 whitespace-nowrap">
              {netAirExchangeM3h} м³/ч
            </div>
          </div>

          {/* KPI 4: Condensation Risk */}
          <div className="min-w-0">
            <div className="text-xs font-medium text-slate-500 truncate">Конденсация</div>
            <div
              className={`text-sm sm:text-base lg:text-lg font-bold leading-tight mt-0.5 flex items-center gap-1.5 ${riskColor}`}
            >
              {condensationRisk !== 'none' ? (
                <AlertTriangle className="w-4 h-4 shrink-0" />
              ) : (
                <CheckCircle2 className="w-4 h-4 shrink-0" />
              )}
              <span className="truncate">{riskText}</span>
            </div>
          </div>
        </div>

        {/* Toggle Button for Humidity Trend Chart & Live Physics Insights */}
        <button
          type="button"
          onClick={() => setDetailsOpen((o) => !o)}
          className={`w-full lg:w-auto inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
            detailsOpen
              ? 'border-[#0284C7] bg-[#0284C7]/10 text-[#0369A1]'
              : 'border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100 hover:text-slate-900'
          }`}
        >
          <BarChart3 className="w-4 h-4" />
          <span>График</span>
          <ChevronUp
            className={`w-3.5 h-3.5 transition-transform ${detailsOpen ? 'rotate-180' : ''}`}
          />
        </button>
      </div>
    </footer>
  );
};
