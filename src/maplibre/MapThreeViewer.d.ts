import type { Map as MapLibreMap, StyleSpecification } from 'maplibre-gl';
import type { Color, Matrix4, Object3D, PerspectiveCamera, Raycaster, Scene } from 'three';

export type MapStyle = string | Record<string, unknown> | StyleSpecification;

export interface CameraPosition {
  lng: number;
  lat: number;
  ox: number;
  oy: number;
  oz: number;
  placeMarker?: boolean | string;
}

export type CameraPositionInput = Omit<CameraPosition, 'ox' | 'oy' | 'oz'> & {
  ox: number | string;
  oy: number | string;
  oz: number | string;
};

export interface MapThreeViewerOptions {
  layerId?: string;
  enablePicking?: boolean;
  showPickingWidget?: boolean;
  pickOnHover?: boolean;
  pickColor?: string | number;
  basemapPreset?: string;
  basemapStyles?: Record<string, MapStyle | (() => MapStyle)>;
  initialCamera?: CameraPositionInput | null;
  initialMapView?: { center?: [number, number]; zoom?: number; pitch?: number };
  markerUrl?: string;
  locale?: string;
  showTerrain?: boolean;
  showHillshade?: boolean;
  attribution?: string;
  config?: {
    mapStyleUrl?: MapStyle;
    terrainTileJsonUrl?: string;
    terrainEncoding?: string;
  };
}

export interface MapThreeViewerEvents {
  'camera-change': CameraPosition;
  'cam-offset': { x: number; y: number; z: number };
  'cam-rotation-z': number;
}

export class MapThreeViewer<Events extends MapThreeViewerEvents = MapThreeViewerEvents> {
  constructor(container: HTMLElement, options?: MapThreeViewerOptions, startMap?: boolean);
  readonly map: MapLibreMap | null;
  on<K extends keyof Events>(name: K, listener: (value: Events[K]) => void): () => void;
  setBasemapPreset(preset: string): void;
  setBasemapStyle(style: MapStyle): void;
  setLocale(locale: string): void;
  setAttribution(attribution?: string): void;
  setCameraPosition(camera: CameraPositionInput): void;
  removeMarker(): void;
  setTerrainVisibility(visible: boolean): void;
  setHillshadeVisibility(visible: boolean): void;
  setPickingEnabled(enabled: boolean): void;
  setPickingWidgetVisibility(visible: boolean): void;
  setPickOnHover(enabled: boolean): void;
  setPickColor(color: string | number): void;
  pointCameraToNorth(): void;
  requestRender(): void;
  destroy(): void;

  protected scene: Scene | null;
  protected camera: PerspectiveCamera | null;
  protected localTransform: Matrix4;
  protected pickColor: Color;
  protected initialCamera: CameraPositionInput | null;
  protected showPickingWidget: boolean;
  protected enablePicking: boolean;
  protected rayIntersect: Object3D | null;
  protected initMap(): void;
  protected emit<K extends keyof Events>(name: K, value: Events[K]): void;
  protected onSceneReady(): void;
  protected onModelStyleLoad(): void;
  protected updateModelFrame(): void;
  protected updateModels(): void;
  protected getModelSurface(): Object3D | null;
  protected disposeModels(): void;
  protected clearSelection(): void;
  protected updatePickerPosition(): void;
  protected canPick(): boolean;
  protected castRay(x: number, y: number, snapTolerance?: number): void | Promise<void>;
  protected getPointerRay(x: number, y: number): Raycaster | null;
  protected pickMarker(): boolean;
  protected queueMarkerHeightCorrection(): void;
}
