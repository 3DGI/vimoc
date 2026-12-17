import { expect, mock, test } from 'bun:test';
import { BufferAttribute, BufferGeometry, Group, Mesh, MeshBasicMaterial } from 'three';

mock.module( '3d-tiles-renderer/three', () => ( { TilesRenderer: class {}, WGS84_ELLIPSOID: {} } ) );
mock.module( '3d-tiles-renderer/core', () => ( { LRUCache: class {} } ) );
mock.module( '3d-tiles-renderer/three/plugins', () => ( { GLTFExtensionsPlugin: class {} } ) );
mock.module( '@bertt/3dtilesrenderer-styling-plugin', () => ( { CesiumStylingPlugin: class {} } ) );
mock.module( 'tweakpane', () => ( { default: class {} } ) );

const { MapTilesViewer } = await import( './MapTilesViewer.js' );

const assetCode = 'central-crossing';
const matchesAsset = code => ( { featureClass, attributes } ) => featureClass === 'bridge' && attributes.assetCode === code;

function makeViewer() {

	const viewer = Object.create( MapTilesViewer.prototype );
	Object.assign( viewer, {
		cameraReady: true,
		buildingsVisible: true,
		showBuildingTiles: true,
		modelRoots: new WeakMap(),
		selectionGeneration: 0,
		tiles: { group: new Group(), root: {}, loadProgress: 0, visibleTiles: new Set(), stats: {} },
		events: [],
		emit( name, payload ) { this.events.push( [ name, payload ] ); },
		removeMarker() { this.markerRemoved = true; },
		requestRender() {}
	} );
	return viewer;

}

function addTile( viewer, id ) {

	const geometry = new BufferGeometry();
	geometry.setAttribute( '_feature_id_0', new BufferAttribute( new Float32Array( [ 0, 0, 1, 1 ] ), 1 ) );
	const object = new Mesh( geometry, new MeshBasicMaterial() );
	object.material.userData = { highlightAttribute: '_feature_id_0', highlightedFeatureId: { value: - 1 } };
	object.userData.meshFeatures = { getFeatureInfo: () => [ { attribute: 0, propertyTable: 0 } ] };
	object.userData.structuralMetadata = {
		getPropertyTableInfo: () => ( { className: 'bridge' } ),
		getPropertyTableData: ( _, featureId ) => ( {
			assetCode: featureId === 1 ? id : 'service-road'
		} )
	};
	viewer.tiles.group.add( object );
	viewer.modelRoots.set( object, viewer.tiles.group );
	return object;

}

test( 'selects the exact feature as its tile becomes visible', async () => {

	const viewer = makeViewer();
	const nearbyTile = addTile( viewer, 'north-crossing' );
	const pending = viewer.selectFeature( matchesAsset( assetCode ) );
	viewer.updateFeatureSelection();
	expect( nearbyTile.material.userData.highlightedFeatureId.value ).toBe( - 1 );

	const targetTile = addTile( viewer, assetCode );
	viewer.updateFeatureSelection();
	expect( await pending ).toBe( 'selected' );
	expect( targetTile.material.userData.highlightedFeatureId.value ).toBe( 1 );
	expect( viewer.events.at( - 1 ) ).toEqual( [ 'object-picked', {
		featureId: 1,
		featureClass: 'bridge',
		attributes: { assetCode },
		batchID: 1,
		tileID: null,
		source: 'programmatic'
	} ] );
	expect( viewer.markerRemoved ).toBeUndefined();

} );

test( 'cancels the previous selection when a new one starts', async () => {

	const viewer = makeViewer();
	const first = viewer.selectFeature( matchesAsset( assetCode ) );
	const second = viewer.selectFeature( matchesAsset( 'north-crossing' ) );
	const staleTile = addTile( viewer, assetCode );
	viewer.updateFeatureSelection();
	expect( await first ).toBe( 'cancelled' );
	expect( staleTile.material.userData.highlightedFeatureId.value ).toBe( - 1 );
	viewer.cancelFeatureSelection();
	expect( await second ).toBe( 'cancelled' );

} );

