import * as THREE from 'three'

export type CityLayerFilterMask = {
  wholeObjects: Pick<ReadonlySet<string>, 'has'>
  surfaces: Pick<ReadonlySet<string>, 'has'>
  excludedColor: THREE.ColorRepresentation
}

export function createFilterMaskUniforms() {
  return {
    enabled: { value: false },
    texture: { value: new THREE.DataTexture(new Uint8Array(4), 1, 1) },
    size: { value: new THREE.Vector2(1, 1) },
    surfaceOffset: { value: 1 },
    color: { value: new THREE.Color() },
  }
}

type FilterMaskUniforms = ReturnType<typeof createFilterMaskUniforms>

export function syncFilterMask(
  uniforms: FilterMaskUniforms,
  mask: CityLayerFilterMask | null,
  objectIds: ReadonlyMap<string, number>,
  surfaceIds: ReadonlyMap<string, number>,
) {
  uniforms.enabled.value = mask !== null
  if (!mask) return

  const offset = objectIds.size + 1
  const side = Math.ceil(Math.sqrt(offset + surfaceIds.size + 1))
  let texture = uniforms.texture.value
  if (texture.image.width !== side) {
    texture.dispose()
    texture = new THREE.DataTexture(new Uint8Array(side * side * 4), side, side)
    uniforms.texture.value = texture
  }
  const pixels = texture.image.data as Uint8Array
  pixels.fill(0)
  for (const [key, id] of objectIds) {
    if (mask.wholeObjects.has(key)) pixels[id * 4] = 255
  }
  for (const [key, id] of surfaceIds) {
    if (mask.surfaces.has(key)) pixels[(offset + id) * 4] = 255
  }
  texture.needsUpdate = true
  uniforms.size.value.set(side, side)
  uniforms.surfaceOffset.value = offset
  uniforms.color.value.set(mask.excludedColor)
}

export function applyFilterMaskToMaterial(material: THREE.MeshStandardMaterial, uniforms: FilterMaskUniforms) {
  const compile = material.onBeforeCompile
  const cacheKey = material.customProgramCacheKey()

  material.onBeforeCompile = (shader, renderer) => {
    compile.call(material, shader, renderer)
    shader.uniforms.uCityFilterEnabled = uniforms.enabled
    shader.uniforms.uCityFilterMap = uniforms.texture
    shader.uniforms.uCityFilterMapSize = uniforms.size
    shader.uniforms.uCityFilterSurfaceOffset = uniforms.surfaceOffset
    shader.uniforms.uCityFilterColor = uniforms.color

    const objectAttribute = /attribute float shaderObjectId;/.test(shader.vertexShader)
      ? '' : 'attribute float shaderObjectId;'
    const surfaceAttribute = /attribute float shaderSurfaceId;/.test(shader.vertexShader)
      ? '' : 'attribute float shaderSurfaceId;'
    shader.vertexShader = `
      ${objectAttribute}
      ${surfaceAttribute}
      varying vec2 vCityFilterIds;
      ${shader.vertexShader}
    `.replace('#include <begin_vertex>', `
      #include <begin_vertex>
      vCityFilterIds = vec2(shaderObjectId, shaderSurfaceId);
    `)
    shader.fragmentShader = `
      uniform bool uCityFilterEnabled;
      uniform sampler2D uCityFilterMap;
      uniform vec2 uCityFilterMapSize;
      uniform float uCityFilterSurfaceOffset;
      uniform vec3 uCityFilterColor;
      varying vec2 vCityFilterIds;

      bool cityFilterPasses(float id) {
        id = floor(id + 0.5);
        vec2 pixel = vec2(mod(id, uCityFilterMapSize.x), floor(id / uCityFilterMapSize.x));
        return texture2D(uCityFilterMap, (pixel + 0.5) / uCityFilterMapSize).r > 0.5;
      }

      ${shader.fragmentShader}
    `.replace('#include <roughnessmap_fragment>', `
      if (uCityFilterEnabled &&
          !cityFilterPasses(vCityFilterIds.x) &&
          !cityFilterPasses(uCityFilterSurfaceOffset + vCityFilterIds.y)) {
        diffuseColor.rgb = uCityFilterColor;
      }
      #include <roughnessmap_fragment>
    `)
  }
  material.customProgramCacheKey = () => `${cacheKey}-city-filter-v1`
}
