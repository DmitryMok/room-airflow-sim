import {
  CELL_SIZE_M,
  CELLS_PER_METER,
  EnvironmentConfig,
  GRID_NX,
  GRID_NY,
  HistoryPoint,
  PhysicsInsight,
  ProbeReading,
  ProbeSurfaceKind,
  RoomElement,
  SimulationMetrics,
  SolarRaySegment,
  VentElement,
  WALL_THICKNESS,
  WindowElement,
  WindowOpenMode,
  ZoneMetrics,
} from './types';

export function getWindowOpenMode(el: WindowElement): WindowOpenMode {
  if (el.openMode) return el.openMode;
  return el.microVent ? 'micro' : 'closed';
}

// Cell classification in the solver grid
export const CELL_AIR = 0;
export const CELL_WALL = 1;
export const CELL_WINDOW = 2;
export const CELL_VENT_PASSIVE = 3;
export const CELL_VENT_EXHAUST = 4;
export const CELL_VENT_SUPPLY = 5;
export const CELL_STOVE = 6;
export const CELL_CHIMNEY = 7;

export const PARTICLE_TRAIL_CAP = 8;

// Precomputed 0.1°C Lookup Table for saturationVaporDensity (-45°C .. +95°C)
// Linear interpolation yields < 0.0001% relative error vs exact Magnus-Tetens Math.exp()
const SAT_LUT_MIN = -45;
const SAT_LUT_MAX = 95;
const SAT_LUT_STEP = 0.1;
const SAT_LUT_INV_STEP = 10;
const SAT_LUT_LEN = Math.round((SAT_LUT_MAX - SAT_LUT_MIN) * SAT_LUT_INV_STEP) + 1; // 1401
const SAT_VAPOR_LUT = new Float32Array(SAT_LUT_LEN);
for (let k = 0; k < SAT_LUT_LEN; k++) {
  const t = SAT_LUT_MIN + k * SAT_LUT_STEP;
  const es =
    t >= 0
      ? 6.112 * Math.exp((17.625 * t) / (t + 243.04))
      : 6.112 * Math.exp((22.46 * t) / (t + 272.62));
  SAT_VAPOR_LUT[k] = (216.7 * es) / (t + 273.15);
}

/**
 * Saturation vapor density in g/m³ (WMO / Alduchov-Eskridge Magnus-Tetens):
 * uses liquid-water coefficients for T >= 0°C and ice/frost coefficients for T < 0°C.
 * Accelerated via 0.1°C linear-interpolated LUT (< 0.0001% error).
 */
export function saturationVaporDensity(tempC: number): number {
  const fIdx = (tempC - SAT_LUT_MIN) * SAT_LUT_INV_STEP;
  if (fIdx <= 0) return SAT_VAPOR_LUT[0];
  const last = SAT_LUT_LEN - 1;
  if (fIdx >= last) return SAT_VAPOR_LUT[last];
  const i0 = fIdx | 0;
  const frac = fIdx - i0;
  return SAT_VAPOR_LUT[i0] + (SAT_VAPOR_LUT[i0 + 1] - SAT_VAPOR_LUT[i0]) * frac;
}

/** Convert relative humidity (%) and temperature (°C) to absolute humidity (g/m³) */
export function absHumidityFromRH(rhPercent: number, tempC: number): number {
  const rh = rhPercent < 0 ? 0 : rhPercent > 100 ? 100 : rhPercent;
  return (rh * 0.01) * saturationVaporDensity(tempC);
}

/** Compute relative humidity (%) from absolute humidity (g/m³) and temperature (°C) */
export function relativeHumidity(absHum: number, tempC: number): number {
  const sat = saturationVaporDensity(tempC);
  if (sat <= 0.01) return 100;
  const rh = (absHum / sat) * 100;
  return rh < 0 ? 0 : rh > 100 ? 100 : rh;
}

/** Compute dew point (or frost point below 0°C) in °C from absolute humidity (g/m³) and temperature (°C) */
export function computeDewPoint(absHum: number, tempC: number): number {
  const e = Math.max(0.01, (absHum * (tempC + 273.15)) / 216.7);
  const ratio = Math.log(e / 6.112);
  const dp =
    e >= 6.112
      ? (243.04 * ratio) / (17.625 - ratio)
      : (272.62 * ratio) / (22.46 - ratio);
  return Math.max(-45, Math.min(tempC, dp));
}

/** Compute grid span in cells for a vent size in centimeters */
export function ventSizeCmToCells(sizeCm: number): number {
  return Math.max(1, Math.min(8, Math.round(sizeCm / (CELL_SIZE_M * 100))));
}

/** Circular duct cross-sectional area in m² from diameter in cm */
function ductAreaM2(sizeCm: number): number {
  const r = (Math.max(4, sizeCm) / 100) * 0.5;
  return Math.PI * r * r;
}

const N = GRID_NX * GRID_NY;

export class ConvectionSolver {
  readonly nx = GRID_NX;
  readonly ny = GRID_NY;

  // Fluid velocity in grid cells / second (16 cells/s = 1.0 m/s)
  u = new Float32Array(N);
  v = new Float32Array(N);
  uTmp = new Float32Array(N);
  vTmp = new Float32Array(N);

  // Pressure, divergence, vorticity, and volumetric mass sink (e.g. wood stove combustion intake)
  p = new Float32Array(N);
  div = new Float32Array(N);
  curl = new Float32Array(N);
  massSink = new Float32Array(N);

  // Scalar fields
  temp = new Float32Array(N); // °C
  tempTmp = new Float32Array(N);
  absHum = new Float32Array(N); // g/m³
  absHumTmp = new Float32Array(N);
  condensation = new Float32Array(N); // 0..1 surface dew/fog intensity

  // Geometry masks & precomputed solver topology (rebuilt only when walls/elements change)
  cellType = new Uint8Array(N);
  customWalls = new Uint8Array(N); // user-drawn interior partitions
  elementIndex = new Int16Array(N); // index into elements[] or -1
  geometryVersion = 0;

  // Precomputed active cell lists & neighbor masks for branch-free hot loops
  private airIndices = new Int32Array(N);
  private airCount = 0;
  private interiorAirIndices = new Int32Array(N);
  private interiorAirCount = 0;
  private nonAirIndices = new Int32Array(N);
  private nonAirCount = 0;
  private sorRedSpans = new Int32Array(N); // packed [start, end] pairs for stride-2 red interior pass
  private sorRedSpanLen = 0;
  private sorBlackSpans = new Int32Array(N); // packed [start, end] pairs for stride-2 black interior pass
  private sorBlackSpanLen = 0;
  private sorInteriorSpans = new Int32Array(N); // packed [start, end] contiguous interior spans
  private sorInteriorSpanLen = 0;
  private sorBoundaryIndices = new Int32Array(N);
  private sorBoundaryCount = 0;
  private sorRedBoundaryIndices = new Int32Array(N);
  private sorRedBoundaryCount = 0;
  private sorBlackBoundaryIndices = new Int32Array(N);
  private sorBlackBoundaryCount = 0;
  private isFluid = new Uint8Array(N); // 1 = air or vent, 0 = solid obstacle
  private sorMask = new Uint8Array(N);
  private sorInvCount = new Float32Array(N);
  private diffMask = new Uint8Array(N);
  private diffInvCount = new Float32Array(N);

  // Coupled solid-wall thermal model & precomputed occluded 2D infrared (IR) radiation links
  private wallIndices = new Int32Array(N);
  private wallCount = 0;
  private wallKind = new Uint8Array(N); // 0=partition, 1=outer-wall/roof, 2=outer-floor, 3=inner-exterior
  private wallTempTmp = new Float32Array(N);
  private surfaceWallIndices = new Int32Array(N);
  private surfaceWallCount = 0;
  private surfaceAirMask = new Uint8Array(N); // bits 0..3 = L/R/U/D neighbor is CELL_AIR
  irFluxWm2 = new Float32Array(N); // live absorbed IR irradiance (W/m²) on each surface cell
  solarFluxWm2 = new Float32Array(N); // live absorbed solar irradiance (W/m²) through sunlit windows
  solarRays: SolarRaySegment[] = [];
  private lastSolarGeomVer = -1;
  private lastSolarIntensity = -1;
  private lastSolarAngle = 999;
  private solarExteriorSkinBoostLeft = 0;
  private solarExteriorSkinBoostRight = 0;
  private solarExteriorSkinBoostTop = 0;

  private irLinkEmitter = new Int16Array(2048);
  private irLinkTarget = new Int32Array(2048);
  private irLinkFactor = new Float32Array(2048);
  private irLinkCount = 0;

  // Scene state
  env: EnvironmentConfig;
  elements: RoomElement[] = [];
  bathBounds: { x1: number; y1: number; x2: number; y2: number; label: string } | null = null;

  // Zero-allocation Structure-of-Arrays (SoA) tracer particles with flat ring-buffer trails
  readonly particleCount = 1350;
  readonly trailCap = PARTICLE_TRAIL_CAP;
  partX = new Float32Array(1350);
  partY = new Float32Array(1350);
  partAge = new Float32Array(1350);
  partMaxAge = new Float32Array(1350);
  partTrailX = new Float32Array(1350 * PARTICLE_TRAIL_CAP);
  partTrailY = new Float32Array(1350 * PARTICLE_TRAIL_CAP);
  partTrailHead = new Uint8Array(1350);
  partTrailLen = new Uint8Array(1350);

  // Running telemetry (simTimeSec matches physical integration dt 1:1)
  simTimeSec = 0;
  hasCondensation = false;
  history: HistoryPoint[] = [];
  private lastHistorySample = -10;
  /** 1D aperture length (in grid cells) of open exterior vents & micro-vented windows */
  private openExteriorAperture = 0;
  /** Count of passive exterior cells acting as p = 0 pressure references */
  private passiveExteriorCellCount = 0;
  private activeExhaustFlow = 0;
  private activeSupplyFlow = 0;

  constructor(env: EnvironmentConfig) {
    this.env = { ...env };
    this.initParticles();
    this.resetFields();
  }

  idx(x: number, y: number): number {
    return y * this.nx + x;
  }

  private initParticles(): void {
    for (let i = 0; i < this.particleCount; i++) {
      this.partX[i] = WALL_THICKNESS + Math.random() * (this.nx - WALL_THICKNESS * 2);
      this.partY[i] = WALL_THICKNESS + Math.random() * (this.ny - WALL_THICKNESS * 2);
      this.partAge[i] = Math.random() * 140;
      this.partMaxAge[i] = 90 + Math.random() * 110;
      this.partTrailHead[i] = 0;
      this.partTrailLen[i] = 0;
    }
  }

