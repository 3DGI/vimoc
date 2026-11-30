import type { ViewerCityObject } from './types'

function groundHeight(vertices: Float64Array, object: ViewerCityObject) {
  const elevation = object.attributes['+ground-elevation']
  if (typeof elevation === 'number' && Number.isFinite(elevation)) return elevation

  let lowestGround = Infinity
  for (const { polygons, semanticSurfaces } of object.geometries) {
    const { indices, polygonOffsets, ringOffsets } = polygons
    for (let face = 0; face < semanticSurfaces.length; face++) {
      if (semanticSurfaces[face]?.type !== 'GroundSurface') continue
      const end = ringOffsets[polygonOffsets[face + 1]]
      for (let corner = ringOffsets[polygonOffsets[face]]; corner < end; corner++) {
        const height = vertices[indices[corner] * 3 + 2]
        if (height < lowestGround && Number.isFinite(height)) lowestGround = height
      }
    }
  }
  if (Number.isFinite(lowestGround)) return lowestGround

  let lowest = Infinity
  for (const { vertexIndices } of object.geometries) {
    for (const index of vertexIndices) {
      const height = vertices[index * 3 + 2]
      if (height < lowest && Number.isFinite(height)) lowest = height
    }
  }
  return Number.isFinite(lowest) ? lowest : 0
}

/** Shifts caller-owned decoded geometry. Shared vertices with different offsets are split. */
export function normalizeObjectHeights(vertices: Float64Array, objects: ViewerCityObject[]) {
  const count = vertices.length / 3
  if (objects.length === 1 && objects[0].geometries.length === 1) {
    const object = objects[0]
    const base = groundHeight(vertices, object)
    if (base) {
      for (const index of object.geometries[0].vertexIndices) {
        if (index < count) vertices[index * 3 + 2] -= base
      }
    }
    return vertices
  }

  const bases = new Float64Array(count).fill(NaN)
  const duplicates: number[] = []
  let copies: Map<number, Map<number, number>> | undefined

  // Keep the source heights intact until every object has resolved its base.
  for (const object of objects) {
    if (!object.geometries.length) continue
    const base = groundHeight(vertices, object)
    for (const { vertexIndices, polygons } of object.geometries) {
      let remapped: Map<number, number> | undefined
      for (let i = 0; i < vertexIndices.length; i++) {
        const index = vertexIndices[i]
        if (index >= count) {
          // Expanding the buffer could otherwise make an invalid index valid.
          const invalidIndex = 0xffffffff
          vertexIndices[i] = invalidIndex
          remapped ??= new Map()
          remapped.set(index, invalidIndex)
          continue
        }
        if (Number.isNaN(bases[index])) {
          bases[index] = base
          continue
        }
        if (bases[index] === base) continue

        copies ??= new Map()
        let byBase = copies.get(index)
        if (!byBase) {
          byBase = new Map()
          copies.set(index, byBase)
        }
        let target = byBase.get(base)
        if (target === undefined) {
          target = count + duplicates.length / 3
          const offset = index * 3
          duplicates.push(vertices[offset], vertices[offset + 1], vertices[offset + 2] - base)
          byBase.set(base, target)
        }
        vertexIndices[i] = target
        remapped ??= new Map()
        remapped.set(index, target)
      }
      if (remapped) {
        const { indices } = polygons
        for (let i = 0; i < indices.length; i++) {
          indices[i] = remapped.get(indices[i]) ?? indices[i]
        }
      }
    }
  }

  for (let i = 0; i < count; i++) {
    const base = bases[i]
    if (base) vertices[i * 3 + 2] -= base
  }
  if (duplicates.length === 0) return vertices

  const expanded = new Float64Array(vertices.length + duplicates.length)
  expanded.set(vertices)
  expanded.set(duplicates, vertices.length)
  return expanded
}
