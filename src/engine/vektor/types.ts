export interface Point2D {
  x: number;
  y: number;
  pinned?: boolean;
}

export type AnchorType = 'smooth' | 'corner';

export interface AnchorPoint {
  x: number;
  y: number;
  handleIn: Point2D;
  handleOut: Point2D;
  type: AnchorType;
}

export interface VectorSubpath {
  id: string;
  points: AnchorPoint[];
  closed: boolean;
}

export interface VectorPath {
  id: string;
  name: string;
  subpaths: VectorSubpath[];
  fill: string;
  stroke: string;
  strokeWidth: number;
  opacity: number;
}

export interface VectorLayer {
  id: string;
  name: string;
  color: string;
  visible: boolean;
  locked: boolean;
  opacity: number;
  paths: VectorPath[];
}

export interface VectorDocument {
  id: string;
  name: string;
  width: number;
  height: number;
  layers: VectorLayer[];
}

export type ContourRenderMode = 'fill' | 'fill-stroke' | 'stroke-only';

export type CurveFitMode = 'auto' | 'smooth' | 'tight' | 'poly';

export type SupersampleFactor = 1 | 2 | 4;

export type LayerTopologyMode = 'cutout' | 'stacking';

export interface PaletteColorEntry {
  hex: string;
  sensitivity: number; // 0..100 local capture sensitivity (50 = neutral)
}

export interface TraceSettings {
  autoColorCount: boolean;
  colorCount: number; // 2..16
  grayscaleMode: boolean; // strict luminance-only grayscale quantization
  globalColorSensitivity: number; // 0..100 global color separation sensitivity
  customPalette: PaletteColorEntry[] | null; // active per-color palette when edited/pinned
  // Preprocessing & Hybrid Engine
  supersampleFactor: SupersampleFactor; // 1x, 2x, 4x upscaling before tracing
  bilateralFilter: boolean; // edge-preserving smoothing
  bilateralStrength: number; // 0..100
  thinDetailStrokes: boolean; // extract thin whiskers/lines as SVG strokes
  thinDetailSensitivity: number; // 0..100 boost for delicate whiskers/eyelashes
  topologyMode: LayerTopologyMode; // 'cutout' planar shared borders or 'stacking' layered underlay
  // Curve Fitting & Thresholds
  curveMode: CurveFitMode;
  smoothing: number; // 0..100 (legacy preset alignment, derived automatically)
  detailThreshold: number; // 2..120
  simplifyTolerance: number; // 0.3..3.5 px fit tolerance
  cornerAngle: number; // 20..140 degrees
  ignoreBackground: boolean;
  despeckle: boolean;
  maxTraceDimension: number;
  /** Защита мелких контрастных элементов (букв, гербов) и редких акцентных цветов. */
  preserveSmallDetails?: boolean;
  // Contour style & thickness
  contourMode: ContourRenderMode;
  contourStrokeWidth: number; // 0.5..12 px
  contourStrokeColor: string; // hex or 'auto'
  // Whole-image outer contour / sticker offset stroke
  imageOutlineEnabled: boolean;
  imageOutlineOffset: number; // 0..40 px
  imageOutlineWidth: number; // 1..12 px
  imageOutlineColor: string;
}

export type TracePresetId = 'logo' | 'illustration' | 'photo' | 'silhouette';

export type EditorTool = 'select' | 'node' | 'eyedropper' | 'pan';

export type EyedropperMode = 'add' | 'remove';

export type ViewMode = 'vector' | 'split' | 'outline' | 'original';

export type ArtboardBg = 'checker' | 'white' | 'dark';

export interface SelectionState {
  layerId: string | null;
  pathId: string | null;
  subpathIndex: number | null;
  pointIndex: number | null;
}

export interface SampleAsset {
  id: string;
  label: string;
  src: string;
  defaultSettings: Partial<TraceSettings>;
}
