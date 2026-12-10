import { createFilterMaskUniforms, syncFilterMask, type CityLayerFilterMask } from './filter-mask'
import * as THREE from 'three'
import type { Vec3, ViewerDataset, ViewerGeometryDisplayMode } from '../cityjson-core/types'
import type { LayerAttributeColorState } from '../colors/types'
import { getGeometryDisplayModeKey } from '../cityjson-core/geometry'
import { viewerObjectKey } from '../cityjson-core/identity'
import type { AttributeColorBand } from './color-ramp'
import { createAttributeColorSharedUniforms, syncAttributeColorSharedUniforms, createNormalColorUniforms, createSelectionTintUniforms, createSemanticSurfaceSharedUniforms } from './materials'
import type { SceneBuildOptions } from './scene'
import { clearLayerGeometry, rebuildFeatureGeometry, rebuildScene, resolveBatchedObjectColor, resolveObjectHit, syncRuntimeAttributeColor } from './scene'
import type { LayerState, Theme, ViewerAppearanceMode } from './types'

export function createLayerState(options: { theme?: Theme; appearanceMode?: ViewerAppearanceMode; attributeColor?: LayerAttributeColorState | null } = {}): LayerState {
  return {
    rootGroup: new THREE.Group(),
    meshesByRenderKey: new Map(), meshesByFeatureId: new Map(), batchedMeshes: [],
    batchedObjectsByRenderKey: new Map(), batchedObjectsByFeatureId: new Map(),
    sceneScale: 1, theme: options.theme ?? 'light',
    appearanceMode: options.appearanceMode === 'normal' ? 'regular' : options.appearanceMode ?? 'regular',
    attributeColor: options.attributeColor ?? null,
    filterMaskUniforms: createFilterMaskUniforms(),
    attributeColorSharedUniforms: createAttributeColorSharedUniforms(),
    normalColorUniforms: createNormalColorUniforms(options.appearanceMode ?? 'regular'),
    selectionTintUniforms: createSelectionTintUniforms(),
    semanticSurfaceSharedUniforms: createSemanticSurfaceSharedUniforms(),
    semanticSurfaceTypeIds: new Map(), shaderObjectIdsByObjectKey: new Map(), shaderSurfaceIds: new Map(), nextShaderObjectId: 1,
    preparedAttributeColorValuesByObjectKey: null,
  }
}

/** Does not schedule a frame: the host owns rendering and any preview throttling. */
export function previewColorDomain(state: LayerState, domain: { min: number; max: number }) {
  if (state.attributeColor?.mode !== 'continuous' || !Number.isFinite(domain.min) || !Number.isFinite(domain.max)) return false
  state.attributeColorSharedUniforms.ramp.setBand(null)
  state.attributeColorSharedUniforms.min.value = domain.min
  state.attributeColorSharedUniforms.max.value = domain.max
  return true
}

export type CityLayerOptions = {
  theme?: Theme
  appearanceMode?: ViewerAppearanceMode
  geometryDisplayMode?: ViewerGeometryDisplayMode
  /** World-coordinate origin of the host scene. Defaults to the dataset center. */
  origin?: Vec3
  onChange?: () => void
}

