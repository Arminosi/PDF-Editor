import { create } from 'zustand';

export type MeasurementTool = 'none' | 'distance' | 'perimeter' | 'area';
export type MeasurementUnit = 'pt' | 'mm' | 'cm' | 'in' | 'm';

export interface MeasurementPoint {
  x: number; // PDF points
  y: number; // PDF points
}

export interface MeasurementItem {
  id: string;
  pageNumber: number;
  kind: Exclude<MeasurementTool, 'none'>;
  points: MeasurementPoint[];
  color: string;
}

export interface SmartGuideLine {
  orientation: 'horizontal' | 'vertical';
  position: number;
}

export interface BoxBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Points per unit at 1:1 scale (PDF standard is 72 points per inch). */
export const POINTS_PER_UNIT: Record<MeasurementUnit, number> = {
  pt: 1,
  in: 72,
  cm: 72 / 2.54,
  mm: 72 / 25.4,
  m: (72 / 2.54) * 100,
};

export function measureDistancePt(a: MeasurementPoint, b: MeasurementPoint): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

export function measurePerimeterPt(points: readonly MeasurementPoint[], closed = false): number {
  if (points.length < 2) return 0;
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    total += measureDistancePt(points[i - 1], points[i]);
  }
  if (closed && points.length >= 3) {
    total += measureDistancePt(points[points.length - 1], points[0]);
  }
  return total;
}

export function measurePolygonAreaPt2(points: readonly MeasurementPoint[]): number {
  if (points.length < 3) return 0;
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) / 2;
}

export function formatMeasurementValue(
  item: Pick<MeasurementItem, 'kind' | 'points'>,
  unit: MeasurementUnit,
  scaleRatio: number,
): string {
  const ratio = Number.isFinite(scaleRatio) && scaleRatio > 0 ? scaleRatio : 1;
  const ppu = POINTS_PER_UNIT[unit];
  if (item.kind === 'distance') {
    const pt = item.points.length >= 2 ? measureDistancePt(item.points[0], item.points[1]) : 0;
    const val = (pt / ppu) * ratio;
    return `${val.toFixed(unit === 'pt' ? 1 : 2)} ${unit}`;
  }
  if (item.kind === 'perimeter') {
    const pt = measurePerimeterPt(item.points, false);
    const val = (pt / ppu) * ratio;
    return `${val.toFixed(unit === 'pt' ? 1 : 2)} ${unit}`;
  }
  const areaPt2 = measurePolygonAreaPt2(item.points);
  const val = (areaPt2 / (ppu * ppu)) * ratio * ratio;
  return `${val.toFixed(2)} ${unit}²`;
}

export function snapCoordinate(value: number, gridSize: number, enabled: boolean): number {
  if (!enabled || gridSize <= 0) return value;
  return Math.round(value / gridSize) * gridSize;
}

export function computeSmartGuides(
  moving: BoxBounds,
  others: readonly BoxBounds[],
  pageWidth: number,
  pageHeight: number,
  threshold = 5,
): { snappedX: number; snappedY: number; guides: SmartGuideLine[] } {
  const guides: SmartGuideLine[] = [];
  let snappedX = moving.x;
  let snappedY = moving.y;
  let bestDx = threshold + 1;
  let bestDy = threshold + 1;

  const movingXs = [
    { val: moving.x, offset: 0 },
    { val: moving.x + moving.width / 2, offset: moving.width / 2 },
    { val: moving.x + moving.width, offset: moving.width },
  ];
  const movingYs = [
    { val: moving.y, offset: 0 },
    { val: moving.y + moving.height / 2, offset: moving.height / 2 },
    { val: moving.y + moving.height, offset: moving.height },
  ];

  const targetXs = [pageWidth / 2];
  const targetYs = [pageHeight / 2];
  for (const box of others) {
    targetXs.push(box.x, box.x + box.width / 2, box.x + box.width);
    targetYs.push(box.y, box.y + box.height / 2, box.y + box.height);
  }

  let matchedXPos: number | null = null;
  for (const m of movingXs) {
    for (const tx of targetXs) {
      const dist = Math.abs(m.val - tx);
      if (dist <= threshold && dist < bestDx) {
        bestDx = dist;
        snappedX = tx - m.offset;
        matchedXPos = tx;
      }
    }
  }
  let matchedYPos: number | null = null;
  for (const m of movingYs) {
    for (const ty of targetYs) {
      const dist = Math.abs(m.val - ty);
      if (dist <= threshold && dist < bestDy) {
        bestDy = dist;
        snappedY = ty - m.offset;
        matchedYPos = ty;
      }
    }
  }

  if (matchedXPos !== null) guides.push({ orientation: 'vertical', position: matchedXPos });
  if (matchedYPos !== null) guides.push({ orientation: 'horizontal', position: matchedYPos });
  return { snappedX, snappedY, guides };
}

