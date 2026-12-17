export function isTilesLoading( tiles, pendingModelLoads ) {

	if ( ! tiles?.root ) return true;
	// The download queue can go idle after headers arrive while the response body is still being read.
	if ( tiles.stats?.downloading > 0 ) return true;
	if ( tiles.loadProgress < 1 || tiles.isLoading || pendingModelLoads > 0 ) return true;
	return Boolean(
		tiles.downloadQueue?.running ||
		tiles.parseQueue?.running ||
		tiles.processNodeQueue?.running
	);

}

export function getBuildingNotice( tiles, enabled, error, pendingModelLoads = 0 ) {

	if ( ! tiles || error ) return null;
	if ( ! enabled ) return 'viewer.zoomInForBuildings';
	return isTilesLoading( tiles, pendingModelLoads ) ? 'viewer.loadingBuildings' : null;

}
