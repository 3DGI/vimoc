import { resolveObjectGeometries } from './geometry'
import { viewerObjectKey, viewerSurfaceKey } from './identity'
import type { ViewerCityObject, ViewerDataset, ViewerGeometryDisplayMode } from './types'

export function resolveObjectAttribute(
  object: ViewerCityObject,
  key: string,
  objectById: Map<string, ViewerCityObject> | null,
) {
  const direct = object.attributes[key]
  if (!isMissingAttributeValue(direct) || !objectById) {
    return direct
  }

  const visited = new Set<string>()
  const visit = (objectId: string): unknown => {
    if (visited.has(objectId)) {
      return null
    }

    visited.add(objectId)
    const parent = objectById.get(objectId)
    if (!parent) {
      return null
    }

    const value = parent.attributes[key]
    if (!isMissingAttributeValue(value)) {
      return value
    }

    for (const parentId of parent.parentIds) {
      const inheritedValue = visit(parentId)
      if (inheritedValue != null) {
        return inheritedValue
      }
    }

    return null
  }

  for (const parentId of object.parentIds) {
    const inheritedValue = visit(parentId)
    if (inheritedValue != null) {
      return inheritedValue
    }
  }

  return null
}

export function isMissingAttributeValue(value: unknown) {
  return value == null || (typeof value === 'string' && value.trim().length === 0)
}

export function* collectAttributeValues(dataset: ViewerDataset, key: string, inheritFromParents: boolean, mode?: ViewerGeometryDisplayMode): Generator<readonly [string, unknown]> {
  for (const feature of dataset.features) {
    const objectById = inheritFromParents ? new Map(feature.objects.map(object => [object.id, object])) : null
    for (const object of feature.objects) {
      if (mode && ((mode.kind === 'best' && object.hasRenderableChildren) || !resolveObjectGeometries(object, mode).length)) continue
      yield [viewerObjectKey(feature.id, object.id), resolveObjectAttribute(object, key, objectById)]
    }
  }
}

export function* collectSurfaceAttributeValues(dataset: ViewerDataset, key: string, mode?: ViewerGeometryDisplayMode): Generator<readonly [string, unknown]> {
  for (const feature of dataset.features) {
    for (const object of feature.objects) {
      if (mode?.kind === 'best' && object.hasRenderableChildren) continue
      const objectKey = viewerObjectKey(feature.id, object.id)
      for (const geometry of mode ? resolveObjectGeometries(object, mode) : object.geometries) {
        const seen = new Set<number>()
        for (const surface of geometry.semanticSurfaces) {
          if (!surface || seen.has(surface.surfaceIndex)) continue
          seen.add(surface.surfaceIndex)
          const value = key === 'type' ? surface.type : surface.attributes[key]
          yield [viewerSurfaceKey(objectKey, geometry.index, surface.surfaceIndex), value]
        }
      }
    }
  }
}

export function collectAttributeFields(dataset: ViewerDataset, mode?: ViewerGeometryDisplayMode) {
  const objectKeys = new Set<string>()
  const surfaceKeys = new Set<string>()
  for (const feature of dataset.features) {
    for (const object of feature.objects) {
      // Parent attributes can supply values to visible children.
      for (const key of Object.keys(object.attributes)) objectKeys.add(key)
      if (mode?.kind === 'best' && object.hasRenderableChildren) continue
      for (const geometry of mode ? resolveObjectGeometries(object, mode) : object.geometries) {
        for (const surface of geometry.semanticSurfaces) {
          if (!surface) continue
          surfaceKeys.add('type')
          for (const key of Object.keys(surface.attributes)) {
            if (key !== 'parent' && key !== 'children') surfaceKeys.add(key)
          }
        }
      }
    }
  }
  return { object: [...objectKeys].sort(), surface: [...surfaceKeys].sort() }
}
