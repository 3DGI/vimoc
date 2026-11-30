# vimoc

TypeScript modules for parsing CityJSON and CityJSONSeq, colouring objects by
attribute, and rendering CityJSON in Three.js. The modules originated in
[CJLoupe](https://github.com/3DGI/CJLoupe/tree/9ec99bb1cc8104d5ae472b0e0b2ce4d9c1d44b96/src/modules)
and are licensed under [GPL-3.0-or-later](LICENSE).

## Installation

Install from the GitHub repository with Bun, replacing `OWNER` and `REF` with the
repository owner and a tag or commit.

```sh
bun add git+https://github.com/OWNER/vimoc.git#REF
```

The package exports TypeScript source for Bun and TypeScript-aware bundlers such
as Vite. To use `vimoc/cj-three`, install `three@^0.181.2` and, for TypeScript
type checking, `@types/three@^0.181.0` in the host project.

## Entry points

| Import | Responsibilities |
| --- | --- |
| `vimoc/cityjson-core` | Parsing, dataset composition, object identity, attribute inheritance, LoD resolution, and packed geometry buffers |
| `vimoc/cityjson-core/io` | File and URL loading with browser APIs and optional cancellation for fetches |
| `vimoc/colors` | Attribute analysis, palettes, histograms, and colour settings |
| `vimoc/cj-three` | Geometry construction, materials, batching, source-aware picking, and a scene layer |

## Using a layer in a Three.js scene

```ts
import { parseCityJson } from 'vimoc/cityjson-core'
import { createCityLayer } from 'vimoc/cj-three'

const dataset = parseCityJson(sourceText, 'buildings.city.json')
const layer = createCityLayer({ appearanceMode: 'semantic', onChange: requestRender })
scene.add(layer.group)
layer.setData(dataset)

const hit = layer.pick(raycaster)
// hit: featureId, objectId, geometryIndex, faceIndex, point and distance

// When the host removes the layer:
layer.dispose()
```

The host owns the scene, camera, renderer, controls, and rendering schedule. The
layer owns its geometry, materials, and colour textures. `dispose()` releases
those resources, detaches the group, and can safely be called more than once.
Methods that change a disposed layer throw.

Dataset coordinates are world coordinates. The layer renders relative to the
dataset centre by default. `layer.origin` exposes the offset. Supply an `origin`
to align several datasets with the host scene. Picking returns a point in the
host scene's coordinate system.

Use `setGeometryDisplayMode`, `setAppearance`, `setTheme`, and `setAttributeColors`
to change presentation. `previewColorDomain({ min, max })` updates colour
uniforms for that layer. Call `updateFeature(featureId)` after changing a feature
in the host's dataset.

## Packed geometry and attributes

`feature.vertices` is a `Float64Array` of world-space XYZ triples. Geometry stores
polygon indices, ring offsets, polygon offsets, and source face indices in
`Uint32Array` buffers. `vertexAt`, `vertexCount`, and `polygonAt` expose these
buffers to callers. `polygonAt` returns views into index storage.

`collectAttributeValues(dataset, key, inheritFromParents)` yields keyed values
for `analyzeAttributeValues(key, entries)`. Pass the analysis to
`colorizeAttributeAnalysis(analysis, paletteId, paletteColors, seed, customColors)`
to change the palette without rescanning the dataset. The colour module also
accepts keyed values from other data sources.

The dataset stores information needed for rendering. Hosts can retain original
source text with the loader's `onLoad(dataset, text)` callback.

## Development

```sh
bun install
bun test
bun run typecheck
```
