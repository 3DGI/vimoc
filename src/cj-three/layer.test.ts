import { collectSurfaceAttributeValues } from '../cityjson-core/attributes'
import { packPolygons, packVertices } from '../cityjson-core/buffers'
import { describe, expect, spyOn, test } from 'bun:test'
import * as THREE from 'three'
import { parseCityJson } from '../cityjson-core/parse'
import type { Vec3 } from '../cityjson-core/types'
import { getContinuousAttributeColorMapColors } from '../colors/palettes'
import { createAttributeColorRamp } from './color-ramp'
import { buildObjectGeometryBlueprint, buildUngroupedObjectGeometry } from './geometry'
import { createCityLayer, createLayerState, previewColorDomain } from './layer'
import { syncRuntimeAttributeColor } from './scene'
import type { ViewerAttributeColorState } from '../colors/types'

function dataset() {
  return parseCityJson(JSON.stringify({ type: 'CityJSON', vertices: [[1000, 2000, 0], [1010, 2000, 0], [1010, 2010, 0], [1000, 2010, 0]], CityObjects: { building: { type: 'Building', geometry: [{ type: 'MultiSurface', lod: '1', boundaries: [[[0, 1, 2, 3]]] }] } } }), 'square')
}
const colors: ViewerAttributeColorState = { mode: 'continuous', valuesByObjectKey: { 'building::building': 4 }, dataMin: 0, dataMax: 10, domainMin: 0, domainMax: 10, colors: ['#000000', '#ffffff'], missingColor: '#aaaaaa' }

