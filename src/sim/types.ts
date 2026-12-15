export const GRID_NX = 96;
export const GRID_NY = 48;
export const CELLS_PER_METER = 16; // 16 cells = 1.0 m => 1 cell = 6.25 cm
export const CELL_SIZE_M = 1 / CELLS_PER_METER; // 0.0625 m
export const ROOM_WIDTH_M = GRID_NX / CELLS_PER_METER; // 6.0 m
export const ROOM_HEIGHT_M = GRID_NY / CELLS_PER_METER; // 3.0 m
export const WALL_THICKNESS = 2; // 12.5 cm exterior walls

export type ViewLayer = 'thermal' | 'humidity' | 'airflow';

export type ToolMode =
  | 'select'
  | 'wall'
  | 'erase'
  | 'window'
  | 'radiator'
  | 'stove'
  | 'vent'
  | 'moisture';

export type WindowInsulation = 'single' | 'double' | 'triple';
export type WindowOpenMode = 'closed' | 'micro' | 'open';
export type VentMode = 'passive' | 'exhaust' | 'supply';
export type VentPlacement = 'exterior-left' | 'exterior-right' | 'exterior-top' | 'interior';
export type VentDirection = 'left' | 'right' | 'up' | 'down';

export interface BaseElement {
  id: string;
  x: number; // grid x (top-left)
  y: number; // grid y (top-left)
  w: number; // width in grid cells
  h: number; // height in grid cells
  label: string;
  enabled: boolean;
}

export interface WindowElement extends BaseElement {
  kind: 'window';
  wallSide: 'left' | 'right' | 'top';
  insulation: WindowInsulation;
  microVent: boolean;
  openMode?: WindowOpenMode;
}

export interface RadiatorElement extends BaseElement {
  kind: 'radiator';
  powerWatts: number; // 400..2800
  targetTemp: number; // 40..80 °C
}

export interface StoveElement extends BaseElement {
  kind: 'stove';
  powerWatts: number; // 1500..7000
  surfaceTemp: number; // 70..145 °C
  chimneyDraft: number; // 0..100 % combustion air intake
  hasFlue?: boolean; // true (default) = vertical steel flue pipe up to ceiling; false = exits directly into wall behind stove
}

export interface VentElement extends BaseElement {
  kind: 'vent';
  placement: VentPlacement;
  mode: VentMode;
  sizeCm: number; // 6..50 cm
  flowStrength: number; // 0.2..2.2 m/s
  direction: VentDirection; // used for interior exhaust/supply or display
  preheatTemp: number | null; // null = outdoor temp
}

export interface MoistureElement extends BaseElement {
  kind: 'moisture';
  intensity: number; // 10..100 %
  waterTemp: number; // 24..42 °C
}

export type RoomElement =
  | WindowElement
  | RadiatorElement
  | StoveElement
  | VentElement
  | MoistureElement;

export interface EnvironmentConfig {
  outdoorTemp: number; // -35 .. +40 °C
  outdoorRH: number; // 15 .. 95 %
  initialRoomTemp: number; // 10 .. 28 °C
  initialRoomRH: number; // 20 .. 80 %
  wallInsulation: 'poor' | 'standard' | 'good';
  simSpeed: number; // 0.5 .. 2.5
  solarIntensity?: number; // 0 .. 900 W/m² direct solar irradiance (0 = off)
  solarAngle?: number; // -75 .. +75 deg from zenith (- = sun on left, 0 = zenith, + = sun on right)
}

export interface SolarRaySegment {
  x0: number; // entry grid x (inner window face)
  y0: number; // entry grid y
  x1: number; // hit grid x (floor / wall / partition / stove / opposite window)
  y1: number; // hit grid y
  windowId: string;
  wallSide: 'left' | 'right' | 'top';
  transmittedWm2: number; // transmitted direct irradiance along this ray
  hitOppositeWindow: boolean;
}

export interface ZoneMetrics {
  name: string;
  avgTemp: number;
  avgRH: number;
  avgAbsHum: number;
  avgSpeed: number;
  maxRH: number;
  cellCount: number;
}

export interface HistoryPoint {
  timeSec: number;
  roomTemp: number;
  roomRH: number;
  bathTemp: number | null;
  bathRH: number | null;
}

export interface PhysicsInsight {
  id: string;
  severity: 'info' | 'warning' | 'good';
  title: string;
  detail: string;
}

export interface SimulationMetrics {
  simTimeSec: number;
  mainZone: ZoneMetrics;
  bathZone: ZoneMetrics | null;
  condensationCells: number;
  condensationRisk: 'none' | 'moderate' | 'high';
  netAirExchangeM3h: number;
  sealedWarning: boolean;
  insights: PhysicsInsight[];
}

export type ProbeSurfaceKind =
  | 'air'
  | 'wall-outer'
  | 'wall-inner'
  | 'wall-partition'
  | 'ceiling'
  | 'floor'
  | 'window'
  | 'other-solid';

export interface ProbeReading {
  gx: number;
  gy: number;
  xMeters: number;
  yMeters: number;
  tempC: number;
  rhPercent: number;
  absHumGm3: number;
  dewPointC: number;
  speedMs: number;
  vxMs: number;
  vyMs: number;
  isSolid: boolean;
  surfaceKind: ProbeSurfaceKind;
  irFluxWm2: number;
  solarFluxWm2: number;
  adjDewPointC: number | null;
  surfaceCondensation: boolean;
  zoneLabel: string;
}

export interface RoomScenario {
  id: string;
  title: string;
  shortTitle: string;
  category: 'bathroom' | 'heating' | 'stove';
  summary: string;
  dimensionsNote: string;
  env: EnvironmentConfig;
  elements: RoomElement[];
  /** List of solid interior wall rectangles {x, y, w, h} in grid cells */
  wallRects: Array<{ x: number; y: number; w: number; h: number }>;
  /** Optional carved openings {x, y, w, h} applied after wallRects */
  cutoutRects?: Array<{ x: number; y: number; w: number; h: number }>;
  /** Optional bathroom zone bounds for dedicated live telemetry */
  bathBounds?: { x1: number; y1: number; x2: number; y2: number; label: string };
}

export interface SavedLayout {
  id: string;
  name: string;
  savedAt: string;
  env: EnvironmentConfig;
  elements: RoomElement[];
  customWalls: number[]; // compressed indices of solid interior cells
  bathBounds?: { x1: number; y1: number; x2: number; y2: number; label: string };
}