  /** Rebuild cellType and elementIndex masks from customWalls and elements */
  rebuildGeometry(): void {
    this.cellType.fill(CELL_AIR);
    this.elementIndex.fill(-1);
    this.openExteriorAperture = 0;
    this.passiveExteriorCellCount = 0;

    // 1. Exterior structural envelope
    for (let y = 0; y < this.ny; y++) {
      for (let x = 0; x < this.nx; x++) {
        const isBorder =
          x < WALL_THICKNESS ||
          x >= this.nx - WALL_THICKNESS ||
          y < WALL_THICKNESS ||
          y >= this.ny - WALL_THICKNESS;
        if (isBorder) {
          this.cellType[this.idx(x, y)] = CELL_WALL;
        }
      }
    }

    // 2. Interior user-drawn walls
    for (let y = WALL_THICKNESS; y < this.ny - WALL_THICKNESS; y++) {
      for (let x = WALL_THICKNESS; x < this.nx - WALL_THICKNESS; x++) {
        const i = this.idx(x, y);
        if (this.customWalls[i] === 1) {
          this.cellType[i] = CELL_WALL;
        }
      }
    }

    // 3. Stamp elements (windows, stoves, vents)
    for (let ei = 0; ei < this.elements.length; ei++) {
      const el = this.elements[ei];

      if (el.kind === 'window') {
        const winMode = el.enabled ? getWindowOpenMode(el) : 'closed';
        const isTopWin = el.wallSide === 'top';
        const span = isTopWin ? el.w : el.h;
        // Leave 1-cell structural frame on each end when window is opened for airing
        const pad = span >= 5 ? 1 : 0;

        for (let dy = 0; dy < el.h; dy++) {
          for (let dx = 0; dx < el.w; dx++) {
            const gx = Math.max(0, Math.min(this.nx - 1, el.x + dx));
            const gy = Math.max(0, Math.min(this.ny - 1, el.y + dy));
            const i = this.idx(gx, gy);
            const sPos = isTopWin ? dx : dy;
            const isOpenSash = winMode === 'open' && sPos >= pad && sPos < span - pad;
            this.cellType[i] = isOpenSash ? CELL_VENT_PASSIVE : CELL_WINDOW;
            this.elementIndex[i] = ei;
            if (isOpenSash) {
              this.passiveExteriorCellCount++;
            }
          }
        }
        if (winMode === 'open') {
          this.openExteriorAperture += Math.max(1, span - pad * 2) * 0.75;
        } else if (winMode === 'micro') {
          this.openExteriorAperture += 0.6;
        }
      } else if (el.kind === 'stove') {
        // Stove solid body (vertical flue pipe is intentionally permeable to airflow in 2D cross-section)
        for (let dy = 0; dy < el.h; dy++) {
          for (let dx = 0; dx < el.w; dx++) {
            const gx = Math.max(WALL_THICKNESS, Math.min(this.nx - WALL_THICKNESS - 1, el.x + dx));
            const gy = Math.max(WALL_THICKNESS, Math.min(this.ny - WALL_THICKNESS - 1, el.y + dy));
            const i = this.idx(gx, gy);
            this.cellType[i] = CELL_STOVE;
            this.elementIndex[i] = ei;
          }
        }
      } else if (el.kind === 'vent') {
        const span = ventSizeCmToCells(el.sizeCm);
        const isHoriz = el.placement === 'exterior-top' || (el.placement === 'interior' && el.w > el.h);
        const vw =
          el.placement === 'exterior-left' || el.placement === 'exterior-right'
            ? WALL_THICKNESS
            : isHoriz
            ? span
            : el.w;
        const vh =
          el.placement === 'exterior-top'
            ? WALL_THICKNESS
            : isHoriz
            ? el.h
            : span;

        // Keep element geometry synced with sizeCm and clamped inside valid interior wall span
        el.w = vw;
        el.h = vh;
        if (el.placement === 'exterior-left' || el.placement === 'exterior-right') {
          el.y = Math.max(WALL_THICKNESS, Math.min(this.ny - WALL_THICKNESS - vh, el.y));
        } else if (el.placement === 'exterior-top') {
          el.x = Math.max(WALL_THICKNESS, Math.min(this.nx - WALL_THICKNESS - vw, el.x));
        } else {
          el.x = Math.max(WALL_THICKNESS, Math.min(this.nx - WALL_THICKNESS - vw, el.x));
          el.y = Math.max(WALL_THICKNESS, Math.min(this.ny - WALL_THICKNESS - vh, el.y));
        }

        const apertureSpan = el.placement === 'exterior-top' ? vw : vh;
        if (el.enabled && el.placement !== 'interior') {
          if (el.mode === 'passive') {
            this.openExteriorAperture += apertureSpan;
            this.passiveExteriorCellCount += vw * vh;
          } else if (el.mode === 'supply') {
            this.openExteriorAperture += apertureSpan;
          }
        }

        for (let dy = 0; dy < vh; dy++) {
          for (let dx = 0; dx < vw; dx++) {
            const gx = Math.max(0, Math.min(this.nx - 1, el.x + dx));
            const gy = Math.max(0, Math.min(this.ny - 1, el.y + dy));
            const i = this.idx(gx, gy);
            if (!el.enabled) {
              // Closed damper acts like a wall
              this.cellType[i] = CELL_WALL;
              this.elementIndex[i] = ei;
              continue;
            }
            if (el.placement === 'interior') {
              // Interior wall opening / transfer grille / transfer fan
              this.cellType[i] = CELL_AIR;
              this.elementIndex[i] = ei;
            } else {
              if (el.mode === 'passive') {
                this.cellType[i] = CELL_VENT_PASSIVE;
              } else if (el.mode === 'exhaust') {
                this.cellType[i] = CELL_VENT_EXHAUST;
              } else {
                this.cellType[i] = CELL_VENT_SUPPLY;
              }
              this.elementIndex[i] = ei;
            }
          }
        }
      } else {
        // Radiator and moisture sources are permeable (air passes through them)
        for (let dy = 0; dy < el.h; dy++) {
          for (let dx = 0; dx < el.w; dx++) {
            const gx = Math.max(WALL_THICKNESS, Math.min(this.nx - WALL_THICKNESS - 1, el.x + dx));
            const gy = Math.max(WALL_THICKNESS, Math.min(this.ny - WALL_THICKNESS - 1, el.y + dy));
            this.elementIndex[this.idx(gx, gy)] = ei;
          }
        }
      }
    }

    // 4. Precompute active air/non-air index lists, fluid mask & branchless SOR lists
    const nx = this.nx;
    const ny = this.ny;
    const ct = this.cellType;
    const isFluid = this.isFluid;
    let aCnt = 0;
    let iaCnt = 0;
    let naCnt = 0;
    let sorBndCnt = 0;
    let sorRedBndCnt = 0;
    let sorBlkBndCnt = 0;
    let sorIntSpanLen = 0;
    let sorRedSpanLen = 0;
    let sorBlkSpanLen = 0;

    for (let i = 0; i < N; i++) {
      isFluid[i] = this.isSolid(ct[i]) ? 0 : 1;
    }

    for (let y = 0; y < ny; y++) {
      const row = y * nx;
      const inInnerY = y >= 1 && y < ny - 1;
      const inInteriorY = y >= WALL_THICKNESS && y < ny - WALL_THICKNESS;
      let spanStart = -1;

      for (let x = 0; x < nx; x++) {
        const i = row + x;
        let isSorInterior = false;

        if (ct[i] === CELL_AIR && inInnerY && x >= 1 && x < nx - 1) {
          this.airIndices[aCnt++] = i;
          if (inInteriorY && x >= WALL_THICKNESS && x < nx - WALL_THICKNESS) {
            this.interiorAirIndices[iaCnt++] = i;
          }

          // SOR neighbor mask (bits 0..3: L/R/U/D is CELL_AIR; bit 4: has passive Dirichlet neighbor)
          let sMask = 0;
          let sCnt = 0;
          const ctL = ct[i - 1];
          if (ctL === CELL_AIR) {
            sMask |= 1;
            sCnt++;
          } else if (ctL === CELL_VENT_PASSIVE) {
            sMask |= 16;
            sCnt++;
          }
          const ctR = ct[i + 1];
          if (ctR === CELL_AIR) {
            sMask |= 2;
            sCnt++;
          } else if (ctR === CELL_VENT_PASSIVE) {
            sMask |= 16;
            sCnt++;
          }
          const ctU = ct[i - nx];
          if (ctU === CELL_AIR) {
            sMask |= 4;
            sCnt++;
          } else if (ctU === CELL_VENT_PASSIVE) {
            sMask |= 16;
            sCnt++;
          }
          const ctD = ct[i + nx];
          if (ctD === CELL_AIR) {
            sMask |= 8;
            sCnt++;
          } else if (ctD === CELL_VENT_PASSIVE) {
            sMask |= 16;
            sCnt++;
          }
          this.sorMask[i] = sMask;
          this.sorInvCount[i] = sCnt > 0 ? 1 / sCnt : 0;

          if (sMask === 15) {
            isSorInterior = true;
          } else if (sCnt > 0) {
            this.sorBoundaryIndices[sorBndCnt++] = i;
            if (((x + y) & 1) === 0) {
              this.sorRedBoundaryIndices[sorRedBndCnt++] = i;
            } else {
              this.sorBlackBoundaryIndices[sorBlkBndCnt++] = i;
            }
          }

          // Diffusion neighbor mask (bits 0..3: L/R/U/D is non-solid)
          let dMask = 0;
          let dCnt = 0;
          if (isFluid[i - 1]) {
            dMask |= 1;
            dCnt++;
          }
          if (isFluid[i + 1]) {
            dMask |= 2;
            dCnt++;
          }
          if (isFluid[i - nx]) {
            dMask |= 4;
            dCnt++;
          }
          if (isFluid[i + nx]) {
            dMask |= 8;
            dCnt++;
          }
          this.diffMask[i] = dMask;
          this.diffInvCount[i] = dCnt > 0 ? 1 / dCnt : 0;
        } else {
          this.nonAirIndices[naCnt++] = i;
          this.sorMask[i] = 0;
          this.sorInvCount[i] = 0;
          this.diffMask[i] = 0;
          this.diffInvCount[i] = 0;
        }

        if (isSorInterior) {
          if (spanStart === -1) spanStart = i;
        } else if (spanStart !== -1) {
          this.sorInteriorSpans[sorIntSpanLen++] = spanStart;
          this.sorInteriorSpans[sorIntSpanLen++] = i;
          const xStart = spanStart - row;
          const redStart = ((xStart + y) & 1) === 0 ? spanStart : spanStart + 1;
          const blkStart = ((xStart + y) & 1) === 1 ? spanStart : spanStart + 1;
          if (redStart < i) {
            this.sorRedSpans[sorRedSpanLen++] = redStart;
            this.sorRedSpans[sorRedSpanLen++] = i;
          }
          if (blkStart < i) {
            this.sorBlackSpans[sorBlkSpanLen++] = blkStart;
            this.sorBlackSpans[sorBlkSpanLen++] = i;
          }
          spanStart = -1;
        }
      }
      if (spanStart !== -1) {
        const rowEnd = row + nx;
        this.sorInteriorSpans[sorIntSpanLen++] = spanStart;
        this.sorInteriorSpans[sorIntSpanLen++] = rowEnd;
        const xStart = spanStart - row;
        const redStart = ((xStart + y) & 1) === 0 ? spanStart : spanStart + 1;
        const blkStart = ((xStart + y) & 1) === 1 ? spanStart : spanStart + 1;
        if (redStart < rowEnd) {
          this.sorRedSpans[sorRedSpanLen++] = redStart;
          this.sorRedSpans[sorRedSpanLen++] = rowEnd;
        }
        if (blkStart < rowEnd) {
          this.sorBlackSpans[sorBlkSpanLen++] = blkStart;
          this.sorBlackSpans[sorBlkSpanLen++] = rowEnd;
        }
      }
    }

    this.airCount = aCnt;
    this.interiorAirCount = iaCnt;
    this.nonAirCount = naCnt;
    this.sorBoundaryCount = sorBndCnt;
    this.sorRedBoundaryCount = sorRedBndCnt;
    this.sorBlackBoundaryCount = sorBlkBndCnt;
    this.sorInteriorSpanLen = sorIntSpanLen;
    this.sorRedSpanLen = sorRedSpanLen;
    this.sorBlackSpanLen = sorBlkSpanLen;

    // 5. Precompute solid-wall lists, exposed-face masks & occluded 2D IR view factors
    let wCnt = 0;
    let swCnt = 0;
    const wallKind = this.wallKind;
    const sMaskAir = this.surfaceAirMask;
    wallKind.fill(0);
    sMaskAir.fill(0);

    for (let y = 0; y < ny; y++) {
      const row = y * nx;
      for (let x = 0; x < nx; x++) {
        const i = row + x;
        const c = ct[i];
        if (c === CELL_WALL) {
          this.wallIndices[wCnt++] = i;
          if (y === ny - 1) {
            wallKind[i] = 2; // outer floor slab
          } else if (x === 0 || x === nx - 1 || y === 0) {
            wallKind[i] = 1; // outer exterior masonry / roof
          } else if (
            x < WALL_THICKNESS ||
            x >= nx - WALL_THICKNESS ||
            y < WALL_THICKNESS ||
            y >= ny - WALL_THICKNESS
          ) {
            wallKind[i] = 3; // inner layer of exterior wall / floor / ceiling
          } else {
            wallKind[i] = 0; // interior partition wall
          }
        }

        if (c === CELL_WALL || c === CELL_WINDOW) {
          let airMask = 0;
          if (x > 0 && ct[i - 1] === CELL_AIR) airMask |= 1;
          if (x < nx - 1 && ct[i + 1] === CELL_AIR) airMask |= 2;
          if (y > 0 && ct[i - nx] === CELL_AIR) airMask |= 4;
          if (y < ny - 1 && ct[i + nx] === CELL_AIR) airMask |= 8;
          if (airMask !== 0) {
            sMaskAir[i] = airMask;
            this.surfaceWallIndices[swCnt++] = i;
          }
        }
      }
    }

    this.wallCount = wCnt;
    this.surfaceWallCount = swCnt;
    this.rebuildIrViewFactors();
    this.geometryVersion++;
  }

  /** Fast 2D DDA line-of-sight check for infrared radiation occlusion by walls, partitions, and stoves */
  private hasIrLineOfSight(x0: number, y0: number, x1: number, y1: number): boolean {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const dist = Math.sqrt(dx * dx + dy * dy);
    if (dist < 0.75) return true;

    const steps = Math.ceil(dist * 2); // 0.5-cell resolution catches 1-cell partitions reliably
    const stepX = dx / steps;
    const stepY = dy / steps;
    const nx = this.nx;
    const ny = this.ny;
    const ct = this.cellType;

    for (let s = 1; s < steps; s++) {
      const gx = (x0 + stepX * s) | 0;
      const gy = (y0 + stepY * s) | 0;
      if (gx < 0 || gx >= nx || gy < 0 || gy >= ny) return false;
      const c = ct[gy * nx + gx];
      if (c === CELL_WALL || c === CELL_STOVE || c === CELL_WINDOW) {
        return false;
      }
    }
    return true;
  }

  /** Precompute sparse (emitter -> visible surface cell) IR view factors whenever geometry changes */
  private rebuildIrViewFactors(): void {
    this.irLinkCount = 0;
    const swCnt = this.surfaceWallCount;
    if (swCnt === 0) return;

    const nx = this.nx;
    const swIdx = this.surfaceWallIndices;
    const sMaskAir = this.surfaceAirMask;

    const pushLink = (emitterIdx: number, targetCell: number, vf: number) => {
      if (this.irLinkCount >= this.irLinkEmitter.length) {
        const nextCap = this.irLinkEmitter.length * 2;
        const nextE = new Int16Array(nextCap);
        const nextT = new Int32Array(nextCap);
        const nextF = new Float32Array(nextCap);
        nextE.set(this.irLinkEmitter);
        nextT.set(this.irLinkTarget);
        nextF.set(this.irLinkFactor);
        this.irLinkEmitter = nextE;
        this.irLinkTarget = nextT;
        this.irLinkFactor = nextF;
      }
      const p = this.irLinkCount++;
      this.irLinkEmitter[p] = emitterIdx;
      this.irLinkTarget[p] = targetCell;
      this.irLinkFactor[p] = vf;
    };

    const faceDirs: Array<[number, number, number]> = [
      [1, -1, 0], // left face exposed to air
      [2, 1, 0],  // right face exposed to air
      [4, 0, -1], // top face exposed to air
      [8, 0, 1],  // bottom face exposed to air
    ];

    for (let ei = 0; ei < this.elements.length; ei++) {
      const el = this.elements[ei];
      if (el.kind !== 'stove' && el.kind !== 'radiator') continue;

      // Sample points along radiating perimeter faces: [x, y, normalX, normalY, weight]
      const samples: Array<[number, number, number, number, number]> = [];
      if (el.kind === 'stove') {
        const stepY = Math.max(1, Math.round(el.h / 5));
        for (let dy = 0; dy < el.h; dy += stepY) {
          const sy = el.y + dy + 0.5;
          samples.push([el.x - 0.35, sy, -1, 0, 0.72]);
          samples.push([el.x + el.w + 0.35, sy, 1, 0, 0.72]);
        }
        samples.push([el.x + el.w * 0.25, el.y - 0.35, 0, -1, 0.65]);
        samples.push([el.x + el.w * 0.5, el.y - 0.35, 0, -1, 0.65]);
        samples.push([el.x + el.w * 0.75, el.y - 0.35, 0, -1, 0.65]);

        // Hot steel flue pipe radiates mild horizontal IR only when vertical flue is present
        if (el.hasFlue !== false) {
          const pipeX = Math.max(
            WALL_THICKNESS,
            Math.min(nx - WALL_THICKNESS - 1, el.x + Math.floor(el.w / 2))
          );
          const flueSpan = el.y - WALL_THICKNESS;
          if (flueSpan >= 4) {
            for (let k = 0; k < 3; k++) {
              const fy = WALL_THICKNESS + flueSpan * ((k + 0.5) / 3);
              samples.push([pipeX - 0.4, fy, -1, 0, 0.22]);
              samples.push([pipeX + 1.4, fy, 1, 0, 0.22]);
            }
          }
        }
      } else {
        // Radiator panel: 1 sample per vertical grid cell for accurate close-range view factor behind panel
        for (let dy = 0; dy < el.h; dy++) {
          const sy = el.y + dy + 0.5;
          samples.push([el.x + 0.08, sy, -1, 0, 0.95]);
          samples.push([el.x + el.w - 0.08, sy, 1, 0, 0.95]);
        }
        samples.push([el.x + el.w * 0.5, el.y + 0.08, 0, -1, 0.2]);
        samples.push([el.x + el.w * 0.5, el.y + el.h - 0.08, 0, 1, 0.2]);
      }

      const isRad = el.kind === 'radiator';
      const scaleCoeff = isRad ? 0.056 : 0.115;

      for (let k = 0; k < swCnt; k++) {
        const ti = swIdx[k];
        const wy = (ti / nx) | 0;
        const wx = ti - wy * nx;
        const airMask = sMaskAir[ti];
        const cx = wx + 0.5;
        const cy = wy + 0.5;

        let vfSum = 0;
        for (let f = 0; f < 4; f++) {
          const [bit, wnx, wny] = faceDirs[f];
          if ((airMask & bit) === 0) continue;

          // Ray endpoint just inside adjacent air cell along this specific exposed face
          const tx = cx + wnx * 0.52;
          const ty = cy + wny * 0.52;

          for (let s = 0; s < samples.length; s++) {
            const [sx, sy, enx, eny, weight] = samples[s];
            const dxM = (tx - sx) * CELL_SIZE_M;
            const dyM = (ty - sy) * CELL_SIZE_M;
            const distM = Math.sqrt(dxM * dxM + dyM * dyM);
            const invDist = 1 / (distM + 1e-6);
            const rx = dxM * invDist;
            const ry = dyM * invDist;

            const cosE = rx * enx + ry * eny;
            if (cosE <= 0.03) continue;
            const cosW = -(rx * wnx + ry * wny);
            if (cosW <= 0.03) continue;

            if (!this.hasIrLineOfSight(sx, sy, tx, ty)) continue;

            if (isRad) {
              const dEff = distM < 0.08 ? 0.08 : distM;
              vfSum += (weight * cosE * cosW * scaleCoeff) / Math.pow(dEff + 0.16, 1.45);
            } else {
              const dEff = distM < 0.14 ? 0.14 : distM;
              vfSum += (weight * cosE * cosW * scaleCoeff) / Math.pow(dEff + 0.28, 1.35);
            }
          }
        }

        if (vfSum > 0.006) {
          pushLink(ei, ti, vfSum > 0.85 ? 0.85 : vfSum);
        }
      }
    }
  }