test( 'keeps the marker when the tiles settle with no match', async () => {

	const viewer = makeViewer();
	const pending = viewer.selectFeature( matchesAsset( assetCode ) );
	viewer.tiles.loadProgress = 1;
	viewer.updateFeatureSelection();
	expect( await pending ).toBe( 'unavailable' );
	expect( viewer.markerRemoved ).toBeUndefined();

} );

test( 'resolves unavailable for an invalid or throwing matcher', async () => {

	const viewer = makeViewer();
	expect( await viewer.selectFeature( null ) ).toBe( 'unavailable' );

	addTile( viewer, assetCode );
	const pending = viewer.selectFeature( () => {

		throw new Error( 'bad matcher' );

	} );
	const warn = console.warn;
	console.warn = () => {};
	try {

		viewer.updateFeatureSelection();
		expect( await pending ).toBe( 'unavailable' );

	} finally {

		console.warn = warn;

	}

} );

test( 'normalizes missing property table className to null', async () => {

	const viewer = makeViewer();
	const tile = addTile( viewer, assetCode );
	tile.userData.structuralMetadata.getPropertyTableInfo = () => ( {} );

	const pending = viewer.selectFeature( ( { featureClass, attributes } ) =>
		featureClass === null && attributes.assetCode === assetCode
	);
	viewer.updateFeatureSelection();

	expect( await pending ).toBe( 'selected' );
	expect( viewer.events.at( - 1 ) ).toEqual( [ 'object-picked', {
		featureId: 1,
		featureClass: null,
		attributes: { assetCode },
		batchID: 1,
		tileID: null,
		source: 'programmatic'
	} ] );

} );

test( 'updateSymbolFilters records original filters once, applies within, and restores on reset', () => {

	const viewer = Object.create( MapTilesViewer.prototype );
	const filters = new Map( [
		[ 'place_city', [ 'in', 'class', 'city', 'town' ] ],
		[ 'road_label', undefined ]
	] );
	const layers = [
		{ id: 'land', type: 'fill' },
		{ id: 'place_city', type: 'symbol' },
		{ id: 'road_label', type: 'symbol' }
	];
	const setFilterCalls = [];
	viewer.showTilesetBoundary = true;
	viewer.originalSymbolFilters = new Map();
	viewer.tilesetAoiPolygon = {
		type: 'Polygon',
		coordinates: [[[ 4.8, 52.3 ], [ 5.0, 52.3 ], [ 5.0, 52.4 ], [ 4.8, 52.4 ], [ 4.8, 52.3 ]]]
	};
	viewer.map = {
		getStyle: () => ( { layers } ),
		getFilter: id => filters.get( id ),
		setFilter: ( id, filter ) => {

			filters.set( id, filter );
			setFilterCalls.push( [ id, filter ] );

		}
	};

	viewer.updateSymbolFilters();
	expect( viewer.originalSymbolFilters.get( 'place_city' ) ).toEqual( [ 'in', 'class', 'city', 'town' ] );
	expect( viewer.originalSymbolFilters.get( 'road_label' ) ).toBeUndefined();
	expect( filters.get( 'place_city' ) ).toEqual( [
		'all',
		[ 'in', [ 'get', 'class' ], [ 'literal', [ 'city', 'town' ] ] ],
		[ 'any', [ '==', [ 'geometry-type' ], 'Polygon' ], [ 'within', viewer.tilesetAoiPolygon ] ]
	] );
	expect( filters.get( 'road_label' ) ).toEqual( [
		'any',
		[ '==', [ 'geometry-type' ], 'Polygon' ],
		[ 'within', viewer.tilesetAoiPolygon ]
	] );
	expect( setFilterCalls.map( ( [ id ] ) => id ) ).toEqual( [ 'place_city', 'road_label' ] );

	// Calling again must reuse the saved original filter rather than nesting within expressions.
	const secondAoi = {
		type: 'Polygon',
		coordinates: [[[ 4.9, 52.3 ], [ 5.1, 52.3 ], [ 5.1, 52.4 ], [ 4.9, 52.4 ], [ 4.9, 52.3 ]]]
	};
	viewer.tilesetAoiPolygon = secondAoi;
	viewer.updateSymbolFilters();
	expect( filters.get( 'place_city' ) ).toEqual( [
		'all',
		[ 'in', [ 'get', 'class' ], [ 'literal', [ 'city', 'town' ] ] ],
		[ 'any', [ '==', [ 'geometry-type' ], 'Polygon' ], [ 'within', secondAoi ] ]
	] );

	// Clearing the AOI restores the original filters.
	viewer.tilesetAoiPolygon = null;
	viewer.updateSymbolFilters();
	expect( filters.get( 'place_city' ) ).toEqual( [ 'in', 'class', 'city', 'town' ] );
	expect( filters.get( 'road_label' ) ).toBeNull();

} );

