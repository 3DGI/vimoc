import { vertexAt } from './buffers'
import { describe, expect, test } from 'bun:test'
import { collectAttributeValues } from './attributes'
import { resolveObjectGeometries } from './geometry'
import { classifyJsonFile, loadCityJsonFromFile } from './io'
import { combineViewerDatasets, parseCityJson, parseCityJsonSequence } from './parse'
import { getDatasetCrs, reprojectDataset } from './reproject'
import type { CityJsonReprojection } from './reproject'

const document = {
  type: 'CityJSON', version: '2.0',
  transform: { scale: [0.1, 0.1, 0.1], translate: [100000, 400000, 0] },
  vertices: [[0, 0, 0], [100, 0, 0], [0, 100, 0], [0, 0, 100]],
  CityObjects: {
    parent: { type: 'Building', attributes: { height: 12 }, children: ['child'] },
    child: { type: 'BuildingPart', parents: ['parent'], geometry: [
      { type: 'MultiSurface', lod: '1', boundaries: [[[0, 1, 2]]] },
      { type: 'MultiSurface', lod: '2', boundaries: [[[0, 1, 3]]], semantics: { surfaces: [{ type: 'WallSurface', name: 'wall' }], values: [0] } },
      { type: 'MultiSurface', lod: '2', boundaries: [[[1, 2, 3]]] },
    ] },
  },
}

describe('standalone CityJSON core', () => {
  test('preserves world coordinates, hierarchy, geometry indices and all geometries at a LoD', () => {
    const dataset = parseCityJson(JSON.stringify(document), 'sample')
    const feature = dataset.features[0]
    const child = feature.objects.find(object => object.id === 'child')!
    expect(vertexAt(feature.vertices, 1)).toEqual([100010, 400000, 0])
    expect(child.parentIds).toEqual(['parent'])
    expect(resolveObjectGeometries(child, { kind: 'best' }).map(geometry => geometry.index)).toEqual([1, 2])
    expect(resolveObjectGeometries(child, { kind: 'lod', lod: '1' })).toHaveLength(1)
    expect(child.geometries[1].semanticSurfaces[0]?.attributes.name).toBe('wall')
    expect([...collectAttributeValues(dataset, 'height', true)]).toEqual([['parent::parent', 12], ['parent::child', 12]])
    expect([...collectAttributeValues(dataset, 'height', false)][1][1]).toBeUndefined()
  })

  test('uses the feature ID as the default label and lets the host customize it', () => {
    const id = 'city.assets.crossing-1'
    const { CityObjects, vertices, ...header } = document
    const sequence = JSON.stringify(header) + '\n' +
      JSON.stringify({ type: 'CityJSONFeature', id, CityObjects, vertices })

    expect(parseCityJsonSequence(sequence, 'sample').features[0].label).toBe(id)
    expect(parseCityJsonSequence(sequence, 'sample', {
      onFeature: feature => ({ ...feature, label: 'Central crossing' }),
    }).features[0]).toMatchObject({ id, label: 'Central crossing' })
  })

  test('document and sequence inputs produce equivalent feature geometry', () => {
    const source = JSON.stringify(document)
    const sequence = JSON.stringify({ type: 'CityJSON', version: document.version, transform: document.transform }) + '\n' + JSON.stringify({ type: 'CityJSONFeature', id: 'parent', CityObjects: document.CityObjects, vertices: document.vertices })
    const doc = parseCityJson(source, 'document')
    const seq = parseCityJsonSequence(sequence, 'sequence')
    expect(seq.features[0].vertices).toEqual(doc.features[0].vertices)
    expect(seq.features[0].objects).toEqual(doc.features[0].objects)
    expect('sourceText' in seq).toBe(false)
    expect('sourceText' in seq.sources[0]).toBe(false)
  })

  test('exposes source objects before grouping or discarding non-renderable features', async () => {
    const extensions = { example: { version: '1.0' } }
    const detached = { type: 'Building', attributes: { height: 7 } }
    const source = JSON.stringify({ ...document, extensions, CityObjects: { ...document.CityObjects, detached } })
    const sequence = [
      JSON.stringify({ type: 'CityJSON', version: document.version, transform: document.transform, extensions }),
      JSON.stringify({ type: 'CityJSONFeature', id: 'parent', CityObjects: document.CityObjects, vertices: document.vertices }),
      JSON.stringify({ type: 'CityJSONFeature', id: 'detached', CityObjects: { detached }, vertices: [] }),
    ].join('\n')

    for (const [file, expected] of [
      [new File([source], 'sample.city.json'), [['parent', 'child', 'detached']]],
      [new File([sequence], 'sample.city.jsonl'), [['parent', 'child'], ['detached']]],
    ] as const) {
      const objectIds: string[][] = []
      const dataset = await loadCityJsonFromFile(file, {
        onSourceObjects(objects) {
          objectIds.push(Object.keys(objects))
          if (objects.detached) expect(objects.detached.attributes).toEqual({ height: 7 })
        },
        onDataset(dataset, header) {
          expect(objectIds).toEqual(expected)
          expect(header.extensions).toEqual(extensions)
          return dataset
        },
      })
      expect(dataset.features.map(feature => feature.id)).toEqual(['parent'])
    }
  })

  test('propagates syntax errors from the source callback', () => {
    expect(() => parseCityJson(JSON.stringify(document), 'sample', {
      onSourceObjects() { throw new SyntaxError('Invalid source object') },
    })).toThrow('Invalid source object')
  })

  test('combining duplicate feature IDs retains distinct, stable identities', () => {
    const left = parseCityJson(JSON.stringify(document), 'left')
    const right = parseCityJson(JSON.stringify(document), 'right')
    const combined = combineViewerDatasets([left, right])
    expect(new Set(combined.features.map(feature => feature.id)).size).toBe(2)
    expect(combineViewerDatasets([left, right]).features.map(feature => feature.id)).toEqual(combined.features.map(feature => feature.id))
    expect(left.features[0].id).toBe('parent')
  })

  test('inheritance terminates on cycles and preserves zero and false', () => {
    const dataset = parseCityJson(JSON.stringify(document), 'sample')
    const [parent, child] = dataset.features[0].objects
    parent.parentIds = [child.id]
    parent.attributes = { height: 0, flag: false }
    expect([...collectAttributeValues(dataset, 'height', true)].map(entry => entry[1])).toEqual([0, 0])
    expect([...collectAttributeValues(dataset, 'flag', true)].map(entry => entry[1])).toEqual([false, false])
    expect([...collectAttributeValues(dataset, 'absent', true)].map(entry => entry[1])).toEqual([null, null])
  })
})