  /** Reset air temperature, humidity, velocities, and history to initial state */
  resetFields(): void {
    this.rebuildGeometry();
    this.u.fill(0);
    this.v.fill(0);
    this.p.fill(0);
    this.div.fill(0);
    this.massSink.fill(0);
    this.condensation.fill(0);
    this.irFluxWm2.fill(0);
    this.solarFluxWm2.fill(0);
    this.lastSolarGeomVer = -1;
    this.syncSolarField();
    this.hasCondensation = false;
    this.simTimeSec = 0;
    this.history = [];
    this.lastHistorySample = -10;

    const roomT = this.env.initialRoomTemp;
    const outT = this.env.outdoorTemp;
    const slabT = outT * 0.25 + 14.5 * 0.75;
    const initAbsHum = absHumidityFromRH(this.env.initialRoomRH, roomT);
    const outAbsHum = absHumidityFromRH(this.env.outdoorRH, outT);

    // Steady-state thermal resistance ratios across exterior walls by insulation grade
    const innerDropFrac =
      this.env.wallInsulation === 'poor'
        ? 0.18
        : this.env.wallInsulation === 'standard'
        ? 0.08
        : 0.035;
    const outerDropFrac =
      this.env.wallInsulation === 'poor'
        ? 0.86
        : this.env.wallInsulation === 'standard'
        ? 0.92
        : 0.96;

    for (let y = 0; y < this.ny; y++) {
      for (let x = 0; x < this.nx; x++) {
        const i = this.idx(x, y);
        const ct = this.cellType[i];
        if (ct === CELL_VENT_PASSIVE || ct === CELL_VENT_SUPPLY) {
          this.temp[i] = outT;
          this.absHum[i] = outAbsHum;
        } else if (ct === CELL_WALL) {
          const wk = this.wallKind[i];
          if (wk === 1) {
            // Outer exterior wall / roof skin
            const roofMod = y === 0 ? 0.92 : 1.0;
            this.temp[i] = roomT - (roomT - outT) * outerDropFrac * roofMod;
          } else if (wk === 2) {
            // Outer floor slab in contact with ground / subfloor
            this.temp[i] = roomT - (roomT - slabT) * 0.82;
          } else if (wk === 3) {
            // Inner face of exterior envelope
            if (y >= this.ny - WALL_THICKNESS) {
              this.temp[i] = roomT - (roomT - slabT) * innerDropFrac * 0.75;
            } else if (y < WALL_THICKNESS) {
              this.temp[i] = roomT - (roomT - outT) * innerDropFrac * 0.78;
            } else {
              this.temp[i] = roomT - (roomT - outT) * innerDropFrac;
            }
          } else {
            // Interior partition wall starts at room temperature
            this.temp[i] = roomT;
          }
          this.absHum[i] = initAbsHum;
        } else if (ct === CELL_WINDOW) {
          const ei = this.elementIndex[i];
          const winEl = ei >= 0 ? this.elements[ei] : null;
          const glassFrac =
            winEl && winEl.kind === 'window'
              ? winEl.insulation === 'single'
                ? 0.74
                : winEl.insulation === 'double'
                ? 0.56
                : 0.38
              : 0.56;
          const isOuterPane = x === 0 || x === this.nx - 1 || y === 0;
          this.temp[i] = isOuterPane
            ? roomT - (roomT - outT) * 0.88
            : roomT - (roomT - outT) * glassFrac;
          this.absHum[i] = initAbsHum;
        } else if (ct === CELL_STOVE) {
          const ei = this.elementIndex[i];
          const stoveEl = ei >= 0 ? this.elements[ei] : null;
          this.temp[i] =
            stoveEl && stoveEl.kind === 'stove' && stoveEl.enabled ? stoveEl.surfaceTemp : roomT;
          this.absHum[i] = initAbsHum;
        } else if (ct === CELL_CHIMNEY) {
          this.temp[i] = roomT + 15;
          this.absHum[i] = initAbsHum;
        } else {
          // Slight natural vertical stratification (0.4°C warmer at ceiling)
          const strat = ((this.ny / 2 - y) / this.ny) * 0.6;
          this.temp[i] = roomT + strat;
          this.absHum[i] = initAbsHum;
        }
      }
    }

    // Seed slightly higher initial humidity if there is an active bathroom moisture zone
    if (this.bathBounds) {
      const hasActiveMoisture = this.elements.some((e) => e.kind === 'moisture' && e.enabled);
      if (hasActiveMoisture) {
        const bathT = Math.max(this.env.initialRoomTemp + 2, 23);
        const bathQ = absHumidityFromRH(68, bathT);
        for (let y = this.bathBounds.y1; y <= this.bathBounds.y2; y++) {
          for (let x = this.bathBounds.x1; x <= this.bathBounds.x2; x++) {
            const i = this.idx(x, y);
            if (this.cellType[i] === CELL_AIR) {
              this.temp[i] = bathT;
              this.absHum[i] = bathQ;
            }
          }
        }
      }
    }

    for (let p = 0; p < this.particleCount; p++) {
      this.respawnParticle(p);
    }
  }

  private isSolid(ct: number): boolean {
    return ct === CELL_WALL || ct === CELL_WINDOW || ct === CELL_STOVE || ct === CELL_CHIMNEY;
  }

  /** Advance the physical simulation by dt (exact physical seconds matching velocity u, v) */
  step(rawDt: number): void {
    const dt = Math.min(0.05, Math.max(0.005, rawDt)) * this.env.simSpeed;
    this.simTimeSec += dt;

    const outT = this.env.outdoorTemp;
    const outQ = absHumidityFromRH(this.env.outdoorRH, outT);

    // 1. Compute average indoor air temperature & humidity for Boussinesq buoyancy reference
    const intIdx = this.interiorAirIndices;
    const intCnt = this.interiorAirCount;
    const tempArr = this.temp;
    const humArr = this.absHum;
    let sumT = 0;
    let sumQ = 0;
    for (let k = 0; k < intCnt; k++) {
      const i = intIdx[k];
      sumT += tempArr[i];
      sumQ += humArr[i];
    }
    const avgT = intCnt > 0 ? sumT / intCnt : this.env.initialRoomTemp;
    const avgQ = intCnt > 0 ? sumQ / intCnt : 8;

    // 2. Apply thermal sources, moisture sources, window heat transfer, exterior wall heat loss
    this.applyThermalAndMoistureSources(dt, outT, outQ);

    // 3. Apply Boussinesq buoyancy force (warm & humid air rises, cold air sinks)
    const buoyancyScale = -((9.81 / CELL_SIZE_M) * 0.68 * dt) / (avgT + 273.15);
    const vArr = this.v;
    for (let k = 0; k < intCnt; k++) {
      const i = intIdx[k];
      const dT = tempArr[i] - avgT;
      // Virtual temperature effect: water vapor (M=18) is lighter than dry air (M=29)
      const dQVirtual = (humArr[i] - avgQ) * 0.14;
      vArr[i] += buoyancyScale * (dT + dQVirtual);
    }

    // 4. Two-pass ventilation, Bernoulli stack-effect & wood stove combustion mass-sink
    this.applyVentilationAndDraftForces(dt, avgT, outT, outQ);

    // 5. Subtle vorticity confinement to preserve natural thermal eddies
    this.applyVorticityConfinement(dt, 0.22);

    // 6. Enforce solid boundary velocities & project velocity field (SOR Poisson solver)
    this.enforceBoundaries();
    this.project(28);

    // 7. Semi-Lagrangian velocity self-advection + viscous damping
    this.advectVelocity(dt);
    this.enforceBoundaries();
    this.project(20);

    // 8. Advect and diffuse Temperature & Absolute Humidity scalars (buffer-swapped, zero double copy)
    this.advectScalar(this.temp, this.tempTmp, dt, false);
    let swap = this.temp;
    this.temp = this.tempTmp;
    this.tempTmp = swap;

    this.advectScalar(this.absHum, this.absHumTmp, dt, true);
    swap = this.absHum;
    this.absHum = this.absHumTmp;
    this.absHumTmp = swap;

    this.diffuseScalar(this.temp, this.tempTmp, dt * 0.28);
    swap = this.temp;
    this.temp = this.tempTmp;
    this.tempTmp = swap;

    this.diffuseScalar(this.absHum, this.absHumTmp, dt * 0.22);
    swap = this.absHum;
    this.absHum = this.absHumTmp;
    this.absHumTmp = swap;

    // 9. Condensation / Dew-point check
    this.updateCondensation(dt);

    // 10. Advance Lagrangian streamline tracer particles (matching exact dt)
    this.stepParticles(dt);

    // 11. Sample time-series history every 2 physical seconds
    if (this.simTimeSec - this.lastHistorySample >= 2) {
      this.lastHistorySample = this.simTimeSec;
      this.recordHistorySample();
    }
  }

  private applyThermalAndMoistureSources(dt: number, outT: number, outQ: number): void {
    // 1. Coupled solid-wall conduction, outdoor/ground cooling, IR radiation & two-way wall-air convection
    this.stepSolidThermalAndIR(dt, outT);

    // Element thermal, aerodynamic & moisture exchanges
    for (const el of this.elements) {
      if (el.kind === 'radiator') {
        // Narrow side-profile convector radiator:
        // Fin channels damp cross-flow and block downward cold penetration even at narrow depth (w = 2).
        // Heat transfer scales cleanly with powerWatts (no premature saturation at low wattage!),
        // while targetTemp sets the maximum water/surface temperature ceiling.
        const horizDrag = Math.exp((el.enabled ? -11 : -3.5) * dt);
        const downDrag = Math.exp((el.enabled ? -22 : -4.0) * dt);
        const powerRatio = Math.max(0.2, el.powerWatts / 1500);
        const finRate = Math.pow(powerRatio, 1.15) * 1.45;

        for (let dy = 0; dy < el.h; dy++) {
          for (let dx = 0; dx < el.w; dx++) {
            const gx = Math.max(WALL_THICKNESS, Math.min(this.nx - WALL_THICKNESS - 1, el.x + dx));
            const gy = Math.max(WALL_THICKNESS, Math.min(this.ny - WALL_THICKNESS - 1, el.y + dy));
            const i = this.idx(gx, gy);
            if (this.cellType[i] !== CELL_AIR) continue;

            // Vertical convection fins guide air vertically and resist downward cold punch-through
            this.u[i] *= horizDrag;
            if (this.v[i] > 0) {
              this.v[i] *= downDrag;
            }

            if (el.enabled) {
              this.temp[i] += (el.targetTemp - this.temp[i]) * Math.min(0.88, finRate * dt);
            }
          }
        }

        // Front-panel infrared radiation & 3D plume entrainment (scales linearly with powerWatts)
        if (el.enabled) {
          const wallOnLeft =
            el.x <= WALL_THICKNESS ||
            this.cellType[this.idx(Math.max(0, el.x - 1), Math.min(this.ny - 1, el.y + 2))] === CELL_WALL;
          const wallOnRight =
            el.x + el.w >= this.nx - WALL_THICKNESS ||
            this.cellType[this.idx(Math.min(this.nx - 1, el.x + el.w), Math.min(this.ny - 1, el.y + 2))] ===
              CELL_WALL;

          const sides: Array<{ dir: number; weight: number }> = [];
          if (wallOnLeft && !wallOnRight) sides.push({ dir: 1, weight: 1.0 });
          else if (wallOnRight && !wallOnLeft) sides.push({ dir: -1, weight: 1.0 });
          else {
            sides.push({ dir: -1, weight: 0.6 });
            sides.push({ dir: 1, weight: 0.6 });
          }

          for (const side of sides) {
            const baseX = side.dir > 0 ? el.x + el.w : el.x - 1;
            for (let dist = 0; dist < 2; dist++) {
              const rx = baseX + side.dir * dist;
              if (rx < WALL_THICKNESS || rx >= this.nx - WALL_THICKNESS) continue;
              const radRate = (dist === 0 ? 0.56 : 0.2) * powerRatio * side.weight;
              for (let dy = 0; dy < el.h; dy++) {
                const gy = Math.max(WALL_THICKNESS, Math.min(this.ny - WALL_THICKNESS - 1, el.y + dy));
                const ri = this.idx(rx, gy);
                if (this.cellType[ri] !== CELL_AIR) continue;
                this.temp[ri] += (el.targetTemp - this.temp[ri]) * Math.min(0.65, radRate * dt);
              }
            }
          }
        }
        continue;
      }

      if (!el.enabled) continue;

      if (el.kind === 'window') {
        const winMode = getWindowOpenMode(el);
        // Iterate 1D along the inner glazing face (no 2x wall-thickness double counting)
        const uCoeff =
          el.insulation === 'single' ? 1.85 : el.insulation === 'double' ? 1.05 : 0.52;
        const span = el.wallSide === 'top' ? el.w : el.h;
        const openPad = span >= 5 ? 1 : 0;

        for (let s = 0; s < span; s++) {
          // When window is opened for airing, open sash cells exchange directly via Bernoulli vent pass
          if (winMode === 'open' && s >= openPad && s < span - openPad) continue;

          const ax =
            el.wallSide === 'left'
              ? WALL_THICKNESS
              : el.wallSide === 'right'
              ? this.nx - WALL_THICKNESS - 1
              : Math.max(WALL_THICKNESS, Math.min(this.nx - WALL_THICKNESS - 1, el.x + s));
          const ay =
            el.wallSide === 'top'
              ? WALL_THICKNESS
              : Math.max(WALL_THICKNESS, Math.min(this.ny - WALL_THICKNESS - 1, el.y + s));

          const ai = this.idx(ax, ay);
          if (this.cellType[ai] !== CELL_AIR) continue;

          // Inner & outer glazing surface temperatures (with realistic IR warming from stove/radiator)
          const glassFraction =
            el.insulation === 'single' ? 0.76 : el.insulation === 'double' ? 0.6 : 0.42;
          const inWinX =
            el.wallSide === 'left'
              ? WALL_THICKNESS - 1
              : el.wallSide === 'right'
              ? this.nx - WALL_THICKNESS
              : ax;
          const inWinY = el.wallSide === 'top' ? WALL_THICKNESS - 1 : ay;
          const outWinX =
            el.wallSide === 'left' ? 0 : el.wallSide === 'right' ? this.nx - 1 : ax;
          const outWinY = el.wallSide === 'top' ? 0 : ay;

          const inWinIdx = this.idx(inWinX, inWinY);
          const outWinIdx = this.idx(outWinX, outWinY);
          const irGlassBoost =
            this.irFluxWm2[inWinIdx] * 0.045 + this.solarFluxWm2[inWinIdx] * 0.042;
          const targetGlassT =
            outT * glassFraction + this.temp[ai] * (1 - glassFraction) + irGlassBoost;
          const prevGlassT = this.temp[inWinIdx];
          const glassSurfaceT = prevGlassT + (targetGlassT - prevGlassT) * Math.min(0.65, dt * 1.4);
          this.temp[inWinIdx] = glassSurfaceT;
          this.temp[outWinIdx] =
            this.temp[outWinIdx] +
            (outT * 0.85 + glassSurfaceT * 0.15 - this.temp[outWinIdx]) * Math.min(0.75, dt * 2.0);

          this.temp[ai] += (glassSurfaceT - this.temp[ai]) * Math.min(0.9, uCoeff * dt);

          // Micro-ventilation infiltration at top/bottom (or left/right for skylight) edge
          if (winMode === 'micro' && (s === 0 || s === span - 1)) {
            const infRate = Math.min(0.75, 1.1 * dt);
            this.temp[ai] += (outT - this.temp[ai]) * infRate;
            this.absHum[ai] += (outQ - this.absHum[ai]) * infRate;

            const dT = this.temp[ai] - outT;
            const speed =
              0.62 *
              Math.sqrt(2 * 9.81 * 0.15 * (Math.abs(dT) / Math.max(220, this.temp[ai] + 273.15))) *
              CELLS_PER_METER;
            if (el.wallSide === 'left') {
              this.u[ai] += Math.sign(dT) * (s === span - 1 ? 1 : -0.6) * speed * dt * 4;
            } else if (el.wallSide === 'right') {
              this.u[ai] -= Math.sign(dT) * (s === span - 1 ? 1 : -0.6) * speed * dt * 4;
            } else if (el.wallSide === 'top' && dT > 0) {
              this.v[ai] -= speed * 0.5 * dt * 4;
            }
          }
        }

        // Physical windowsill deflection at bottom of side windows (12.5 cm sill lip):
        // redirects falling cold window sheet horizontally inward to meet the radiator's thermal curtain
        if ((el.wallSide === 'left' || el.wallSide === 'right') && winMode !== 'open') {
          const sillY = Math.min(this.ny - WALL_THICKNESS - 1, el.y + el.h - 1);
          const inDir = el.wallSide === 'left' ? 1 : -1;
          const startX = el.wallSide === 'left' ? WALL_THICKNESS : this.nx - WALL_THICKNESS - 1;
          for (let step = 0; step < 2; step++) {
            const sx = startX + inDir * step;
            const si = this.idx(sx, sillY);
            if (this.cellType[si] === CELL_AIR && this.v[si] > 0) {
              const deflected = this.v[si] * 0.72;
              this.u[si] += inDir * deflected * Math.min(1, dt * 16);
              this.v[si] *= Math.exp(-16 * dt);
            }
          }
        }
      } else if (el.kind === 'stove') {
        // Keep stove body & steel flue cells at realistic operating surface temperatures
        for (let dy = 0; dy < el.h; dy++) {
          for (let dx = 0; dx < el.w; dx++) {
            const gx = Math.max(WALL_THICKNESS, Math.min(this.nx - WALL_THICKNESS - 1, el.x + dx));
            const gy = Math.max(WALL_THICKNESS, Math.min(this.ny - WALL_THICKNESS - 1, el.y + dy));
            const si = this.idx(gx, gy);
            this.temp[si] += (el.surfaceTemp - this.temp[si]) * Math.min(0.5, dt * 1.2);
          }
        }

        // Wood stove convective + near-field heat emission calibrated to powerWatts without saturation
        // (lower ash-pan intake cells stay unheated so cool floor air draws smoothly into combustion intake;
        //  far-field radiative heating is handled directly on walls/floor/partitions via Stefan-Boltzmann IR!)
        const powerRatio = Math.max(0.25, el.powerWatts / 4000);
        const heatScale = Math.pow(powerRatio, 1.15) * 1.38;
        const maxHeatY = el.y + el.h - 2;

        // Primary boundary layer (1 cell around top & upper/mid sides) + outer near-field ring (2 cells)
        for (let gy = el.y - 2; gy <= maxHeatY; gy++) {
          for (let gx = el.x - 2; gx <= el.x + el.w + 1; gx++) {
            if (
              gx < WALL_THICKNESS ||
              gx >= this.nx - WALL_THICKNESS ||
              gy < WALL_THICKNESS ||
              gy >= this.ny - WALL_THICKNESS
            ) {
              continue;
            }
            const i = this.idx(gx, gy);
            if (this.cellType[i] !== CELL_AIR) continue;

            const isInner =
              gx >= el.x - 1 && gx <= el.x + el.w && gy >= el.y - 1 && gy <= maxHeatY;
            if (isInner) {
              const plateBoost = gy === el.y - 1 ? 1.4 : 0.85;
              this.temp[i] +=
                (el.surfaceTemp - this.temp[i]) * Math.min(0.85, heatScale * plateBoost * dt);
            } else {
              const radBoost = gy === el.y - 2 ? 0.34 : 0.22;
              this.temp[i] +=
                (el.surfaceTemp - this.temp[i]) * Math.min(0.4, heatScale * radBoost * dt);
            }
          }
        }

        // Vertical steel flue pipe convective heating (only when vertical flue is enabled; permeable to airflow!)
        if (el.hasFlue !== false) {
          const pipeX = Math.max(
            WALL_THICKNESS,
            Math.min(this.nx - WALL_THICKNESS - 1, el.x + Math.floor(el.w / 2))
          );
          const flueTemp = el.surfaceTemp * 0.68;
          const flueRate = 0.56 * powerRatio;
          for (let gy = WALL_THICKNESS; gy < el.y; gy++) {
            const pi = this.idx(pipeX, gy);
            if (this.cellType[pi] === CELL_AIR) {
              this.temp[pi] += (flueTemp - this.temp[pi]) * Math.min(0.65, flueRate * dt);
            }
            for (const side of [-1, 1]) {
              const ax = pipeX + side;
              if (ax >= WALL_THICKNESS && ax < this.nx - WALL_THICKNESS) {
                const i = this.idx(ax, gy);
                if (this.cellType[i] === CELL_AIR) {
                  this.temp[i] += (flueTemp - this.temp[i]) * Math.min(0.45, flueRate * 0.45 * dt);
                }
              }
            }
          }
        }
      } else if (el.kind === 'moisture') {
        // Realistic hot shower: smooth Gaussian conical droplet stream + warm splash tray.
        // No rectangular bounding-box fill — moisture evaporates only where water droplets and
        // tray splash exist, then natural buoyancy & convection carry curling steam plumes outward!
        const vaporTarget = saturationVaporDensity(el.waterTemp) * 0.97;
        const intensityFrac = el.intensity / 100;
        const centerX = el.x + (el.w - 1) * 0.5;

        for (let dy = 0; dy < el.h; dy++) {
          const yFrac = el.h > 1 ? dy / (el.h - 1) : 0.5; // 0 at showerhead, 1 at floor tray
          // Smooth fade-in just below showerhead (no hard flat top edge)
          const topFade = Math.min(1, yFrac / 0.14);
          if (topFade <= 0.02) continue;

          // Gaussian spray half-width widens smoothly from narrow showerhead jet to tray splash
          const sigma = 0.85 + yFrac * Math.max(1.2, el.w * 0.27);
          const splashBoost = yFrac > 0.82 ? 1.0 + ((yFrac - 0.82) / 0.18) * 1.15 : 1.0;

          // Scan wide enough for smooth Gaussian tails (no abrupt clipping at box edges)
          const scanHalf = Math.ceil(sigma * 2.4);
          const minGx = Math.max(WALL_THICKNESS, Math.floor(centerX - scanHalf));
          const maxGx = Math.min(this.nx - WALL_THICKNESS - 1, Math.ceil(centerX + scanHalf));
          const gy = Math.max(WALL_THICKNESS, Math.min(this.ny - WALL_THICKNESS - 1, el.y + dy));

          for (let gx = minGx; gx <= maxGx; gx++) {
            const i = this.idx(gx, gy);
            if (this.cellType[i] !== CELL_AIR) continue;

            const dist = Math.abs(gx - centerX);
            const norm = dist / sigma;
            const w = topFade * Math.exp(-0.5 * norm * norm);
            if (w < 0.04) continue;

            // Matched convective heating & evaporation along the falling droplet cone + tray splash
            const baseRate = intensityFrac * w * (0.95 + 0.8 * yFrac) * splashBoost;
            this.temp[i] += (el.waterTemp - this.temp[i]) * Math.min(0.65, baseRate * 0.52 * dt);
            this.absHum[i] += (vaporTarget - this.absHum[i]) * Math.min(0.65, baseRate * 0.44 * dt);

            if (yFrac < 0.85) {
              // Falling droplets gently entrain air downward inside the narrow spray core
              if (w > 0.28) {
                this.v[i] += intensityFrac * w * 5.2 * dt;
              }
            } else {
              // Splash zone above shower tray: deflects warm mist outward to rise buoyantly around cone
              const outSign = gx < centerX ? -1 : gx > centerX ? 1 : 0;
              this.u[i] += outSign * intensityFrac * w * 5.5 * dt;
              this.v[i] *= Math.exp(-8 * dt);
            }
          }
        }
      }
    }
  }

