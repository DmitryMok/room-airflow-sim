import React from 'react';
import { X } from 'lucide-react';

interface PhysicsGuideModalProps {
  open: boolean;
  onClose: () => void;
}

export const PhysicsGuideModal: React.FC<PhysicsGuideModalProps> = ({ open, onClose }) => {
  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="guide-title"
    >
      <div
        className="bg-white border border-slate-200 rounded-xl max-w-2xl w-full max-h-[85vh] flex flex-col overflow-hidden shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200">
          <h2 id="guide-title" className="font-display text-base font-semibold text-slate-900">
            Физика конвекции, вентиляции и влажности в симуляторе
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Закрыть справку"
            className="p-1.5 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 space-y-5 overflow-y-auto text-sm text-slate-700 leading-relaxed">
          <section className="space-y-1.5">
            <h3 className="font-display font-semibold text-slate-900">
              1. Тепловая конвекция и холодный спуск от окна
            </h3>
            <p>
              Тёплый воздух имеет меньшую плотность и поднимается вверх под действием силы Архимеда, а охлаждённый — тяжелее и опускается к полу. При минусовой температуре на улице стекло окна охлаждает прилегающий слой воздуха, создавая нисходящий холодный поток. Радиатор под окном формирует встречную тепловую завесу и перемешивает воздух до того, как холод дойдёт до пола.
            </p>
          </section>

          <section className="space-y-1.5">
            <h3 className="font-display font-semibold text-slate-900">
              2. Проветривание санузла внутри помещения
            </h3>
            <p>
              Тёплый влажный воздух от душа всегда стремится под потолок. Если оставить только щель внизу двери, пар оказывается в ловушке в верхней зоне. Если сделать выход вверху перегородки внутрь жилой комнаты — влага перетекает под потолок комнаты и конденсируется на холодном окне. Пассивное отверстие во внешней стене на улицу в мороз работает «в противоток»: тяжёлый морозный воздух врывается по низу отверстия, остужает пол и образует туман/конденсат. Оптимальная схема — верхняя вытяжка наружу + приточный зазор под дверью из тёплой комнаты.
            </p>
          </section>

          <section className="space-y-1.5">
            <h3 className="font-display font-semibold text-slate-900">
              3. Влажность и точка росы зимой
            </h3>
            <p>
              Модель рассчитывает абсолютную влажность воздуха (г/м³) и относительную влажность (RH%) по формуле Магнуса–Тетенса. Морозный уличный воздух при −15°C и 80% RH содержит всего около 1.3 г/м³ влаги — нагреваясь в доме до +22°C, он становится сухим и эффективно высушивает помещение. Наоборот, влажный пар из санузла (18–25 г/м³) при касании холодной стены или стекла мгновенно достигает 100% RH — выпадает конденсат.
            </p>
          </section>

          <section className="space-y-1.5">
            <h3 className="font-display font-semibold text-slate-900">
              4. Дровяная печь, излучение и тяга
            </h3>
            <p>
              Дровяная печь одновременно создаёт сильный конвективный поток от раскалённого корпуса и трубы, прогревает пол и стены инфракрасным излучением и забирает комнатный воздух на горение через поддувало. Без приточного клапана или приоткрытого окна в герметичной комнате возникает разрежение, что ослабляет тягу.
            </p>
          </section>

          <section className="space-y-1.5">
            <h3 className="font-display font-semibold text-slate-900">
              5. Солнечные лучи через окна
            </h3>
            <p>
              Прямой солнечный свет проходит только через окна на освещённой стороне (с учётом угла падения и коэффициента пропускания стеклопакета SHGC) и почти не нагревает сам воздух — лучи греют пятно на полу, стене или перегородке, от которого поднимается восходящая конвекция. Внутренние перегородки и корпус печи отбрасывают реальную тень.
            </p>
          </section>

          <section className="space-y-2.5 pt-4 border-t border-slate-200">
            <h3 className="font-display font-semibold text-slate-900">
              Как выполняются расчёты (уравнения и методы)
            </h3>
            <p>
              Потоки, температурный градиент и зоны конденсации не «нарисованы» заранее — они рассчитываются в реальном времени <strong>2D-эйлеровым CFD-солвером</strong> на сетке <span className="font-mono text-xs bg-slate-100 px-1.5 py-0.5 rounded">96 × 48</span> (разрез 6 × 3 м, шаг 6,25 см):
            </p>
            <ul className="list-disc pl-5 space-y-1.5 text-[13px] text-slate-600">
              <li>
                <strong className="text-slate-800">Уравнения Навье–Стокса (приближение Буссинеска)</strong> — проекционный метод Чорина / Stable Fluids: плавучесть пропорциональна{' '}
                <span className="font-mono text-xs">g·ΔT / T</span> с поправкой на виртуальную температуру водяного пара (влажный воздух легче сухого).
              </li>
              <li>
                <strong className="text-slate-800">Перенос и давление</strong> — полулагранжева адвекция (Semi-Lagrangian) с мягким <em>Vorticity Confinement</em> (<span className="font-mono text-xs">ε = 0.22</span>); уравнение Пуассона <span className="font-mono text-xs">∇²p = ∇·u + S</span> решается методом <strong>Red-Black SOR</strong> (<span className="font-mono text-xs">ω = 1.74</span>) с учётом стенок (Нейман), открытых проёмов (Дирихле <span className="font-mono text-xs">p = 0</span>) и стока массы <span className="font-mono text-xs">S</span> в поддувало печи.
              </li>
              <li>
                <strong className="text-slate-800">Теплообмен, ИК и солнце</strong> — адвекция–диффузия в воздухе, теплопроводность внутри твёрдых стен и пола к улице/грунту, ИК-излучение по закону <strong>Стефана–Больцмана</strong> <span className="font-mono text-xs">εσ(T₁⁴ − T₂⁴)</span> с угловыми коэффициентами и затенением, а также 2D DDA трассировка солнечных лучей по закону Ламберта.
              </li>
              <li>
                <strong className="text-slate-800">Тяга и влажность</strong> — естественный воздухообмен в открытых окнах и отверстиях по уравнению Бернулли <span className="font-mono text-xs">v = Cd·√(2g|Δy|·|ΔT|/T)</span>; перенос абсолютной влажности (г/м³) с пересчётом RH% и точки росы по <strong>Магнусу–Тетенсу (WMO)</strong>.
              </li>
            </ul>
            <div className="rounded-lg bg-slate-50 border border-slate-200/80 px-3.5 py-2.5 text-xs text-slate-600 leading-relaxed">
              <strong className="text-slate-800">Границы точности:</strong> модель работает в 2D-разрезе при 60 FPS в браузере (не замена 3D-пакетам вроде OpenFOAM/Fluent). Мелкая турбулентность и пристенный слой на шаге 6,25 см заданы эффективными коэффициентами, а тепловая инерция стен ускорена, чтобы прогрев был виден за десятки секунд, а не за несколько часов.
            </div>
          </section>
        </div>

        <div className="px-6 py-3.5 border-t border-slate-200 bg-slate-50 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-xs font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors cursor-pointer"
          >
            Понятно
          </button>
        </div>
      </div>
    </div>
  );
};
