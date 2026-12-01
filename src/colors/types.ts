export type ViewerAttributeColorState = {
  scope?: 'object'
  mode: 'continuous' | 'direct'
  valuesByObjectKey: Record<string, number>
  directColorsByObjectKey?: Record<string, string>
  domainMin: number
  domainMax: number
  dataMin: number
  dataMax: number
  colors: readonly string[]
  missingColor: string
}


export type ViewerSurfaceAttributeColorState = Omit<ViewerAttributeColorState, 'scope' | 'valuesByObjectKey' | 'directColorsByObjectKey'> & {
  scope: 'surface'
  valuesBySurfaceKey: Record<string, number>
  directColorsBySurfaceKey?: Record<string, string>
}

export type LayerAttributeColorState = ViewerAttributeColorState | ViewerSurfaceAttributeColorState