interface MeasurementState {
  tool: MeasurementTool;
  unit: MeasurementUnit;
  scaleRatio: number; // e.g., 1 means 1:1; 100 means 1:100 architectural scale
  showRulers: boolean;
  showGrid: boolean;
  snapToGrid: boolean;
  gridSizePt: number;
  showSmartGuides: boolean;
  activeGuides: Map<number, SmartGuideLine[]>;
  measurements: Map<number, MeasurementItem[]>;

  setTool: (tool: MeasurementTool) => void;
  setUnit: (unit: MeasurementUnit) => void;
  setScaleRatio: (ratio: number) => void;
  toggleRulers: () => void;
  toggleGrid: () => void;
  toggleSnapToGrid: () => void;
  setGridSizePt: (size: number) => void;
  toggleSmartGuides: () => void;
  setActiveGuides: (pageNumber: number, guides: SmartGuideLine[]) => void;
  addMeasurement: (item: Omit<MeasurementItem, 'id'>) => void;
  deleteMeasurement: (pageNumber: number, id: string) => void;
  clearPageMeasurements: (pageNumber: number) => void;
  clearAllMeasurements: () => void;
}

export const useMeasurementStore = create<MeasurementState>((set) => ({
  tool: 'none',
  unit: 'mm',
  scaleRatio: 1,
  showRulers: false,
  showGrid: false,
  snapToGrid: false,
  gridSizePt: 20,
  showSmartGuides: true,
  activeGuides: new Map(),
  measurements: new Map(),

  setTool: (tool) => set({ tool }),
  setUnit: (unit) => set({ unit }),
  setScaleRatio: (scaleRatio) => set({ scaleRatio: Number.isFinite(scaleRatio) && scaleRatio > 0 ? scaleRatio : 1 }),
  toggleRulers: () => set(s => ({ showRulers: !s.showRulers })),
  toggleGrid: () => set(s => ({ showGrid: !s.showGrid })),
  toggleSnapToGrid: () => set(s => ({ snapToGrid: !s.snapToGrid })),
  setGridSizePt: (gridSizePt) => set({ gridSizePt: Math.max(5, Math.min(200, gridSizePt)) }),
  toggleSmartGuides: () => set(s => ({ showSmartGuides: !s.showSmartGuides })),
  setActiveGuides: (pageNumber, guides) => set(state => {
    const next = new Map(state.activeGuides);
    if (guides.length) next.set(pageNumber, guides);
    else next.delete(pageNumber);
    return { activeGuides: next };
  }),
  addMeasurement: (item) => set(state => {
    const next = new Map(state.measurements);
    const list = next.get(item.pageNumber) ?? [];
    next.set(item.pageNumber, [...list, { ...item, id: `msr-${crypto.randomUUID()}` }]);
    return { measurements: next };
  }),
  deleteMeasurement: (pageNumber, id) => set(state => {
    const next = new Map(state.measurements);
    const list = (next.get(pageNumber) ?? []).filter(m => m.id !== id);
    if (list.length) next.set(pageNumber, list);
    else next.delete(pageNumber);
    return { measurements: next };
  }),
  clearPageMeasurements: (pageNumber) => set(state => {
    const next = new Map(state.measurements);
    next.delete(pageNumber);
    return { measurements: next };
  }),
  clearAllMeasurements: () => set({ measurements: new Map(), activeGuides: new Map() }),
}));
