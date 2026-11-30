import type { Vec3, ViewerCityObject, ViewerFeature } from './types'

export function readGeographicalExtent(value: unknown): ViewerFeature['extent'] | undefined {
  if (!Array.isArray(value) || value.length !== 6 || !value.every((entry) => typeof entry === 'number' && Number.isFinite(entry))) {
    return undefined
  }
  if (value[0] > value[3] || value[1] > value[4] || value[2] > value[5]) {
    return undefined
  }
  return value as ViewerFeature['extent']
}

export function calculateGeometryExtent(
  vertices: Float64Array,
  objects: readonly ViewerCityObject[],
): ViewerFeature['extent'] | null {
  const min: Vec3 = [Infinity, Infinity, Infinity]
  const max: Vec3 = [-Infinity, -Infinity, -Infinity]
  let hasVertex = false

  for (const object of objects) {
    for (const geometry of object.geometries) {
      for (const index of geometry.vertexIndices) {
        if (index >= vertices.length / 3) continue
        hasVertex = true
        for (let axis = 0; axis < 3; axis++) {
          const value = vertices[index * 3 + axis]
          min[axis] = Math.min(min[axis], value)
          max[axis] = Math.max(max[axis], value)
        }
      }
    }
  }

  return hasVertex ? [...min, ...max] : null
}

export function calculateCombinedExtent(features: readonly ViewerFeature[]): ViewerFeature['extent'] {
  const extent: ViewerFeature['extent'] = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]
  for (const feature of features) {
    for (let axis = 0; axis < 3; axis++) {
      extent[axis] = Math.min(extent[axis], feature.extent[axis])
      extent[axis + 3] = Math.max(extent[axis + 3], feature.extent[axis + 3])
    }
  }
  return extent
}

export function extentCenter(extent: ViewerFeature['extent']): Vec3 {
  return [
    (extent[0] + extent[3]) / 2,
    (extent[1] + extent[4]) / 2,
    (extent[2] + extent[5]) / 2,
  ]
}