  private applyVentilationAndDraftForces(
    dt: number,
    avgT: number,
    outT: number,
    outQ: number
  ): void {
    this.massSink.fill(0);
    this.activeExhaustFlow = 0;
    this.activeSupplyFlow = 0;

    // PASS 1 (order-independent): Gather neutral pressure plane & total active exhaust/supply/stove flows
    let passiveYSum = 0;
    let passiveWeight = 0;
    const sealFactor = this.openExteriorAperture > 0 ? 1.0 : 0.22;

    for (const el of this.elements) {
      if (!el.enabled) continue;

      if (el.kind === 'stove' && el.chimneyDraft > 0) {
        // Real wood stove combustion extraction (~0..65 m³/h), scaled into 2D grid volumetric flux
        const draftFlow = (el.chimneyDraft / 100) * 14.0 * sealFactor;
        this.activeExhaustFlow += draftFlow;
      } else if (el.kind === 'window' && getWindowOpenMode(el) === 'open') {
        const span = el.wallSide === 'top' ? el.w : el.h;
        const pad = span >= 5 ? 1 : 0;
        const openSpan = Math.max(1, span - pad * 2);
        passiveYSum += (el.y + (el.h - 1) / 2) * openSpan;
        passiveWeight += openSpan;
      } else if (el.kind === 'vent' && el.placement !== 'interior') {
        const span = el.placement === 'exterior-top' ? el.w : el.h;
        const speedCells = el.flowStrength * CELLS_PER_METER;
        if (el.mode === 'passive') {
          passiveYSum += (el.y + (el.h - 1) / 2) * span;
          passiveWeight += span;
        } else if (el.mode === 'exhaust') {
          this.activeExhaustFlow += speedCells * sealFactor * span;
        } else if (el.mode === 'supply') {
          this.activeSupplyFlow += speedCells * span;
        }
      }
    }

    const globalNeutralY = passiveWeight > 0 ? passiveYSum / passiveWeight : this.ny * 0.5;
    const netMakeupNeed = this.activeExhaustFlow - this.activeSupplyFlow; // positive => room under negative pressure

    // PASS 2: Apply stove mass-sink, open-window airing exchange, fans, supply breathers & passive vents
    for (const el of this.elements) {
      if (!el.enabled) continue;

      if (el.kind === 'window' && getWindowOpenMode(el) === 'open') {
        const isLeft = el.wallSide === 'left';
        const isRight = el.wallSide === 'right';
        const isTop = el.wallSide === 'top';
        const span = isTop ? el.w : el.h;
        const pad = span >= 5 ? 1 : 0;
        const openSpan = Math.max(1, span - pad * 2);

        // Sample local indoor temperature near the open window
        let localInT = avgT;
        let sampleCount = 0;
        let sampleSum = 0;
        for (let s = pad; s < span - pad; s++) {
          const sx = isLeft
            ? WALL_THICKNESS + 1
            : isRight
            ? this.nx - WALL_THICKNESS - 2
            : Math.min(this.nx - WALL_THICKNESS - 1, Math.max(WALL_THICKNESS, el.x + s));
          const sy = isTop
            ? WALL_THICKNESS + 1
            : Math.min(this.ny - WALL_THICKNESS - 1, Math.max(WALL_THICKNESS, el.y + s));
          const si = this.idx(sx, sy);
          if (this.cellType[si] === CELL_AIR) {
            sampleSum += this.temp[si];
            sampleCount++;
          }
        }
        if (sampleCount > 0) localInT = sampleSum / sampleCount;

        // Tilted/opened window Bernoulli stack exchange (Cd_eff ≈ 0.42 for tilted airing sash)
        const Cd = 0.42;
        const tempDiff = localInT - outT;
        const meanTK = Math.max(220, 0.5 * (localInT + outT) + 273.15);
        const winMidY = el.y + (el.h - 1) / 2;
        const refY = passiveWeight > openSpan + 1 ? globalNeutralY : winMidY;
        const makeupVelCells =
          this.openExteriorAperture > 0
            ? Math.max(-12, Math.min(14, netMakeupNeed / this.openExteriorAperture))
            : 0;

        for (let dy = 0; dy < el.h; dy++) {
          for (let dx = 0; dx < el.w; dx++) {
            const sPos = isTop ? dx : dy;
            if (sPos < pad || sPos >= span - pad) continue;
            const gx = el.x + dx;
            const gy = el.y + dy;
            const i = this.idx(gx, gy);

            if (isLeft || isRight) {
              const inwardSign = isLeft ? 1 : -1;
              const dyMeters = (gy - refY) * CELL_SIZE_M;
              const pressureSign = Math.sign(tempDiff * dyMeters);
              const stackSpeedMs =
                Cd * Math.sqrt(2 * 9.81 * Math.abs(dyMeters) * (Math.abs(tempDiff) / meanTK));
              const stackVelCells = pressureSign * stackSpeedMs * CELLS_PER_METER;
              const targetInward = stackVelCells + makeupVelCells;
              this.u[i] = this.u[i] * 0.58 + inwardSign * targetInward * 0.42;

              const flowingIn = this.u[i] * inwardSign > 0.08;
              const ax = isLeft ? WALL_THICKNESS : this.nx - WALL_THICKNESS - 1;
              const ai = this.idx(ax, gy);
              const isInnerFace = (isLeft && dx === el.w - 1) || (isRight && dx === 0);

              if (isInnerFace && this.cellType[ai] === CELL_AIR) {
                const velBlend = Math.min(0.45, dt * 7.5);
                this.u[ai] += (this.u[i] - this.u[ai]) * velBlend;
              }

              if (flowingIn) {
                this.temp[i] = outT;
                this.absHum[i] = outQ;
                if (isInnerFace && this.cellType[ai] === CELL_AIR) {
                  const blend = Math.min(0.65, dt * 9.0);
                  this.temp[ai] += (outT - this.temp[ai]) * blend;
                  this.absHum[ai] += (outQ - this.absHum[ai]) * blend;
                }
              } else {
                this.temp[i] = this.temp[ai];
                this.absHum[i] = this.absHum[ai];
              }
            } else if (isTop) {
              const stackH = Math.max(0.5, (refY - gy) * CELL_SIZE_M);
              const stackSpeedMs =
                Cd * Math.sqrt(2 * 9.81 * stackH * (Math.abs(tempDiff) / meanTK));
              const targetDownward =
                -Math.sign(tempDiff) * stackSpeedMs * CELLS_PER_METER + makeupVelCells;
              this.v[i] = this.v[i] * 0.62 + targetDownward * 0.38;

              const ai = this.idx(gx, WALL_THICKNESS);
              const isInnerFace = dy === el.h - 1;
              if (isInnerFace && this.cellType[ai] === CELL_AIR) {
                const velBlend = Math.min(0.45, dt * 7.5);
                this.v[ai] += (this.v[i] - this.v[ai]) * velBlend;
              }
              if (this.v[i] > 0.08) {
                this.temp[i] = outT;
                this.absHum[i] = outQ;
                if (isInnerFace && this.cellType[ai] === CELL_AIR) {
                  const blend = Math.min(0.6, dt * 8.0);
                  this.temp[ai] += (outT - this.temp[ai]) * blend;
                  this.absHum[ai] += (outQ - this.absHum[ai]) * blend;
                }
              } else {
                this.temp[i] = this.temp[ai];
                this.absHum[i] = this.absHum[ai];
              }
            }
          }
        }
        continue;
      }

      if (el.kind === 'stove' && el.chimneyDraft > 0) {
        // Stamp genuine volumetric mass sink at the ash-pan air intake cells beside stove base
        const totalSink = (el.chimneyDraft / 100) * 14.0 * sealFactor;
        const baseY = Math.min(this.ny - WALL_THICKNESS - 1, el.y + el.h - 1);
        const intakeCoords: Array<[number, number]> = [
          [el.x - 1, baseY],
          [el.x - 1, Math.max(WALL_THICKNESS, baseY - 1)],
          [el.x + el.w, baseY],
          [el.x + el.w, Math.max(WALL_THICKNESS, baseY - 1)],
        ];
        const validCells: number[] = [];
        for (const [cx, cy] of intakeCoords) {
          if (
            cx >= WALL_THICKNESS &&
            cx < this.nx - WALL_THICKNESS &&
            cy >= WALL_THICKNESS &&
            cy < this.ny - WALL_THICKNESS
          ) {
            const ci = this.idx(cx, cy);
            if (this.cellType[ci] === CELL_AIR) validCells.push(ci);
          }
        }
        if (validCells.length > 0) {
          const perCellSink = totalSink / validCells.length;
          for (const ci of validCells) {
            this.massSink[ci] += perCellSink;
          }
        }
        continue;
      }

      if (el.kind !== 'vent') continue;

      const vEl = el as VentElement;
      const speedCells = vEl.flowStrength * CELLS_PER_METER;

      if (vEl.placement === 'interior') {
        if (vEl.mode === 'passive') continue;
        const dirSignX = vEl.direction === 'right' ? 1 : vEl.direction === 'left' ? -1 : 0;
        const dirSignY = vEl.direction === 'down' ? 1 : vEl.direction === 'up' ? -1 : 0;
        const modeFlip = vEl.mode === 'supply' ? -1 : 1;

        for (let dy = 0; dy < vEl.h; dy++) {
          for (let dx = 0; dx < vEl.w; dx++) {
            const gx = Math.max(WALL_THICKNESS, Math.min(this.nx - WALL_THICKNESS - 1, vEl.x + dx));
            const gy = Math.max(WALL_THICKNESS, Math.min(this.ny - WALL_THICKNESS - 1, vEl.y + dy));
            const i = this.idx(gx, gy);
            if (dirSignX !== 0) {
              this.u[i] = this.u[i] * 0.4 + dirSignX * modeFlip * speedCells * 0.6;
            }
            if (dirSignY !== 0) {
              this.v[i] = this.v[i] * 0.4 + dirSignY * modeFlip * speedCells * 0.6;
            }
          }
        }
        continue;
      }

      const isLeft = vEl.placement === 'exterior-left';
      const isRight = vEl.placement === 'exterior-right';
      const isTop = vEl.placement === 'exterior-top';

      // Sample local indoor temperature next to this exterior opening
      let localInT = avgT;
      let sampleCount = 0;
      let sampleSum = 0;
      const sampleSpan = isTop ? vEl.w : vEl.h;
      for (let s = 0; s < sampleSpan; s++) {
        const sx = isLeft
          ? WALL_THICKNESS + 1
          : isRight
          ? this.nx - WALL_THICKNESS - 2
          : Math.min(this.nx - WALL_THICKNESS - 1, Math.max(WALL_THICKNESS, vEl.x + s));
        const sy = isTop
          ? WALL_THICKNESS + 1
          : Math.min(this.ny - WALL_THICKNESS - 1, Math.max(WALL_THICKNESS, vEl.y + s));
        const si = this.idx(sx, sy);
        if (this.cellType[si] === CELL_AIR) {
          sampleSum += this.temp[si];
          sampleCount++;
        }
      }
      if (sampleCount > 0) localInT = sampleSum / sampleCount;

      if (vEl.mode === 'exhaust') {
        const effSpeed = speedCells * sealFactor;
        for (let dy = 0; dy < vEl.h; dy++) {
          for (let dx = 0; dx < vEl.w; dx++) {
            const gx = vEl.x + dx;
            const gy = vEl.y + dy;
            const i = this.idx(gx, gy);
            if (isLeft) this.u[i] = -effSpeed;
            else if (isRight) this.u[i] = effSpeed;
            else if (isTop) this.v[i] = -effSpeed;

            // Keep scalar value synced with exiting indoor air
            const ax = isLeft ? WALL_THICKNESS : isRight ? this.nx - WALL_THICKNESS - 1 : gx;
            const ay = isTop ? WALL_THICKNESS : gy;
            const ai = this.idx(ax, ay);
            if (this.cellType[ai] === CELL_AIR) {
              this.temp[i] = this.temp[ai];
              this.absHum[i] = this.absHum[ai];
            }
          }
        }
      } else if (vEl.mode === 'supply') {
        // Active supply breather: respects preheatTemp cleanly!
        const inTemp = vEl.preheatTemp !== null ? vEl.preheatTemp : outT;
        for (let dy = 0; dy < vEl.h; dy++) {
          for (let dx = 0; dx < vEl.w; dx++) {
            const gx = vEl.x + dx;
            const gy = vEl.y + dy;
            const i = this.idx(gx, gy);
            this.temp[i] = inTemp;
            this.absHum[i] = outQ;
            if (isLeft) this.u[i] = speedCells;
            else if (isRight) this.u[i] = -speedCells;
            else if (isTop) this.v[i] = speedCells;

            // Apply scalar mixing once on inner face only
            const isInnerFace =
              (isLeft && dx === vEl.w - 1) ||
              (isRight && dx === 0) ||
              (isTop && dy === vEl.h - 1);
            if (isInnerFace) {
              const ax = isLeft ? WALL_THICKNESS : isRight ? this.nx - WALL_THICKNESS - 1 : gx;
              const ay = isTop ? WALL_THICKNESS : gy;
              const ai = this.idx(ax, ay);
              if (this.cellType[ai] === CELL_AIR) {
                const mix = Math.min(0.7, dt * 10);
                this.temp[ai] += (inTemp - this.temp[ai]) * mix;
                this.absHum[ai] += (outQ - this.absHum[ai]) * mix;
              }
            }
          }
        }
      } else {
        // PASSIVE EXTERIOR OPENING: Orifice Bernoulli Stack-Effect Law!
        // v = Cd * sign(ΔP) * sqrt(2 * g * |Δy| * |ΔT| / T_mean), Cd = 0.62
        const Cd = 0.62;
        const tempDiff = localInT - outT; // >0 in winter, <0 in summer
        const meanTK = Math.max(220, 0.5 * (localInT + outT) + 273.15);
        const holeMidY = vEl.y + (vEl.h - 1) / 2;
        const refY = passiveWeight > vEl.h ? globalNeutralY : holeMidY;

        // Uniform makeup velocity induced across passive openings by active exhaust/stove minus supply
        const makeupVelCells =
          this.openExteriorAperture > 0
            ? Math.max(-12, Math.min(14, netMakeupNeed / this.openExteriorAperture))
            : 0;

        for (let dy = 0; dy < vEl.h; dy++) {
          for (let dx = 0; dx < vEl.w; dx++) {
            const gx = vEl.x + dx;
            const gy = vEl.y + dy;
            const i = this.idx(gx, gy);

            if (isLeft || isRight) {
              const inwardSign = isLeft ? 1 : -1;
              // Vertical distance from neutral plane in meters (+ below neutral plane, - above)
              let dyMeters = (gy - refY) * CELL_SIZE_M;
              if (vEl.h === 1 && passiveWeight <= 1) {
                // Single small opening: evaluate at half-radius so winter infiltration / summer exchange is symmetric
                dyMeters = 0.35 * CELL_SIZE_M;
              }

              // Pressure sign: winter (+dT) & below neutral (+dy) => inward (+); above neutral => outward (-)
              // Summer (-dT) & above neutral (-dy) => inward (+); below neutral => outward (-)
              const pressureSign = Math.sign(tempDiff * dyMeters);
              const stackSpeedMs =
                Cd * Math.sqrt(2 * 9.81 * Math.abs(dyMeters) * (Math.abs(tempDiff) / meanTK));
              const stackVelCells = pressureSign * stackSpeedMs * CELLS_PER_METER;

              const targetInward = stackVelCells + makeupVelCells;
              this.u[i] = this.u[i] * 0.6 + inwardSign * targetInward * 0.4;

              const flowingIn = this.u[i] * inwardSign > 0.1;
              const ax = isLeft ? WALL_THICKNESS : this.nx - WALL_THICKNESS - 1;
              const ai = this.idx(ax, gy);
              const isInnerFace = (isLeft && dx === vEl.w - 1) || (isRight && dx === 0);

              if (flowingIn) {
                this.temp[i] = outT;
                this.absHum[i] = outQ;
                if (isInnerFace && this.cellType[ai] === CELL_AIR) {
                  const blend = Math.min(0.6, dt * 8.5);
                  this.temp[ai] += (outT - this.temp[ai]) * blend;
                  this.absHum[ai] += (outQ - this.absHum[ai]) * blend;
                }
              } else {
                this.temp[i] = this.temp[ai];
                this.absHum[i] = this.absHum[ai];
              }
            } else if (isTop) {
              // Roof/ceiling passive shaft: stack height = distance from neutral plane (or half room height)
              const stackH = Math.max(0.5, (refY - gy) * CELL_SIZE_M);
              const stackSpeedMs =
                Cd * Math.sqrt(2 * 9.81 * stackH * (Math.abs(tempDiff) / meanTK));
              // Winter (tempDiff > 0) => warm air rises OUT (-v); Summer (tempDiff < 0) => warm air pushes slightly IN (+v)
              const targetDownward = -Math.sign(tempDiff) * stackSpeedMs * CELLS_PER_METER + makeupVelCells;
              this.v[i] = this.v[i] * 0.65 + targetDownward * 0.35;

              const ai = this.idx(gx, WALL_THICKNESS);
              const isInnerFace = dy === vEl.h - 1;
              if (this.v[i] > 0.1) {
                this.temp[i] = outT;
                this.absHum[i] = outQ;
                if (isInnerFace && this.cellType[ai] === CELL_AIR) {
                  const blend = Math.min(0.55, dt * 7);
                  this.temp[ai] += (outT - this.temp[ai]) * blend;
                  this.absHum[ai] += (outQ - this.absHum[ai]) * blend;
                }
              } else {
                this.temp[i] = this.temp[ai];
                this.absHum[i] = this.absHum[ai];
              }
            }
          }
        }
      }
    }
  }