/** A renderable layer. The caller owns the scene, camera, renderer and frame loop. */
export function createCityLayer(options: CityLayerOptions = {}) {
  const state = createLayerState(options)
  let dataset: ViewerDataset | null = null
  let filterMask: CityLayerFilterMask | null = null
  const syncMask = () => syncFilterMask(state.filterMaskUniforms, filterMask, state.shaderObjectIdsByObjectKey, state.shaderSurfaceIds)
  let disposed = false
  let selectedKey: string | null = null
  const syncSelection = () => {
    state.selectionTintUniforms.selectedObjectId.value = selectedKey
      ? state.shaderObjectIdsByObjectKey.get(selectedKey) ?? -1
      : -1
    // -2 selects every face of the object, while -1 clears the face selection.
    state.selectionTintUniforms.selectedFaceIndex.value = selectedKey ? -2 : -1
  }
  const build: SceneBuildOptions = { geometryDisplayMode: options.geometryDisplayMode ?? { kind: 'best' } }
  const changed = () => options.onChange?.()
  const assertActive = () => { if (disposed) throw new Error('City layer has been disposed.') }
  const applyVisibility = () => {
    for (const mesh of state.meshesByRenderKey.values()) mesh.visible = build.geometryDisplayMode.kind !== 'best' || !mesh.userData.hasRenderableChildren
    for (const record of state.batchedObjectsByRenderKey.values()) record.batch.setVisibleAt(record.instanceId, build.geometryDisplayMode.kind !== 'best' || !record.hasRenderableChildren)
  }
  const rebuild = () => {
    if (dataset) rebuildScene(state, dataset, build)
    syncMask()
    applyVisibility()
    syncSelection()
    changed()
  }
  return {
    group: state.rootGroup,
    get origin(): Vec3 | null { return dataset ? [...dataset.center] : null },
    setData(data: ViewerDataset | null) {
      assertActive()
      dataset = data && options.origin ? { ...data, center: [...options.origin] } : data
      selectedKey = null
      filterMask = null
      state.attributeColorSharedUniforms.ramp.setBand(null)
      if (!dataset) clearLayerGeometry(state)
      rebuild()
    },
    setGeometryDisplayMode(mode: ViewerGeometryDisplayMode) {
      assertActive()
      if (getGeometryDisplayModeKey(build.geometryDisplayMode) === getGeometryDisplayModeKey(mode)) return
      build.geometryDisplayMode = mode
      rebuild()
    },
    setAppearance(mode: ViewerAppearanceMode) {
      assertActive()
      state.normalColorUniforms.enabled.value = mode === 'normal' ? 1 : 0
      const next = mode === 'normal' ? 'regular' : mode
      if (state.appearanceMode !== next) { state.appearanceMode = next; rebuild() }
      else changed()
    },
    setTheme(theme: Theme) {
      assertActive()
      if (state.theme === theme) return
      state.theme = theme
      rebuild()
    },
    setFilterMask(mask: CityLayerFilterMask | null) {
      assertActive()
      if (mask === filterMask) return
      filterMask = mask
      syncMask()
      changed()
    },
    setAttributeColors(colors: LayerAttributeColorState | null) {
      assertActive()
      // Validation meshes use geometry groups. Surface colors use batched geometry,
      // while clearing surface colors restores validation groups.
      const needsValidationGeometryChange = colors?.scope === 'surface'
        ? state.meshesByRenderKey.size > 0
        : state.attributeColor?.scope === 'surface' && !colors &&
          state.appearanceMode === 'regular' && dataset?.features.some(feature => feature.errors.length > 0)
      if (needsValidationGeometryChange) {
        state.attributeColor = colors
        syncAttributeColorSharedUniforms(state.attributeColorSharedUniforms, colors)
        rebuild()
        return
      }
      const { batchColorsChanged } = syncRuntimeAttributeColor(state, colors)
      if (batchColorsChanged) {
        const color = new THREE.Color()
        for (const record of state.batchedObjectsByRenderKey.values()) record.batch.setColorAt(record.instanceId, color.set(resolveBatchedObjectColor(state, record)))
      }
      changed()
    },
    previewColorDomain(domain: { min: number; max: number }) {
      assertActive(); if (previewColorDomain(state, domain)) changed()
    },
    /** Mute the ramp outside the band with the configured missing color. */
    previewColorMapBand(band: AttributeColorBand | null) {
      assertActive()
      const { ramp, min, max } = state.attributeColorSharedUniforms
      if (!band) {
        if (ramp.setBand(null)) changed()
        return
      }
      if (state.attributeColor?.mode !== 'continuous' ||
        !Number.isFinite(band.min) || !Number.isFinite(band.max) || band.min > band.max) return

      const span = Math.max(max.value - min.value, 0.000001)
      if (ramp.setBand({
        min: THREE.MathUtils.clamp((band.min - min.value) / span, 0, 1),
        max: THREE.MathUtils.clamp((band.max - min.value) / span, 0, 1),
      })) changed()
    },
    /** Refresh a committed model change; editing and undo remain host responsibilities. */
    updateFeature(featureId: string, changedVertexIndex?: number) {
      assertActive()
      if (dataset) rebuildFeatureGeometry(state, dataset, featureId, build, changedVertexIndex)
      syncMask()
      changed()
    },
    setSelectedObject(target: { featureId: string; objectId: string } | null, color?: THREE.ColorRepresentation) {
      assertActive()
      selectedKey = target ? viewerObjectKey(target.featureId, target.objectId) : null
      if (color !== undefined) state.selectionTintUniforms.color.value.set(color)
      syncSelection()
      changed()
    },
    pick(raycaster: THREE.Raycaster) {
      assertActive()
      state.rootGroup.updateMatrixWorld(true)
      const objects = [...state.meshesByRenderKey.values(), ...state.batchedMeshes].filter(object => object.visible)
      for (const hit of raycaster.intersectObjects(objects, false)) {
        const target = resolveObjectHit(hit)
        if (target) {
          const normal = hit.face?.normal.clone().applyNormalMatrix(new THREE.Matrix3().getNormalMatrix(hit.object.matrixWorld))
          return { ...target, point: hit.point, distance: hit.distance, normal }
        }
      }
      return null
    },
    dispose() {
      if (disposed) return
      clearLayerGeometry(state)
      state.filterMaskUniforms.texture.value.dispose()
      state.attributeColorSharedUniforms.valueMap.value.dispose()
      state.attributeColorSharedUniforms.ramp.uniform.value.dispose()
      state.rootGroup.removeFromParent()
      dataset = null
      disposed = true
    },
  }
}

export type CityLayer = ReturnType<typeof createCityLayer>