describe('Three.js geometry and layer', () => {
  test('a nine-stop palette uses the supplied end colors in both directions', () => {
    const ramp = createAttributeColorRamp(new THREE.Color())
    const texture = ramp.uniform.value
    const { data: pixels, width } = texture.image
    const endColors = () => [0, width - 1].map(index => new THREE.Color().fromArray(pixels, index * 4).getHexString())
    const stops = getContinuousAttributeColorMapColors('YlGnBu')
    ramp.setColors(stops)
    expect(endColors()).toEqual(['ffffd9', '081d58'])
    ramp.setColors(stops.toReversed())
    expect(endColors()).toEqual(['081d58', 'ffffd9'])
    texture.dispose()
  })

  test('triangulation preserves holes, source faces and world-coordinate offsets', () => {
    const vertices: Vec3[] = [[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0], [3, 3, 0], [3, 7, 0], [7, 7, 0], [7, 3, 0]]
    const blueprint = buildObjectGeometryBlueprint([[[0, 1, 2, 3], [4, 5, 6, 7]]], vertices, [5, 5, 0])
    const geometry = buildUngroupedObjectGeometry(blueprint)
    const position = geometry.getAttribute('position')
    const indices = geometry.getIndex()!
    let area = 0
    for (let i = 0; i < indices.count; i += 3) {
      const a = new THREE.Vector3().fromBufferAttribute(position, indices.getX(i))
      const b = new THREE.Vector3().fromBufferAttribute(position, indices.getX(i + 1))
      const c = new THREE.Vector3().fromBufferAttribute(position, indices.getX(i + 2))
      area += b.sub(a).cross(c.sub(a)).length() / 2
    }
    expect(area).toBeCloseTo(84)
    expect(new Set(geometry.userData.triangleFaceIndices)).toEqual(new Set([0]))
    expect(position.getX(0)).toBe(-5)
    geometry.dispose()
  })

  test('batched and standalone ray hits identify the same source face', () => {
    for (const withError of [false, true]) {
      const data = dataset()
      if (withError) data.features[0].errors = [{ code: 203, description: 'test', id: '', info: '', cityObjectId: 'building', geometryIndex: 0, shellIndex: null, faceIndex: 0, ringIndex: null, vertexIndex: null, location: null }]
      const layer = createCityLayer({ origin: [1000, 2000, 0] })
      layer.setData(data)
      const hit = layer.pick(new THREE.Raycaster(new THREE.Vector3(2, 2, 20), new THREE.Vector3(0, 0, -1)))
      expect(hit?.objectId).toBe('building')
      expect(hit?.faceIndex).toBe(0)
      expect(hit?.point.toArray()).toEqual([2, 2, 0])
      layer.dispose()
    }
  })

  test('colour previews are instance-local and do not rebuild geometry', () => {
    const left = createLayerState(), right = createLayerState()
    syncRuntimeAttributeColor(left, colors)
    syncRuntimeAttributeColor(right, colors)
    expect(previewColorDomain(left, { min: 2, max: 8 })).toBe(true)
    expect(left.attributeColorSharedUniforms.min.value).toBe(2)
    expect(right.attributeColorSharedUniforms.min.value).toBe(0)
    const layer = createCityLayer()
    layer.setData(dataset())
    const mesh = layer.group.children[0]
    layer.setAttributeColors(colors)
    layer.previewColorDomain({ min: 1, max: 9 })
    expect(layer.group.children[0]).toBe(mesh)
    layer.dispose()
    left.attributeColorSharedUniforms.valueMap.value.dispose()
    right.attributeColorSharedUniforms.valueMap.value.dispose()
  })

  test('hover preserves the active ramp colors and uses the missing color outside the band', () => {
    const onChange = spyOn({ render() {} }, 'render')
    const layer = createCityLayer({ onChange })
    layer.setData(dataset())
    layer.setAttributeColors({ ...colors, colors: ['#336699'] })
    const batch = layer.group.children[0] as THREE.BatchedMesh
    const material = batch.material as THREE.Material
    const shader = { uniforms: {}, vertexShader: '', fragmentShader: '#include <color_fragment>' } as Parameters<THREE.Material['onBeforeCompile']>[0]
    material.onBeforeCompile(shader, {} as THREE.WebGLRenderer)
    expect(shader.fragmentShader).toContain('texture2D(uAttributeColorRamp')
    const texture = shader.uniforms.uAttributeColorRamp.value as THREE.DataTexture
    const { data: pixels, width } = texture.image
    const original = pixels.slice()
    const sample = (value: number) => new THREE.Color().fromArray(pixels, Math.floor(value * width) * 4).getHexString()

    onChange.mockClear()
    layer.previewColorMapBand({ min: 3.9, max: 4.1 })
    expect(sample(0.4)).toBe('336699')
    expect(sample(0.6)).toBe('aaaaaa')
    layer.previewColorMapBand({ min: 3.9, max: 4.1 })
    expect(onChange).toHaveBeenCalledTimes(1)
    layer.previewColorMapBand({ min: 5.9, max: 6.1 })
    expect(sample(0.4)).toBe('aaaaaa')
    expect(sample(0.6)).toBe('336699')
    expect(shader.uniforms.uAttributeColorMissing.value.getHexString()).toBe('aaaaaa')
    layer.previewColorMapBand(null)
    expect(pixels).toEqual(original)
    expect(layer.group.children[0]).toBe(batch)
    expect(batch.material).toBe(material)

    layer.previewColorMapBand({ min: 3.9, max: 4.1 })
    layer.previewColorDomain({ min: 1, max: 9 })
    expect(pixels).toEqual(original)
    let disposals = 0
    texture.addEventListener('dispose', () => disposals++)
    layer.dispose()
    expect(disposals).toBe(1)
  })

  test('filter masks reuse geometry and texture in batched and validation meshes', () => {
    for (const validation of [false, true]) {
      const data = dataset()
      if (validation) data.features[0].errors = [
        { code: 203, description: 'test', id: '', info: '', cityObjectId: 'building', geometryIndex: 0, shellIndex: null, faceIndex: 0, ringIndex: null, vertexIndex: null, location: null },
      ]
      const layer = createCityLayer()
      layer.setData(data)
      const mesh = layer.group.children[0] as THREE.Mesh
      const geometry = mesh.geometry
      layer.setAttributeColors(colors)
      const material = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as THREE.Material
      const shader = {
        uniforms: {},
        vertexShader: '#include <begin_vertex>',
        fragmentShader: '#include <roughnessmap_fragment>',
      } as Parameters<THREE.Material['onBeforeCompile']>[0]
      material.onBeforeCompile(shader, {} as THREE.WebGLRenderer)
      expect(shader.fragmentShader).toContain('cityFilterPasses')
      expect(geometry.getAttribute('shaderSurfaceId')).toBeDefined()
      const wholeObjects = new Set(['building::building'])
      layer.setFilterMask({ wholeObjects, surfaces: new Set(), excludedColor: '#dddddd' })
      const texture = shader.uniforms.uCityFilterMap.value as THREE.DataTexture
      expect(texture.image.data[4]).toBe(255)
      layer.setFilterMask({ wholeObjects: new Set(), surfaces: new Set(), excludedColor: '#dddddd' })
      expect(shader.uniforms.uCityFilterMap.value).toBe(texture)
      expect(texture.image.data[4]).toBe(0)
      expect(layer.group.children[0]).toBe(mesh)
      expect(mesh.geometry).toBe(geometry)
      layer.setData(data)
      expect(shader.uniforms.uCityFilterEnabled.value).toBe(false)
      layer.dispose()
    }
  })

  test('disposal releases owned geometry, detaches the layer and is idempotent', () => {
    const scene = new THREE.Scene(), layer = createCityLayer()
    scene.add(layer.group)
    layer.setData(dataset())
    const batch = layer.group.children[0] as THREE.BatchedMesh
    let disposals = 0
    batch.geometry.addEventListener('dispose', () => disposals++)
    layer.dispose(); layer.dispose()
    expect(disposals).toBe(1)
    expect(scene.children).toHaveLength(0)
    expect(() => layer.setData(dataset())).toThrow('disposed')
  })

  test('unchanged theme and display mode preserve geometry and do not notify the host', () => {
    let changes = 0
    const layer = createCityLayer({ onChange: () => changes++ })
    layer.setData(dataset())
    const initial = layer.group.children[0]
    layer.setTheme('light')
    layer.setGeometryDisplayMode({ kind: 'best' })
    expect(layer.group.children[0]).toBe(initial)
    expect(changes).toBe(1)
    layer.setTheme('dark')
    expect(layer.group.children[0]).not.toBe(initial)
    layer.setGeometryDisplayMode({ kind: 'lod', lod: '1' })
    const lodMesh = layer.group.children[0]
    layer.setGeometryDisplayMode({ kind: 'lod', lod: '1' })
    layer.setTheme('dark')
    expect(layer.group.children[0]).toBe(lodMesh)
    expect(changes).toBe(3)
    layer.dispose()
  })

  test('continuous colour changes skip instance writes while mode and direct colour changes update them', () => {
    const layer = createCityLayer()
    layer.setData(dataset())
    const batch = layer.group.children[0] as THREE.BatchedMesh
    const writes = spyOn(batch, 'setColorAt')
    layer.setAttributeColors(colors)
    expect(writes).toHaveBeenCalledTimes(1)
    writes.mockClear()
    const material = batch.material
    layer.setAttributeColors({ ...colors, domainMin: 2, colors: ['#ff0000', '#0000ff'], missingColor: '#abcdef' })
    layer.setAttributeColors({ ...colors, valuesByObjectKey: { 'building::building': 8 } })
    expect(writes).not.toHaveBeenCalled()
    expect(batch.material).toBe(material)
    const direct: ViewerAttributeColorState = { ...colors, mode: 'direct', directColorsByObjectKey: { 'building::building': '#ff0000' } }
    layer.setAttributeColors(direct)
    expect(writes).toHaveBeenCalledTimes(1)
    expect(batch.getColorAt(0, new THREE.Color()).getHexString()).toBe('ff0000')
    layer.setAttributeColors({ ...direct, directColorsByObjectKey: {}, missingColor: '#0000ff' })
    expect(batch.getColorAt(0, new THREE.Color()).getHexString()).toBe('0000ff')
    layer.setAttributeColors(null)
    expect(batch.getColorAt(0, new THREE.Color()).getHexString()).not.toBe('0000ff')
    writes.mockRestore()
    layer.dispose()
  })

  test('palette changes reuse the value texture; new values replace it', () => {
    const state = createLayerState()
    syncRuntimeAttributeColor(state, colors)
    const texture = state.attributeColorSharedUniforms.valueMap.value
    const visits = spyOn(state.batchedMeshes, Symbol.iterator)
    expect(syncRuntimeAttributeColor(state, { ...colors, domainMin: 2, colors: ['#ff0000', '#0000ff'] }).batchColorsChanged).toBe(false)
    expect(visits).not.toHaveBeenCalled()
    expect(state.attributeColorSharedUniforms.min.value).toBe(2)
    expect(state.attributeColorSharedUniforms.valueMap.value).toBe(texture)
    syncRuntimeAttributeColor(state, { ...colors, valuesByObjectKey: { 'building::building': 8 } })
    expect(state.attributeColorSharedUniforms.valueMap.value).not.toBe(texture)
    visits.mockRestore()
    state.attributeColorSharedUniforms.valueMap.value.dispose()
  })
})