  private applyVorticityConfinement(dt: number, eps: number): void {
    const nx = this.nx;
    const u = this.u;
    const v = this.v;
    const curl = this.curl;
    const airIdx = this.airIndices;
    const aCnt = this.airCount;
    const intIdx = this.interiorAirIndices;
    const intCnt = this.interiorAirCount;
    const epsDt = eps * dt;

    curl.fill(0);

    for (let k = 0; k < aCnt; k++) {
      const i = airIdx[k];
      curl[i] = (v[i + 1] - v[i - 1] - u[i + nx] + u[i - nx]) * 0.5;
    }

    for (let k = 0; k < intCnt; k++) {
      const i = intIdx[k];
      const dwDx = (Math.abs(curl[i + 1]) - Math.abs(curl[i - 1])) * 0.5;
      const dwDy = (Math.abs(curl[i + nx]) - Math.abs(curl[i - nx])) * 0.5;
      const invLen = 1 / (Math.sqrt(dwDx * dwDx + dwDy * dwDy) + 1e-5);
      const wScale = curl[i] * epsDt * invLen;
      u[i] += dwDy * wScale;
      v[i] -= dwDx * wScale;
    }
  }

  private enforceBoundaries(): void {
    const u = this.u;
    const v = this.v;
    const isFluid = this.isFluid;
    const maxV = 36; // 2.25 m/s max clamp

    for (let i = 0; i < N; i++) {
      if (isFluid[i] === 0) {
        u[i] = 0;
        v[i] = 0;
      } else {
        let ui = u[i];
        let vi = v[i];
        if (!Number.isFinite(ui)) ui = 0;
        else if (ui > maxV) ui = maxV;
        else if (ui < -maxV) ui = -maxV;
        if (!Number.isFinite(vi)) vi = 0;
        else if (vi > maxV) vi = maxV;
        else if (vi < -maxV) vi = -maxV;
        u[i] = ui;
        v[i] = vi;
      }
    }
  }

  /**
   * Incompressible velocity projection with precomputed-topology SOR Poisson solver:
   * - Solid walls & prescribed-velocity fans (EXHAUST/SUPPLY): Neumann pressure (dp/dn = 0)
   * - Passive exterior openings: Dirichlet atmospheric pressure (p = 0)
   * - Wood stove firebox intake cells: volumetric mass sink subtracted from divergence
   * - Early exit when max |Δp| < 1e-3 (mathematically identical convergence in fewer iterations)
   */
  private project(maxIterations: number): void {
    const nx = this.nx;
    const u = this.u;
    const v = this.v;
    const p = this.p;
    const div = this.div;
    const sink = this.massSink;
    const ct = this.cellType;
    const airIdx = this.airIndices;
    const aCnt = this.airCount;
    const nonAirIdx = this.nonAirIndices;
    const naCnt = this.nonAirCount;
    const redSpans = this.sorRedSpans;
    const redSpanLen = this.sorRedSpanLen;
    const blkSpans = this.sorBlackSpans;
    const blkSpanLen = this.sorBlackSpanLen;
    const intSpans = this.sorInteriorSpans;
    const intSpanLen = this.sorInteriorSpanLen;
    const redBnd = this.sorRedBoundaryIndices;
    const redBndCnt = this.sorRedBoundaryCount;
    const blkBnd = this.sorBlackBoundaryIndices;
    const blkBndCnt = this.sorBlackBoundaryCount;
    const sorBndIdx = this.sorBoundaryIndices;
    const sorBndCnt = this.sorBoundaryCount;
    const sMask = this.sorMask;
    const sInv = this.sorInvCount;
    const dMask = this.diffMask;

    // 1. Reset non-air divergence & passive Dirichlet p = 0
    for (let k = 0; k < naCnt; k++) {
      const i = nonAirIdx[k];
      div[i] = 0;
      if (ct[i] === CELL_VENT_PASSIVE) p[i] = 0;
    }

    // Compute velocity divergence in air cells (fast path when all 4 neighbors are non-solid)
    for (let k = 0; k < aCnt; k++) {
      const i = airIdx[k];
      const dm = dMask[i];
      if (dm === 15) {
        div[i] = -0.5 * (u[i + 1] - u[i - 1] + v[i + nx] - v[i - nx]) - sink[i];
      } else {
        const uR = dm & 2 ? u[i + 1] : 0;
        const uL = dm & 1 ? u[i - 1] : 0;
        const vD = dm & 8 ? v[i + nx] : 0;
        const vU = dm & 4 ? v[i - nx] : 0;
        div[i] = -0.5 * (uR - uL + vD - vU) - sink[i];
      }
    }

    // 2. Stride-2 Red-Black SOR over contiguous row spans (zero store-to-load hazard, ~3x faster!)
    const omega = 1.74;
    const om1 = 1 - omega;
    const om025 = omega * 0.25;

    for (let iter = 0; iter < maxIterations; iter++) {
      const checkResidual = iter >= 6 && (iter & 3) === 2;

      if (checkResidual) {
        let maxDelta = 0;
        // RED interior pass
        for (let s = 0; s < redSpanLen; s += 2) {
          const end = redSpans[s + 1];
          for (let i = redSpans[s]; i < end; i += 2) {
            const pOld = p[i];
            const pNext =
              pOld * om1 + (div[i] + p[i - 1] + p[i + 1] + p[i - nx] + p[i + nx]) * om025;
            const d = pNext > pOld ? pNext - pOld : pOld - pNext;
            if (d > maxDelta) maxDelta = d;
            p[i] = pNext;
          }
        }
        // RED boundary pass
        for (let k = 0; k < redBndCnt; k++) {
          const i = redBnd[k];
          const m = sMask[i];
          let sum = div[i];
          if (m & 1) sum += p[i - 1];
          if (m & 2) sum += p[i + 1];
          if (m & 4) sum += p[i - nx];
          if (m & 8) sum += p[i + nx];
          const pOld = p[i];
          const pNext = pOld * om1 + sum * sInv[i] * omega;
          const d = pNext > pOld ? pNext - pOld : pOld - pNext;
          if (d > maxDelta) maxDelta = d;
          p[i] = pNext;
        }
        // BLACK interior pass
        for (let s = 0; s < blkSpanLen; s += 2) {
          const end = blkSpans[s + 1];
          for (let i = blkSpans[s]; i < end; i += 2) {
            const pOld = p[i];
            const pNext =
              pOld * om1 + (div[i] + p[i - 1] + p[i + 1] + p[i - nx] + p[i + nx]) * om025;
            const d = pNext > pOld ? pNext - pOld : pOld - pNext;
            if (d > maxDelta) maxDelta = d;
            p[i] = pNext;
          }
        }
        // BLACK boundary pass
        for (let k = 0; k < blkBndCnt; k++) {
          const i = blkBnd[k];
          const m = sMask[i];
          let sum = div[i];
          if (m & 1) sum += p[i - 1];
          if (m & 2) sum += p[i + 1];
          if (m & 4) sum += p[i - nx];
          if (m & 8) sum += p[i + nx];
          const pOld = p[i];
          const pNext = pOld * om1 + sum * sInv[i] * omega;
          const d = pNext > pOld ? pNext - pOld : pOld - pNext;
          if (d > maxDelta) maxDelta = d;
          p[i] = pNext;
        }
        if (maxDelta < 1e-3) break;
      } else {
        // Unbranched fast Red-Black sweep
        for (let s = 0; s < redSpanLen; s += 2) {
          const end = redSpans[s + 1];
          for (let i = redSpans[s]; i < end; i += 2) {
            p[i] = p[i] * om1 + (div[i] + p[i - 1] + p[i + 1] + p[i - nx] + p[i + nx]) * om025;
          }
        }
        for (let k = 0; k < redBndCnt; k++) {
          const i = redBnd[k];
          const m = sMask[i];
          let sum = div[i];
          if (m & 1) sum += p[i - 1];
          if (m & 2) sum += p[i + 1];
          if (m & 4) sum += p[i - nx];
          if (m & 8) sum += p[i + nx];
          p[i] = p[i] * om1 + sum * sInv[i] * omega;
        }
        for (let s = 0; s < blkSpanLen; s += 2) {
          const end = blkSpans[s + 1];
          for (let i = blkSpans[s]; i < end; i += 2) {
            p[i] = p[i] * om1 + (div[i] + p[i - 1] + p[i + 1] + p[i - nx] + p[i + nx]) * om025;
          }
        }
        for (let k = 0; k < blkBndCnt; k++) {
          const i = blkBnd[k];
          const m = sMask[i];
          let sum = div[i];
          if (m & 1) sum += p[i - 1];
          if (m & 2) sum += p[i + 1];
          if (m & 4) sum += p[i - nx];
          if (m & 8) sum += p[i + nx];
          p[i] = p[i] * om1 + sum * sInv[i] * omega;
        }
      }
    }

    // Safety clamp & pressure gauge fix once after SOR completes
    if (this.passiveExteriorCellCount === 0) {
      const intIdx = this.interiorAirIndices;
      const intCnt = this.interiorAirCount;
      if (intCnt > 0) {
        let sumP = 0;
        for (let k = 0; k < intCnt; k++) {
          let pv = p[intIdx[k]];
          if (pv > 250) pv = 250;
          else if (pv < -250) pv = -250;
          p[intIdx[k]] = pv;
          sumP += pv;
        }
        const meanP = sumP / intCnt;
        for (let k = 0; k < intCnt; k++) {
          p[intIdx[k]] -= meanP;
        }
      }
    } else {
      for (let k = 0; k < aCnt; k++) {
        const i = airIdx[k];
        const pv = p[i];
        if (pv > 250) p[i] = 250;
        else if (pv < -250) p[i] = -250;
      }
    }

    // 3. Subtract pressure gradient from air velocities (contiguous interior spans + boundary)
    for (let s = 0; s < intSpanLen; s += 2) {
      const end = intSpans[s + 1];
      for (let i = intSpans[s]; i < end; i++) {
        u[i] -= 0.5 * (p[i + 1] - p[i - 1]);
        v[i] -= 0.5 * (p[i + nx] - p[i - nx]);
      }
    }
    for (let k = 0; k < sorBndCnt; k++) {
      const i = sorBndIdx[k];
      const pC = p[i];
      const ctL = ct[i - 1];
      const pL = ctL === CELL_AIR ? p[i - 1] : ctL === CELL_VENT_PASSIVE ? 0 : pC;

      const ctR = ct[i + 1];
      const pR = ctR === CELL_AIR ? p[i + 1] : ctR === CELL_VENT_PASSIVE ? 0 : pC;

      const ctU = ct[i - nx];
      const pU = ctU === CELL_AIR ? p[i - nx] : ctU === CELL_VENT_PASSIVE ? 0 : pC;

      const ctD = ct[i + nx];
      const pD = ctD === CELL_AIR ? p[i + nx] : ctD === CELL_VENT_PASSIVE ? 0 : pC;

      u[i] -= 0.5 * (pR - pL);
      v[i] -= 0.5 * (pD - pU);
    }
  }