test('accepts a UTF-8 BOM in CityJSON documents and sequences', async () => {
  const documentText = '\uFEFF' + JSON.stringify(document)
  const sequenceText = '\uFEFF' + [
    JSON.stringify({ type: 'CityJSON', version: document.version, transform: document.transform }),
    JSON.stringify({ type: 'CityJSONFeature', id: 'parent', CityObjects: document.CityObjects, vertices: document.vertices }),
  ].join('\n')

  expect(parseCityJson(documentText, 'document').features).toHaveLength(1)
  expect(parseCityJson(sequenceText, 'sequence').features).toHaveLength(1)
  expect(parseCityJsonSequence(sequenceText, 'sequence').features[0]?.id).toBe('parent')
  expect(await classifyJsonFile(new File([documentText], 'document.city.json'))).toBe('cityjson')
  expect(await classifyJsonFile(new File([documentText], 'document.city.json'), async () => documentText)).toBe('cityjson')
})

test('reprojection runs after decoding and derives consistent bounds for documents and sequences', () => {
  const metadata = { referenceSystem: 'https://www.opengis.net/def/crs/EPSG/0/28992' }
  const reprojection: CityJsonReprojection = {
    targetCrs: 'working-grid',
    transform(x, y, z, sourceCrs) {
      expect(sourceCrs).toBe('EPSG:28992')
      return [y - 400000, 100010 - x, z * 2]
    },
  }
  const source = JSON.stringify({ ...document, metadata })
  const sequence = [
    JSON.stringify({ type: 'CityJSON', version: document.version, transform: document.transform, metadata }),
    JSON.stringify({ type: 'CityJSONFeature', id: 'parent', CityObjects: document.CityObjects, vertices: document.vertices }),
  ].join('\n')

  for (const text of [source, sequence]) {
    const original = parseCityJson(text, 'sample')
    const projected = parseCityJson(text, 'sample', {
      reprojection,
      onFeature(feature) {
        expect(feature.extent).toEqual([0, 0, 0, 10, 10, 20])
        return feature
      },
    })
    expect(projected).toEqual(reprojectDataset(original, reprojection))
    expect(getDatasetCrs(projected)).toBe('working-grid')
    expect(projected.metadata).toEqual(metadata)
    expect(projected.center).toEqual([5, 5, 10])
    expect(vertexAt(original.features[0].vertices, 0)).toEqual([100000, 400000, 0])
    expect(() => combineViewerDatasets([original, projected])).toThrow('common CRS')
  }
})

