import { useMemo, useRef, useState } from 'react';
import type { PDFPageProxy } from 'pdfjs-dist';
import { getEffectiveRotation } from '../../core/PDFRenderer';
import {
  formatMeasurementValue,
  POINTS_PER_UNIT,
  snapCoordinate,
  useMeasurementStore,
  type MeasurementItem,
  type MeasurementPoint,
  type SmartGuideLine,
} from '../../store/measurementStore';
import { useLocale, t } from '../../i18n';
import './MeasurementLayer.css';

const EMPTY_GUIDES: SmartGuideLine[] = [];
const EMPTY_MEASUREMENTS: MeasurementItem[] = [];

interface MeasurementLayerProps {
  page: PDFPageProxy;
  pageNumber: number;
  scale: number;
  rotation: number;
}

export function MeasurementLayer({ page, pageNumber, scale, rotation }: MeasurementLayerProps) {
  useLocale();
  const svgRef = useRef<SVGSVGElement>(null);
  const tool = useMeasurementStore(state => state.tool);
  const unit = useMeasurementStore(state => state.unit);
  const scaleRatio = useMeasurementStore(state => state.scaleRatio);
  const showRulers = useMeasurementStore(state => state.showRulers);
  const showGrid = useMeasurementStore(state => state.showGrid);
  const snapToGrid = useMeasurementStore(state => state.snapToGrid);
  const gridSizePt = useMeasurementStore(state => state.gridSizePt);
  const showSmartGuides = useMeasurementStore(state => state.showSmartGuides);
  const activeGuides = useMeasurementStore(state => state.activeGuides.get(pageNumber) ?? EMPTY_GUIDES);
  const measurements = useMeasurementStore(state => state.measurements.get(pageNumber) ?? EMPTY_MEASUREMENTS);
  const addMeasurement = useMeasurementStore(state => state.addMeasurement);
  const deleteMeasurement = useMeasurementStore(state => state.deleteMeasurement);

  const [draftPoints, setDraftPoints] = useState<MeasurementPoint[]>([]);
  const [cursorPoint, setCursorPoint] = useState<MeasurementPoint | null>(null);

  const effectiveRotation = getEffectiveRotation(page, rotation);
  const viewport = useMemo(() => page.getViewport({ scale, rotation: effectiveRotation }), [page, scale, effectiveRotation]);

  const isMeasuring = tool !== 'none';
  const hasAnythingToRender = isMeasuring || showRulers || showGrid || measurements.length > 0 || (showSmartGuides && activeGuides.length > 0);
  if (!hasAnythingToRender) return null;

  const clientToPdf = (clientX: number, clientY: number): MeasurementPoint | null => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect) return null;
    const vx = clientX - rect.left;
    const vy = clientY - rect.top;
    const [px, py] = viewport.convertToPdfPoint(vx, vy);
    return {
      x: snapCoordinate(px, gridSizePt, snapToGrid),
      y: snapCoordinate(py, gridSizePt, snapToGrid),
    };
  };

  const pdfToView = (pt: MeasurementPoint): { x: number; y: number } => {
    const [vx, vy] = viewport.convertToViewportPoint(pt.x, pt.y);
    return { x: vx, y: vy };
  };

  const handleClick = (event: React.MouseEvent<SVGSVGElement>) => {
    if (!isMeasuring || event.button !== 0) return;
    event.stopPropagation();
    const pt = clientToPdf(event.clientX, event.clientY);
    if (!pt) return;

    if (tool === 'distance') {
      if (draftPoints.length === 0) {
        setDraftPoints([pt]);
      } else {
        addMeasurement({ pageNumber, kind: 'distance', points: [draftPoints[0], pt], color: '#0090ff' });
        setDraftPoints([]);
        setCursorPoint(null);
      }
      return;
    }

    setDraftPoints(prev => [...prev, pt]);
  };

  const handleDoubleClick = (event: React.MouseEvent<SVGSVGElement>) => {
    if (!isMeasuring || tool === 'distance') return;
    event.stopPropagation();
    const minPoints = tool === 'area' ? 3 : 2;
    if (draftPoints.length >= minPoints) {
      addMeasurement({ pageNumber, kind: tool, points: draftPoints, color: tool === 'area' ? '#30a46c' : '#e5484d' });
      setDraftPoints([]);
      setCursorPoint(null);
    }
  };

  const handleMouseMove = (event: React.MouseEvent<SVGSVGElement>) => {
    if (!isMeasuring || draftPoints.length === 0) return;
    const pt = clientToPdf(event.clientX, event.clientY);
    if (pt) setCursorPoint(pt);
  };

  const gridSpacingPx = Math.max(8, gridSizePt * scale);
  const ppu = POINTS_PER_UNIT[unit];
  const rulerStepUnits = unit === 'mm' ? 10 : unit === 'pt' ? 50 : 1;
  const rulerStepPx = Math.max(16, rulerStepUnits * ppu * scale);

  const previewPoints = cursorPoint ? [...draftPoints, cursorPoint] : draftPoints;
  const previewLabel = previewPoints.length >= 2 && tool !== 'none'
    ? formatMeasurementValue({ kind: tool, points: previewPoints }, unit, scaleRatio)
    : '';

  return (
    <div
      className={`measurement-layer ${isMeasuring ? 'measuring' : ''}`}
      style={{ width: viewport.width, height: viewport.height }}
    >
      {showGrid && (
        <div
          className="measurement-grid-overlay"
          style={{ backgroundSize: `${gridSpacingPx}px ${gridSpacingPx}px` }}
        />
      )}

      {showRulers && (
        <>
          <div className="measurement-ruler-top" aria-hidden="true">
            {Array.from({ length: Math.ceil(viewport.width / rulerStepPx) + 1 }, (_, i) => (
              <span key={i} className="ruler-tick-h" style={{ left: `${i * rulerStepPx}px` }}>
                {Math.round(i * rulerStepUnits * scaleRatio)}
              </span>
            ))}
          </div>
          <div className="measurement-ruler-left" aria-hidden="true">
            {Array.from({ length: Math.ceil(viewport.height / rulerStepPx) + 1 }, (_, i) => (
              <span key={i} className="ruler-tick-v" style={{ top: `${i * rulerStepPx}px` }}>
                {Math.round(i * rulerStepUnits * scaleRatio)}
              </span>
            ))}
          </div>
        </>
      )}

      <svg
        ref={svgRef}
        className="measurement-svg"
        width={viewport.width}
        height={viewport.height}
        onClick={handleClick}
        onDoubleClick={handleDoubleClick}
        onMouseMove={handleMouseMove}
      >
        {showSmartGuides && activeGuides.map((guide, idx) => {
          if (guide.orientation === 'vertical') {
            const pos = pdfToView({ x: guide.position, y: 0 });
            return <line key={`g-${idx}`} x1={pos.x} y1={0} x2={pos.x} y2={viewport.height} className="smart-guide-line" />;
          }
          const pos = pdfToView({ x: 0, y: guide.position });
          return <line key={`g-${idx}`} x1={0} y1={pos.y} x2={viewport.width} y2={pos.y} className="smart-guide-line" />;
        })}

        {measurements.map(item => {
          const pts = item.points.map(pdfToView);
          const polyStr = pts.map(p => `${p.x},${p.y}`).join(' ');
          const label = formatMeasurementValue(item, unit, scaleRatio);
          const anchor = pts[pts.length - 1] ?? { x: 0, y: 0 };
          return (
            <g key={item.id} className="measurement-item-group">
              {item.kind === 'area' ? (
                <polygon points={polyStr} fill={`${item.color}28`} stroke={item.color} strokeWidth={2} />
              ) : (
                <polyline points={polyStr} fill="none" stroke={item.color} strokeWidth={2} />
              )}
              {pts.map((p, idx) => (
                <circle key={idx} cx={p.x} cy={p.y} r={3.5} fill="#fff" stroke={item.color} strokeWidth={2} />
              ))}
              <g transform={`translate(${Math.min(viewport.width - 90, Math.max(8, anchor.x + 8))}, ${Math.max(18, anchor.y - 8)})`}>
                <rect x={-4} y={-13} width={Math.max(64, label.length * 7.2 + 22)} height={20} rx={4} fill="#18191b" fillOpacity={0.88} />
                <text x={4} y={1} fill="#fff" fontSize={11} fontFamily="system-ui, sans-serif">{label}</text>
                <text
                  x={Math.max(64, label.length * 7.2 + 22) - 14}
                  y={1}
                  fill="#ff9592"
                  fontSize={12}
                  className="measurement-delete-btn"
                  onClick={e => {
                    e.stopPropagation();
                    deleteMeasurement(pageNumber, item.id);
                  }}
                >
                  ×
                </text>
              </g>
            </g>
          );
        })}

        {previewPoints.length > 0 && tool !== 'none' && (() => {
          const pts = previewPoints.map(pdfToView);
          const polyStr = pts.map(p => `${p.x},${p.y}`).join(' ');
          const tip = pts[pts.length - 1];
          return (
            <g className="measurement-draft-group">
              {tool === 'area' && pts.length >= 3 ? (
                <polygon points={polyStr} fill="#0090ff20" stroke="#0090ff" strokeWidth={1.8} strokeDasharray="4 3" />
              ) : (
                <polyline points={polyStr} fill="none" stroke="#0090ff" strokeWidth={1.8} strokeDasharray="4 3" />
              )}
              {pts.map((p, idx) => (
                <circle key={idx} cx={p.x} cy={p.y} r={3.5} fill="#0090ff" />
              ))}
              {previewLabel && (
                <g transform={`translate(${Math.min(viewport.width - 90, Math.max(8, tip.x + 8))}, ${Math.max(18, tip.y - 8)})`}>
                  <rect x={-4} y={-13} width={Math.max(58, previewLabel.length * 7.5 + 8)} height={19} rx={4} fill="#0090ff" />
                  <text x={3} y={1} fill="#fff" fontSize={11} fontFamily="system-ui, sans-serif">{previewLabel}</text>
                </g>
              )}
            </g>
          );
        })()}
      </svg>

      {isMeasuring && draftPoints.length > 0 && tool !== 'distance' && (
        <div className="measurement-hint-pill" role="status">{t('measure.doubleClickFinish')}</div>
      )}
    </div>
  );
}