  private sampleBilinear(field: Float32Array, x: number, y: number): number {
    const cx = x < 0.5 ? 0.5 : x > this.nx - 1.5 ? this.nx - 1.5 : x;
    const cy = y < 0.5 ? 0.5 : y > this.ny - 1.5 ? this.ny - 1.5 : y;
    const x0 = cx | 0;
    const y0 = cy | 0;
    const tx = cx - x0;
    const ty = cy - y0;

    const i00 = y0 * this.nx + x0;
    const i01 = i00 + this.nx;

    const top = field[i00] + (field[i00 + 1] - field[i00]) * tx;
    const bot = field[i01] + (field[i01 + 1] - field[i01]) * tx;
    return top + (bot - top) * ty;
  }

  private advectVelocity(dt: number): void {
    const nx = this.nx;
    const maxX = nx - 1.5;
    const maxY = this.ny - 1.5;
    const damping = 1 - Math.min(0.1, 0.28 * dt);
    const u = this.u;
    const v = this.v;
    const uOut = this.uTmp;
    const vOut = this.vTmp;
    const airIdx = this.airIndices;
    const aCnt = this.airCount;
    const nonAirIdx = this.nonAirIndices;
    const naCnt = this.nonAirCount;

    // Preserve only non-air boundary/vent cells (~10% of grid) before buffer swap
    for (let k = 0; k < naCnt; k++) {
      const i = nonAirIdx[k];
      uOut[i] = u[i];
      vOut[i] = v[i];
    }

    // Unified bilinear sample: compute weights once per cell for both u and v
    for (let k = 0; k < aCnt; k++) {
      const i = airIdx[k];
      const y = (i / nx) | 0;
      const x = i - y * nx;

      let cx = x - dt * u[i];
      let cy = y - dt * v[i];
      if (cx < 0.5) cx = 0.5;
      else if (cx > maxX) cx = maxX;
      if (cy < 0.5) cy = 0.5;
      else if (cy > maxY) cy = maxY;

      const x0 = cx | 0;
      const y0 = cy | 0;
      const tx = cx - x0;
      const ty = cy - y0;
      const i00 = y0 * nx + x0;
      const i01 = i00 + nx;

      const uTop = u[i00] + (u[i00 + 1] - u[i00]) * tx;
      const uBot = u[i01] + (u[i01 + 1] - u[i01]) * tx;
      uOut[i] = (uTop + (uBot - uTop) * ty) * damping;

      const vTop = v[i00] + (v[i00 + 1] - v[i00]) * tx;
      const vBot = v[i01] + (v[i01 + 1] - v[i01]) * tx;
      vOut[i] = (vTop + (vBot - vTop) * ty) * damping;
    }

    // Zero-copy buffer swap
    this.u = uOut;
    this.uTmp = u;
    this.v = vOut;
    this.vTmp = v;
  }

  private advectScalar(
    field: Float32Array,
    tmp: Float32Array,
    dt: number,
    isHumidity: boolean
  ): void {
    const nx = this.nx;
    const maxX = nx - 1.5;
    const maxY = this.ny - 1.5;
    const u = this.u;
    const v = this.v;
    const ct = this.cellType;
    const isFluid = this.isFluid;
    const airIdx = this.airIndices;
    const aCnt = this.airCount;
    const nonAirIdx = this.nonAirIndices;
    const naCnt = this.nonAirCount;
    const minVal = isHumidity ? 0.02 : -45;
    const maxVal = isHumidity ? 60 : 135;

    for (let k = 0; k < naCnt; k++) {
      const i = nonAirIdx[k];
      tmp[i] = field[i];
    }

    for (let k = 0; k < aCnt; k++) {
      const i = airIdx[k];
      const y = (i / nx) | 0;
      const x = i - y * nx;

      let backX = x - dt * u[i];
      let backY = y - dt * v[i];
      if (backX < 0.5) backX = 0.5;
      else if (backX > maxX) backX = maxX;
      if (backY < 0.5) backY = 0.5;
      else if (backY > maxY) backY = maxY;

      const bx = (backX + 0.5) | 0;
      const by = (backY + 0.5) | 0;
      const backIdx = by * nx + bx;

      let val: number;
      if (isFluid[backIdx] === 0) {
        val = field[i];
      } else {
        const backCt = ct[backIdx];
        if (backCt === CELL_VENT_PASSIVE || backCt === CELL_VENT_SUPPLY) {
          // Sample the exact boundary cell value (preserves supply preheatTemp and passive inflow/outflow!)
          val = field[backIdx];
        } else {
          const x0 = backX | 0;
          const y0 = backY | 0;
          const tx = backX - x0;
          const ty = backY - y0;
          const i00 = y0 * nx + x0;
          const i10 = i00 + 1;
          const i01 = i00 + nx;
          const i11 = i01 + 1;

          // Single bitwise check for all 4 stencil corners (>90% of grid)
          if (isFluid[i00] & isFluid[i10] & isFluid[i01] & isFluid[i11]) {
            const top = field[i00] + (field[i10] - field[i00]) * tx;
            const bot = field[i01] + (field[i11] - field[i01]) * tx;
            val = top + (bot - top) * ty;
          } else {
            // Neumann boundary fallback: never leak solid wall/stove/window temperatures into fluid advection
            const fi = field[i];
            const v00 = isFluid[i00] ? field[i00] : fi;
            const v10 = isFluid[i10] ? field[i10] : fi;
            const v01 = isFluid[i01] ? field[i01] : fi;
            const v11 = isFluid[i11] ? field[i11] : fi;
            const top = v00 + (v10 - v00) * tx;
            const bot = v01 + (v11 - v01) * tx;
            val = top + (bot - top) * ty;
          }
        }
      }

      tmp[i] = val < minVal ? minVal : val > maxVal ? maxVal : val;
    }
  }

  private diffuseScalar(field: Float32Array, tmp: Float32Array, alpha: number): void {
    const nx = this.nx;
    const k = alpha > 0.22 ? 0.22 : alpha;
    const airIdx = this.airIndices;
    const aCnt = this.airCount;
    const nonAirIdx = this.nonAirIndices;
    const naCnt = this.nonAirCount;
    const dMask = this.diffMask;
    const dInv = this.diffInvCount;

    for (let j = 0; j < naCnt; j++) {
      const i = nonAirIdx[j];
      tmp[i] = field[i];
    }

    for (let j = 0; j < aCnt; j++) {
      const i = airIdx[j];
      const m = dMask[i];
      const f = field[i];
      if (m === 15) {
        const avg = (field[i - 1] + field[i + 1] + field[i - nx] + field[i + nx]) * 0.25;
        tmp[i] = f + k * (avg - f);
      } else {
        const inv = dInv[i];
        if (inv === 0) {
          tmp[i] = f;
          continue;
        }
        let sum = 0;
        if (m & 1) sum += field[i - 1];
        if (m & 2) sum += field[i + 1];
        if (m & 4) sum += field[i - nx];
        if (m & 8) sum += field[i + nx];
        tmp[i] = f + k * (sum * inv - f);
      }
    }
  }

  /**
   * Recompute directional solar ray-tracing through all enabled windows (left, right, or roof)
   * whenever geometry, solar intensity, or solar angle changes. Zero per-step cost when unchanged.
   */
  syncSolarField(): void {
    const rawIntensity = this.env.solarIntensity ?? 0;
    const intensity = rawIntensity > 0 ? Math.min(900, rawIntensity) : 0;
    const angleDeg = Math.max(-75, Math.min(75, this.env.solarAngle ?? -40));

    if (
      this.lastSolarGeomVer === this.geometryVersion &&
      this.lastSolarIntensity === intensity &&
      this.lastSolarAngle === angleDeg
    ) {
      return;
    }

    this.lastSolarGeomVer = this.geometryVersion;
    this.lastSolarIntensity = intensity;
    this.lastSolarAngle = angleDeg;
    this.solarFluxWm2.fill(0);
    this.solarRays = [];
    this.solarExteriorSkinBoostLeft = 0;
    this.solarExteriorSkinBoostRight = 0;
    this.solarExteriorSkinBoostTop = 0;

    if (intensity < 1) return;

    // angleDeg < 0: sun on the left (rays travel down-right, rayDx > 0)
    // angleDeg = 0: sun at zenith (rays travel straight down, rayDx = 0, rayDy = 1)
    // angleDeg > 0: sun on the right (rays travel down-left, rayDx < 0)
    const rad = (angleDeg * Math.PI) / 180;
    const rayDx = -Math.sin(rad);
    const rayDy = Math.cos(rad);

    // Sol-air warming of sunlit exterior roof & wall surfaces
    if (rayDx > 0.05) this.solarExteriorSkinBoostLeft = intensity * rayDx * 0.016;
    if (rayDx < -0.05) this.solarExteriorSkinBoostRight = intensity * -rayDx * 0.016;
    this.solarExteriorSkinBoostTop = intensity * rayDy * 0.022;

    const nx = this.nx;
    const ny = this.ny;
    const ct = this.cellType;
    const solarFlux = this.solarFluxWm2;
    const SUB_RAYS = 4;
    let totalBouncedPower = 0;

    for (const el of this.elements) {
      if (!el.enabled || el.kind !== 'window') continue;

      // Cosine of angle between incoming sunlight and window inward normal
      const cosIncidence =
        el.wallSide === 'left' ? rayDx : el.wallSide === 'right' ? -rayDx : rayDy;
      if (cosIncidence <= 0.04) continue; // window is on the shaded wall

      const winMode = getWindowOpenMode(el);
      const isTop = el.wallSide === 'top';
      const span = isTop ? el.w : el.h;
      const openPad = span >= 5 ? 1 : 0;

      // Solar Heat Gain Coefficient (SHGC) and glazing absorptance by window type
      const baseShgc =
        el.insulation === 'single' ? 0.8 : el.insulation === 'double' ? 0.68 : 0.54;
      const baseGlassAbsorb =
        el.insulation === 'single' ? 0.07 : el.insulation === 'double' ? 0.11 : 0.14;

      const stepX = rayDx > 1e-6 ? 1 : rayDx < -1e-6 ? -1 : 0;
      const stepY = rayDy > 1e-6 ? 1 : rayDy < -1e-6 ? -1 : 0;
      const tDeltaX = stepX !== 0 ? Math.abs(1 / rayDx) : 1e9;
      const tDeltaY = stepY !== 0 ? Math.abs(1 / rayDy) : 1e9;

      for (let s = 0; s < span; s++) {
        const isOpenSash = winMode === 'open' && s >= openPad && s < span - openPad;
        const cellShgc = isOpenSash ? 0.96 : baseShgc;
        const glassAbsorb = isOpenSash ? 0 : baseGlassAbsorb;

        // Slight solar absorption warming of the closed window glass itself
        if (glassAbsorb > 0) {
          const inWinX =
            el.wallSide === 'left'
              ? WALL_THICKNESS - 1
              : el.wallSide === 'right'
              ? nx - WALL_THICKNESS
              : Math.max(WALL_THICKNESS, Math.min(nx - WALL_THICKNESS - 1, el.x + s));
          const inWinY = isTop
            ? WALL_THICKNESS - 1
            : Math.max(WALL_THICKNESS, Math.min(ny - WALL_THICKNESS - 1, el.y + s));
          solarFlux[this.idx(inWinX, inWinY)] += intensity * cosIncidence * glassAbsorb;
        }

        const transmittedWm2 = intensity * cellShgc * cosIncidence;

        for (let sub = 0; sub < SUB_RAYS; sub++) {
          const frac = (sub + 0.5) / SUB_RAYS;
          const x0 =
            el.wallSide === 'left'
              ? WALL_THICKNESS
              : el.wallSide === 'right'
              ? nx - WALL_THICKNESS
              : el.x + s + frac;
          const y0 = isTop ? WALL_THICKNESS : el.y + s + frac;

          // Exact 2D Amanatides-Woo DDA grid traversal (zero step-aliasing, exact surface hit coords)
          const eps = 1e-4;
          const sx = x0 + rayDx * eps;
          const sy = y0 + rayDy * eps;
          let gx = Math.floor(sx);
          let gy = Math.floor(sy);

          let tMaxX =
            stepX > 0
              ? (gx + 1 - sx) * tDeltaX
              : stepX < 0
              ? (sx - gx) * tDeltaX
              : 1e9;
          let tMaxY =
            stepY > 0
              ? (gy + 1 - sy) * tDeltaY
              : stepY < 0
              ? (sy - gy) * tDeltaY
              : 1e9;

          let hitX = x0;
          let hitY = y0;
          let hitIdx = -1;
          let hitOppositeWindow = false;
          let tCur = 0;

          for (let iter = 0; iter < 180; iter++) {
            if (gx < 0 || gx >= nx || gy < 0 || gy >= ny) break;
            const ci = gy * nx + gx;
            const c = ct[ci];
            if (c === CELL_WALL || c === CELL_STOVE || c === CELL_WINDOW) {
              hitX = sx + rayDx * tCur;
              hitY = sy + rayDy * tCur;
              hitIdx = ci;
              hitOppositeWindow = c === CELL_WINDOW;
              break;
            }
            if (tMaxX < tMaxY) {
              tCur = tMaxX;
              tMaxX += tDeltaX;
              gx += stepX;
            } else {
              tCur = tMaxY;
              tMaxY += tDeltaY;
              gy += stepY;
            }
          }

          if (hitIdx >= 0) {
            const hitCellType = ct[hitIdx];
            // Absorptance: typical floor/wall ~0.72, dark cast-iron stove ~0.85, opposite glass ~0.10
            const alpha = hitOppositeWindow
              ? 0.1
              : hitCellType === CELL_STOVE
              ? 0.85
              : 0.72;

            // Exact energy-conserving Lambertian flux deposit (grid ray density naturally yields I*cos(theta))
            const rayWeight = transmittedWm2 / SUB_RAYS;
            solarFlux[hitIdx] += rayWeight * alpha;

            if (!hitOppositeWindow) {
              totalBouncedPower += rayWeight * (1 - alpha);
            }

            // Record 2 crisp ray segments per grid cell for shadow-accurate rendering
            if (sub === 0 || sub === 2) {
              this.solarRays.push({
                x0,
                y0,
                x1: hitX,
                y1: hitY,
                windowId: el.id,
                wallSide: el.wallSide,
                transmittedWm2,
                hitOppositeWindow,
              });
            }
          }
        }
      }
    }

    // Soft diffuse daylight bounce across interior wall/floor/ceiling surfaces
    if (totalBouncedPower > 0 && this.surfaceWallCount > 0) {
      const diffuseWm2 = Math.min(45, (totalBouncedPower * 0.65) / this.surfaceWallCount);
      for (let k = 0; k < this.surfaceWallCount; k++) {
        solarFlux[this.surfaceWallIndices[k]] += diffuseWm2;
      }
    }
  }

