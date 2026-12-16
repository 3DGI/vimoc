import { MapThreeViewer } from '../MapThreeViewer.js';
import type { CameraPositionInput, MapThreeViewerEvents, MapThreeViewerOptions } from '../MapThreeViewer.js';

export type { CameraPosition, CameraPositionInput, MapStyle } from '../MapThreeViewer.js';

export interface ViewerNotice {
  visible: boolean;
  text?: string;
  key?: string | null;
}

export type GeoJsonBoundary =
  | { type: 'Polygon'; coordinates: number[][][] }
  | { type: 'MultiPolygon'; coordinates: number[][][][] };

export interface MapTilesViewerOptions extends MapThreeViewerOptions {
  tilesUrl: string;
  fetchTiles?: (url: string | URL, options?: RequestInit) => Promise<Response>;
  constrainToTileset?: boolean;
  showTilesetBoundary?: boolean;
  boundary?: GeoJsonBoundary | null;
  colormap?: Record<string, unknown> | null;
  locations?: Array<CameraPositionInput & { name?: string }>;
  showBuildingTiles?: boolean;
  minTilesZoom?: number;
  debugContainer?: HTMLElement | null;
}

export interface TileFeatureMetadata {
  featureId: number;
  featureClass: string | null;
  attributes: Record<string, unknown>;
}

export interface ViewerEvents extends MapThreeViewerEvents {
  'object-picked': Record<string, unknown> | undefined;
  'tiles-error': Error | null;
  notice: ViewerNotice;
}

export class MapTilesViewer extends MapThreeViewer<ViewerEvents> {
  constructor(container: HTMLElement, options: MapTilesViewerOptions);
  setTilesUrl(url: string): void;
  selectFeature(matches: (feature: TileFeatureMetadata) => boolean): Promise<'selected' | 'unavailable' | 'cancelled'>;
  cancelFeatureSelection(): void;
  setColormap(colormap: Record<string, unknown> | null): void;
  setLocations(locations: Array<CameraPositionInput & { name?: string }>): void;
  setBoundary(boundary: GeoJsonBoundary | null): void;
  setBuildingTilesVisibility(visible: boolean): void;
}

export const DEFAULT_OTHER_COLOR: string;
export function normalizeHexColor(value: unknown): string | null;
export function normalizeLocalizedText(value: unknown): string | Record<string, string> | null;
export function resolveLocalizedText(value: unknown, locale?: string, fallback?: string): string;
export function getAttributeStyle(colormap: Record<string, unknown> | null): Record<string, unknown>;
export function getAttributeLegend(colormap: Record<string, unknown> | null, locale?: string): Array<Record<string, unknown>>;
export function resolveColormapTitle(colormap: Record<string, unknown> | null, locale?: string): string;
export function getBuildingNotice(tiles: unknown, enabled: boolean, error: unknown, pendingModelLoads?: number): string | null;
export function getWorldFrame(...args: unknown[]): unknown;
export function setEcefToLocalFrame(...args: unknown[]): unknown;
export function getSurfacePoint(...args: unknown[]): unknown;
export function worldToCartographic(...args: unknown[]): unknown;
export function cameraPositionToFrame(ellipsoid: unknown, ellipsoidGroup: unknown, position: CameraPosition): unknown;
export function cameraFrameToPosition(...args: unknown[]): CameraPosition;
export function getCompassRotation(...args: unknown[]): number;
export function getNorthFacingCameraPosition(...args: unknown[]): unknown;
export function getSemanticFeature(intersection: unknown): Promise<Record<string, unknown> | null>;
export function getPreferredHighlightAttribute(object: unknown): string | null;
export function getHeightAboveFeatureBase(...args: unknown[]): number | null;
export function getFeatureInfoForAttribute(...args: unknown[]): Record<string, unknown> | null;
export class SemanticStylingPlugin {
  constructor(options?: Record<string, unknown>);
}
