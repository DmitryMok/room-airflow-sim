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
              4. Дровяная печь и тяга
            </h3>
            <p>
              Дровяная печь одновременно создаёт сильный конвективный поток от раскалённого корпуса и трубы и забирает комнатный воздух на горение через поддувало. Без приточного клапана или микропроветривания в герметичной комнате возникает разрежение, что ухудшает тягу и может опрокинуть естественную вытяжку.
            </p>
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