  /**
   * Coupled solid-wall conduction, outdoor/ground heat loss, Stefan-Boltzmann IR radiation from
   * stoves & radiators (with partition occlusion), solar heating through windows, and two-way wall-air convection.
   */
  private stepSolidThermalAndIR(dt: number, outT: number): void {
    this.syncSolarField();
    const nx = this.nx;
    const ny = this.ny;
    const ct = this.cellType;
    const temp = this.temp;
    const tmp = this.wallTempTmp;
    const irFlux = this.irFluxWm2;
    const solarFlux = this.solarFluxWm2;
    irFlux.fill(0);

    // 1. Stefan-Boltzmann IR irradiance (W/m²) along precomputed occluded view-factor links
    const SIGMA = 5.670374e-8;
    const linkCount = this.irLinkCount;
    const linkE = this.irLinkEmitter;
    const linkT = this.irLinkTarget;
    const linkF = this.irLinkFactor;
    const elements = this.elements;

    for (let k = 0; k < linkCount; k++) {
      const el = elements[linkE[k]];
      if (!el || !el.enabled) continue;

      let te: number;
      let powerScale: number;
      if (el.kind === 'stove') {
        te = el.surfaceTemp;
        powerScale = (0.55 + 0.45 * (el.powerWatts / 4000)) * 1.18;
      } else if (el.kind === 'radiator') {
        te = el.targetTemp;
        powerScale = (0.45 + 0.55 * (el.powerWatts / 1500)) * 0.92;
      } else {
        continue;
      }

      const ti = linkT[k];
      const tw = temp[ti];
      const teK = te + 273.15;
      const twK = tw + 273.15;
      const te2 = teK * teK;
      const tw2 = twK * twK;
      const netEmit = 0.9 * SIGMA * (te2 * te2 - tw2 * tw2);
      if (netEmit > 0) {
        irFlux[ti] += netEmit * linkF[k] * powerScale;
      }
    }

    // 2. Mean radiant temperature (MRT) of interior envelope for gentle wall-to-wall IR exchange
    const swCnt = this.surfaceWallCount;
    const swIdx = this.surfaceWallIndices;
    let mrt = this.env.initialRoomTemp;
    if (swCnt > 0) {
      let sumS = 0;
      for (let k = 0; k < swCnt; k++) {
        sumS += temp[swIdx[k]];
      }
      mrt = sumS / swCnt;
    }

    // 3. Coupled solid-wall conduction + outdoor/ground boundary + two-way wall-air convection
    const kThrough =
      this.env.wallInsulation === 'poor'
        ? 0.068
        : this.env.wallInsulation === 'standard'
        ? 0.024
        : 0.009;
    const kLateral = 0.045;
    const kPartition = 0.12;
    const hConvWall = 0.45;
    const hConvAirVert = 0.25;
    const hConvAirHoriz = 0.18;
    const wallRate = 0.34; // calibrated thermal inertia: smooth realistic warm-up over ~15-30 sim sec
    const irToTempRate = 0.032; // ~100 W/m² IR raises steady-state wall surface by ~6-7°C
    const slabT = outT * 0.25 + 14.5 * 0.75;

    const wIdx = this.wallIndices;
    const wCnt = this.wallCount;
    const wKind = this.wallKind;

    for (let k = 0; k < wCnt; k++) {
      const i = wIdx[k];
      const y = (i / nx) | 0;
      const x = i - y * nx;
      const kind = wKind[i];
      const tCur = temp[i];
      let dT = 0;

      // Exterior skin exposure to outdoor air (+ solar sol-air warming) or ground slab
      if (kind === 1) {
        const hOut = y === 0 ? 1.15 : 1.55;
        let effOutT = outT;
        if (y === 0) effOutT += this.solarExteriorSkinBoostTop;
        else if (x === 0) effOutT += this.solarExteriorSkinBoostLeft;
        else if (x === nx - 1) effOutT += this.solarExteriorSkinBoostRight;
        dT += (effOutT - tCur) * hOut;
      } else if (kind === 2) {
        dT += (slabT - tCur) * 0.85;
      }

      // Conduction with adjacent solid walls & two-way convection with adjacent air
      let hasAirFace = false;

      // Left neighbor
      if (x > 0) {
        const ni = i - 1;
        const nc = ct[ni];
        if (nc === CELL_WALL) {
          const nk = wKind[ni];
          const kCond =
            kind === 0 && nk === 0
              ? kPartition
              : kind !== nk && (kind === 3 || nk === 3)
              ? kThrough
              : kLateral;
          dT += (temp[ni] - tCur) * kCond;
        } else if (nc === CELL_AIR) {
          hasAirFace = true;
          const diff = temp[ni] - tCur;
          dT += diff * hConvWall;
          temp[ni] -= diff * hConvAirVert * dt;
        }
      }

      // Right neighbor
      if (x < nx - 1) {
        const ni = i + 1;
        const nc = ct[ni];
        if (nc === CELL_WALL) {
          const nk = wKind[ni];
          const kCond =
            kind === 0 && nk === 0
              ? kPartition
              : kind !== nk && (kind === 3 || nk === 3)
              ? kThrough
              : kLateral;
          dT += (temp[ni] - tCur) * kCond;
        } else if (nc === CELL_AIR) {
          hasAirFace = true;
          const diff = temp[ni] - tCur;
          dT += diff * hConvWall;
          temp[ni] -= diff * hConvAirVert * dt;
        }
      }

      // Up neighbor
      if (y > 0) {
        const ni = i - nx;
        const nc = ct[ni];
        if (nc === CELL_WALL) {
          const nk = wKind[ni];
          const kCond =
            kind === 0 && nk === 0
              ? kPartition
              : kind !== nk && (kind === 3 || nk === 3)
              ? kThrough * (y < WALL_THICKNESS ? 0.78 : 0.72)
              : kLateral;
          dT += (temp[ni] - tCur) * kCond;
        } else if (nc === CELL_AIR) {
          hasAirFace = true;
          const diff = temp[ni] - tCur;
          // Warm floor below cool air triggers stronger unstable Rayleigh-Bénard natural convection
          const hAir = diff < 0 ? 0.34 : hConvAirHoriz;
          const hWall = diff < 0 ? 0.54 : hConvWall;
          dT += diff * hWall;
          temp[ni] -= diff * hAir * dt;
        }
      }

      // Down neighbor
      if (y < ny - 1) {
        const ni = i + nx;
        const nc = ct[ni];
        if (nc === CELL_WALL) {
          const nk = wKind[ni];
          const kCond =
            kind === 0 && nk === 0
              ? kPartition
              : kind !== nk && (kind === 3 || nk === 3)
              ? kThrough * (y < WALL_THICKNESS ? 0.78 : 0.72)
              : kLateral;
          dT += (temp[ni] - tCur) * kCond;
        } else if (nc === CELL_AIR) {
          hasAirFace = true;
          const diff = temp[ni] - tCur;
          dT += diff * hConvWall;
          temp[ni] -= diff * hConvAirHoriz * dt;
        }
      }

      // Interior-facing walls absorb direct IR from stoves/radiators + sunlight through windows & exchange MRT
      if (hasAirFace) {
        dT += irFlux[i] * irToTempRate + solarFlux[i] * 0.022;
        dT += (mrt - tCur) * 0.08;
      }

      let tNext = tCur + dT * wallRate * dt;
      if (tNext < -42) tNext = -42;
      else if (tNext > 115) tNext = 115;
      tmp[i] = tNext;
    }

    for (let k = 0; k < wCnt; k++) {
      const i = wIdx[k];
      temp[i] = tmp[i];
    }
  }

  private updateCondensation(dt: number): void {
    const nx = this.nx;
    const ct = this.cellType;
    const intIdx = this.interiorAirIndices;
    const intCnt = this.interiorAirCount;
    const nonAirIdx = this.nonAirIndices;
    const naCnt = this.nonAirCount;
    const temp = this.temp;
    const absHum = this.absHum;
    const cond = this.condensation;
    const dropRate = dt * 1.8 > 0.4 ? 0.4 : dt * 1.8;
    const growStep = dt * 2.2;
    const decayStep = dt * 1.4;

    for (let k = 0; k < naCnt; k++) {
      cond[nonAirIdx[k]] = 0;
    }

    let anyCond = false;
    for (let k = 0; k < intCnt; k++) {
      const i = intIdx[k];
      const airT = temp[i];
      let effT = airT;

      // Check adjacent cold solid wall or window surface temperature (real surface dew-point condensation)
      const cL = ct[i - 1];
      if ((cL === CELL_WALL || cL === CELL_WINDOW) && temp[i - 1] < effT) effT = temp[i - 1];
      const cR = ct[i + 1];
      if ((cR === CELL_WALL || cR === CELL_WINDOW) && temp[i + 1] < effT) effT = temp[i + 1];
      const cU = ct[i - nx];
      if ((cU === CELL_WALL || cU === CELL_WINDOW) && temp[i - nx] < effT) effT = temp[i - nx];
      const cD = ct[i + nx];
      if ((cD === CELL_WALL || cD === CELL_WINDOW) && temp[i + nx] < effT) effT = temp[i + nx];

      const satAir = saturationVaporDensity(airT);
      const satEff = effT < airT ? saturationVaporDensity(effT) : satAir;
      const q = absHum[i];
      const rhAir = satAir > 0.01 ? q / satAir : 1;
      const rhSurf = satEff > 0.01 ? q / satEff : 1;
      const rhCheck = rhSurf > rhAir ? rhSurf : rhAir;

      let c = cond[i];
      if (rhCheck > 0.96) {
        const excess = q - satEff * 0.99;
        if (excess > 0) absHum[i] = q - excess * dropRate * (effT < airT ? 0.45 : 1.0);
        c += growStep;
        if (c > 1) c = 1;
      } else {
        c -= decayStep;
        if (c < 0) c = 0;
      }
      cond[i] = c;
      if (c > 0.22) anyCond = true;
    }
    this.hasCondensation = anyCond;
  }

  private respawnParticle(p: number): void {
    const spanX = this.nx - WALL_THICKNESS * 2;
    const spanY = this.ny - WALL_THICKNESS * 2;
    for (let tries = 0; tries < 24; tries++) {
      const rx = WALL_THICKNESS + Math.random() * spanX;
      const ry = WALL_THICKNESS + Math.random() * spanY;
      const gi = (ry | 0) * this.nx + (rx | 0);
      if (this.cellType[gi] === CELL_AIR) {
        this.partX[p] = rx;
        this.partY[p] = ry;
        this.partAge[p] = 0;
        this.partMaxAge[p] = 80 + Math.random() * 120;
        this.partTrailHead[p] = 0;
        this.partTrailLen[p] = 0;
        return;
      }
    }
    this.partX[p] = this.nx * 0.5;
    this.partY[p] = this.ny * 0.5;
    this.partAge[p] = 0;
    this.partTrailHead[p] = 0;
    this.partTrailLen[p] = 0;
  }

  private stepParticles(dt: number): void {
    const nx = this.nx;
    const maxX = nx - 1.5;
    const maxY = this.ny - 1.5;
    const minBound = WALL_THICKNESS;
    const maxBoundX = nx - WALL_THICKNESS;
    const maxBoundY = this.ny - WALL_THICKNESS;
    const cap = PARTICLE_TRAIL_CAP;
    const capMask = cap - 1; // 7 (since cap = 8, power of 2)

    const u = this.u;
    const v = this.v;
    const ct = this.cellType;
    const pX = this.partX;
    const pY = this.partY;
    const pAge = this.partAge;
    const pMaxAge = this.partMaxAge;
    const tX = this.partTrailX;
    const tY = this.partTrailY;
    const tHead = this.partTrailHead;
    const tLen = this.partTrailLen;
    const count = this.particleCount;

    for (let p = 0; p < count; p++) {
      const age = pAge[p] + 1;
      if (age > pMaxAge[p]) {
        this.respawnParticle(p);
        continue;
      }
      pAge[p] = age;

      const px = pX[p];
      const py = pY[p];

      // Unified bilinear velocity sample (computes weights once for both vx & vy)
      let cx = px;
      let cy = py;
      if (cx < 0.5) cx = 0.5;
      else if (cx > maxX) cx = maxX;
      if (cy < 0.5) cy = 0.5;
      else if (cy > maxY) cy = maxY;

      const x0 = cx | 0;
      const y0 = cy | 0;
      const tx = cx - x0;
      const ty = cy - y0;
      const i00 = y0 * nx + x0;
      const i01 = i00 + nx;

      const uTop = u[i00] + (u[i00 + 1] - u[i00]) * tx;
      const uBot = u[i01] + (u[i01 + 1] - u[i01]) * tx;
      const vx = uTop + (uBot - uTop) * ty;

      const vTop = v[i00] + (v[i00 + 1] - v[i00]) * tx;
      const vBot = v[i01] + (v[i01 + 1] - v[i01]) * tx;
      const vy = vTop + (vBot - vTop) * ty;

      // Push previous position into zero-allocation ring buffer (max 7 stored trail points)
      const head = tHead[p];
      const slot = p * cap + head;
      tX[slot] = px;
      tY[slot] = py;
      tHead[p] = (head + 1) & capMask;
      const curLen = tLen[p];
      if (curLen < 7) tLen[p] = curLen + 1;

      const nxPos = px + vx * dt;
      const nyPos = py + vy * dt;
      const gx = nxPos | 0;
      const gy = nyPos | 0;

      if (gx < minBound || gx >= maxBoundX || gy < minBound || gy >= maxBoundY) {
        this.respawnParticle(p);
        continue;
      }

      if (ct[gy * nx + gx] !== CELL_AIR) {
        this.respawnParticle(p);
        continue;
      }

      pX[p] = nxPos;
      pY[p] = nyPos;
    }
  }

  private isInBath(x: number, y: number): boolean {
    if (!this.bathBounds) return false;
    return (
      x >= this.bathBounds.x1 &&
      x <= this.bathBounds.x2 &&
      y >= this.bathBounds.y1 &&
      y <= this.bathBounds.y2
    );
  }

  private computeZoneStats(): {
    mainZone: ZoneMetrics;
    bathZone: ZoneMetrics | null;
    condensationCells: number;
  } {
    let mT = 0,
      mRH = 0,
      mQ = 0,
      mSpd = 0,
      mMaxRH = 0,
      mCnt = 0;
    let bT = 0,
      bRH = 0,
      bQ = 0,
      bSpd = 0,
      bMaxRH = 0,
      bCnt = 0;
    let condCells = 0;

    const nx = this.nx;
    const intIdx = this.interiorAirIndices;
    const intCnt = this.interiorAirCount;
    const temp = this.temp;
    const absHum = this.absHum;
    const u = this.u;
    const v = this.v;
    const cond = this.condensation;
    const bb = this.bathBounds;

    for (let k = 0; k < intCnt; k++) {
      const i = intIdx[k];
      const t = temp[i];
      const q = absHum[i];
      const rh = relativeHumidity(q, t);
      const ui = u[i];
      const vi = v[i];
      const spd = Math.sqrt(ui * ui + vi * vi) * CELL_SIZE_M;

      if (cond[i] > 0.25 || rh >= 94) {
        condCells++;
      }

      if (bb) {
        const y = (i / nx) | 0;
        const x = i - y * nx;
        if (x >= bb.x1 && x <= bb.x2 && y >= bb.y1 && y <= bb.y2) {
          bT += t;
          bRH += rh;
          bQ += q;
          bSpd += spd;
          if (rh > bMaxRH) bMaxRH = rh;
          bCnt++;
          continue;
        }
      }

      mT += t;
      mRH += rh;
      mQ += q;
      mSpd += spd;
      if (rh > mMaxRH) mMaxRH = rh;
      mCnt++;
    }

    const mainZone: ZoneMetrics = {
      name: 'Основная комната',
      avgTemp: mCnt > 0 ? mT / mCnt : this.env.initialRoomTemp,
      avgRH: mCnt > 0 ? mRH / mCnt : this.env.initialRoomRH,
      avgAbsHum: mCnt > 0 ? mQ / mCnt : 8,
      avgSpeed: mCnt > 0 ? mSpd / mCnt : 0,
      maxRH: mMaxRH,
      cellCount: mCnt,
    };

    const bathZone: ZoneMetrics | null =
      this.bathBounds && bCnt > 8
        ? {
            name: this.bathBounds.label,
            avgTemp: bT / bCnt,
            avgRH: bRH / bCnt,
            avgAbsHum: bQ / bCnt,
            avgSpeed: bSpd / bCnt,
            maxRH: bMaxRH,
            cellCount: bCnt,
          }
        : null;

    return { mainZone, bathZone, condensationCells: condCells };
  }

