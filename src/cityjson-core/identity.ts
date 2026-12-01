export function viewerObjectKey(featureId: string, objectId: string) {
  return `${featureId}::${objectId}`
}

export function viewerSurfaceKey(objectKey: string, geometryIndex: number, surfaceIndex: number) {
  return `${objectKey}::${geometryIndex}::${surfaceIndex}`
}
