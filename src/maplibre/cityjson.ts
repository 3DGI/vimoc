import { MercatorCoordinate } from 'maplibre-gl'
import { Matrix4, Vector3 } from 'three'
import type { Object3D } from 'three'
import { createCityLayer } from '../cj-three'
import type { CityLayer, CityLayerOptions } from '../cj-three'
import { reprojectDataset } from '../cityjson-core/reproject'
import type { CoordinateTransform } from '../cityjson-core/reproject'
import type { Vec3, ViewerDataset, ViewerFeature } from '../cityjson-core/types'
import { MapThreeViewer } from './MapThreeViewer.js'
import type { MapThreeViewerEvents, MapThreeViewerOptions } from './MapThreeViewer.js'

// Use a fixed scale so that local Three.js geometry is measured in projected metres.
const worldWidth = 2 * Math.PI * 6378137
const mercatorScale = new Vector3(1 / worldWidth, -1 / worldWidth, 1 / worldWidth)
const maxLatitude = 85.0511287798066
const pickerAxis = new Vector3(0, 0, 1)

export type MapCityJsonViewerOptions = MapThreeViewerOptions & {
  /** Convert decoded coordinates to longitude, latitude and map altitude in metres. */
  toLngLat: CoordinateTransform
  dataset?: ViewerDataset | null
  cityLayer?: Omit<CityLayerOptions, 'origin' | 'onChange'>
  fitOnLoad?: boolean
}

export type CityJsonMapHit = {
  featureId: string
  objectId: string
  geometryIndex: number | null
  faceIndex: number | null
  attributes: Record<string, unknown>
  lngLatHeight: Vec3
}

export interface MapCityJsonViewerEvents extends MapThreeViewerEvents {
  'object-picked': CityJsonMapHit | undefined
}

function nearestWorldCopy(x: number, reference: number) {
  return x + Math.round(reference - x)
}

export class MapCityJsonViewer extends MapThreeViewer<MapCityJsonViewerEvents> {
  readonly cityLayer: CityLayer
  private readonly toLngLat: CoordinateTransform
  private readonly modelToMercator = new Matrix4()
  private readonly mercatorToFrame = new Matrix4()
  private readonly featuresById = new Map<string, ViewerFeature>()
  private extent: ViewerDataset['extent'] | null = null
  private fitOnLoad: boolean
  private selected: { hit: CityJsonMapHit; position: MercatorCoordinate; normal?: Vector3 } | null = null

  constructor(container: HTMLElement, options: MapCityJsonViewerOptions) {
    super(container, options, false)
    this.toLngLat = options.toLngLat
    this.fitOnLoad = options.fitOnLoad ?? !options.initialCamera
    this.cityLayer = createCityLayer({ ...options.cityLayer, onChange: () => this.requestRender() })
    this.cityLayer.group.matrixAutoUpdate = false
    try {
      if (options.dataset) this.setData(options.dataset)
      this.initMap()
    } catch (error) {
      this.destroy()
      throw error
    }
  }

  setData(dataset: ViewerDataset | null) {
    let referenceX: number | undefined
    const projected = dataset && reprojectDataset(dataset, {
      targetCrs: 'MapLibre Mercator XYZ',
      transform: (x, y, z, sourceCrs) => {
        const [lng, lat, height] = this.toLngLat(x, y, z, sourceCrs)
        if (!Number.isFinite(lng) || !Number.isFinite(lat) || Math.abs(lat) > maxLatitude || !Number.isFinite(height)) {
          throw new Error('Expected a finite longitude, Mercator latitude and altitude in metres.')
        }
        const mercator = MercatorCoordinate.fromLngLat([lng, lat], height)
        referenceX ??= mercator.x
        return [nearestWorldCopy(mercator.x, referenceX) * worldWidth, -mercator.y * worldWidth, mercator.z * worldWidth]
      },
    })

    this.cityLayer.setData(projected)
    this.clearSelection()
    this.featuresById.clear()
    for (const feature of dataset?.features ?? []) this.featuresById.set(feature.id, feature)
    this.extent = projected?.extent ?? null
    this.queueMarkerHeightCorrection()
    if (this.scene) this.fitInitialData()
    this.emit('object-picked', undefined)
  }