  private recordHistorySample(): void {
    const { mainZone, bathZone } = this.computeZoneStats();
    this.history.push({
      timeSec: Math.round(this.simTimeSec),
      roomTemp: Number(mainZone.avgTemp.toFixed(1)),
      roomRH: Math.round(mainZone.avgRH),
      bathTemp: bathZone ? Number(bathZone.avgTemp.toFixed(1)) : null,
      bathRH: bathZone ? Math.round(bathZone.avgRH) : null,
    });
    if (this.history.length > 60) {
      this.history.shift();
    }
  }

  /**
   * Compute true one-way volumetric air exchange rate (m³/h):
   * uses circular duct area π*(D/2)² for exterior vents, includes stove flue extraction
   * and window micro-ventilation, and averages inflow & outflow so flow is never double-counted.
   */
  private computeAirExchangeM3h(): number {
    let inflowM3s = 0;
    let outflowM3s = 0;
    const sealFactor = this.openExteriorAperture > 0 ? 1.0 : 0.22;

    for (const el of this.elements) {
      if (!el.enabled) continue;

      if (el.kind === 'stove' && el.chimneyDraft > 0) {
        // Real wood stove flue extraction: ~0..65 m³/h at full draft
        outflowM3s += ((el.chimneyDraft / 100) * 65 * sealFactor) / 3600;
        continue;
      }

      if (el.kind === 'window') {
        const winMode = getWindowOpenMode(el);
        if (winMode === 'open') {
          const isLeft = el.wallSide === 'left';
          const isRight = el.wallSide === 'right';
          const isTop = el.wallSide === 'top';
          const span = isTop ? el.w : el.h;
          const pad = span >= 5 ? 1 : 0;
          const openSpan = Math.max(1, span - pad * 2);
          // Realistic tilted/cracked airing sash effective width ~0.22 m × open height
          const areaM2 = openSpan * CELL_SIZE_M * 0.22;
          const sliceArea = areaM2 / openSpan;
          for (let s = pad; s < span - pad; s++) {
            const gx = isLeft ? WALL_THICKNESS - 1 : isRight ? this.nx - WALL_THICKNESS : el.x + s;
            const gy = isTop ? WALL_THICKNESS - 1 : el.y + s;
            const i = this.idx(gx, gy);
            const vInMs = isLeft
              ? this.u[i] * CELL_SIZE_M
              : isRight
              ? -this.u[i] * CELL_SIZE_M
              : this.v[i] * CELL_SIZE_M;
            if (vInMs > 0) inflowM3s += vInMs * sliceArea;
            else outflowM3s += -vInMs * sliceArea;
          }
        } else if (winMode === 'micro') {
          // Micro-ventilation perimeter slit (~0.006 m² effective area)
          const dT = Math.abs(this.env.initialRoomTemp - this.env.outdoorTemp);
          const vSlit = 0.62 * Math.sqrt(2 * 9.81 * 0.2 * (dT / 280));
          const qSlit = 0.006 * vSlit;
          inflowM3s += qSlit * 0.5;
          outflowM3s += qSlit * 0.5;
        }
        continue;
      }

      if (el.kind !== 'vent' || el.placement === 'interior') continue;

      const areaM2 = ductAreaM2(el.sizeCm);
      const isLeft = el.placement === 'exterior-left';
      const isRight = el.placement === 'exterior-right';
      const isTop = el.placement === 'exterior-top';
      const span = isTop ? el.w : el.h;
      if (span <= 0) continue;

      const sliceArea = areaM2 / span;
      for (let s = 0; s < span; s++) {
        const gx = isLeft ? WALL_THICKNESS - 1 : isRight ? this.nx - WALL_THICKNESS : el.x + s;
        const gy = isTop ? WALL_THICKNESS - 1 : el.y + s;
        const i = this.idx(gx, gy);

        // Positive inward normal velocity in m/s
        const vInMs = isLeft
          ? this.u[i] * CELL_SIZE_M
          : isRight
          ? -this.u[i] * CELL_SIZE_M
          : this.v[i] * CELL_SIZE_M;

        if (vInMs > 0) inflowM3s += vInMs * sliceArea;
        else outflowM3s += -vInMs * sliceArea;
      }
    }

    // One-way exchange = average of total inflow and total outflow (no 2x double counting)
    const oneWayM3s =
      inflowM3s > 0 && outflowM3s > 0
        ? 0.5 * (inflowM3s + outflowM3s)
        : Math.max(inflowM3s, outflowM3s);
    return Math.round(oneWayM3s * 3600);
  }

  /** Compute live physics diagnostics & human-readable observations from current flow state */
  getMetrics(): SimulationMetrics {
    const { mainZone, bathZone, condensationCells } = this.computeZoneStats();
    const netAirExchangeM3h = this.computeAirExchangeM3h();
    const hasActiveExhaust = this.elements.some(
      (e) =>
        (e.kind === 'vent' && e.enabled && e.placement !== 'interior' && e.mode === 'exhaust') ||
        (e.kind === 'stove' && e.enabled && e.chimneyDraft > 15)
    );
    const sealedWarning = hasActiveExhaust && this.openExteriorAperture === 0;

    const condensationRisk: 'none' | 'moderate' | 'high' =
      condensationCells >= 26 ? 'high' : condensationCells >= 8 ? 'moderate' : 'none';

    const insights: PhysicsInsight[] = [];

    if (sealedWarning) {
      insights.push({
        id: 'sealed',
        severity: 'warning',
        title: 'Нехватка притока воздуха',
        detail:
          'Вытяжка или печь пытается удалить воздух, но в наружных стенах нет приточного отверстия или микропроветривания. Тяга резко ослаблена.',
      });
    }

    const solarInt = this.env.solarIntensity ?? 0;
    if (solarInt >= 200 && this.solarRays.length > 0) {
      insights.push({
        id: 'solar-gain',
        severity: solarInt >= 600 && mainZone.avgTemp >= 26 ? 'warning' : 'info',
        title: 'Солнечный нагрев через окно',
        detail: `Прямые лучи (${Math.round(solarInt)} Вт/м²) прогревают освещённые участки пола и стен, создавая восходящую конвекцию.`,
      });
    }

    if (this.env.outdoorTemp <= 0) {
      const windows = this.elements.filter((e) => e.kind === 'window' && e.enabled);
      const radiators = this.elements.filter((e) => e.kind === 'radiator' && e.enabled);
      const openWin = windows.find((w) => w.kind === 'window' && getWindowOpenMode(w) === 'open');
      if (openWin) {
        insights.push({
          id: 'window-airing',
          severity: 'info',
          title: 'Проветривание через открытое окно',
          detail: `При ${this.env.outdoorTemp}°C холодный свежий воздух входит через нижнюю часть створки, а тёплый отработанный выходит сверху.`,
        });
      } else {
        for (const win of windows) {
          if (win.kind !== 'window' || win.wallSide === 'top') continue;
          const hasHeaterUnder = radiators.some((r) => {
            const nearX =
              win.wallSide === 'left'
                ? r.x <= WALL_THICKNESS + 6
                : r.x + r.w >= this.nx - WALL_THICKNESS - 6;
            return nearX && r.y >= win.y + win.h - 2;
          });
          if (!hasHeaterUnder) {
            insights.push({
              id: 'cold-window',
              severity: 'warning',
              title: 'Холодный нисходящий поток от окна',
              detail: `При ${this.env.outdoorTemp}°C на улице воздух у стекла охлаждается и тяжело стекает на пол. Поставьте радиатор под окном, чтобы отсечь холодный поток.`,
            });
            break;
          } else {
            insights.push({
              id: 'window-curtain',
              severity: 'good',
              title: 'Тепловая завеса под окном работает',
              detail:
                'Восходящий тёплый поток от радиатора подхватывает и перемешивает холодный воздух, спускающийся от окна.',
            });
            break;
          }
        }
      }
    }

    if (bathZone) {
      const passiveOuterBathVent = this.elements.find(
        (e) =>
          e.kind === 'vent' &&
          e.enabled &&
          e.mode === 'passive' &&
          e.placement !== 'interior' &&
          this.bathBounds &&
          e.x >= this.bathBounds.x1 - 3 &&
          e.x <= this.bathBounds.x2 + 3
      );

      if (passiveOuterBathVent && this.env.outdoorTemp <= -3) {
        insights.push({
          id: 'cold-hole-bath',
          severity: 'warning',
          title: 'Затекание морозного воздуха в санузел',
          detail: `Через пассивное отверстие (${(passiveOuterBathVent as VentElement).sizeCm} см) при ${this.env.outdoorTemp}°C холодный тяжёлый воздух врывается внутрь и смешивается с паром, вызывая конденсат и выстуживание пола.`,
        });
      }

      if (bathZone.avgRH > 76 && bathZone.avgSpeed < 0.08) {
        insights.push({
          id: 'bath-stagnant',
          severity: 'warning',
          title: 'Застой влажного воздуха в санузле',
          detail:
            'Тёплый пар скапливается под потолком санузла. Для проветривания нужна связка: приток внизу (щель под дверью) и вытяжка вверху.',
        });
      } else if (bathZone.avgRH < 65 && bathZone.avgSpeed >= 0.08) {
        insights.push({
          id: 'bath-good',
          severity: 'good',
          title: 'Эффективное проветривание санузла',
          detail:
            'Воздух плавно заходит через нижний проём и уносит влагу вверх. Влажность удерживается в безопасной зоне.',
        });
      }

      if (mainZone.avgRH > 62 && bathZone.avgRH > 65) {
        insights.push({
          id: 'moisture-leak-room',
          severity: 'info',
          title: 'Влага уходит в жилую комнату',
          detail:
            'Выход воздуха из санузла внутрь помещения переносит тёплый пар под потолок комнаты, повышая общую влажность и риск конденсата на окне.',
        });
      }
    }

    const activeStove = this.elements.find((e) => e.kind === 'stove' && e.enabled);
    if (activeStove && activeStove.kind === 'stove') {
      insights.push({
        id: 'stove-flow',
        severity: 'info',
        title: 'Конвекция и тяга дровяной печи',
        detail:
          activeStove.chimneyDraft > 20
            ? 'Печь формирует мощный восходящий поток к потолку и забирает воздух на горение у пола, подтягивая свежий воздух через приток.'
            : 'Печь активно нагревает верхнюю зону помещения. При закрытой тяге воздухообмен идёт только за счёт конвекции.',
      });
    }

    if (condensationRisk === 'high') {
      insights.push({
        id: 'condensation',
        severity: 'warning',
        title: 'Достигнута точка росы (конденсат)',
        detail:
          'Влажный воздух соприкасается с холодной поверхностью (окном или наружной стеной). Относительная влажность достигла 95–100%.',
      });
    }

    return {
      simTimeSec: this.simTimeSec,
      mainZone,
      bathZone,
      condensationCells,
      condensationRisk,
      netAirExchangeM3h,
      sealedWarning,
      insights: insights.slice(0, 3),
    };
  }

  /** Sample exact physical values at grid coordinate (gx, gy) — including wall/window surface temp, IR flux & dew risk */
  probe(gx: number, gy: number): ProbeReading {
    const cx = Math.max(0, Math.min(this.nx - 1, Math.floor(gx)));
    const cy = Math.max(0, Math.min(this.ny - 1, Math.floor(gy)));
    const i = this.idx(cx, cy);
    const ct = this.cellType[i];
    const isSolid = this.isSolid(ct);

    const tempC = this.temp[i];
    const absHumGm3 = this.absHum[i];
    const rhPercent = relativeHumidity(absHumGm3, tempC);
    const dewPointC = computeDewPoint(absHumGm3, tempC);
    const vxMs = this.u[i] * CELL_SIZE_M;
    const vyMs = this.v[i] * CELL_SIZE_M;
    const speedMs = Math.sqrt(vxMs * vxMs + vyMs * vyMs);
    const irFlux = this.irFluxWm2[i];

    let surfaceKind: ProbeSurfaceKind = 'air';
    let zoneLabel = 'Основная комната';
    if (ct === CELL_WALL) {
      if (cy < WALL_THICKNESS) {
        surfaceKind = 'ceiling';
        zoneLabel = cy === 0 ? 'Потолок (наруж.)' : 'Потолок';
      } else if (cy >= this.ny - WALL_THICKNESS) {
        surfaceKind = 'floor';
        zoneLabel = cy === this.ny - 1 ? 'Пол (основание)' : 'Пол';
      } else if (cx < WALL_THICKNESS || cx >= this.nx - WALL_THICKNESS) {
        const isOuter = cx === 0 || cx === this.nx - 1;
        surfaceKind = isOuter ? 'wall-outer' : 'wall-inner';
        zoneLabel = isOuter ? 'Стена (наруж.)' : 'Стена (внутр.)';
      } else {
        surfaceKind = 'wall-partition';
        zoneLabel = 'Перегородка';
      }
    } else if (ct === CELL_WINDOW) {
      surfaceKind = 'window';
      const isOuter = cx === 0 || cx === this.nx - 1 || cy === 0;
      zoneLabel = isOuter ? 'Окно (наруж.)' : 'Окно (стекло)';
    } else if (ct === CELL_STOVE) {
      surfaceKind = 'other-solid';
      zoneLabel = 'Дровяная печь';
    } else if (ct === CELL_CHIMNEY) {
      surfaceKind = 'other-solid';
      zoneLabel = 'Дымоход';
    } else if (ct === CELL_VENT_PASSIVE) {
      const ei = this.elementIndex[i];
      const refEl = ei >= 0 ? this.elements[ei] : null;
      zoneLabel = refEl && refEl.kind === 'window' ? 'Открытое окно' : 'Отверстие на улицу';
    } else if (ct === CELL_VENT_EXHAUST) {
      zoneLabel = 'Вытяжка';
    } else if (ct === CELL_VENT_SUPPLY) {
      zoneLabel = 'Приточный клапан';
    } else if (this.isInBath(cx, cy) && this.bathBounds) {
      zoneLabel = this.bathBounds.label;
    }

    // For interior-facing walls and windows, sample adjacent room air dew point to detect surface condensation
    let adjDewPointC: number | null = null;
    if (ct === CELL_WALL || ct === CELL_WINDOW) {
      let maxDp = -999;
      let foundAir = false;
      const checkAir = (ax: number, ay: number) => {
        if (ax < 0 || ax >= this.nx || ay < 0 || ay >= this.ny) return;
        const ai = this.idx(ax, ay);
        if (this.cellType[ai] === CELL_AIR) {
          const dp = computeDewPoint(this.absHum[ai], this.temp[ai]);
          if (dp > maxDp) maxDp = dp;
          foundAir = true;
        }
      };
      checkAir(cx - 1, cy);
      checkAir(cx + 1, cy);
      checkAir(cx, cy - 1);
      checkAir(cx, cy + 1);
      if (foundAir) {
        adjDewPointC = maxDp;
      }
    }

    const surfaceCondensation = adjDewPointC !== null && tempC <= adjDewPointC + 0.4;

    return {
      gx: cx,
      gy: cy,
      // Coordinates measured from inner left wall and finished floor surface
      xMeters: Math.max(0, (cx - WALL_THICKNESS) * CELL_SIZE_M),
      yMeters: Math.max(0, (this.ny - WALL_THICKNESS - 1 - cy) * CELL_SIZE_M),
      tempC,
      rhPercent,
      absHumGm3,
      dewPointC,
      speedMs,
      vxMs,
      vyMs,
      isSolid,
      surfaceKind,
      irFluxWm2: irFlux,
      solarFluxWm2: this.solarFluxWm2[i],
      adjDewPointC,
      surfaceCondensation,
      zoneLabel,
    };
  }
}
