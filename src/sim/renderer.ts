import {
  CELL_AIR,
  CELL_CHIMNEY,
  CELL_STOVE,
  CELL_WALL,
  ConvectionSolver,
  getWindowOpenMode,
  PARTICLE_TRAIL_CAP,
  relativeHumidity,
} from './physics';
import {
  CELLS_PER_METER,
  GRID_NX,
  GRID_NY,
  ProbeReading,
  RoomElement,
  ViewLayer,
  WALL_THICKNESS,
} from './types';

interface RGB {
  r: number;
  g: number;
  b: number;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function sampleGradient(stops: Array<{ v: number; c: RGB }>, val: number): RGB {
  if (val <= stops[0].v) return stops[0].c;
  const last = stops[stops.length - 1];
  if (val >= last.v) return last.c;
  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i];
    const b = stops[i + 1];
    if (val >= a.v && val <= b.v) {
      const t = (val - a.v) / (b.v - a.v);
      return {
        r: Math.round(lerp(a.c.r, b.c.r, t)),
        g: Math.round(lerp(a.c.g, b.c.g, t)),
        b: Math.round(lerp(a.c.b, b.c.b, t)),
      };
    }
  }
  return last.c;
}

// Building thermography palette: neutral ~19-21°C is calm deep slate so warm & cold plumes pop cleanly
const THERMAL_STOPS: Array<{ v: number; c: RGB }> = [
  { v: -25, c: { r: 10, g: 52, b: 145 } },
  { v: -10, c: { r: 22, g: 108, b: 196 } },
  { v: 2, c: { r: 24, g: 146, b: 186 } },
  { v: 13, c: { r: 24, g: 82, b: 112 } },
  { v: 19.5, c: { r: 20, g: 31, b: 49 } },
  { v: 24, c: { r: 66, g: 48, b: 46 } },
  { v: 30, c: { r: 186, g: 92, b: 32 } },
  { v: 42, c: { r: 230, g: 72, b: 36 } },
  { v: 65, c: { r: 248, g: 138, b: 56 } },
];

// Humidity RH% palette: dry air = warm dark slate, humid vapor = vivid azure-cyan, condensation = ice white
const HUMIDITY_STOPS: Array<{ v: number; c: RGB }> = [
  { v: 10, c: { r: 34, g: 29, b: 36 } },
  { v: 35, c: { r: 22, g: 32, b: 48 } },
  { v: 55, c: { r: 19, g: 54, b: 84 } },
  { v: 72, c: { r: 14, g: 108, b: 158 } },
  { v: 88, c: { r: 28, g: 162, b: 214 } },
  { v: 98, c: { r: 148, g: 226, b: 252 } },
];

// Endian-safe Uint32 RGBA pixel packing for direct ImageData writes (zero object allocations)
const IS_LITTLE_ENDIAN = (() => {
  const buf = new ArrayBuffer(4);
  new Uint32Array(buf)[0] = 0x0a0b0c0d;
  return new Uint8Array(buf)[0] === 0x0d;
})();

function packRGBA(r: number, g: number, b: number, a = 255): number {
  return IS_LITTLE_ENDIAN
    ? ((a << 24) | (b << 16) | (g << 8) | r) >>> 0
    : ((r << 24) | (g << 16) | (b << 8) | a) >>> 0;
}

const SOLID_PIXEL = packRGBA(30, 41, 59, 255);
const WALL_BASE_PIXEL = packRGBA(51, 65, 85, 255); // #334155 masonry slate
const TRANSPARENT_PIXEL = 0;
const LUT_SIZE = 1024;
const THERMAL_MIN = -25;
const THERMAL_MAX = 65;
const THERMAL_SCALE = (LUT_SIZE - 1) / (THERMAL_MAX - THERMAL_MIN);
const HUM_MIN = 10;
const HUM_MAX = 98;
const HUM_SCALE = (LUT_SIZE - 1) / (HUM_MAX - HUM_MIN);

const THERMAL_LUT = new Uint32Array(LUT_SIZE);
const WALL_THERMAL_LUT = new Uint32Array(LUT_SIZE);
const AIRFLOW_LUT = new Uint32Array(LUT_SIZE);
const HUMIDITY_LUT = new Uint32Array(LUT_SIZE);

for (let i = 0; i < LUT_SIZE; i++) {
  const t = THERMAL_MIN + (i / (LUT_SIZE - 1)) * (THERMAL_MAX - THERMAL_MIN);
  const tc = sampleGradient(THERMAL_STOPS, t);
  THERMAL_LUT[i] = packRGBA(tc.r, tc.g, tc.b, 255);

  // Wall thermography blend: 68% FLIR thermal gradient + 32% masonry slate so solid walls read unmistakably as structure
  WALL_THERMAL_LUT[i] = packRGBA(
    Math.round(tc.r * 0.68 + 51 * 0.32),
    Math.round(tc.g * 0.68 + 65 * 0.32),
    Math.round(tc.b * 0.68 + 85 * 0.32),
    255
  );

  const coldTint = Math.max(0, Math.min(1, (16 - t) / 28));
  const warmTint = Math.max(0, Math.min(1, (t - 24) / 25));
  AIRFLOW_LUT[i] = packRGBA(
    Math.round(14 + warmTint * 36),
    Math.round(23 + coldTint * 24 + warmTint * 12),
    Math.round(38 + coldTint * 48 - warmTint * 12),
    255
  );

  const rh = HUM_MIN + (i / (LUT_SIZE - 1)) * (HUM_MAX - HUM_MIN);
  const hc = sampleGradient(HUMIDITY_STOPS, rh);
  HUMIDITY_LUT[i] = packRGBA(hc.r, hc.g, hc.b, 255);
}

// Pre-built RGBA style buckets for batched zero-allocation particle rendering
const ALPHA_TIERS = [0.24, 0.48, 0.72, 0.92];
const THERMAL_PARTICLE_RGB = [
  '125, 224, 255', // <= 11°C
  '165, 226, 248', // <= 17.5°C
  '232, 240, 248', // neutral
  '253, 224, 178', // >= 23°C
  '255, 198, 128', // >= 27°C
];
const THERMAL_PARTICLE_SCALE = [1.15, 0.9, 0.72, 0.95, 1.15];
const THERMAL_BUCKET_STYLES: string[] = [];
for (let c = 0; c < THERMAL_PARTICLE_RGB.length; c++) {
  for (let a = 0; a < ALPHA_TIERS.length; a++) {
    const alpha = Math.min(0.95, ALPHA_TIERS[a] * THERMAL_PARTICLE_SCALE[c]).toFixed(2);
    THERMAL_BUCKET_STYLES.push(`rgba(${THERMAL_PARTICLE_RGB[c]}, ${alpha})`);
  }
}

const HUM_PARTICLE_RGB = [
  '226, 232, 240', // <= 55%
  '125, 211, 252', // 55..78%
  '186, 242, 255', // > 78%
];
const HUM_PARTICLE_SCALE = [0.65, 0.85, 1.0];
const HUM_BUCKET_STYLES: string[] = [];
for (let c = 0; c < HUM_PARTICLE_RGB.length; c++) {
  for (let a = 0; a < ALPHA_TIERS.length; a++) {
    const alpha = Math.min(0.95, ALPHA_TIERS[a] * HUM_PARTICLE_SCALE[c]).toFixed(2);
    HUM_BUCKET_STYLES.push(`rgba(${HUM_PARTICLE_RGB[c]}, ${alpha})`);
  }
}

export interface RenderOptions {
  layer: ViewLayer;
  showVectors: boolean;
  showGrid: boolean;
  selectedId: string | null;
  hoveredElementId?: string | null;
  ghostElement?: RoomElement | null;
  hoverProbe: ProbeReading | null;
  animPhase: number;
  recordingCaption?: string | null;
}

export class SimulationRenderer {
  private fieldCanvas: HTMLCanvasElement;
  private fieldCtx: CanvasRenderingContext2D;
  private fieldImage: ImageData;
  private fieldPixels32: Uint32Array;

  // Offscreen crisp wall-fill canvas (live FLIR wall temperature in thermal mode, cached slate otherwise)
  private wallFillCanvas: HTMLCanvasElement;
  private wallFillCtx: CanvasRenderingContext2D;
  private wallFillImage: ImageData;
  private wallFillPixels32: Uint32Array;
  private wallFillCacheGeomVer = -1;
  private wallFillCacheLayer: ViewLayer | null = null;

  // Offscreen static wall hatching & outline cache (re-rendered only on geometry or resize change)
  private wallCanvas: HTMLCanvasElement;
  private wallCtx: CanvasRenderingContext2D;
  private wallCacheGeomVer = -1;
  private wallCacheW = 0;
  private wallCacheH = 0;
  private wallCacheDpr = 0;