test('native buffers match array input for holes, concave/closed/non-planar faces and degenerates', () => {
  const vertices: Vec3[] = [[1000000, 4000000, 0], [1000010, 4000000, 0], [1000010, 4000010, 0], [1000000, 4000010, 0], [1000003, 4000003, 0], [1000003, 4000007, 0], [1000007, 4000007, 0], [1000007, 4000003, 0], [1000005, 4000005, 3]]
  const polygons = [[[0, 1, 2, 3], [4, 5, 6, 7]], [[0, 1, 8, 3]], [[0, 1, 2, 3, 0]], [[0, 8, 2, 3]], [], [[0, 1]]]
  for (const specialFaces of [new Set<number>(), new Set([1, 3])]) {
    const legacy = buildObjectGeometryBlueprint(polygons, vertices, [1000000, 4000000, 0], specialFaces)
    const packed = buildObjectGeometryBlueprint(packPolygons(polygons), packVertices(vertices), [1000000, 4000000, 0], specialFaces)
    expect(packed).toEqual(legacy)
  }
})

test('switching attribute scopes reuses geometry and updates the color lookup', () => {
  const shape = {
    type: 'MultiSurface', lod: '2', boundaries: [[[0, 1, 2]], [[0, 2, 3]], [[0, 1, 3]], [[1, 2, 3]]],
    semantics: { surfaces: [{ type: 'RoofSurface', pitch: 0 }, { type: 'RoofSurface', pitch: 30 }], values: [1, null, 0, 1] },
  }
  const data = parseCityJson(JSON.stringify({
    type: 'CityJSON', vertices: [[0, 0, 0], [1, 0, 0], [1, 1, 1], [0, 1, 1]],
    CityObjects: { building: { type: 'Building', geometry: [shape, shape] } },
  }), 'roofs')
  const entries = [...collectSurfaceAttributeValues(data, 'pitch')]
  expect(entries.map(([, value]) => value)).toEqual([30, 0, 30, 0])
  expect(new Set(entries.map(([key]) => key)).size).toBe(4)

  const layer = createCityLayer()
  layer.setData(data)
  const batch = layer.group.children[0] as THREE.BatchedMesh
  const geometry = batch.geometry
  const ids = geometry.getAttribute('shaderSurfaceId')
  expect([0, 3, 6, 9, 12].map(i => ids.getX(i))).toEqual([1, 0, 2, 1, 3])
  const directColors: ViewerAttributeColorState = {
    ...colors, mode: 'direct', directColorsByObjectKey: { 'building::building': '#ff0000' },
  }
  const instanceColor = new THREE.Color()
  layer.setAttributeColors(directColors)
  expect(batch.getColorAt(0, instanceColor).getHexString()).toBe('ff0000')

  const surfaceColors = { ...colors, scope: 'surface' as const, valuesBySurfaceKey: Object.fromEntries(entries) as Record<string, number> }
  layer.setAttributeColors(surfaceColors)
  expect(layer.group.children[0]).toBe(batch)
  expect(batch.getColorAt(0, instanceColor).getHexString()).toBe('ffffff')
  const shader = { uniforms: {}, vertexShader: '', fragmentShader: '' } as Parameters<THREE.Material['onBeforeCompile']>[0]
  ;(batch.material as THREE.Material).onBeforeCompile(shader, {} as THREE.WebGLRenderer)
  const texture = shader.uniforms.uAttributeColorValueMap
  expect([...texture.value.image.data.slice(0, 12)]).toEqual([0,0,0,0, 30,0,0,1, 0,0,0,1])
  layer.setAttributeColors({ ...surfaceColors, mode: 'direct', directColorsBySurfaceKey: { [entries[0][0]]: '#ff00ff' } })
  expect(layer.group.children[0]).toBe(batch)
  expect([...texture.value.image.data.slice(0, 12)]).toEqual([0,0,0,0, 1,0,1,1, 0,0,0,0])
  layer.setAttributeColors(colors)
  expect(layer.group.children[0]).toBe(batch)
  expect([...texture.value.image.data.slice(0, 8)]).toEqual([0,0,0,0, 4,0,0,1])
  expect((batch.material as THREE.Material).userData.batchColorMode).toBe('continuous-attribute')

  layer.setAttributeColors(surfaceColors)
  expect([...texture.value.image.data.slice(0, 12)]).toEqual([0,0,0,0, 30,0,0,1, 0,0,0,1])
  layer.setAttributeColors(directColors)
  expect(batch.getColorAt(0, instanceColor).getHexString()).toBe('ff0000')
  layer.setAttributeColors(surfaceColors)
  layer.setAttributeColors(null)
  expect(batch.getColorAt(0, instanceColor).getHexString()).not.toBe('ffffff')
  expect(layer.group.children[0]).toBe(batch)
  expect(batch.geometry).toBe(geometry)
  expect(geometry.getAttribute('shaderSurfaceId')).toBe(ids)
  layer.dispose()
})

test('clearing surface colors restores validation groups', () => {
  const data = dataset()
  data.features[0].errors = [{ code: 203, description: 'test', id: '', info: '', cityObjectId: 'building', geometryIndex: 0, shellIndex: null, faceIndex: 0, ringIndex: null, vertexIndex: null, location: null }]
  const layer = createCityLayer()
  layer.setData(data)
  expect((layer.group.children[0] as THREE.Mesh).geometry.groups.length).toBeGreaterThan(0)
  layer.setAttributeColors({ ...colors, scope: 'surface', valuesBySurfaceKey: {} })
  expect(layer.group.children[0]).toBeInstanceOf(THREE.BatchedMesh)
  layer.setAttributeColors(null)
  expect(layer.group.children[0]).toBeInstanceOf(THREE.Mesh)
  expect((layer.group.children[0] as THREE.Mesh).geometry.groups.length).toBeGreaterThan(0)
  layer.dispose()
})
