import { ConvectionSolver, ventSizeCmToCells } from './physics';
import {
  GRID_NX,
  GRID_NY,
  RoomScenario,
  SavedLayout,
  WALL_THICKNESS,
} from './types';

export const SCENARIOS: RoomScenario[] = [
  {
    id: 'bath-top-to-room',
    shortTitle: 'Санузел: выход вверху в комнату',
    title: 'Санузел внутри комнаты: вентиляция вверху стены внутрь помещения',
    category: 'bathroom',
    summary:
      'Внутри жилой комнаты организован санузел (2×1 м в плане). Вытяжная решётка вверху перегородки выходит прямо в комнату, внизу двери оставлена щель. Видно, как влажный пар уходит под потолок жилой комнаты.',
    dimensionsNote: 'Комната 6.0 × 3.0 м · Санузел 2×1 м (разрез 1.6 м)',
    env: {
      outdoorTemp: -10,
      outdoorRH: 80,
      initialRoomTemp: 21,
      initialRoomRH: 42,
      wallInsulation: 'standard',
      simSpeed: 1.1,
    },
    wallRects: [
      // Bathroom left partition wall (full height)
      { x: 66, y: 2, w: 2, h: 44 },
    ],
    cutoutRects: [
      // Door undercut gap at floor (12.5 cm)
      { x: 66, y: 44, w: 2, h: 2 },
    ],
    bathBounds: { x1: 68, y1: 2, x2: 93, y2: 45, label: 'Санузел (2×1 м)' },
    elements: [
      {
        id: 'win-1',
        kind: 'window',
        label: 'Окно',
        x: 0,
        y: 12,
        w: 2,
        h: 18,
        wallSide: 'left',
        insulation: 'double',
        microVent: false,
        enabled: true,
      },
      {
        id: 'rad-1',
        kind: 'radiator',
        label: 'Радиатор под окном',
        x: 2,
        y: 34,
        w: 2,
        h: 8,
        powerWatts: 1500,
        targetTemp: 58,
        enabled: true,
      },
      {
        id: 'vent-top-in',
        kind: 'vent',
        label: 'Решётка вверху в комнату',
        x: 66,
        y: 5,
        w: 2,
        h: ventSizeCmToCells(20),
        placement: 'interior',
        mode: 'passive',
        sizeCm: 20,
        flowStrength: 0.7,
        direction: 'left',
        preheatTemp: null,
        enabled: true,
      },
      {
        id: 'shower-1',
        kind: 'moisture',
        label: 'Душ (источник пара)',
        x: 79,
        y: 16,
        w: 11,
        h: 30,
        intensity: 75,
        waterTemp: 36,
        enabled: true,
      },
    ],
  },
  {
    id: 'bath-door-bottom-only',
    shortTitle: 'Санузел: только щель внизу двери',
    title: 'Санузел: вентиляция только через зазор внизу двери',
    category: 'bathroom',
    summary:
      'Верхнего вентиляционного отверстия нет — связь с комнатой только через щель под дверью. Тёплый влажный воздух легче холодного, поэтому пар запирается под потолком санузла и образует застойную влажную зону.',
    dimensionsNote: 'Комната 6.0 × 3.0 м · Санузел 2×1 м (только нижний зазор)',
    env: {
      outdoorTemp: -10,
      outdoorRH: 80,
      initialRoomTemp: 21,
      initialRoomRH: 42,
      wallInsulation: 'standard',
      simSpeed: 1.1,
    },
    wallRects: [{ x: 66, y: 2, w: 2, h: 44 }],
    cutoutRects: [{ x: 66, y: 44, w: 2, h: 2 }],
    bathBounds: { x1: 68, y1: 2, x2: 93, y2: 45, label: 'Санузел (2×1 м)' },
    elements: [
      {
        id: 'win-1',
        kind: 'window',
        label: 'Окно',
        x: 0,
        y: 12,
        w: 2,
        h: 18,
        wallSide: 'left',
        insulation: 'double',
        microVent: false,
        enabled: true,
      },
      {
        id: 'rad-1',
        kind: 'radiator',
        label: 'Радиатор под окном',
        x: 2,
        y: 34,
        w: 2,
        h: 8,
        powerWatts: 1500,
        targetTemp: 58,
        enabled: true,
      },
      {
        id: 'shower-1',
        kind: 'moisture',
        label: 'Душ (источник пара)',
        x: 79,
        y: 16,
        w: 11,
        h: 30,
        intensity: 75,
        waterTemp: 36,
        enabled: true,
      },
    ],
  },
  {
    id: 'bath-exterior-hole-frost',
    shortTitle: 'Санузел: отверстие на улицу (-15°C)',
    title: 'Санузел: пассивное отверстие во внешней стене на улицу в мороз',
    category: 'bathroom',
    summary:
      'В наружной стене санузла сделано отверстие на улицу без вентилятора. При −15°C тяжёлый морозный воздух врывается через нижнюю часть отверстия, опускается на пол и смешивается с паром, вызывая конденсат. Попробуйте менять размер отверстия (10–40 см)!',
    dimensionsNote: 'Комната 6.0 × 3.0 м · Отверстие на улицу 25 см (изменяемое)',
    env: {
      outdoorTemp: -15,
      outdoorRH: 82,
      initialRoomTemp: 21,
      initialRoomRH: 42,
      wallInsulation: 'standard',
      simSpeed: 1.1,
    },
    wallRects: [{ x: 66, y: 2, w: 2, h: 44 }],
    cutoutRects: [{ x: 66, y: 44, w: 2, h: 2 }],
    bathBounds: { x1: 68, y1: 2, x2: 93, y2: 45, label: 'Санузел (2×1 м)' },
    elements: [
      {
        id: 'win-1',
        kind: 'window',
        label: 'Окно',
        x: 0,
        y: 12,
        w: 2,
        h: 18,
        wallSide: 'left',
        insulation: 'double',
        microVent: false,
        enabled: true,
      },
      {
        id: 'rad-1',
        kind: 'radiator',
        label: 'Радиатор под окном',
        x: 2,
        y: 34,
        w: 2,
        h: 8,
        powerWatts: 1700,
        targetTemp: 62,
        enabled: true,
      },
      {
        id: 'vent-ext-hole',
        kind: 'vent',
        label: 'Отверстие на улицу',
        x: 94,
        y: 8,
        w: 2,
        h: ventSizeCmToCells(25),
        placement: 'exterior-right',
        mode: 'passive',
        sizeCm: 25,
        flowStrength: 0.9,
        direction: 'right',
        preheatTemp: null,
        enabled: true,
      },
      {
        id: 'shower-1',
        kind: 'moisture',
        label: 'Душ (источник пара)',
        x: 77,
        y: 16,
        w: 11,
        h: 30,
        intensity: 75,
        waterTemp: 36,
        enabled: true,
      },
    ],
  },
  {
    id: 'bath-proper-exhaust',
    shortTitle: 'Санузел: вытяжка + приток под дверью',
    title: 'Правильная вентиляция санузла: вытяжка вверху и переток под дверью',
    category: 'bathroom',
    summary:
      'Вытяжной канал вверху санузла удаляет влажный воздух наружу, а взамен через щель под дверью поступает сухой тёплый воздух из комнаты (свежий приток подогревается у радиатора под окном).',
    dimensionsNote: 'Комната 6.0 × 3.0 м · Вытяжка 15 см + приточный клапан 12 см',
    env: {
      outdoorTemp: -12,
      outdoorRH: 80,
      initialRoomTemp: 21,
      initialRoomRH: 40,
      wallInsulation: 'standard',
      simSpeed: 1.1,
    },
    wallRects: [{ x: 66, y: 2, w: 2, h: 44 }],
    cutoutRects: [{ x: 66, y: 44, w: 2, h: 2 }],
    bathBounds: { x1: 68, y1: 2, x2: 93, y2: 45, label: 'Санузел (2×1 м)' },
    elements: [
      {
        id: 'win-1',
        kind: 'window',
        label: 'Окно',
        x: 0,
        y: 12,
        w: 2,
        h: 18,
        wallSide: 'left',
        insulation: 'double',
        microVent: false,
        enabled: true,
      },
      {
        id: 'vent-intake-room',
        kind: 'vent',
        label: 'Приточный клапан над радиатором',
        x: 0,
        y: 31,
        w: 2,
        h: ventSizeCmToCells(12),
        placement: 'exterior-left',
        mode: 'passive',
        sizeCm: 12,
        flowStrength: 0.7,
        direction: 'right',
        preheatTemp: null,
        enabled: true,
      },
      {
        id: 'rad-1',
        kind: 'radiator',
        label: 'Радиатор под окном',
        x: 2,
        y: 34,
        w: 2,
        h: 8,
        powerWatts: 1900,
        targetTemp: 64,
        enabled: true,
      },
      {
        id: 'vent-bath-exhaust',
        kind: 'vent',
        label: 'Вытяжка санузла',
        x: 82,
        y: 0,
        w: ventSizeCmToCells(15),
        h: 2,
        placement: 'exterior-top',
        mode: 'exhaust',
        sizeCm: 15,
        flowStrength: 1.05,
        direction: 'up',
        preheatTemp: null,
        enabled: true,
      },
      {
        id: 'shower-1',
        kind: 'moisture',
        label: 'Душ (источник пара)',
        x: 77,
        y: 16,
        w: 11,
        h: 30,
        intensity: 70,
        waterTemp: 36,
        enabled: true,
      },
    ],
  },
  {
    id: 'winter-window-downdraft',
    shortTitle: 'Мороз -20°C: поток от окна и радиатор',
    title: 'Зима (−20°C): холодный спуск от окна и роль расположения радиатора',
    category: 'heating',
    summary:
      'Радиатор стоит у противоположной стены. Охлаждённый у стекла воздух тяжело спускается к полу и создаёт холодный сквозняк по ногам. Перетащите радиатор под окно, чтобы увидеть работу тепловой завесы.',
    dimensionsNote: 'Жилая комната 6.0 × 3.0 м · За окном −20°C',
    env: {
      outdoorTemp: -20,
      outdoorRH: 80,
      initialRoomTemp: 20,
      initialRoomRH: 42,
      wallInsulation: 'standard',
      simSpeed: 1.1,
    },
    wallRects: [],
    elements: [
      {
        id: 'win-cold',
        kind: 'window',
        label: 'Холодное окно',
        x: 0,
        y: 10,
        w: 2,
        h: 22,
        wallSide: 'left',
        insulation: 'single',
        microVent: false,
        enabled: true,
      },
      {
        id: 'rad-far',
        kind: 'radiator',
        label: 'Радиатор (перетащите под окно)',
        x: 92,
        y: 34,
        w: 2,
        h: 8,
        powerWatts: 1800,
        targetTemp: 64,
        enabled: true,
      },
    ],
  },
  {
    id: 'wood-stove-winter',
    shortTitle: 'Дровяная печь зимой (-15°C)',
    title: 'Дровяная печь внутри помещения: конвекция и забор воздуха на горение',
    category: 'stove',
    summary:
      'Дровяная печь с дымоходом создаёт мощный восходящий поток горячего воздуха и одновременно забирает комнатный воздух в топку (тяга), подтягивая свежий морозный воздух через приточный клапан.',
    dimensionsNote: 'Дом 6.0 × 3.0 м · Печь 4.5 кВт + приток 15 см',
    env: {
      outdoorTemp: -15,
      outdoorRH: 78,
      initialRoomTemp: 17,
      initialRoomRH: 48,
      wallInsulation: 'standard',
      simSpeed: 1.1,
    },
    wallRects: [],
    elements: [
      {
        id: 'win-stove',
        kind: 'window',
        label: 'Окно',
        x: 0,
        y: 12,
        w: 2,
        h: 18,
        wallSide: 'left',
        insulation: 'double',
        microVent: false,
        enabled: true,
      },
      {
        id: 'stove-main',
        kind: 'stove',
        label: 'Дровяная печь',
        x: 42,
        y: 33,
        w: 9,
        h: 12,
        powerWatts: 4500,
        surfaceTemp: 112,
        chimneyDraft: 65,
        hasFlue: true,
        enabled: true,
      },
      {
        id: 'vent-stove-in',
        kind: 'vent',
        label: 'Приточный клапан',
        x: 94,
        y: 34,
        w: 2,
        h: ventSizeCmToCells(15),
        placement: 'exterior-right',
        mode: 'passive',
        sizeCm: 15,
        flowStrength: 0.8,
        direction: 'left',
        preheatTemp: null,
        enabled: true,
      },
    ],
  },
];