test('reprojection updates object bounds and validation locations and preserves the original data on failure', () => {
  const original = parseCityJson(JSON.stringify(document), 'sample')
  const [feature] = original.features
  const child = feature.objects.find(object => object.id === 'child')!
  child.geographicalExtent = feature.extent
  feature.errors.push({
    id: 'error', code: 1, description: '', info: '', cityObjectId: 'child', geometryIndex: 0,
    shellIndex: null, faceIndex: 0, ringIndex: null, vertexIndex: 0, location: [100000, 400000, 0],
  })

  const projected = reprojectDataset(original, {
    sourceCrs: 'custom',
    targetCrs: 'translated',
    transform(x, y, z, sourceCrs) {
      expect(sourceCrs).toBe('custom')
      return [x + 1, y + 2, z + 3]
    },
  })
  expect(projected.features[0].errors[0].location).toEqual([100001, 400002, 3])
  expect(projected.features[0].objects.find(object => object.id === 'child')?.geographicalExtent)
    .toEqual([100001, 400002, 3, 100011, 400012, 13])
  expect(() => reprojectDataset(original, {
    targetCrs: 'bad',
    transform: (_x, y, z) => [NaN, y, z],
  })).toThrow('non-finite coordinate')
  expect(feature.errors[0].location).toEqual([100000, 400000, 0])
  expect(vertexAt(feature.vertices, 0)).toEqual([100000, 400000, 0])
})

test('places individual object bases at zero for documents and sequences', () => {
  const header = {
    type: 'CityJSON', version: '2.0',
    transform: { scale: [1, 1, 0.5], translate: [0, 0, 10] },
  }
  const vertices = [[0, 0, 10], [4, 0, 14], [0, 4, 6], [4, 4, 24]]
  const surface = (boundary: number[], type: string = 'WallSurface') => ({
    type: 'MultiSurface', lod: '2', boundaries: [[boundary]],
    semantics: { surfaces: [{ type }], values: [0] },
  })
  const CityObjects = {
    building: { type: 'Building', children: ['ground', 'lowest', 'sameBase'],
      geometry: [surface([0, 1, 2], 'GroundSurface')],
      geographicalExtent: [0, 0, 13, 4, 4, 17],
      attributes: { '+ground-elevation': 12 },
    },
    ground: { type: 'BuildingPart', parents: ['building'],
      geometry: [surface([0, 1, 3], 'GroundSurface'), surface([0, 1, 2])],
    },
    lowest: { type: 'BuildingPart', parents: ['building'],
      geometry: [surface([0, 2, 3])],
    },
    sameBase: { type: 'BuildingPart', parents: ['building'],
      geometry: [surface([0, 1, 3])], attributes: { '+ground-elevation': 15 },
    },
  }
  const source = JSON.stringify({ ...header, CityObjects, vertices })
  const sequence = [JSON.stringify(header), JSON.stringify({
    type: 'CityJSONFeature', id: 'building', CityObjects, vertices,
  })].join('\n')

  for (const text of [source, sequence]) {
    const [feature] = parseCityJson(text, 'sample', { normalizeObjectHeights: true }).features
    const objects = new Map(feature.objects.map(object => [object.id, object]))
    const building = objects.get('building')!
    const ground = objects.get('ground')!
    const lowest = objects.get('lowest')!
    const sameBase = objects.get('sameBase')!
    const heights = (object: typeof building, geometry = 0) =>
      Array.from(object.geometries[geometry].polygons.indices, index => vertexAt(feature.vertices, index)?.[2])
    expect(heights(building)).toEqual([3, 5, 1])
    expect(heights(ground)).toEqual([0, 2, 7])
    expect(heights(ground, 1)).toEqual([0, 2, -2])
    expect(heights(lowest)).toEqual([2, 0, 9])
    expect(sameBase.geometries[0].polygons.indices).toEqual(ground.geometries[0].polygons.indices)
    expect(feature.vertices.length / 3).toBe(10)
    expect(feature.extent).toEqual([0, 0, -2, 4, 4, 9])
    expect(building.geographicalExtent).toEqual([0, 0, 1, 4, 4, 5])
    expect(building.attributes['+ground-elevation']).toBe(12)
    expect(vertexAt(parseCityJson(text, 'sample').features[0].vertices, 0)).toEqual([0, 0, 15])
  }

  const single = parseCityJson(JSON.stringify({ ...header, vertices, CityObjects: {
    building: { type: 'Building', geometry: [surface([0, 1, 2])], attributes: { '+ground-elevation': 0 } },
  } }), 'sample', { normalizeObjectHeights: true })
  expect(single.extent).toEqual([0, 0, 13, 4, 4, 17])
})