  // Pre-allocated linked-list buckets for batched particle drawing (zero GC allocations)
  private bucketHead = new Int32Array(20);
  private bucketNext = new Int32Array(2048);

  // Margins around the architectural cross-section for crisp meter rulers & outdoor label
  readonly padLeft = 46;
  readonly padRight = 32;
  readonly padTop = 34;
  readonly padBottom = 34;

  constructor() {
    this.fieldCanvas = document.createElement('canvas');
    this.fieldCanvas.width = GRID_NX;
    this.fieldCanvas.height = GRID_NY;
    const ctx = this.fieldCanvas.getContext('2d');
    if (!ctx) throw new Error('Could not create offscreen 2D context');
    this.fieldCtx = ctx;
    this.fieldImage = ctx.createImageData(GRID_NX, GRID_NY);
    this.fieldPixels32 = new Uint32Array(this.fieldImage.data.buffer);

    this.wallFillCanvas = document.createElement('canvas');
    this.wallFillCanvas.width = GRID_NX;
    this.wallFillCanvas.height = GRID_NY;
    const wfCtx = this.wallFillCanvas.getContext('2d');
    if (!wfCtx) throw new Error('Could not create wall fill 2D context');
    this.wallFillCtx = wfCtx;
    this.wallFillImage = wfCtx.createImageData(GRID_NX, GRID_NY);
    this.wallFillPixels32 = new Uint32Array(this.wallFillImage.data.buffer);

    this.wallCanvas = document.createElement('canvas');
    const wCtx = this.wallCanvas.getContext('2d');
    if (!wCtx) throw new Error('Could not create wall cache 2D context');
    this.wallCtx = wCtx;
  }

  /** Compute pixel rectangle of the 96x48 simulation grid inside a canvas of size (width, height) */
  getStageRect(canvasW: number, canvasH: number): {
    x: number;
    y: number;
    w: number;
    h: number;
    cellW: number;
    cellH: number;
  } {
    const availW = Math.max(100, canvasW - this.padLeft - this.padRight);
    const availH = Math.max(80, canvasH - this.padTop - this.padBottom);
    const aspect = GRID_NX / GRID_NY; // 2:1

    let w = availW;
    let h = w / aspect;
    if (h > availH) {
      h = availH;
      w = h * aspect;
    }

    const x = Math.round(this.padLeft + (availW - w) / 2);
    const y = Math.round(this.padTop + (availH - h) / 2);
    return {
      x,
      y,
      w,
      h,
      cellW: w / GRID_NX,
      cellH: h / GRID_NY,
    };
  }

  render(
    ctx: CanvasRenderingContext2D,
    canvasW: number,
    canvasH: number,
    solver: ConvectionSolver,
    opts: RenderOptions
  ): void {
    const rect = this.getStageRect(canvasW, canvasH);

    // 1. Deep architectural slate backdrop outside the cross-section
    ctx.fillStyle = '#0B1220';
    ctx.fillRect(0, 0, canvasW, canvasH);

    // Subtle outdoor frost/warmth tint around exterior perimeter
    const outTint =
      solver.env.outdoorTemp <= 0
        ? `rgba(56, 189, 248, ${Math.min(0.16, Math.abs(solver.env.outdoorTemp) / 140)})`
        : solver.env.outdoorTemp >= 25
        ? `rgba(251, 146, 60, ${Math.min(0.14, (solver.env.outdoorTemp - 22) / 90)})`
        : 'rgba(148, 163, 184, 0.04)';
    ctx.fillStyle = outTint;
    ctx.fillRect(rect.x - 16, rect.y - 14, rect.w + 32, rect.h + 24);

    // 2. Render scalar heatmap (Thermal, Humidity, or Clean Blueprint) into offscreen ImageData
    this.renderScalarField(solver, opts.layer);
    ctx.save();
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(this.fieldCanvas, rect.x, rect.y, rect.w, rect.h);
    ctx.restore();

    // 3. Optional architectural 0.5 m drafting grid inside interior
    if (opts.showGrid) {
      this.drawDraftingGrid(ctx, rect);
    }

    // 4. Condensation / Dew-point frost shimmer (skipped completely when room is dry)
    if (solver.hasCondensation) {
      this.drawCondensationOverlay(ctx, rect, solver);
    }

    // 5. Streamline airflow tracer particles
    this.drawParticles(ctx, rect, solver, opts.layer);

    // 6. Optional velocity vector field arrows
    if (opts.showVectors) {
      this.drawVelocityVectors(ctx, rect, solver);
    }

    // 6b. Directional sunlight beams through sunlit windows (with real partition shadows)
    solver.syncSolarField();
    if ((solver.env.solarIntensity ?? 0) >= 1) {
      this.drawSolarBeams(ctx, rect, solver);
    }

    // 7. Solid walls & interior partitions (live wall thermography in thermal mode + HiDPI hatching)
    this.drawWalls(ctx, rect, solver, opts.layer);

    // 8. Architectural elements (windows, radiators, wood stoves, vents, shower)
    for (const el of solver.elements) {
      const isSelected = el.id === opts.selectedId;
      const isHovered = el.id === opts.hoveredElementId;
      this.drawElement(ctx, rect, el, solver, isSelected, opts.animPhase, isHovered);
    }

    // 8b. Translucent ghost preview under cursor when placing a new element
    if (opts.ghostElement) {
      ctx.save();
      ctx.globalAlpha = 0.62;
      this.drawElement(ctx, rect, opts.ghostElement, solver, false, opts.animPhase, false);
      const gx = rect.x + opts.ghostElement.x * rect.cellW;
      const gy = rect.y + opts.ghostElement.y * rect.cellH;
      const gw = opts.ghostElement.w * rect.cellW;
      const gh = opts.ghostElement.h * rect.cellH;
      ctx.globalAlpha = 0.92;
      ctx.strokeStyle = '#38BDF8';
      ctx.lineWidth = 1.6;
      ctx.setLineDash([4, 3]);
      ctx.strokeRect(gx - 2, gy - 2, gw + 4, gh + 4);
      ctx.setLineDash([]);
      ctx.restore();
    }

    // 9. Architectural meter rulers, outdoor climate caption & optional recording telemetry HUD
    this.drawRulersAndExteriorLabels(ctx, rect, solver, opts.recordingCaption);

    // 11. Hover probe reticle
    if (opts.hoverProbe) {
      const px = rect.x + (opts.hoverProbe.gx + 0.5) * rect.cellW;
      const py = rect.y + (opts.hoverProbe.gy + 0.5) * rect.cellH;
      ctx.save();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.arc(px, py, 6, 0, Math.PI * 2);
      ctx.moveTo(px - 11, py);
      ctx.lineTo(px - 4, py);
      ctx.moveTo(px + 4, py);
      ctx.lineTo(px + 11, py);
      ctx.moveTo(px, py - 11);
      ctx.lineTo(px, py - 4);
      ctx.moveTo(px, py + 4);
      ctx.lineTo(px, py + 11);
      ctx.stroke();
      ctx.restore();
    }
  }

  private renderScalarField(solver: ConvectionSolver, layer: ViewLayer): void {
    const pixels = this.fieldPixels32;
    const ctArr = solver.cellType;
    const tempArr = solver.temp;
    const humArr = solver.absHum;
    const total = GRID_NX * GRID_NY;
    const lutLast = LUT_SIZE - 1;

    if (layer === 'humidity') {
      for (let i = 0; i < total; i++) {
        const ct = ctArr[i];
        if (ct === CELL_WALL || ct === CELL_STOVE || ct === CELL_CHIMNEY) {
          pixels[i] = SOLID_PIXEL;
          continue;
        }
        const rh = relativeHumidity(humArr[i], tempArr[i]);
        let idx = ((rh - HUM_MIN) * HUM_SCALE + 0.5) | 0;
        if (idx < 0) idx = 0;
        else if (idx > lutLast) idx = lutLast;
        pixels[i] = HUMIDITY_LUT[idx];
      }
    } else if (layer === 'airflow') {
      for (let i = 0; i < total; i++) {
        const ct = ctArr[i];
        if (ct === CELL_WALL || ct === CELL_STOVE || ct === CELL_CHIMNEY) {
          pixels[i] = SOLID_PIXEL;
          continue;
        }
        let idx = ((tempArr[i] - THERMAL_MIN) * THERMAL_SCALE + 0.5) | 0;
        if (idx < 0) idx = 0;
        else if (idx > lutLast) idx = lutLast;
        pixels[i] = AIRFLOW_LUT[idx];
      }
    } else {
      for (let i = 0; i < total; i++) {
        const ct = ctArr[i];
        if (ct === CELL_WALL || ct === CELL_STOVE || ct === CELL_CHIMNEY) {
          pixels[i] = SOLID_PIXEL;
          continue;
        }
        let idx = ((tempArr[i] - THERMAL_MIN) * THERMAL_SCALE + 0.5) | 0;
        if (idx < 0) idx = 0;
        else if (idx > lutLast) idx = lutLast;
        pixels[i] = THERMAL_LUT[idx];
      }
    }

    this.fieldCtx.putImageData(this.fieldImage, 0, 0);
  }

