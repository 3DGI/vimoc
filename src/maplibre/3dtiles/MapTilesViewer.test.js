import { expect, mock, test } from 'bun:test';
import { BufferAttribute, BufferGeometry, Group, Matrix4, Mesh, MeshBasicMaterial } from 'three';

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

test( 'selectFeature scans tableAccessors lazily without reading full rows or vertices on misses', async () => {

	const viewer = makeViewer();
	const encoder = new TextEncoder();
	const makeTableMeta = codes => {

		const chunks = codes.map( code => encoder.encode( code ) );
		const values = new Uint8Array( chunks.reduce( ( sum, chunk ) => sum + chunk.length, 0 ) );
		const offsets = new Uint32Array( codes.length + 1 );
		chunks.reduce( ( cursor, chunk, i ) => {

			values.set( chunk, cursor );
			offsets[ i + 1 ] = cursor + chunk.length;
			return offsets[ i + 1 ];

		}, 0 );

		const fullRowReads = [];
		const propertyReads = [];
		const table = {
			count: codes.length,
			data: [ values.buffer, offsets.buffer ],
			definition: { properties: { assetCode: {}, heavy: {} } },
			properties: {
				assetCode: { type: 'STRING', array: false, values: 0, stringOffsets: 1, stringOffsetType: 'UINT32' },
				heavy: { type: 'STRING', array: false, stringOffsets: null }
			},
			getPropertyValue( name, id ) {

				propertyReads.push( [ name, id ] );
				return `heavy-${ id }`;

			}
		};
		return {
			fullRowReads,
			propertyReads,
			structuralMetadata: {
				tableAccessors: [ table ],
				getPropertyTableInfo: () => ( { className: 'bridge' } ),
				getPropertyTableData: ( _, id ) => {

					fullRowReads.push( id );
					return { assetCode: codes[ id ], heavy: `heavy-${ id }` };

				}
			}
		};

	};

	const addTableMesh = ( ids, structuralMetadata ) => {

		const mesh = addTile( viewer, '' );
		mesh.geometry.setAttribute( '_feature_id_0', new BufferAttribute( new Float32Array( ids ), 1 ) );
		mesh.userData.structuralMetadata = structuralMetadata;
		return mesh;

	};

	const missMeta = makeTableMeta( [ 'a', 'b', 'c' ] );
	const missMesh = addTableMesh( [ 0, 1, 2 ], missMeta.structuralMetadata );
	const missAttr = missMesh.geometry.getAttribute( '_feature_id_0' );
	let missVertexReads = 0;
	const origGetX = missAttr.getX.bind( missAttr );
	missAttr.getX = index => ( missVertexReads ++, origGetX( index ) );

	// Two primitives sharing one table: first only owns featureId 0, second owns featureId 1.
	const sharedMeta = makeTableMeta( [ 'other-bridge', assetCode ] );
	const firstShared = addTableMesh( [ 0, 0 ], sharedMeta.structuralMetadata );
	const secondShared = addTableMesh( [ 1, 1 ], sharedMeta.structuralMetadata );

	const pending = viewer.selectFeature( matchesAsset( assetCode ) );
	viewer.updateFeatureSelection();

	expect( await pending ).toBe( 'selected' );
	expect( missVertexReads ).toBe( 0 );
	expect( missMeta.fullRowReads ).toEqual( [] );
	expect( missMeta.propertyReads ).toEqual( [] );
	expect( sharedMeta.fullRowReads ).toEqual( [ 1 ] );
	expect( sharedMeta.propertyReads ).toEqual( [] );
	expect( firstShared.material.userData.highlightedFeatureId.value ).toBe( - 1 );
	expect( secondShared.material.userData.highlightedFeatureId.value ).toBe( 1 );

} );