/** Apply a RoomScenario to a ConvectionSolver instance cleanly */
export function loadScenarioIntoSolver(solver: ConvectionSolver, scenario: RoomScenario): void {
  solver.env = { ...scenario.env };
  solver.customWalls.fill(0);

  for (const r of scenario.wallRects) {
    for (let y = r.y; y < r.y + r.h; y++) {
      for (let x = r.x; x < r.x + r.w; x++) {
        if (
          x >= WALL_THICKNESS &&
          x < GRID_NX - WALL_THICKNESS &&
          y >= WALL_THICKNESS &&
          y < GRID_NY - WALL_THICKNESS
        ) {
          solver.customWalls[solver.idx(x, y)] = 1;
        }
      }
    }
  }

  if (scenario.cutoutRects) {
    for (const c of scenario.cutoutRects) {
      for (let y = c.y; y < c.y + c.h; y++) {
        for (let x = c.x; x < c.x + c.w; x++) {
          if (x >= 0 && x < GRID_NX && y >= 0 && y < GRID_NY) {
            solver.customWalls[solver.idx(x, y)] = 0;
          }
        }
      }
    }
  }

  solver.elements = scenario.elements.map((e) => ({ ...e }));
  solver.bathBounds = scenario.bathBounds ? { ...scenario.bathBounds } : null;
  solver.resetFields();
}

