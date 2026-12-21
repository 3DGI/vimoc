import { calculateCombinedExtent, calculateGeometryExtent, extentCenter } from './extents'
import type { Vec3, ViewerCityObject, ViewerDataset } from './types'

export type CoordinateTransform = (x: number, y: number, z: number, sourceCrs: string | null) => Vec3

export type CityJsonReprojection = {
  targetCrs: string
  sourceCrs?: string
  transform: CoordinateTransform
}

export function readReferenceSystem(metadata: ViewerDataset['metadata']): string | null {
  const value = metadata?.referenceSystem
  if (typeof value !== 'string' || !value.trim()) return null
  const name = value.trim()
  const epsg = /^(?:EPSG:|https?:\/\/www\.opengis\.net\/def\/crs\/EPSG\/[^/]+\/|urn:ogc:def:crs:EPSG:[^:]*:)(\d+)$/i.exec(name)
  return epsg ? `EPSG:${epsg[1]}` : name
}

export function getDatasetCrs(dataset: ViewerDataset): string | null {
  const current = dataset.coordinateReferenceSystem
  if (current !== undefined) return readReferenceSystem({ referenceSystem: current })
  const fromMetadata = readReferenceSystem(dataset.metadata)
  if (fromMetadata) return fromMetadata
  const [firstSource] = dataset.sources
  const fromSources = readReferenceSystem(firstSource?.metadata ?? null)
  return fromSources && dataset.sources.every(source => readReferenceSystem(source.metadata) === fromSources)
    ? fromSources
    : null
}

function projectPoint(options: CityJsonReprojection, sourceCrs: string | null, x: number, y: number, z: number) {
  const point = options.transform(x, y, z, options.sourceCrs ?? sourceCrs)
  if (!Number.isFinite(point[0]) || !Number.isFinite(point[1]) || !Number.isFinite(point[2])) {
    throw new Error('CityJSON reprojection returned a non-finite coordinate.')
  }
  return point
}

/** Updates the caller-owned vertex buffer and recalculates geometry bounds. */
export function reprojectGeometry(
  vertices: Float64Array,
  objects: ViewerCityObject[],
  options: CityJsonReprojection,
  sourceCrs: string | null,
) {
  for (let offset = 0; offset < vertices.length; offset += 3) {
    const [x, y, z] = projectPoint(options, sourceCrs, vertices[offset], vertices[offset + 1], vertices[offset + 2])
    vertices[offset] = x
    vertices[offset + 1] = y
    vertices[offset + 2] = z
  }

  return {
    extent: calculateGeometryExtent(vertices, objects),
    objects: objects.map(object => object.geographicalExtent ? {
      ...object,
      geographicalExtent: calculateGeometryExtent(vertices, [object]) ?? undefined,
    } : object),
  }
}

/** Reproject decoded geometry. Source metadata and the input dataset are retained. */
export function reprojectDataset(dataset: ViewerDataset, options: CityJsonReprojection): ViewerDataset {
  if (!dataset.features.length) throw new Error('No CityJSON features to reproject.')
  const sourceCrs = getDatasetCrs(dataset)
  const features = dataset.features.map(feature => {
    const vertices = feature.vertices.slice()
    const { extent, objects } = reprojectGeometry(vertices, feature.objects, options, sourceCrs)
    if (!extent) throw new Error(`CityJSON feature "${feature.id}" has no vertices for reprojection.`)
    const errors = feature.errors.map(error => error.location ? {
      ...error,
      location: projectPoint(options, sourceCrs, ...error.location),
    } : error)
    return { ...feature, vertices, objects, extent, errors }
  })

  const extent = calculateCombinedExtent(features)
  return {
    ...dataset,
    coordinateReferenceSystem: options.targetCrs,
    features,
    extent,
    center: extentCenter(extent),
  }
}