test( 'updateTilesetBoundary supports custom Polygon and MultiPolygon boundaries with CW mask holes', () => {

	const ccwRing = [[ 4.8, 52.3 ], [ 5.0, 52.3 ], [ 5.0, 52.4 ], [ 4.8, 52.4 ], [ 4.8, 52.3 ]];
	const islandTwo = [[ 5.2, 52.5 ], [ 5.4, 52.5 ], [ 5.4, 52.6 ], [ 5.2, 52.6 ], [ 5.2, 52.5 ]];
	const viewer = Object.create( MapTilesViewer.prototype );
	const filters = new Map( [[ 'place_city', undefined ]] );
	let updatedLayerCalls = 0;
	let maxBoundsCalls = [];
	viewer.showTilesetBoundary = true;
	viewer.constrainToTileset = true;
	viewer.originalSymbolFilters = new Map();
	viewer.map = {
		getStyle: () => ( { layers: [{ id: 'place_city', type: 'symbol' }] } ),
		getFilter: id => filters.get( id ),
		setFilter: ( id, filter ) => filters.set( id, filter ),
		setMaxBounds: bounds => maxBoundsCalls.push( bounds )
	};
	viewer.updateTilesetBoundaryLayer = () => {

		updatedLayerCalls ++;
		viewer.updateSymbolFilters();

	};

	const customPoly = { type: 'Polygon', coordinates: [ ccwRing ] };
	viewer.setBoundary( customPoly );
	expect( updatedLayerCalls ).toBe( 1 );
	expect( viewer.tilesetBounds ).toEqual( { west: 4.8, south: 52.3, east: 5.0, north: 52.4 } );
	expect( maxBoundsCalls.at( - 1 ) ).toEqual( [[ 4.8, 52.3 ], [ 5.0, 52.4 ]] );
	expect( viewer.tilesetBoundary.features[ 0 ].geometry.coordinates[ 1 ] ).toEqual( [ ...ccwRing ].reverse() );
	expect( viewer.tilesetBoundary.features[ 1 ].geometry ).toEqual( { type: 'LineString', coordinates: ccwRing } );
	expect( filters.get( 'place_city' ) ).toEqual( [
		'any',
		[ '==', [ 'geometry-type' ], 'Polygon' ],
		[ 'within', customPoly ]
	] );

	const customMulti = { type: 'MultiPolygon', coordinates: [ [ ccwRing ], [ islandTwo ] ] };
	viewer.setBoundary( customMulti );
	expect( viewer.tilesetBounds ).toEqual( { west: 4.8, south: 52.3, east: 5.4, north: 52.6 } );
	expect( viewer.tilesetBoundary.features[ 0 ].geometry.coordinates ).toHaveLength( 3 );
	expect( viewer.tilesetBoundary.features[ 0 ].geometry.coordinates[ 1 ] ).toEqual( [ ...ccwRing ].reverse() );
	expect( viewer.tilesetBoundary.features[ 0 ].geometry.coordinates[ 2 ] ).toEqual( [ ...islandTwo ].reverse() );
	expect( viewer.tilesetBoundary.features[ 1 ].geometry ).toEqual( {
		type: 'MultiLineString',
		coordinates: [ ccwRing, islandTwo ]
	} );
	expect( filters.get( 'place_city' ) ).toEqual( [
		'any',
		[ '==', [ 'geometry-type' ], 'Polygon' ],
		[ 'within', customMulti ]
	] );

} );

