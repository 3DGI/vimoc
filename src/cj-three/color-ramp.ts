import { Color, DataTexture, FloatType, RGBAFormat } from 'three'

export const ATTRIBUTE_COLOR_STOP_COUNT = 10
const rampWidth = 1024
const channels = 4

export type AttributeColorBand = { min: number; max: number }

export function syncAttributeColorStops(target: Color[], colors: readonly string[]) {
  const fallback = colors[0] ?? '#440154'
  for (let index = 0; index < ATTRIBUTE_COLOR_STOP_COUNT; index += 1) {
    target[index]?.set(colors[index] ?? fallback)
  }
}

export function createAttributeColorRamp() {
  const original = new Float32Array(rampWidth * channels)
  const pixels = new Float32Array(original.length)
  const texture = new DataTexture(pixels, rampWidth, 1, RGBAFormat, FloatType)
  const uniform = { value: texture }
  const sample = new Color()
  let palette: readonly string[] | null = null
  let band: { first: number; last: number } | null = null

  function setColors(colors: readonly string[]) {
    const next = colors.slice(0, ATTRIBUTE_COLOR_STOP_COUNT)
    if (palette?.length === next.length && palette.every((color, index) => color === next[index])) return
    palette = next

    const stops = Array.from({ length: ATTRIBUTE_COLOR_STOP_COUNT }, () => new Color())
    syncAttributeColorStops(stops, next)
    for (let index = 0; index < rampWidth; index++) {
      const position = index * (stops.length - 1) / (rampWidth - 1)
      const left = Math.floor(position)
      const right = Math.min(left + 1, stops.length - 1)
      const offset = index * channels
      sample.copy(stops[left]).lerp(stops[right], position - left).toArray(original, offset)
      original[offset + 3] = 1
    }
    band = null
    pixels.set(original)
    texture.needsUpdate = true
  }

  function setBand(range: AttributeColorBand | null) {
    const next = range && {
      first: Math.min(rampWidth - 1, Math.floor(range.min * rampWidth)),
      last: Math.min(rampWidth - 1, Math.floor(range.max * rampWidth)),
    }
    if (band?.first === next?.first && band?.last === next?.last) return false

    if (band) {
      const offset = band.first * channels
      pixels.set(original.subarray(offset, (band.last + 1) * channels), offset)
    }
    if (next) {
      for (let index = next.first; index <= next.last; index++) {
        const offset = index * channels
        // Invert the displayed sRGB color, then return to the shader's linear space.
        sample.fromArray(original, offset).convertLinearToSRGB()
        sample.setRGB(1 - sample.r, 1 - sample.g, 1 - sample.b).convertSRGBToLinear()
        sample.toArray(pixels, offset)
      }
    }
    band = next
    texture.needsUpdate = true
    return true
  }

  setColors([])
  return { uniform, setColors, setBand }
}