test( 'setCameraPosition jumps before scene/tiles are ready and defers marker and camera emit', () => {

	const viewer = Object.create( MapTilesViewer.prototype );
	const jumpCalls = [];
	const scheduled = [];
	let modelFrameCalls = 0;
	const prevWindow = globalThis.window;
	globalThis.window = {
		setTimeout: fn => scheduled.push( fn ),
		clearTimeout: () => {}
	};
	try {

		Object.assign( viewer, {
			scene: null,
			markerScene: null,
			cameraReady: false,
			cameraUpdateTimer: null,
			cameraApplyTimer: null,
			ecefGroup: new Group(),
			localTransform: new Matrix4(),
			listeners: new Map(),
			getEllipsoid: () => ( {
				getCartographicToPosition( lat, lon, h, out ) { return out.set( lon, lat, h ); },
				getEastNorthUpAxes( _lat, _lon, e, n, u ) { e.set( 1, 0, 0 ); n.set( 0, 1, 0 ); u.set( 0, 0, 1 ); },
				getPositionToCartographic( p, out ) { return Object.assign( out, { lon: p.x, lat: p.y, height: p.z } ); }
			} ),
			map: {
				calculateCameraOptionsFromTo: ( _from, _fromAlt, to, toAlt ) => ( {
					center: to, elevation: toAlt, zoom: 16, pitch: 45, bearing: 10
				} ),
				jumpTo: options => jumpCalls.push( options ),
				getBearing: () => 10,
				triggerRepaint: () => {}
			},
			updateModelFrame: () => { modelFrameCalls ++; }
		} );

		viewer.setCameraPosition( { lng: 4.357, lat: 52.011, ox: - 100, oy: 200, oz: 150, placeMarker: true } );

		expect( jumpCalls ).toHaveLength( 1 );
		expect( jumpCalls[ 0 ].zoom ).toBe( 16 );
		expect( modelFrameCalls ).toBe( 0 );
		expect( viewer.pendingMarker ).not.toBeNull();

		viewer.removeMarker();
		expect( viewer.pendingMarker ).toBeNull();

		scheduled.shift()();
		expect( viewer.pendingCameraEmit ).toBe( true );

	} finally {

		globalThis.window = prevWindow;

	}

} );

test( 'getStartupCamera prefers initialCamera, queues location notice for onSceneReady, and falls back to bounds', () => {

	const delft = { name: 'TU Delft', lng: 4.37, lat: 52.0, ox: - 200, oy: 250, oz: - 180 };
	const urlCamera = { lng: 4.88, lat: 52.36, ox: - 230, oy: 360, oz: 277 };
	const viewer = Object.create( MapTilesViewer.prototype );
	const events = [];
	const prevWindow = globalThis.window;
	globalThis.window = { setInterval: () => 1, clearInterval: () => {} };
	try {

		Object.assign( viewer, {
			initialCamera: urlCamera,
			locations: [ delft ],
			startupLocation: null,
			initialCameraSet: true,
			emit: ( name, payload ) => events.push( [ name, payload ] ),
			reinitTiles: () => {},
			emitCompassRotation: () => events.push( [ 'compass' ] )
		} );

		expect( viewer.getStartupCamera() ).toEqual( { ...urlCamera, placeMarker: undefined } );
		expect( viewer.startupLocation ).toBeNull();

		viewer.initialCamera = null;
		viewer.locations = [ { name: 'Invalid' }, delft ];
		expect( viewer.getStartupCamera() ).toBe( delft );

		viewer.onSceneReady();
		expect( viewer.startupLocation ).toBeNull();
		expect( events ).toEqual( [
			[ 'notice', { visible: true, text: 'TU Delft' } ],
			[ 'compass' ]
		] );

		let boundsFallbackCalled = false;
		viewer.setCameraFromTilesBounds = () => { boundsFallbackCalled = true; };
		viewer.initializeCameraPosition();
		expect( boundsFallbackCalled ).toBe( false );

		viewer.locations = [];
		viewer.initialCameraSet = false;
		expect( viewer.getStartupCamera() ).toBeNull();
		viewer.initializeCameraPosition();
		expect( boundsFallbackCalled ).toBe( true );

	} finally {

		globalThis.window = prevWindow;

	}

} );