test( 'shows the zoom hint only while zoom hides the buildings', () => {

	const viewer = makeViewer();
	viewer.tiles.loadProgress = 1;
	viewer.buildingsVisible = false;
	viewer.refreshBuildingNotice();
	expect( viewer.events.at( - 1 ) ).toEqual( [ 'notice', { visible: true, key: 'viewer.zoomInForBuildings' } ] );

	viewer.buildingsVisible = true;
	viewer.refreshBuildingNotice();
	expect( viewer.events.at( - 1 ) ).toEqual( [ 'notice', { visible: false, key: null } ] );

} );

test( 'shows loading while tile work remains, including after the first building appears', () => {

	const viewer = makeViewer();
	viewer.tiles.loadProgress = 1;
	viewer.tiles.processNodeQueue = { running: true };
	viewer.refreshBuildingNotice();
	expect( viewer.events.at( - 1 ) ).toEqual( [ 'notice', { visible: true, key: 'viewer.loadingBuildings' } ] );

	const mesh = addTile( viewer, assetCode );
	mesh.geometry.setAttribute( 'position', new BufferAttribute( new Float32Array( [ 0, 0, 0, 1, 0, 0, 0, 1, 0 ] ), 3 ) );
	viewer.tiles.visibleTiles.add( { engineData: { scene: mesh } } );
	viewer.refreshBuildingNotice();
	expect( viewer.events.at( - 1 ) ).toEqual( [ 'notice', { visible: true, key: 'viewer.loadingBuildings' } ] );

	viewer.tiles.processNodeQueue.running = false;
	viewer.refreshBuildingNotice();
	expect( viewer.events.at( - 1 ) ).toEqual( [ 'notice', { visible: false, key: null } ] );

} );

test( 'selectFeature waits while tiles.isLoading, queues, or pendingModelLoads are active', async () => {

	const viewer = makeViewer();
	viewer.tiles.loadProgress = 1;
	viewer.tiles.isLoading = true;
	viewer.tiles.processNodeQueue = { running: true };
	viewer.pendingModelLoads = 1;

	let status = 'pending';
	const pending = viewer.selectFeature( matchesAsset( 'NL.IMBAG.Pand.9' ) )
		.then( result => {

			status = result;
			return result;

		} );

	viewer.updateFeatureSelection();
	expect( viewer.featureSelection.settled ).toBeNull();

	await new Promise( resolve => setTimeout( resolve, 500 ) );
	expect( status ).toBe( 'pending' );

	viewer.tiles.isLoading = false;
	viewer.tiles.processNodeQueue.running = false;
	viewer.pendingModelLoads = 0;
	addTile( viewer, 'NL.IMBAG.Pand.9' );
	viewer.updateFeatureSelection();

	expect( await pending ).toBe( 'selected' );

} );

test( 'selectFeature resolves unavailable only after loading finishes with no matching feature', async () => {

	const viewer = makeViewer();
	viewer.tiles.loadProgress = 1;
	viewer.tiles.isLoading = false;

	const pending = viewer.selectFeature( ( { attributes } ) => attributes.identificatie === 'missing' );
	viewer.updateFeatureSelection();
	expect( viewer.featureSelection.settled ).not.toBeNull();

	expect( await pending ).toBe( 'unavailable' );

} );

test( 'selectFeature waits for the response body after the download queue goes idle', async () => {

	const viewer = makeViewer();
	viewer.tiles.loadProgress = 1;
	viewer.tiles.stats.downloading = 1;

	const pending = viewer.selectFeature( matchesAsset( assetCode ) );
	viewer.updateFeatureSelection();
	expect( viewer.featureSelection.settled ).toBeNull();

	viewer.tiles.stats.downloading = 0;
	addTile( viewer, assetCode );
	viewer.updateFeatureSelection();
	expect( await pending ).toBe( 'selected' );

} );