  private drawDraftingGrid(
    ctx: CanvasRenderingContext2D,
    rect: { x: number; y: number; w: number; h: number; cellW: number; cellH: number }
  ): void {
    ctx.save();
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.11)';
    ctx.lineWidth = 1;
    const step = CELLS_PER_METER / 2; // 0.5 m

    ctx.beginPath();
    for (let gx = WALL_THICKNESS; gx <= GRID_NX - WALL_THICKNESS; gx += step) {
      const px = Math.round(rect.x + gx * rect.cellW) + 0.5;
      ctx.moveTo(px, rect.y + WALL_THICKNESS * rect.cellH);
      ctx.lineTo(px, rect.y + (GRID_NY - WALL_THICKNESS) * rect.cellH);
    }
    for (let gy = WALL_THICKNESS; gy <= GRID_NY - WALL_THICKNESS; gy += step) {
      const py = Math.round(rect.y + gy * rect.cellH) + 0.5;
      ctx.moveTo(rect.x + WALL_THICKNESS * rect.cellW, py);
      ctx.lineTo(rect.x + (GRID_NX - WALL_THICKNESS) * rect.cellW, py);
    }
    ctx.stroke();
    ctx.restore();
  }

  private drawCondensationOverlay(
    ctx: CanvasRenderingContext2D,
    rect: { x: number; y: number; cellW: number; cellH: number },
    solver: ConvectionSolver
  ): void {
    ctx.save();
    for (let y = WALL_THICKNESS; y < GRID_NY - WALL_THICKNESS; y++) {
      for (let x = WALL_THICKNESS; x < GRID_NX - WALL_THICKNESS; x++) {
        const c = solver.condensation[solver.idx(x, y)];
        if (c > 0.22) {
          const px = rect.x + x * rect.cellW;
          const py = rect.y + y * rect.cellH;
          ctx.fillStyle = `rgba(186, 230, 253, ${Math.min(0.45, c * 0.42)})`;
          ctx.fillRect(px, py, rect.cellW + 0.5, rect.cellH + 0.5);
          if ((x + y) % 2 === 0 && c > 0.45) {
            ctx.fillStyle = `rgba(224, 242, 254, ${Math.min(0.85, c * 0.8)})`;
            ctx.beginPath();
            ctx.arc(px + rect.cellW * 0.5, py + rect.cellH * 0.5, 1.5, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }
    }
    ctx.restore();
  }

  private drawParticles(
    ctx: CanvasRenderingContext2D,
    rect: { x: number; y: number; cellW: number; cellH: number },
    solver: ConvectionSolver,
    layer: ViewLayer
  ): void {
    const count = solver.particleCount;
    if (this.bucketNext.length < count) {
      this.bucketNext = new Int32Array(count);
    }

    const isHum = layer === 'humidity';
    const styles = isHum ? HUM_BUCKET_STYLES : THERMAL_BUCKET_STYLES;
    const numBuckets = styles.length;
    const bHead = this.bucketHead;
    const bNext = this.bucketNext;
    for (let b = 0; b < numBuckets; b++) bHead[b] = -1;

    const pX = solver.partX;
    const pY = solver.partY;
    const pAge = solver.partAge;
    const pMaxAge = solver.partMaxAge;
    const tX = solver.partTrailX;
    const tY = solver.partTrailY;
    const tHead = solver.partTrailHead;
    const tLen = solver.partTrailLen;
    const tempArr = solver.temp;
    const humArr = solver.absHum;
    const uArr = solver.u;
    const vArr = solver.v;
    const cap = PARTICLE_TRAIL_CAP;
    const capMask = cap - 1;

    // 1. Classify all active particles into quantized color/alpha buckets (zero allocations)
    for (let p = 0; p < count; p++) {
      if (tLen[p] < 2) continue;
      let gx = pX[p] | 0;
      let gy = pY[p] | 0;
      if (gx < 0) gx = 0;
      else if (gx >= GRID_NX) gx = GRID_NX - 1;
      if (gy < 0) gy = 0;
      else if (gy >= GRID_NY) gy = GRID_NY - 1;
      const i = gy * GRID_NX + gx;

      const t = tempArr[i];
      const ui = uArr[i];
      const vi = vArr[i];
      const speed = Math.sqrt(ui * ui + vi * vi);

      const age = pAge[p];
      const rem = pMaxAge[p] - age;
      const fadeIn = age < 14 ? age / 14 : 1;
      const fadeOut = rem < 18 ? (rem > 0 ? rem / 18 : 0) : 1;
      const rawAlpha = (0.22 + speed * 0.085 > 0.92 ? 0.92 : 0.22 + speed * 0.085) * fadeIn * fadeOut;

      let aTier = 0;
      if (rawAlpha >= 0.78) aTier = 3;
      else if (rawAlpha >= 0.56) aTier = 2;
      else if (rawAlpha >= 0.34) aTier = 1;

      let cGroup: number;
      if (isHum) {
        const rh = relativeHumidity(humArr[i], t);
        cGroup = rh > 78 ? 2 : rh > 55 ? 1 : 0;
      } else {
        if (t <= 11) cGroup = 0;
        else if (t <= 17.5) cGroup = 1;
        else if (t >= 27) cGroup = 4;
        else if (t >= 23) cGroup = 3;
        else cGroup = 2;
      }

      const bucket = cGroup * 4 + aTier;
      bNext[p] = bHead[bucket];
      bHead[bucket] = p;
    }

    // 2. Render each non-empty bucket in a single batched Canvas path (<= 20 stroke calls total!)
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = layer === 'airflow' ? 1.85 : 1.45;
    const rx = rect.x;
    const ry = rect.y;
    const cw = rect.cellW;
    const ch = rect.cellH;

    for (let b = 0; b < numBuckets; b++) {
      let p = bHead[b];
      if (p === -1) continue;
      ctx.strokeStyle = styles[b];
      ctx.beginPath();
      while (p !== -1) {
        const len = tLen[p];
        const base = p * cap;
        const startSlot = (tHead[p] - len + cap) & capMask;
        for (let k = 0; k < len; k++) {
          const slot = base + ((startSlot + k) & capMask);
          const sx = rx + tX[slot] * cw;
          const sy = ry + tY[slot] * ch;
          if (k === 0) ctx.moveTo(sx, sy);
          else ctx.lineTo(sx, sy);
        }
        ctx.lineTo(rx + pX[p] * cw, ry + pY[p] * ch);
        p = bNext[p];
      }
      ctx.stroke();
    }

    ctx.restore();
  }

  private drawVelocityVectors(
    ctx: CanvasRenderingContext2D,
    rect: { x: number; y: number; cellW: number; cellH: number },
    solver: ConvectionSolver
  ): void {
    ctx.save();
    const step = 4;
    ctx.lineWidth = 1.15;

    // Batch arrows into 3 temperature color passes instead of ~250 individual stroke() calls
    const colors = [
      'rgba(125, 211, 252, 0.78)', // cold (< 15°C)
      'rgba(226, 232, 240, 0.52)', // neutral
      'rgba(253, 186, 116, 0.78)', // warm (> 24°C)
    ];

    const uArr = solver.u;
    const vArr = solver.v;
    const tArr = solver.temp;
    const ctArr = solver.cellType;
    const maxLen = rect.cellW * 3.1;

    for (let pass = 0; pass < 3; pass++) {
      ctx.strokeStyle = colors[pass];
      ctx.beginPath();

      for (let gy = WALL_THICKNESS + 2; gy < GRID_NY - WALL_THICKNESS - 1; gy += step) {
        const cy = rect.y + (gy + 0.5) * rect.cellH;
        const row = gy * GRID_NX;
        for (let gx = WALL_THICKNESS + 2; gx < GRID_NX - WALL_THICKNESS - 1; gx += step) {
          const i = row + gx;
          if (ctArr[i] !== CELL_AIR) continue;
          const t = tArr[i];
          const bucket = t < 15 ? 0 : t > 24 ? 2 : 1;
          if (bucket !== pass) continue;

          const vx = uArr[i];
          const vy = vArr[i];
          const mag = Math.sqrt(vx * vx + vy * vy);
          if (mag < 0.35) continue;

          const len = mag * 2.1 < maxLen ? mag * 2.1 : maxLen;
          const invMag = 1 / mag;
          const dx = vx * invMag;
          const dy = vy * invMag;
          const cx = rect.x + (gx + 0.5) * rect.cellW;
          const ex = cx + dx * len;
          const ey = cy + dy * len;

          const head = len * 0.42 < 5 ? len * 0.42 : 5;
          // cos(0.5) ≈ 0.87758, sin(0.5) ≈ 0.47943 — avoids trig calls per arrow!
          const hx = dx * 0.87758;
          const hy = dy * 0.87758;
          const px = -dy * 0.47943;
          const py = dx * 0.47943;

          ctx.moveTo(cx, cy);
          ctx.lineTo(ex, ey);
          ctx.lineTo(ex - head * (hx - px), ey - head * (hy - py));
          ctx.moveTo(ex, ey);
          ctx.lineTo(ex - head * (hx + px), ey - head * (hy + py));
        }
      }

      ctx.stroke();
    }

    ctx.restore();
  }

  private drawWalls(
    ctx: CanvasRenderingContext2D,
    rect: { x: number; y: number; w: number; h: number; cellW: number; cellH: number },
    solver: ConvectionSolver,
    layer: ViewLayer
  ): void {
    // 1. Update crisp 96x48 wall fill (live FLIR wall temperature gradient in thermal mode, slate otherwise)
    const wfPixels = this.wallFillPixels32;
    const ctArr = solver.cellType;
    const tempArr = solver.temp;
    const total = GRID_NX * GRID_NY;
    const lutLast = LUT_SIZE - 1;

    if (layer === 'thermal') {
      for (let i = 0; i < total; i++) {
        if (ctArr[i] === CELL_WALL) {
          let idx = ((tempArr[i] - THERMAL_MIN) * THERMAL_SCALE + 0.5) | 0;
          if (idx < 0) idx = 0;
          else if (idx > lutLast) idx = lutLast;
          wfPixels[i] = WALL_THERMAL_LUT[idx];
        } else {
          wfPixels[i] = TRANSPARENT_PIXEL;
        }
      }
      this.wallFillCtx.putImageData(this.wallFillImage, 0, 0);
      this.wallFillCacheLayer = 'thermal';
      this.wallFillCacheGeomVer = solver.geometryVersion;
    } else if (
      this.wallFillCacheLayer !== layer ||
      this.wallFillCacheGeomVer !== solver.geometryVersion
    ) {
      for (let i = 0; i < total; i++) {
        wfPixels[i] = ctArr[i] === CELL_WALL ? WALL_BASE_PIXEL : TRANSPARENT_PIXEL;
      }
      this.wallFillCtx.putImageData(this.wallFillImage, 0, 0);
      this.wallFillCacheLayer = layer;
      this.wallFillCacheGeomVer = solver.geometryVersion;
    }

    ctx.save();
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(this.wallFillCanvas, rect.x, rect.y, rect.w, rect.h);
    ctx.restore();

    // 2. Cached HiDPI architectural hatching + crisp inner/outer wall borders overlaid cleanly on top
    const dpr = Math.min(2, typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);
    const cacheW = Math.max(1, Math.ceil(rect.w));
    const cacheH = Math.max(1, Math.ceil(rect.h));

    if (
      this.wallCacheGeomVer !== solver.geometryVersion ||
      this.wallCacheW !== cacheW ||
      this.wallCacheH !== cacheH ||
      this.wallCacheDpr !== dpr
    ) {
      this.wallCacheGeomVer = solver.geometryVersion;
      this.wallCacheW = cacheW;
      this.wallCacheH = cacheH;
      this.wallCacheDpr = dpr;

      const pad = 2; // small 2px padding so outer strokeRect never clips
      this.wallCanvas.width = Math.ceil((cacheW + pad * 2) * dpr);
      this.wallCanvas.height = Math.ceil((cacheH + pad * 2) * dpr);

      const wCtx = this.wallCtx;
      wCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      wCtx.clearRect(0, 0, cacheW + pad * 2, cacheH + pad * 2);

      // Subtle diagonal architectural hatching on all wall cells
      wCtx.strokeStyle = 'rgba(203, 213, 225, 0.22)';
      wCtx.lineWidth = 0.85;
      wCtx.beginPath();
      for (let y = 0; y < GRID_NY; y++) {
        for (let x = 0; x < GRID_NX; x++) {
          if (ctArr[y * GRID_NX + x] !== CELL_WALL) continue;
          if (((x + y) & 1) === 0) {
            const px = pad + x * rect.cellW;
            const py = pad + y * rect.cellH;
            wCtx.moveTo(px, py + rect.cellH);
            wCtx.lineTo(px + rect.cellW, py);
          }
        }
      }
      wCtx.stroke();

      // Crisp structural edges where solid walls border room air (separates masonry from airflow cleanly)
      wCtx.strokeStyle = 'rgba(148, 163, 184, 0.55)';
      wCtx.lineWidth = 1.0;
      wCtx.beginPath();
      for (let y = 0; y < GRID_NY; y++) {
        for (let x = 0; x < GRID_NX; x++) {
          if (ctArr[y * GRID_NX + x] !== CELL_WALL) continue;
          const px = pad + x * rect.cellW;
          const py = pad + y * rect.cellH;
          if (x > 0 && ctArr[y * GRID_NX + x - 1] === CELL_AIR) {
            wCtx.moveTo(px, py);
            wCtx.lineTo(px, py + rect.cellH);
          }
          if (x < GRID_NX - 1 && ctArr[y * GRID_NX + x + 1] === CELL_AIR) {
            wCtx.moveTo(px + rect.cellW, py);
            wCtx.lineTo(px + rect.cellW, py + rect.cellH);
          }
          if (y > 0 && ctArr[(y - 1) * GRID_NX + x] === CELL_AIR) {
            wCtx.moveTo(px, py);
            wCtx.lineTo(px + rect.cellW, py);
          }
          if (y < GRID_NY - 1 && ctArr[(y + 1) * GRID_NX + x] === CELL_AIR) {
            wCtx.moveTo(px, py + rect.cellH);
            wCtx.lineTo(px + rect.cellW, py + rect.cellH);
          }
        }
      }
      wCtx.stroke();

      // Clean outline around outer room perimeter
      wCtx.strokeStyle = '#64748B';
      wCtx.lineWidth = 1.25;
      wCtx.strokeRect(pad, pad, rect.w, rect.h);
    }

    ctx.drawImage(this.wallCanvas, rect.x - 2, rect.y - 2, cacheW + 4, cacheH + 4);
  }

  private drawElement(
    ctx: CanvasRenderingContext2D,
    rect: { x: number; y: number; cellW: number; cellH: number },
    el: RoomElement,
    solver: ConvectionSolver,
    isSelected: boolean,
    animPhase: number,
    isHovered = false
  ): void {
    const px = rect.x + el.x * rect.cellW;
    const py = rect.y + el.y * rect.cellH;
    const pw = el.w * rect.cellW;
    const ph = el.h * rect.cellH;

    ctx.save();

    if (el.kind === 'window') {
      const winMode = el.enabled ? getWindowOpenMode(el) : 'closed';
      const isOpen = winMode === 'open';

      if (isOpen) {
        // Open window frame + clear airflow passage + inward-tilted sash leaf
        ctx.fillStyle = 'rgba(56, 189, 248, 0.12)';
        ctx.fillRect(px, py, pw, ph);

        // Top/bottom (or left/right for skylight) window frame mullions
        ctx.fillStyle = '#334155';
        ctx.strokeStyle = '#BAE6FD';
        ctx.lineWidth = 1.4;
        if (el.wallSide === 'top') {
          const frameW = Math.max(3, rect.cellW * 0.9);
          ctx.fillRect(px, py, frameW, ph);
          ctx.fillRect(px + pw - frameW, py, frameW, ph);
          ctx.strokeRect(px + 0.5, py + 0.5, frameW - 1, ph - 1);
          ctx.strokeRect(px + pw - frameW + 0.5, py + 0.5, frameW - 1, ph - 1);

          // Propped skylight sash angled upward
          const lift = Math.max(8, rect.cellH * 1.6);
          ctx.strokeStyle = '#E0F2FE';
          ctx.lineWidth = 2.2;
          ctx.beginPath();
          ctx.moveTo(px + frameW, py + ph * 0.5);
          ctx.lineTo(px + pw - frameW, py - lift);
          ctx.stroke();

          ctx.strokeStyle = 'rgba(186, 230, 253, 0.55)';
          ctx.lineWidth = 1;
          ctx.setLineDash([3, 3]);
          ctx.beginPath();
          ctx.moveTo(px + pw - frameW, py + ph * 0.5);
          ctx.lineTo(px + pw - frameW, py - lift);
          ctx.stroke();
          ctx.setLineDash([]);
        } else {
          const frameH = Math.max(3, rect.cellH * 0.9);
          ctx.fillRect(px, py, pw, frameH);
          ctx.fillRect(px, py + ph - frameH, pw, frameH);
          ctx.strokeRect(px + 0.5, py + 0.5, pw - 1, frameH - 1);
          ctx.strokeRect(px + 0.5, py + ph - frameH + 0.5, pw - 1, frameH - 1);

          // Architectural windowsill
          const sillProtrude = rect.cellW * 2.0;
          const sillH = Math.max(3.5, rect.cellH * 0.55);
          const sillY = py + ph - sillH * 0.45;
          const sillX = el.wallSide === 'left' ? px + pw * 0.35 : px - sillProtrude;
          const sillW = pw * 0.65 + sillProtrude;
          ctx.fillStyle = '#CBD5E1';
          ctx.fillRect(sillX, sillY, sillW, sillH);
          ctx.strokeStyle = '#94A3B8';
          ctx.lineWidth = 0.8;
          ctx.strokeRect(sillX, sillY, sillW, sillH);

          // Inward-tilted casement sash leaf (hinged at bottom, tilted inward at top)
          const tiltIn = Math.max(10, rect.cellW * 2.1);
          const baseEdgeX = el.wallSide === 'left' ? px + pw : px;
          const topTipX = el.wallSide === 'left' ? baseEdgeX + tiltIn : baseEdgeX - tiltIn;
          const topY = py + frameH + 1;
          const botY = py + ph - frameH;

          // Subtle glass wedge fill
          ctx.fillStyle = 'rgba(125, 211, 252, 0.14)';
          ctx.beginPath();
          ctx.moveTo(baseEdgeX, botY);
          ctx.lineTo(baseEdgeX, topY);
          ctx.lineTo(topTipX, topY + 2);
          ctx.closePath();
          ctx.fill();

          // Crisp tilted sash leaf stroke
          ctx.strokeStyle = '#E0F2FE';
          ctx.lineWidth = 2.2;
          ctx.beginPath();
          ctx.moveTo(baseEdgeX, botY);
          ctx.lineTo(topTipX, topY + 2);
          ctx.stroke();

          // Dashed opening arc at top
          ctx.strokeStyle = 'rgba(186, 230, 253, 0.55)';
          ctx.lineWidth = 1;
          ctx.setLineDash([3, 3]);
          ctx.beginPath();
          ctx.moveTo(baseEdgeX, topY);
          ctx.lineTo(topTipX, topY + 2);
          ctx.stroke();
          ctx.setLineDash([]);
        }

        ctx.fillStyle = '#E0F2FE';
        ctx.font = '500 9.5px "IBM Plex Mono", monospace';
        const openTag = 'открыто';
        const tagW = ctx.measureText(openTag).width;
        const tagX =
          el.wallSide === 'right'
            ? px - tagW - 14
            : el.wallSide === 'top'
            ? px + 2
            : px + pw + 14;
        const tagY = el.wallSide === 'top' ? py + ph + 12 : py + 11;
        ctx.fillText(openTag, tagX, tagY);
      } else {
        // Closed or micro-vented window frame & double glazing
        ctx.fillStyle = '#0F172A';
        ctx.fillRect(px, py, pw, ph);
        ctx.fillStyle = solver.env.outdoorTemp <= 0 ? '#38BDF8' : '#7DD3FC';
        ctx.globalAlpha = el.enabled ? 0.55 : 0.25;
        ctx.fillRect(px + pw * 0.22, py + 1, pw * 0.56, ph - 2);
        ctx.globalAlpha = 1;

        ctx.strokeStyle = '#BAE6FD';
        ctx.lineWidth = 1.6;
        ctx.strokeRect(px + 1, py + 1, pw - 2, ph - 2);

        // Center pane divider
        ctx.strokeStyle = '#E0F2FE';
        ctx.lineWidth = 1;
        ctx.beginPath();
        if (el.wallSide === 'top') {
          ctx.moveTo(px, py + ph / 2);
          ctx.lineTo(px + pw, py + ph / 2);
        } else {
          ctx.moveTo(px + pw / 2, py);
          ctx.lineTo(px + pw / 2, py + ph);
        }
        ctx.stroke();

        // Architectural windowsill (подоконник) protruding 2 cells inward on side windows
        if (el.wallSide === 'left' || el.wallSide === 'right') {
          const sillProtrude = rect.cellW * 2.0;
          const sillH = Math.max(3.5, rect.cellH * 0.55);
          const sillY = py + ph - sillH * 0.45;
          const sillX = el.wallSide === 'left' ? px + pw * 0.35 : px - sillProtrude;
          const sillW = pw * 0.65 + sillProtrude;

          ctx.fillStyle = '#CBD5E1';
          ctx.fillRect(sillX, sillY, sillW, sillH);
          ctx.fillStyle = '#475569';
          ctx.fillRect(sillX, sillY + sillH - 1.2, sillW, 1.2);
          ctx.strokeStyle = '#94A3B8';
          ctx.lineWidth = 0.8;
          ctx.strokeRect(sillX, sillY, sillW, sillH);
        }

        if (winMode === 'micro') {
          ctx.fillStyle = '#E0F2FE';
          ctx.font = '500 9px "IBM Plex Mono", monospace';
          const ventLabelX = el.wallSide === 'right' ? px - 28 : px + pw + 4;
          ctx.fillText('щель', ventLabelX, py + 10);
        }
      }
    } else if (el.kind === 'radiator') {
      // Realistic side-profile cross-section of a 2-panel convector radiator (12.5 cm deep × 50 cm tall)
      const active = el.enabled;
      const powerFrac = Math.max(0.15, Math.min(1, (el.powerWatts - 400) / 2400));

      // Subtle thermal glow scaled by powerWatts
      if (active) {
        ctx.fillStyle = `rgba(249, 115, 22, ${0.12 + powerFrac * 0.24})`;
        ctx.fillRect(px - 3, py - 2, pw + 6, ph + 4);
      }

      // Wall mounting brackets (кронштейны) if placed near left or right wall
      const nearLeftWall = el.x <= WALL_THICKNESS + 1;
      const nearRightWall = el.x + el.w >= GRID_NX - WALL_THICKNESS - 1;
      if (nearLeftWall || nearRightWall) {
        ctx.fillStyle = '#94A3B8';
        const brX = nearLeftWall ? px - 3 : px + pw;
        ctx.fillRect(brX, py + ph * 0.18, 3, 2);
        ctx.fillRect(brX, py + ph * 0.78, 3, 2);
      }

      // Inner convector fin channel body
      ctx.fillStyle = active ? '#C2410C' : '#334155';
      ctx.fillRect(px + 1, py + 2, Math.max(4, pw - 2), ph - 4);

      // Front & rear slim water panels (side profile)
      const panelW = Math.max(2.6, Math.min(4.5, pw * 0.28));
      ctx.fillStyle = active ? '#F97316' : '#64748B';
      ctx.strokeStyle = active ? '#FFEDD5' : '#94A3B8';
      ctx.lineWidth = 0.8;
      // Rear panel
      ctx.fillRect(px + 0.5, py + 1.5, panelW, ph - 3);
      ctx.strokeRect(px + 0.5, py + 1.5, panelW, ph - 3);
      // Front panel
      ctx.fillRect(px + pw - panelW - 0.5, py + 1.5, panelW, ph - 3);
      ctx.strokeRect(px + pw - panelW - 0.5, py + 1.5, panelW, ph - 3);

      // Top & bottom collector manifold caps
      ctx.fillStyle = active ? '#FB923C' : '#475569';
      ctx.fillRect(px, py + 1, pw, 2.5);
      ctx.fillRect(px, py + ph - 3.5, pw, 2.5);

      // Top & bottom circular pipe hubs in side profile
      const hubR = Math.max(1.8, Math.min(2.8, pw * 0.18));
      ctx.fillStyle = active ? '#FED7AA' : '#94A3B8';
      ctx.beginPath();
      ctx.arc(px + pw * 0.5, py + 5.5, hubR, 0, Math.PI * 2);
      ctx.arc(px + pw * 0.5, py + ph - 5.5, hubR, 0, Math.PI * 2);
      ctx.fill();

      // Clean non-clipping micro-label showing temperature & kW
      ctx.font = '500 9.5px "IBM Plex Mono", monospace';
      ctx.fillStyle = active ? '#FED7AA' : '#94A3B8';
      const radLabel = active
        ? `${el.targetTemp}°C · ${(el.powerWatts / 1000).toFixed(1)}кВт`
        : 'выкл';
      const lw = ctx.measureText(radLabel).width;
      const lx = nearRightWall ? px - lw - 5 : px + pw + 5;
      ctx.fillText(radLabel, lx, py + ph * 0.5 + 3);
    } else if (el.kind === 'stove') {
      const active = el.enabled;
      const hasFlue = el.hasFlue !== false;

      if (hasFlue) {
        // Vertical steel chimney pipe up through ceiling (translucent to indicate air flows freely around pipe)
        const pipeGridX = el.x + Math.floor(el.w / 2);
        const pipePx = rect.x + pipeGridX * rect.cellW + rect.cellW * 0.08;
        const pipeW = rect.cellW * 0.84;
        const pipeGrad = ctx.createLinearGradient(pipePx, 0, pipePx + pipeW, 0);
        pipeGrad.addColorStop(0, 'rgba(51, 65, 85, 0.78)');
        pipeGrad.addColorStop(0.5, active ? 'rgba(154, 52, 18, 0.82)' : 'rgba(100, 116, 139, 0.75)');
        pipeGrad.addColorStop(1, 'rgba(30, 41, 59, 0.78)');
        ctx.fillStyle = pipeGrad;
        ctx.fillRect(pipePx, rect.y, pipeW, py - rect.y + 2);
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.65)';
        ctx.lineWidth = 0.9;
        ctx.strokeRect(pipePx, rect.y, pipeW, py - rect.y + 2);
      } else {
        // Rear-wall flue exit collar behind top of stove (flue goes directly into wall behind stove)
        const collarR = Math.max(3.5, rect.cellW * 0.55);
        const collarCx = px + pw * 0.5;
        const collarCy = py - collarR * 0.35;
        ctx.fillStyle = '#334155';
        ctx.strokeStyle = active ? '#FB923C' : '#64748B';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.arc(collarCx, collarCy, collarR, Math.PI, 0);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }

      // Cast-iron wood stove body
      ctx.fillStyle = '#1E293B';
      ctx.strokeStyle = active ? '#FB923C' : '#64748B';
      ctx.lineWidth = 1.6;
      ctx.fillRect(px, py, pw, ph);
      ctx.strokeRect(px, py, pw, ph);

      // Stove top plate
      ctx.fillStyle = active ? '#C2410C' : '#475569';
      ctx.fillRect(px - 2, py, pw + 4, 4);

      // Firebox glass window with subtle animated ember glow
      const fx = px + pw * 0.2;
      const fy = py + ph * 0.25;
      const fw = pw * 0.6;
      const fh = ph * 0.42;
      if (active) {
        const flicker = 0.85 + 0.15 * Math.sin(animPhase * 7);
        const fireGrad = ctx.createLinearGradient(fx, fy + fh, fx, fy);
        fireGrad.addColorStop(0, `rgba(253, 224, 71, ${flicker})`);
        fireGrad.addColorStop(0.45, `rgba(249, 115, 22, ${flicker})`);
        fireGrad.addColorStop(1, 'rgba(153, 27, 27, 0.9)');
        ctx.fillStyle = fireGrad;
      } else {
        ctx.fillStyle = '#0F172A';
      }
      ctx.fillRect(fx, fy, fw, fh);
      ctx.strokeStyle = '#94A3B8';
      ctx.lineWidth = 1;
      ctx.strokeRect(fx, fy, fw, fh);

      // Ash door / air intake vent at bottom
      ctx.fillStyle = '#0F172A';
      ctx.fillRect(px + pw * 0.28, py + ph * 0.78, pw * 0.44, ph * 0.14);

      // Label
      ctx.font = '600 10px "IBM Plex Sans", sans-serif';
      ctx.fillStyle = active ? '#FED7AA' : '#94A3B8';
      ctx.fillText(
        active ? `Печь · ${el.surfaceTemp}°C` : 'Печь (выкл)',
        px - 4,
        py - 6
      );
    } else if (el.kind === 'vent') {
      const active = el.enabled;
      const isExhaust = el.mode === 'exhaust';
      const isSupply = el.mode === 'supply';

      ctx.fillStyle = !active
        ? '#334155'
        : isExhaust
        ? 'rgba(245, 158, 11, 0.28)'
        : isSupply
        ? 'rgba(14, 165, 233, 0.30)'
        : 'rgba(148, 163, 184, 0.26)';
      ctx.fillRect(px, py, pw, ph);

      ctx.strokeStyle = !active
        ? '#64748B'
        : isExhaust
        ? '#F59E0B'
        : isSupply
        ? '#38BDF8'
        : '#CBD5E1';
      ctx.lineWidth = 1.6;
      ctx.strokeRect(px + 0.5, py + 0.5, pw - 1, ph - 1);

      if (active && (isExhaust || isSupply)) {
        // Animated rotating fan symbol
        const cx = px + pw / 2;
        const cy = py + ph / 2;
        const r = Math.min(pw, ph) * 0.38;
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(animPhase * (isExhaust ? 6 : -6));
        ctx.strokeStyle = isExhaust ? '#FDE68A' : '#BAE6FD';
        ctx.lineWidth = 1.5;
        for (let b = 0; b < 3; b++) {
          const a = (b * Math.PI * 2) / 3;
          ctx.beginPath();
          ctx.moveTo(0, 0);
          ctx.lineTo(Math.cos(a) * r, Math.sin(a) * r);
          ctx.stroke();
        }
        ctx.restore();
      } else if (active) {
        // Passive grille louver slats
        ctx.strokeStyle = 'rgba(226, 232, 240, 0.7)';
        ctx.lineWidth = 1;
        const slats = Math.max(2, Math.round(Math.max(pw, ph) / 6));
        ctx.beginPath();
        if (ph >= pw) {
          for (let s = 1; s < slats; s++) {
            const sy = py + (ph * s) / slats;
            ctx.moveTo(px + 2, sy);
            ctx.lineTo(px + pw - 2, sy - 2);
          }
        } else {
          for (let s = 1; s < slats; s++) {
            const sx = px + (pw * s) / slats;
            ctx.moveTo(sx, py + 2);
            ctx.lineTo(sx - 2, py + ph - 2);
          }
        }
        ctx.stroke();
      }

      // Dimension & mode micro-label cleanly positioned next to vent
      ctx.font = '500 10px "IBM Plex Mono", monospace';
      ctx.fillStyle = !active
        ? '#94A3B8'
        : isExhaust
        ? '#FDE68A'
        : isSupply
        ? '#BAE6FD'
        : '#E2E8F0';
      const modeTag = !active
        ? 'закр.'
        : isExhaust
        ? `вытяжка ${el.sizeCm}см`
        : isSupply
        ? `приток ${el.sizeCm}см`
        : `${el.sizeCm}см`;
      const tx =
        el.placement === 'exterior-right'
          ? px - ctx.measureText(modeTag).width - 6
          : el.placement === 'exterior-top'
          ? px
          : px + pw + 5;
      const ty =
        el.placement === 'exterior-top' ? py + ph + 12 : py + Math.max(10, ph / 2 + 3);
      ctx.fillText(modeTag, tx, ty);
    } else if (el.kind === 'moisture') {
      const active = el.enabled;
      const intensityFrac = Math.max(0.2, Math.min(1, el.intensity / 100));

      // Place chrome riser pipe on the side nearest a solid wall (or left edge by default)
      let wallLeft = false;
      let wallRight = false;
      const midGy = Math.min(GRID_NY - WALL_THICKNESS - 1, Math.floor(el.y + el.h * 0.5));
      for (let d = 1; d <= 6; d++) {
        if (el.x - d >= 0 && solver.cellType[solver.idx(el.x - d, midGy)] === CELL_WALL) {
          wallLeft = true;
          break;
        }
      }
      for (let d = 1; d <= 6; d++) {
        if (el.x + el.w - 1 + d < GRID_NX && solver.cellType[solver.idx(el.x + el.w - 1 + d, midGy)] === CELL_WALL) {
          wallRight = true;
          break;
        }
      }
      const pipeOnRight = wallRight && !wallLeft;

      const trayH = Math.max(4.5, rect.cellH * 0.65);
      const trayY = py + ph - trayH;
      const headX = px + pw * 0.5;
      const headY = py + Math.max(5, rect.cellH * 0.9);
      const headW = Math.max(14, Math.min(28, pw * 0.36));
      const pipeX = pipeOnRight ? px + pw - 3 : px + 3;

      // 1. Conical water spray & buoyant warm steam wisps (rendered behind hardware)
      if (active) {
        const coneTopHalf = headW * 0.42;
        const coneBotHalf = pw * 0.46;

        // Soft translucent water-mist cone backdrop
        const coneGrad = ctx.createLinearGradient(headX, headY, headX, trayY);
        coneGrad.addColorStop(0, `rgba(186, 230, 253, ${0.22 * intensityFrac})`);
        coneGrad.addColorStop(0.55, `rgba(125, 211, 252, ${0.13 * intensityFrac})`);
        coneGrad.addColorStop(1, `rgba(186, 230, 253, ${0.18 * intensityFrac})`);
        ctx.fillStyle = coneGrad;
        ctx.beginPath();
        ctx.moveTo(headX - coneTopHalf, headY + 2);
        ctx.lineTo(headX + coneTopHalf, headY + 2);
        ctx.lineTo(headX + coneBotHalf, trayY);
        ctx.lineTo(headX - coneBotHalf, trayY);
        ctx.closePath();
        ctx.fill();

        // Crisp animated falling water droplet streams inside the cone
        const rays = 7;
        ctx.lineCap = 'round';
        for (let r = 0; r < rays; r++) {
          const f = (r / (rays - 1)) * 2 - 1; // -1 .. +1
          const topX = headX + f * coneTopHalf;
          const botX = headX + f * coneBotHalf;
          const edgeFade = 1 - Math.abs(f) * 0.28;
          ctx.strokeStyle = `rgba(186, 230, 253, ${(0.28 + 0.34 * intensityFrac) * edgeFade})`;
          ctx.lineWidth = Math.abs(f) < 0.45 ? 1.25 : 0.95;
          ctx.setLineDash([4.5, 6.5]);
          ctx.lineDashOffset = -(animPhase * (46 + 22 * intensityFrac) + r * 3.7);
          ctx.beginPath();
          ctx.moveTo(topX, headY + 3);
          ctx.lineTo(botX, trayY - 1);
          ctx.stroke();
        }
        ctx.setLineDash([]);

        // Animated splash mist micro-droplets above the shower tray
        for (let d = 0; d < 6; d++) {
          const cycle = (animPhase * 2.4 + d * 0.37) % 1;
          const spread = ((d % 2 === 0 ? 1 : -1) * (0.18 + (d / 6) * 0.72)) * coneBotHalf;
          const sx = headX + spread + Math.sin(animPhase * 3 + d) * 1.5;
          const sy = trayY - 1 - Math.sin(cycle * Math.PI) * (4 + 4 * intensityFrac);
          const alpha = (1 - cycle) * 0.65 * intensityFrac;
          ctx.fillStyle = `rgba(224, 242, 254, ${alpha})`;
          ctx.beginPath();
          ctx.arc(sx, sy, 1.25, 0, Math.PI * 2);
          ctx.fill();
        }

        // Rising warm steam wisps around the outer edges of the falling cone
        if (el.waterTemp >= 28) {
          const steamStrength = Math.min(1, ((el.waterTemp - 26) / 18) * intensityFrac);
          ctx.lineWidth = 1.6;
          for (let w = 0; w < 4; w++) {
            const side = w % 2 === 0 ? -1 : 1;
            const phase = (animPhase * 0.48 + w * 0.27) % 1;
            const baseY = trayY - ph * (0.18 + phase * 0.68);
            const baseX = headX + side * (pw * (0.38 + phase * 0.14));
            const alpha = Math.sin(phase * Math.PI) * 0.34 * steamStrength;
            ctx.strokeStyle = `rgba(224, 242, 254, ${alpha})`;
            ctx.beginPath();
            ctx.moveTo(baseX, baseY + 10);
            ctx.quadraticCurveTo(
              baseX + side * 4 * Math.sin(animPhase * 2.2 + w),
              baseY + 4,
              baseX + side * 2,
              baseY - 6
            );
            ctx.stroke();
          }
        }
      }

      // 2. Chrome vertical riser pipe, curved overhead arm, and mixer valve
      const mixerY = py + ph * 0.48;
      ctx.strokeStyle = active ? '#CBD5E1' : '#64748B';
      ctx.lineWidth = 2.1;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(pipeX, mixerY + 5);
      ctx.lineTo(pipeX, py + 2);
      ctx.lineTo(headX, py + 2);
      ctx.lineTo(headX, headY);
      ctx.stroke();

      // Mixer block & lever
      ctx.fillStyle = active ? '#E2E8F0' : '#64748B';
      ctx.fillRect(pipeX - 2.5, mixerY - 2, 5, 6);
      ctx.strokeStyle = active ? '#38BDF8' : '#475569';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(pipeX, mixerY + 1);
      ctx.lineTo(pipeX + (pipeOnRight ? -5.5 : 5.5), mixerY - 1.5);
      ctx.stroke();

      // 3. Rain showerhead disc
      ctx.fillStyle = active ? '#E2E8F0' : '#64748B';
      ctx.fillRect(headX - headW / 2, headY - 1.5, headW, 3.2);
      if (active) {
        ctx.fillStyle = '#7DD3FC';
        ctx.fillRect(headX - headW / 2 + 1.5, headY + 1.5, headW - 3, 1.4);
      }

      // 4. Low-profile shower tray (поддон) at floor level
      const trayGrad = ctx.createLinearGradient(px, trayY, px, trayY + trayH);
      trayGrad.addColorStop(0, '#CBD5E1');
      trayGrad.addColorStop(1, '#475569');
      ctx.fillStyle = trayGrad;
      ctx.fillRect(px + 1, trayY, pw - 2, trayH);
      ctx.strokeStyle = '#94A3B8';
      ctx.lineWidth = 0.9;
      ctx.strokeRect(px + 1, trayY, pw - 2, trayH);
      // Drain grate mark
      ctx.fillStyle = '#0F172A';
      ctx.fillRect(headX - 5, trayY + 1, 10, 1.6);

      ctx.font = '500 10px "IBM Plex Sans", sans-serif';
      ctx.fillStyle = active ? '#BAE6FD' : '#94A3B8';
      ctx.fillText(active ? `Душ · ${el.waterTemp}°C` : 'Душ (выкл)', px + 2, py - 5);
    }

    // Selection or hover-grab outline
    if (isSelected) {
      ctx.strokeStyle = '#38BDF8';
      ctx.lineWidth = 2;
      ctx.setLineDash([4, 3]);
      ctx.strokeRect(px - 3, py - 3, pw + 6, ph + 6);
      ctx.setLineDash([]);
    } else if (isHovered) {
      ctx.strokeStyle = 'rgba(125, 211, 252, 0.78)';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(px - 2.5, py - 2.5, pw + 5, ph + 5);
    }

    ctx.restore();
  }

  private drawRulersAndExteriorLabels(
    ctx: CanvasRenderingContext2D,
    rect: { x: number; y: number; w: number; h: number; cellW: number; cellH: number },
    solver: ConvectionSolver,
    recordingCaption?: string | null
  ): void {
    ctx.save();
    ctx.font = '500 10.5px "IBM Plex Mono", monospace';
    ctx.fillStyle = '#94A3B8';
    ctx.strokeStyle = '#475569';
    ctx.lineWidth = 1;

    // Horizontal meter ruler along bottom (0m .. 6m)
    const rulerY = rect.y + rect.h + 10;
    ctx.beginPath();
    ctx.moveTo(rect.x, rulerY);
    ctx.lineTo(rect.x + rect.w, rulerY);
    for (let m = 0; m <= 6; m++) {
      const mx = rect.x + m * CELLS_PER_METER * rect.cellW;
      ctx.moveTo(mx, rulerY - 3);
      ctx.lineTo(mx, rulerY + 3);
      const label = `${m} м`;
      const tw = ctx.measureText(label).width;
      ctx.fillText(label, mx - tw / 2, rulerY + 15);
    }
    ctx.stroke();

    // Vertical height ruler along left (0m floor .. 3m ceiling)
    const rulerX = rect.x - 10;
    ctx.beginPath();
    ctx.moveTo(rulerX, rect.y);
    ctx.lineTo(rulerX, rect.y + rect.h);
    for (let m = 0; m <= 3; m++) {
      const my = rect.y + rect.h - m * CELLS_PER_METER * rect.cellH;
      ctx.moveTo(rulerX - 3, my);
      ctx.lineTo(rulerX + 3, my);
      const label = `${m}м`;
      const tw = ctx.measureText(label).width;
      ctx.fillText(label, rulerX - tw - 6, my + 3.5);
    }
    ctx.stroke();

    // Outdoor condition caption along top edge
    const outTempStr =
      solver.env.outdoorTemp > 0
        ? `+${solver.env.outdoorTemp}°C`
        : `${solver.env.outdoorTemp}°C`;
    const outColor =
      solver.env.outdoorTemp <= 0
        ? '#7DD3FC'
        : solver.env.outdoorTemp >= 25
        ? '#FDBA74'
        : '#CBD5E1';

    ctx.font = '500 11px "IBM Plex Sans", sans-serif';
    ctx.fillStyle = outColor;
    const outdoorText = `Улица: ${outTempStr} · Влажность ${solver.env.outdoorRH}%`;
    ctx.fillText(outdoorText, rect.x, rect.y - 11);

    if (recordingCaption) {
      ctx.font = '500 10.5px "IBM Plex Mono", monospace';
      const capW = ctx.measureText(recordingCaption).width;
      const capX = rect.x + rect.w - capW;
      // Red REC indicator dot baked into video frame
      ctx.fillStyle = '#EF4444';
      ctx.beginPath();
      ctx.arc(capX - 9, rect.y - 14.5, 3.2, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#F8FAFC';
      ctx.fillText(recordingCaption, capX, rect.y - 11);
    } else {
      const scaleText = 'Разрез помещения 6.0 × 3.0 м';
      ctx.fillStyle = '#94A3B8';
      const stW = ctx.measureText(scaleText).width;
      ctx.fillText(scaleText, rect.x + rect.w - stW, rect.y - 11);
    }

    // Top-center compact solar badge + ray direction arrow when sun is enabled
    const solarInt = solver.env.solarIntensity ?? 0;
    if (solarInt >= 1) {
      const angleDeg = Math.max(-75, Math.min(75, solver.env.solarAngle ?? -40));
      const rad = (angleDeg * Math.PI) / 180;
      const rdx = -Math.sin(rad);
      const rdy = Math.cos(rad);
      const cx = rect.x + rect.w * 0.5;
      const cy = rect.y - 14.5;

      // Tiny glowing sun icon
      ctx.fillStyle = '#FACC15';
      ctx.beginPath();
      ctx.arc(cx - 46, cy, 3.6, 0, Math.PI * 2);
      ctx.fill();

      // Tiny directional ray arrow matching exact beam slope
      const ax0 = cx - 35 - rdx * 5;
      const ay0 = cy - rdy * 4;
      const ax1 = cx - 35 + rdx * 5;
      const ay1 = cy + rdy * 4;
      ctx.strokeStyle = '#FDE047';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(ax0, ay0);
      ctx.lineTo(ax1, ay1);
      // Arrowhead
      const headLen = 3.5;
      const aAng = Math.atan2(rdy, rdx);
      ctx.moveTo(ax1, ay1);
      ctx.lineTo(ax1 - headLen * Math.cos(aAng - 0.55), ay1 - headLen * Math.sin(aAng - 0.55));
      ctx.moveTo(ax1, ay1);
      ctx.lineTo(ax1 - headLen * Math.cos(aAng + 0.55), ay1 - headLen * Math.sin(aAng + 0.55));
      ctx.stroke();

      ctx.font = '500 10.5px "IBM Plex Mono", monospace';
      ctx.fillStyle = '#FDE047';
      ctx.fillText(`${Math.round(solarInt)} Вт/м²`, cx - 24, rect.y - 11);
    }

    ctx.restore();
  }

  private drawSolarBeams(
    ctx: CanvasRenderingContext2D,
    rect: { x: number; y: number; w: number; h: number; cellW: number; cellH: number },
    solver: ConvectionSolver
  ): void {
    const intensity = solver.env.solarIntensity ?? 0;
    if (intensity < 1) return;

    const normInt = Math.max(0.18, Math.min(1.0, intensity / 750));
    const angleDeg = Math.max(-75, Math.min(75, solver.env.solarAngle ?? -40));
    const rad = (angleDeg * Math.PI) / 180;
    const rayDx = -Math.sin(rad);
    const rayDy = Math.cos(rad);

    ctx.save();

    // 1. Subtle incoming golden rays outside each sunlit window
    for (const el of solver.elements) {
      if (!el.enabled || el.kind !== 'window') continue;
      const cosInc =
        el.wallSide === 'left' ? rayDx : el.wallSide === 'right' ? -rayDx : rayDy;
      if (cosInc <= 0.04) continue;

      const span = el.wallSide === 'top' ? el.w : el.h;
      const rayCount = Math.max(2, Math.min(5, Math.round(span / 4)));
      const extLenPx = Math.min(20, Math.max(12, rect.cellW * 2.1));

      ctx.strokeStyle = `rgba(253, 224, 71, ${(0.45 * normInt * Math.min(1, cosInc + 0.25)).toFixed(3)})`;
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      for (let k = 0; k < rayCount; k++) {
        const frac = (k + 0.5) / rayCount;
        let wx: number;
        let wy: number;
        if (el.wallSide === 'left') {
          wx = rect.x;
          wy = rect.y + (el.y + el.h * frac) * rect.cellH;
        } else if (el.wallSide === 'right') {
          wx = rect.x + rect.w;
          wy = rect.y + (el.y + el.h * frac) * rect.cellH;
        } else {
          wx = rect.x + (el.x + el.w * frac) * rect.cellW;
          wy = rect.y;
        }
        ctx.moveTo(wx - rayDx * extLenPx, wy - rayDy * extLenPx);
        ctx.lineTo(wx, wy);
      }
      ctx.stroke();
    }

    // 2. Group contiguous ray-traced segments into shadow-accurate interior light beam polygons
    const rays = solver.solarRays;
    if (rays.length < 2) {
      ctx.restore();
      return;
    }

    const toPxX = (gx: number) => rect.x + gx * rect.cellW;
    const toPxY = (gy: number) => rect.y + gy * rect.cellH;

    let stripStart = 0;
    const flushStrip = (startIdx: number, endIdx: number) => {
      if (endIdx - startIdx < 1) return;
      const first = rays[startIdx];
      const last = rays[endIdx];
      const mid = rays[(startIdx + endIdx) >> 1];

      const grad = ctx.createLinearGradient(
        toPxX(mid.x0),
        toPxY(mid.y0),
        toPxX(mid.x1),
        toPxY(mid.y1)
      );
      const beamStrength = Math.min(1, mid.transmittedWm2 / 520);
      const a0 = (0.08 + 0.22 * beamStrength).toFixed(3);
      const a1 = (0.04 + 0.13 * beamStrength).toFixed(3);
      grad.addColorStop(0, `rgba(254, 240, 138, ${a0})`);
      grad.addColorStop(1, `rgba(251, 191, 36, ${a1})`);

      // Filled volumetric sunbeam polygon
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(toPxX(first.x0), toPxY(first.y0));
      for (let i = startIdx + 1; i <= endIdx; i++) {
        ctx.lineTo(toPxX(rays[i].x0), toPxY(rays[i].y0));
      }
      for (let i = endIdx; i >= startIdx; i--) {
        ctx.lineTo(toPxX(rays[i].x1), toPxY(rays[i].y1));
      }
      ctx.closePath();
      ctx.fill();

      // Subtle directional sunbeam edges & shafts
      ctx.strokeStyle = `rgba(254, 249, 195, ${(0.08 + 0.14 * beamStrength).toFixed(3)})`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(toPxX(first.x0), toPxY(first.y0));
      ctx.lineTo(toPxX(first.x1), toPxY(first.y1));
      ctx.moveTo(toPxX(last.x0), toPxY(last.y0));
      ctx.lineTo(toPxX(last.x1), toPxY(last.y1));
      if (endIdx - startIdx >= 8) {
        const step = Math.max(4, Math.floor((endIdx - startIdx) / 3));
        for (let i = startIdx + step; i < endIdx; i += step) {
          ctx.moveTo(toPxX(rays[i].x0), toPxY(rays[i].y0));
          ctx.lineTo(toPxX(rays[i].x1), toPxY(rays[i].y1));
        }
      }
      ctx.stroke();

      // Warm illuminated spot highlight along the floor / wall / partition hit zone
      if (!mid.hitOppositeWindow) {
        ctx.strokeStyle = `rgba(253, 224, 71, ${(0.35 + 0.48 * beamStrength).toFixed(3)})`;
        ctx.lineWidth = 2.6;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(toPxX(first.x1), toPxY(first.y1));
        for (let i = startIdx + 1; i <= endIdx; i++) {
          ctx.lineTo(toPxX(rays[i].x1), toPxY(rays[i].y1));
        }
        ctx.stroke();
      }
    };

    for (let i = 1; i < rays.length; i++) {
      const prev = rays[i - 1];
      const cur = rays[i];
      const sameWindow = cur.windowId === prev.windowId;
      const entryClose = Math.hypot(cur.x0 - prev.x0, cur.y0 - prev.y0) < 1.2;
      const hitClose = Math.hypot(cur.x1 - prev.x1, cur.y1 - prev.y1) < 2.6;
      const sameHitType = cur.hitOppositeWindow === prev.hitOppositeWindow;
      if (!sameWindow || !entryClose || !hitClose || !sameHitType) {
        flushStrip(stripStart, i - 1);
        stripStart = i;
      }
    }
    flushStrip(stripStart, rays.length - 1);

    ctx.restore();
  }
}