const STORAGE_KEY = 'aeroconvection_saved_layouts_v1';

export function getSavedLayouts(): SavedLayout[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveLayoutToStorage(
  name: string,
  solver: ConvectionSolver
): SavedLayout[] {
  const wallIndices: number[] = [];
  for (let i = 0; i < solver.customWalls.length; i++) {
    if (solver.customWalls[i] === 1) wallIndices.push(i);
  }
  const entry: SavedLayout = {
    id: `custom-${Date.now()}`,
    name: name.trim() || 'Моя схема помещения',
    savedAt: new Date().toLocaleDateString('ru-RU'),
    env: { ...solver.env },
    elements: solver.elements.map((e) => ({ ...e })),
    customWalls: wallIndices,
    bathBounds: solver.bathBounds ? { ...solver.bathBounds } : undefined,
  };
  const existing = getSavedLayouts().filter((l) => l.name !== entry.name);
  const next = [entry, ...existing].slice(0, 8);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors
  }
  return next;
}

export function deleteSavedLayout(id: string): SavedLayout[] {
  const next = getSavedLayouts().filter((l) => l.id !== id);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore
  }
  return next;
}

export function loadSavedLayoutIntoSolver(solver: ConvectionSolver, layout: SavedLayout): void {
  solver.env = { ...layout.env };
  solver.customWalls.fill(0);
  for (const idx of layout.customWalls) {
    if (idx >= 0 && idx < solver.customWalls.length) {
      solver.customWalls[idx] = 1;
    }
  }
  solver.elements = layout.elements.map((e) => ({ ...e }));
  solver.bathBounds = layout.bathBounds ? { ...layout.bathBounds } : null;
  solver.resetFields();
}