  fitToData() {
    if (!this.map || !this.extent) return
    const [minX, minY, , maxX, maxY] = this.extent
    const west = new MercatorCoordinate(minX / worldWidth, -minY / worldWidth, 0).toLngLat()
    const east = new MercatorCoordinate(maxX / worldWidth, -maxY / worldWidth, 0).toLngLat()
    this.map.fitBounds([west, east], { duration: 0, padding: 24, maxZoom: 18 })
  }

  override setPickColor(color: string | number) {
    super.setPickColor(color)
    this.cityLayer.setSelectedObject(this.selected?.hit ?? null, this.pickColor)
  }

  protected override onSceneReady() {
    this.scene!.add(this.cityLayer.group)
    super.onSceneReady()
    this.fitInitialData()
  }

  private fitInitialData() {
    if (!this.fitOnLoad || !this.extent) return
    this.fitOnLoad = false
    this.fitToData()
  }

  protected override updateModelFrame() {
    const origin = this.cityLayer.origin
    if (!origin) return
    const centerX = this.localTransform.elements[12]
    const x = nearestWorldCopy(origin[0] / worldWidth, centerX)
    this.modelToMercator.makeTranslation(x, -origin[1] / worldWidth, origin[2] / worldWidth)
    this.modelToMercator.scale(mercatorScale)
    this.mercatorToFrame.copy(this.localTransform).invert()
    const { group } = this.cityLayer
    group.matrix.multiplyMatrices(this.mercatorToFrame, this.modelToMercator)
    group.updateMatrixWorld(true)
  }

  protected override getModelSurface(): Object3D | null {
    return this.extent && this.cityLayer.group.visible ? this.cityLayer.group : null
  }

  protected override canPick() {
    return super.canPick() && Boolean(this.getModelSurface())
  }

  protected override castRay(x: number, y: number) {
    const raycaster = this.getPointerRay(x, y)
    if (!raycaster || this.pickMarker()) return
    const picked = this.cityLayer.pick(raycaster)
    if (!picked) {
      this.clearSelection()
      this.emit('object-picked', undefined)
      return
    }

    const { featureId, objectId, geometryIndex, faceIndex, point, normal } = picked
    const surface = point.clone().applyMatrix4(this.localTransform)
    const position = new MercatorCoordinate(surface.x, surface.y, surface.z)
    const { lng, lat } = position.toLngLat().wrap()
    const object = this.featuresById.get(featureId)?.objects.find(candidate => candidate.id === objectId)
    const hit: CityJsonMapHit = {
      featureId, objectId, geometryIndex: geometryIndex ?? null, faceIndex, attributes: object?.attributes ?? {},
      lngLatHeight: [lng, lat, position.toAltitude()],
    }
    this.selected = { hit, position, normal }
    this.cityLayer.setSelectedObject(hit, this.pickColor)
    this.updatePickerPosition()
    this.emit('object-picked', hit)
  }

  protected override clearSelection() {
    super.clearSelection()
    this.selected = null
    this.cityLayer.setSelectedObject(null)
  }

  protected override updatePickerPosition() {
    if (!this.rayIntersect) return
    const selection = this.selected
    this.rayIntersect.visible = this.enablePicking && this.showPickingWidget && Boolean(selection?.normal)
    if (!this.rayIntersect.visible || !selection?.normal) return
    const { x, y, z } = selection.position
    this.rayIntersect.position.set(nearestWorldCopy(x, this.localTransform.elements[12]), y, z)
      .applyMatrix4(this.mercatorToFrame)
    this.rayIntersect.quaternion.setFromUnitVectors(pickerAxis, selection.normal)
  }

  protected override disposeModels() {
    this.featuresById.clear()
    this.cityLayer.dispose()
  }
}
