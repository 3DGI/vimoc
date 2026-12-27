import { Box3, BufferAttribute, Color, MathUtils, Matrix3, Matrix4, MeshLambertMaterial, Sphere, Vector3 } from 'three';
import { TilesRenderer, WGS84_ELLIPSOID } from '3d-tiles-renderer/three';
import { LRUCache } from '3d-tiles-renderer/core';
import { GLTFExtensionsPlugin } from '3d-tiles-renderer/three/plugins';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import Tweakpane from 'tweakpane';
import { MapThreeViewer, disposeMaterial, readCameraPosition } from '../MapThreeViewer.js';
import { getWorldFrame, worldToCartographic } from '../utils/globeCoordinates.js';
import {
	getHeightAboveFeatureBase,
	getPreferredHighlightAttribute,
	getSemanticFeature
} from './semanticFeatures.js';
import { getAttributeStyle } from './attributeStyles.js';
import { SemanticStylingPlugin } from './SemanticStylingPlugin.js';
import { combineWithWithinFilter } from './symbolFilter.js';
import { getBuildingNotice, isTilesLoading } from './buildingNotice.js';

const STYLED_MESH_COLOR = '#ffffff';
const BUILDING_ERROR_TARGET = 48;
const FEATURE_SELECTION_SETTLE_TIME = 450;
const BUILDING_TILE_PRIORITY = 2;
const MOBILE_TILE_CACHE_MIN_BYTES = 64 * 1024 * 1024;
const MOBILE_TILE_CACHE_MAX_BYTES = 128 * 1024 * 1024;
const pickerNormalMatrix = new Matrix3();
const VIEWER_OWNED_MATERIAL = Symbol( 'viewer-owned-material' );
const textDecoder = new TextDecoder();
const STRING_OFFSET_ARRAYS = {
	UINT8: Uint8Array,
	UINT16: Uint16Array,
	UINT32: Uint32Array
};

class TileRequestPriorityPlugin {

	constructor( name, tilePriority ) {

		this.name = name;
		this.tilePriority = tilePriority;

	}

	preprocessNode( tile ) {

		tile.priority = this.tilePriority;

	}

}

function hasFeatureId( featureIds, targetId ) {

	for ( let index = 0; index < featureIds.count; index ++ ) {

		if ( featureIds.getX( index ) === targetId ) return true;

	}

	return false;

}

function createPropertyReader( table, name ) {

	const property = table.properties[ name ];
	const OffsetArray = STRING_OFFSET_ARRAYS[ property.stringOffsetType ];
	const valueBuffer = table.data?.[ property.values ];
	const offsetBuffer = table.data?.[ property.stringOffsets ];
	if (
		property.type === 'STRING' &&
		! property.array &&
		property.stringOffsets != null &&
		table.definition?.properties?.[ name ] &&
		OffsetArray &&
		valueBuffer instanceof ArrayBuffer &&
		offsetBuffer instanceof ArrayBuffer
	) {

		const bytes = new Uint8Array( valueBuffer );
		const offsets = new OffsetArray( offsetBuffer );
		return id => {

			const value = textDecoder.decode( bytes.subarray( offsets[ id ], offsets[ id + 1 ] ) );
			return property.resolveNoData ? property.resolveNoData( value ) : value;

		};

	}

	return id => table.getPropertyValue( name, id );

}

function findFeatureInTable( structuralMetadata, table, tableIndex, featureClass, featureIds, info, attribute, matches ) {

	const { properties } = table;
	const readers = new Map();
	let currentId = - 1;

	const attributes = new Proxy( Object.create( null ), {
		get( _, prop ) {

			if ( typeof prop !== 'string' || ! ( prop in properties ) ) return undefined;
			let reader = readers.get( prop );
			if ( ! reader ) {

				reader = createPropertyReader( table, prop );
				readers.set( prop, reader );

			}

			return reader( currentId );

		},
		has: ( _, prop ) => typeof prop === 'string' && prop in properties
	} );

	for ( let featureId = 0; featureId < table.count; featureId ++ ) {

		if ( featureId === info.nullFeatureId ) continue;
		currentId = featureId;
		if ( ! matches( { featureId, featureClass, attributes } ) ) continue;
		if ( ! hasFeatureId( featureIds, featureId ) ) continue;
		const fullAttributes = structuralMetadata.getPropertyTableData( tableIndex, featureId );
		return { featureId, featureClass, attributes: fullAttributes, highlightAttribute: attribute };

	}

	return null;

}

// Read the same property table and feature IDs used for a click pick.
function findSelectableFeature( object, matches ) {

	const { meshFeatures, structuralMetadata } = object.userData;
	if ( ! meshFeatures || ! structuralMetadata ) return null;
	const material = Array.isArray( object.material ) ? object.material[ 0 ] : object.material;
	const attribute = material?.userData.highlightAttribute;
	const featureIds = attribute && object.geometry.getAttribute( attribute );
	if ( ! featureIds ) return null;
	const info = meshFeatures.getFeatureInfo().find( candidate =>
		candidate.attribute !== undefined && `_feature_id_${ candidate.attribute }` === attribute
	);
	if ( ! info || info.propertyTable == null ) return null;

	const featureClass = structuralMetadata.getPropertyTableInfo( info.propertyTable ).className || null;
	const table = structuralMetadata.tableAccessors?.[ info.propertyTable ];
	if ( table?.properties && typeof table.getPropertyValue === 'function' ) {

		return findFeatureInTable(
			structuralMetadata, table, info.propertyTable, featureClass, featureIds, info, attribute, matches
		);

	}

	const visited = new Set();
	for ( let index = 0; index < featureIds.count; index ++ ) {

		const featureId = featureIds.getX( index );
		if ( featureId === info.nullFeatureId || visited.has( featureId ) ) continue;
		visited.add( featureId );
		const attributes = structuralMetadata.getPropertyTableData( info.propertyTable, featureId );
		const feature = { featureId, featureClass, attributes };
		if ( matches( feature ) ) return { ...feature, highlightAttribute: attribute };

	}

	return null;

}

function buildBoundaryData( geometry ) {

	const outerRings = geometry?.type === 'Polygon' ?
		( geometry.coordinates?.[ 0 ] ? [ geometry.coordinates[ 0 ] ] : [] ) :
		geometry?.type === 'MultiPolygon' ?
			( geometry.coordinates || [] ).map( poly => poly?.[ 0 ] ).filter( Boolean ) :
			[];
	if ( outerRings.length === 0 || outerRings.some( ring => ring.length < 4 ) ) return null;

	const reference = outerRings[ 0 ][ 0 ][ 0 ];
	let west = Infinity;
	let east = - Infinity;
	let south = Infinity;
	let north = - Infinity;
	for ( const ring of outerRings ) {

		for ( const point of ring ) {

			if ( ! Number.isFinite( point[ 0 ] ) || ! Number.isFinite( point[ 1 ] ) ) return null;
			let lng = point[ 0 ];
			while ( lng - reference > 180 ) lng -= 360;
			while ( lng - reference < - 180 ) lng += 360;
			if ( lng < west ) west = lng;
			if ( lng > east ) east = lng;
			if ( point[ 1 ] < south ) south = point[ 1 ];
			if ( point[ 1 ] > north ) north = point[ 1 ];

		}

	}
	if ( west >= east || south >= north ) return null;

	const centerLongitude = ( west + east ) / 2;
	const worldWest = centerLongitude - 180;
	const worldEast = centerLongitude + 180;
	const worldOuterRing = [
		[ worldWest, - 85.051129 ],
		[ worldEast, - 85.051129 ],
		[ worldEast, 85.051129 ],
		[ worldWest, 85.051129 ],
		[ worldWest, - 85.051129 ]
	];
	const holeRings = outerRings.map( ring => {

		let signedArea = 0;
		for ( let i = 0; i < ring.length - 1; i ++ ) {

			signedArea += ring[ i ][ 0 ] * ring[ i + 1 ][ 1 ] - ring[ i + 1 ][ 0 ] * ring[ i ][ 1 ];

		}
		return signedArea > 0 ? [ ...ring ].reverse() : ring;

	} );

	return {
		bounds: { west, south, east, north },
		aoiPolygon: geometry,
		featureCollection: {
			type: 'FeatureCollection',
			features: [ {
				type: 'Feature',
				properties: { kind: 'mask' },
				geometry: {
					type: 'Polygon',
					coordinates: [ worldOuterRing, ...holeRings ]
				}
			}, {
				type: 'Feature',
				properties: { kind: 'boundary' },
				geometry: outerRings.length === 1 ?
					{ type: 'LineString', coordinates: outerRings[ 0 ] } :
					{ type: 'MultiLineString', coordinates: outerRings }
			} ]
		}
	};

}

export class MapTilesViewer extends MapThreeViewer {

	constructor( container, options = {} ) {

		if ( ! container ) throw new Error( 'MapTilesViewer requires a container element.' );
		if ( typeof options.tilesUrl !== 'string' || ! options.tilesUrl ) {

			throw new Error( 'MapTilesViewer requires a tilesUrl.' );

		}
		super( container, { ...options, layerId: options.layerId || 'vimoc-tiles' }, false );
		this.boundarySourceId = this.layerId + '-boundary-source';
		this.boundaryLayerId = this.layerId + '-boundary';
		this.maskLayerId = this.layerId + '-mask';
		this.minTilesZoom = options.minTilesZoom ?? 0;
		this.tilesUrl = options.tilesUrl;
		this.fetchTiles = options.fetchTiles;
		this.constrainToTileset = options.constrainToTileset !== false;
		this.showTilesetBoundary = options.showTilesetBoundary !== false;
		this.customBoundary = options.boundary || null;
		this.colormap = options.colormap || null;
		this.locations = options.locations || [];
		this.debugContainer = options.debugContainer || null;
		this.tilesError = null;
		this.tiles = null;
		this.selectedObject = null;
		this.featureSelection = null;
		this.pendingModelLoads = 0;
		this.modelRoots = new WeakMap();
		this.buildingsVisible = true;
		this.locationTimer = null;
		this.startupLocation = null;
		this.startupLocationVisible = false;
		this.viewportWidth = 0;
		this.viewportHeight = 0;
		this.tilesetBoundary = null;
		this.tilesetBounds = null;
		this.tilesetAoiPolygon = null;
		this.originalSymbolFilters = new Map();
		this.meshColor = '#c4c8cf';
		this.showBuildingTiles = options.showBuildingTiles !== false;
		this.pane = null;
		this.lruCacheSize = 0;
		this.stylingPlugin = null;
		this.initMap();

	}
	setTilesUrl( value ) {

		if ( value === this.tilesUrl ) return;
		this.cancelFeatureSelection();
		this.tilesUrl = value;
		if ( this.scene ) this.reinitTiles();

	}
	setLocations( value ) {

		this.locations = value || [];

	}
	setColormap( value ) {

		this.colormap = value;
		this.applyColormapState();

	}
	setBoundary( boundary ) {

		this.customBoundary = boundary || null;
		if ( ! this.customBoundary ) {

			this.tilesetBoundary = null;
			this.tilesetBounds = null;
			this.tilesetAoiPolygon = null;

		}
		this.updateTilesetBoundary();

	}
	initTweakPane() {

		const el = this.debugContainer;
		if ( ! el || ! this.tiles || this.pane ) return;
		el.setAttribute( 'style', 'position: absolute; top: 0.5rem;right: 0.5rem;' );
		el.setAttribute( 'class', 'is-hidden-mobile' );
		this.pane = new Tweakpane( { title: 'debug', expanded: false, container: el } );

		const appearance = this.pane.addFolder( { expanded: false, title: 'Appearance' } );
		appearance.addInput( this, 'ambientIntensity', { min: 0, max: 2, step: 0.1 } )
			.on( 'change', value => this.ambLight.intensity = value );
		appearance.addInput( this, 'hemisphereIntensity', { min: 0, max: 2, step: 0.1 } )
			.on( 'change', value => this.hemisphereLight.intensity = value );
		appearance.addInput( this, 'exposure', { min: 0.5, max: 2, step: 0.05 } )
			.on( 'change', value => this.renderer.toneMappingExposure = value );
		appearance.addInput( this, 'meshColor' ).on( 'change', value => this.setMeshColor( value ) );

		const misc = this.pane.addFolder( { expanded: false, title: 'Misc' } );
		misc.addInput( this, 'showTerrain' ).on( 'change', value => this.setTerrainVisibility( value ) );
		misc.addInput( this, 'showHillshade', { label: 'Hillshading' } )
			.on( 'change', value => this.setHillshadeVisibility( value ) );
		misc.addInput( this, 'showBuildingTiles', { label: '3D buildings' } )
			.on( 'change', value => this.setBuildingTilesVisibility( value ) );
		misc.addInput( this, 'castOnHover' );

		const stats = this.pane.addFolder( { expanded: true, title: 'Stats' } );
		[ 'parsing', 'downloading', 'failed', 'inFrustum', 'used', 'active', 'visible' ]
			.forEach( key => stats.addMonitor( this.tiles.stats, key ) );
		stats.addMonitor( this, 'lruCacheSize' );
		this.pane.on( 'change', () => this.requestRender() );

	}
	setMeshColor( color ) {

		this.meshColor = color;
		if ( this.usesColormap() ) return;
		this.setLoadedMeshAppearance( false, color );

	}
	usesColormap() {

		return Boolean( this.colormap );

	}
	getActiveColormapStyle() {

		return this.usesColormap() ? getAttributeStyle( this.colormap ) : {};

	}
	setLoadedMeshAppearance( vertexColors, color ) {

		if ( ! this.tiles ) return;
		this.tiles.forEachLoadedModel( scene => {

			scene.traverse( child => {

				const materials = Array.isArray( child.material ) ? child.material : [ child.material ];
				materials.filter( Boolean ).forEach( material => {

					if ( material.color ) material.color.set( color );
					if ( material.vertexColors !== vertexColors ) {

						material.vertexColors = vertexColors;
						material.needsUpdate = true;

					}

				} );

			} );

		} );
		this.requestRender();

	}
	applyColormapState() {

		if ( ! this.tiles || ! this.stylingPlugin ) return;
		if ( this.usesColormap() ) {

			this.stylingPlugin.attribute = this.colormap.attribute;
			this.stylingPlugin.style = this.getActiveColormapStyle();
			this.stylingPlugin.applyToTiles();
			this.setLoadedMeshAppearance( true, STYLED_MESH_COLOR );

		} else {

			this.stylingPlugin.attribute = null;
			this.stylingPlugin.style = {};
			this.setLoadedMeshAppearance( false, this.meshColor );

		}

	}
	setBuildingTilesVisibility( visible ) {

		this.showBuildingTiles = visible;
		this.updateBuildingVisibility();
		this.refreshBuildingNotice();
		this.requestRender();

	}
	setCameraFromTilesBounds() {

		const tilesFrame = this.getCoordinateFrame();
		if ( ! tilesFrame || ! this.map ) return false;
		const sphere = new Sphere();
		if ( ! this.tiles.getBoundingSphere( sphere ) || ! Number.isFinite( sphere.radius ) ) return false;
		this.tiles.group.updateWorldMatrix( true, false );
		const center = sphere.center.clone().applyMatrix4( this.tiles.group.matrixWorld );
		const cartographic = worldToCartographic( tilesFrame.ellipsoid, tilesFrame.group, center );
		if ( ! Number.isFinite( cartographic.lat ) || ! Number.isFinite( cartographic.lon ) ) return false;

		const lng = MathUtils.radToDeg( cartographic.lon );
		const lat = MathUtils.radToDeg( cartographic.lat );
		this.updateLocalFrame( { lng, lat } );
		const elevation = this.getTerrainElevation( lng, lat );
		const frame = getWorldFrame( tilesFrame.ellipsoid, tilesFrame.group, cartographic.lat, cartographic.lon, elevation );
		const distance = MathUtils.clamp( sphere.radius * 0.5, 100, 500 );
		const cameraPosition = frame.position.clone()
			.addScaledVector( frame.east, distance * 0.5 )
			.addScaledVector( frame.up, distance * 0.7 )
			.addScaledVector( frame.north, - distance * 0.8 );
		const cameraCartographic = worldToCartographic( tilesFrame.ellipsoid, tilesFrame.group, cameraPosition );
		const options = this.map.calculateCameraOptionsFromTo(
			[ MathUtils.radToDeg( cameraCartographic.lon ), MathUtils.radToDeg( cameraCartographic.lat ) ],
			cameraCartographic.height,
			[ lng, lat ],
			elevation
		);
		this.applyingCameraPosition = true;
		this.map.jumpTo( options );
		this.cameraApplyTimer = window.setTimeout( () => {

			this.cameraApplyTimer = null;
			this.applyingCameraPosition = false;
			this.scheduleCameraUpdate();

		}, 0 );
		this.requestRender();
		return true;

	}
	updateTilesetBoundary() {

		let data = null;
		if ( this.customBoundary ) {

			data = buildBoundaryData( this.customBoundary );

		} else {

			if ( ! this.tiles ) return;
			const box = new Box3();
			const transform = new Matrix4();
			if ( ! this.tiles.getOrientedBoundingBox( box, transform ) ) return;
			const ellipsoid = this.tiles.ellipsoid || WGS84_ELLIPSOID;
			const longitudes = [];
			const latitudes = [];
			for ( const x of [ box.min.x, box.max.x ] ) {

				for ( const y of [ box.min.y, box.max.y ] ) {

					for ( const z of [ box.min.z, box.max.z ] ) {

						const point = new Vector3( x, y, z ).applyMatrix4( transform );
						const cartographic = ellipsoid.getPositionToCartographic( point, {} );
						longitudes.push( MathUtils.radToDeg( cartographic.lon ) );
						latitudes.push( MathUtils.radToDeg( cartographic.lat ) );

					}

				}

			}
			const reference = longitudes[ 0 ];
			const unwrappedLongitudes = longitudes.map( longitude => {

				while ( longitude - reference > 180 ) longitude -= 360;
				while ( longitude - reference < - 180 ) longitude += 360;
				return longitude;

			} );
			const west = Math.min( ...unwrappedLongitudes );
			const east = Math.max( ...unwrappedLongitudes );
			const south = Math.min( ...latitudes );
			const north = Math.max( ...latitudes );
			data = buildBoundaryData( {
				type: 'Polygon',
				coordinates: [[[ west, south ], [ east, south ], [ east, north ], [ west, north ], [ west, south ]]]
			} );

		}
		if ( ! data ) return;
		this.tilesetBounds = data.bounds;
		this.tilesetAoiPolygon = data.aoiPolygon;
		this.tilesetBoundary = data.featureCollection;
		const { west, south, east, north } = data.bounds;
		// Constrain both panning and zoom-out to the dataset. MapLibre adjusts
		// the minimum scale to cover the viewport, including after a resize.
		if ( this.map && this.constrainToTileset ) this.map.setMaxBounds( [[ west, south ], [ east, north ]] );
		this.updateTilesetBoundaryLayer();

	}
	updateTilesetBoundaryLayer() {

		if ( ! this.showTilesetBoundary || ! this.map || ! this.map.getStyle() || ! this.tilesetBoundary ) return;
		const source = this.map.getSource( this.boundarySourceId );
		if ( source ) {

			source.setData( this.tilesetBoundary );

		} else {

			this.map.addSource( this.boundarySourceId, {
				type: 'geojson',
				data: this.tilesetBoundary
			} );

		}
		// Keep the draped mask and dashed boundary before non-draped layers so MapLibre stays on one terrain RTT stack.
		const beforeDrapedId = this.map.getLayersOrder().find( id => {

			const type = this.map.getLayer( id ).type;
			return id === this.layerId || type === 'symbol' || type === 'custom';

		} );
		if ( this.map.getLayer( this.maskLayerId ) ) {

			this.map.moveLayer( this.maskLayerId, beforeDrapedId );

		} else {

			this.map.addLayer( {
				id: this.maskLayerId,
				type: 'fill',
				source: this.boundarySourceId,
				filter: [ '==', [ 'get', 'kind' ], 'mask' ],
				paint: {
					'fill-color': '#17212b',
					'fill-opacity': 0.75
				}
			}, beforeDrapedId );

		}
		if ( this.map.getLayer( this.boundaryLayerId ) ) {

			this.map.moveLayer( this.boundaryLayerId, beforeDrapedId );

		} else {

			this.map.addLayer( {
				id: this.boundaryLayerId,
				type: 'line',
				source: this.boundarySourceId,
				filter: [ '==', [ 'get', 'kind' ], 'boundary' ],
				paint: {
					'line-color': '#2c3e50',
					'line-dasharray': [ 2, 2 ],
					'line-opacity': 0.9,
					'line-width': 3
				}
			}, beforeDrapedId );

		}
		this.updateSymbolFilters();

	}
	updateSymbolFilters() {

		if ( ! this.showTilesetBoundary || ! this.map || ! this.map.getStyle() ) return;
		const layers = this.map.getStyle().layers || [];
		for ( const layer of layers ) {

			if ( layer.type !== 'symbol' ) continue;
			if ( ! this.tilesetAoiPolygon ) {

				if ( this.originalSymbolFilters.has( layer.id ) ) {

					this.map.setFilter( layer.id, this.originalSymbolFilters.get( layer.id ) ?? null );

				}
				continue;

			}
			if ( ! this.originalSymbolFilters.has( layer.id ) ) {

				this.originalSymbolFilters.set( layer.id, this.map.getFilter( layer.id ) );

			}
			const baseFilter = this.originalSymbolFilters.get( layer.id );
			this.map.setFilter( layer.id, combineWithWithinFilter( baseFilter, this.tilesetAoiPolygon ) );

		}

	}
	getStartupCamera() {

		const initialCamera = super.getStartupCamera();
		if ( initialCamera ) return initialCamera;
		const locations = this.locations.filter( readCameraPosition );
		if ( locations.length === 0 ) return null;
		const location = locations[ locations.length * Math.random() << 0 ];
		this.startupLocation = location;
		return location;

	}
	setCameraPosition( value ) {

		if ( value !== this.startupLocation ) this.startupLocation = null;
		super.setCameraPosition( value );

	}
	showStartupLocationNotice() {

		const location = this.startupLocation;
		this.startupLocation = null;
		if ( typeof location?.name !== 'string' || ! location.name ) return;
		this.emit( 'notice', { visible: true, text: location.name } );
		this.startupLocationVisible = true;

		const started = Date.now();
		this.locationTimer = window.setInterval( () => {

			const elapsed = Date.now() - started;
			const stop = ( ( this.tiles?.stats?.downloading ?? 0 ) <= 2 && elapsed >= 10000 ) || elapsed > 25000;
			if ( stop ) {

				this.emit( 'notice', { visible: false } );
				this.startupLocationVisible = false;
				window.clearInterval( this.locationTimer );
				this.locationTimer = null;
				this.refreshBuildingNotice();

			}

		}, 2000 );

	}
	initializeCameraPosition() {

		if ( this.initialCameraSet ) return;
		this.initialCameraSet = true;
		const camera = this.getStartupCamera();
		if ( ! camera ) {

			this.setCameraFromTilesBounds();
			return;

		}
		this.setCameraPosition( camera );
		this.showStartupLocationNotice();

	}
	createFeatureMaterial( object ) {

		let highlightAttribute = null;
		try {

			highlightAttribute = getPreferredHighlightAttribute( object );

		} catch ( error ) {

			console.warn( 'Unable to prepare semantic highlighting.', error );

		}
		const hasVertexColors = Boolean( object.geometry.getAttribute( 'color' ) );
		const material = new MeshLambertMaterial( {
			color: this.usesColormap() || hasVertexColors ? STYLED_MESH_COLOR : this.meshColor,
			vertexColors: hasVertexColors
		} );
		material[ VIEWER_OWNED_MATERIAL ] = true;
		if ( ! highlightAttribute || ! object.geometry.getAttribute( highlightAttribute ) ) return material;

		material.userData.highlightedFeatureId = { value: - 1 };
		material.userData.highlightAttribute = highlightAttribute;
		material.userData.highlightColor = { value: this.pickColor };
		material.onBeforeCompile = function ( shader ) {

			shader.uniforms.highlightedFeatureId = this.userData.highlightedFeatureId;
			shader.uniforms.highlightColor = this.userData.highlightColor;
			shader.vertexShader = `
				attribute float ${ highlightAttribute };
				varying float semanticFeatureId;
			` + shader.vertexShader.replace(
				'#include <begin_vertex>',
				`#include <begin_vertex>
				semanticFeatureId = ${ highlightAttribute };`
			);
			shader.fragmentShader = `
				varying float semanticFeatureId;
				uniform float highlightedFeatureId;
				uniform vec3 highlightColor;
			` + shader.fragmentShader.replace(
				'vec4 diffuseColor = vec4( diffuse, opacity );',
				`vec4 diffuseColor =
					abs( semanticFeatureId - highlightedFeatureId ) < 0.5 ?
					vec4( highlightColor, opacity ) : vec4( diffuse, opacity );`
			).replace(
				'#include <color_fragment>',
				`if ( abs( semanticFeatureId - highlightedFeatureId ) >= 0.5 ) {
					#include <color_fragment>
				}`
			);

		};
		material.customProgramCacheKey = () => `semantic-highlight-${ highlightAttribute }`;
		return material;

	}
	handleLoadModel( event ) {

		event.scene.traverse( child => {

			this.modelRoots.set( child, event.scene );
			if ( ! child.isMesh || ! child.material ) return;
			const originalMaterial = child.material;
			child.material = Array.isArray( originalMaterial ) ?
				originalMaterial.map( () => this.createFeatureMaterial( child ) ) :
				this.createFeatureMaterial( child );
			disposeMaterial( originalMaterial );

		} );
		this.queueMarkerHeightCorrection();
		this.requestRender();

	}
	clearSelection() {

		const materials = this.selectedObject ? ( Array.isArray( this.selectedObject.material ) ?
			this.selectedObject.material : [ this.selectedObject.material ] ) : [];
		materials.filter( Boolean ).forEach( material => {

			if ( material.userData.highlightedFeatureId ) material.userData.highlightedFeatureId.value = - 1;

		} );
		this.selectedObject = null;
		super.clearSelection();

	}
	highlightFeature( object, semanticFeature ) {

		const materials = Array.isArray( object.material ) ? object.material : [ object.material ];
		let highlighted = false;
		materials.filter( Boolean ).forEach( material => {

			if (
				material.userData.highlightedFeatureId &&
				material.userData.highlightAttribute === semanticFeature.highlightAttribute
			) {

				material.userData.highlightedFeatureId.value = semanticFeature.featureId;
				highlighted = true;

			}

		} );
		if ( highlighted ) this.selectedObject = object;

	}
	/**
	 * Highlight the first matching feature in the visible 3D Tiles metadata.
	 * Pending selection waits for newly visible tiles as they load.
	 */
	selectFeature( matches ) {

		if ( typeof matches !== 'function' || this.destroying ) return Promise.resolve( 'unavailable' );
		this.cancelFeatureSelection();
		this.selectionGeneration ++;
		this.clearSelection();
		this.emit( 'object-picked', undefined );
		return new Promise( resolve => {

			this.featureSelection = {
				matches,
				resolve,
				scanned: new WeakSet(),
				settled: null
			};
			this.requestRender();

		} );

	}
	cancelFeatureSelection() {

		this.finishFeatureSelection( 'cancelled' );

	}
	finishFeatureSelection( status ) {

		const selection = this.featureSelection;
		if ( ! selection ) return;
		this.featureSelection = null;
		clearTimeout( selection.settled );
		selection.resolve( status );

	}
	isTilesLoading() {

		return isTilesLoading( this.tiles, this.pendingModelLoads );

	}
	scanFeatureSelection( selection ) {

		if ( ! this.buildingsVisible ) return;
		this.tiles.group.traverseVisible( object => {

			if ( this.featureSelection !== selection || ! object.isMesh ||
				! this.modelRoots.has( object ) || selection.scanned.has( object ) ) return;
			selection.scanned.add( object );
			let feature;
			try {

				feature = findSelectableFeature( object, selection.matches );

			} catch ( error ) {

				console.warn( 'Unable to select a feature by metadata.', error );
				if ( this.featureSelection === selection ) this.finishFeatureSelection( 'unavailable' );
				return;

			}

			if ( ! feature || this.featureSelection !== selection ) return;
			this.highlightFeature( object, feature );
			this.finishFeatureSelection( 'selected' );
			this.emit( 'object-picked', {
				featureId: feature.featureId,
				featureClass: feature.featureClass,
				attributes: feature.attributes,
				tileID: null,
				batchID: feature.featureId,
				source: 'programmatic'
			} );

		} );

	}
	updateFeatureSelection() {

		const selection = this.featureSelection;
		if ( ! selection ) return;
		if ( this.tilesError || ! this.showBuildingTiles ) {

			this.finishFeatureSelection( 'unavailable' );
			return;

		}

		if ( ! this.tiles.root || ! this.cameraReady || this.applyingCameraPosition ) return;

		// The renderer group contains the visible tile scenes. Wait for viewer
		// materials before scanning a mesh so the selection can use its shader.
		this.scanFeatureSelection( selection );
		if ( this.featureSelection !== selection ) return;

		if ( this.isTilesLoading() ) {

			clearTimeout( selection.settled );
			selection.settled = null;

		} else if ( selection.settled === null ) {

			selection.settled = setTimeout( () => {

				selection.settled = null;
				if ( this.featureSelection !== selection ) return;
				if ( this.tilesError || ! this.showBuildingTiles ) {

					this.finishFeatureSelection( 'unavailable' );
					return;

				}

				if ( ! this.tiles?.root || ! this.cameraReady || this.applyingCameraPosition ) return;
				this.scanFeatureSelection( selection );
				if ( this.featureSelection !== selection ) return;
				if ( ! this.isTilesLoading() ) this.finishFeatureSelection( 'unavailable' );

			}, FEATURE_SELECTION_SETTLE_TIME );

		}

	}
	reinitTiles( initializeCamera = false ) {

		if ( ! this.scene || ! this.camera ) return;
		this.clearSelection();
		if ( ! this.customBoundary ) {

			this.tilesetBoundary = null;
			this.tilesetBounds = null;
			this.tilesetAoiPolygon = null;
			this.updateSymbolFilters();
			if ( this.map ) this.map.setMaxBounds( null );
			const boundarySource = this.map && this.map.getSource( this.boundarySourceId );
			if ( boundarySource ) boundarySource.setData( { type: 'FeatureCollection', features: [] } );

		}
		this.selectionGeneration ++;
		if ( this.tiles ) {

			this.scene.remove( this.tiles.group );
			this.tiles.dispose();

		}

		this.pendingModelLoads = 0;
		this.tilesError = null;
		this.emit( 'tiles-error', null );
		this.buildingsVisible = this.showBuildingTiles;
		const tiles = new TilesRenderer( this.tilesUrl );
		if ( this.fetchTiles ) {

			tiles.registerPlugin( { name: 'HOST_TILE_FETCH', fetchData: this.fetchTiles } );

		}
		this.tiles = tiles;
		tiles.group.visible = this.showBuildingTiles;
		if ( window.matchMedia && window.matchMedia( '(pointer: coarse)' ).matches ) {

			const cache = new LRUCache();
			cache.unloadPriorityCallback = tiles.lruCache.unloadPriorityCallback;
			cache.minSize = 384;
			cache.maxSize = 768;
			cache.minBytesSize = MOBILE_TILE_CACHE_MIN_BYTES;
			cache.maxBytesSize = MOBILE_TILE_CACHE_MAX_BYTES;
			tiles.lruCache = cache;

		}
		this.viewportWidth = 0;
		this.viewportHeight = 0;
		tiles.errorTarget = BUILDING_ERROR_TARGET;
		tiles.loadAncestors = false;
		tiles.loadSiblings = false;
		tiles.registerPlugin( new TileRequestPriorityPlugin(
			'BUILDING_TILE_REQUEST_PRIORITY',
			BUILDING_TILE_PRIORITY
		) );
		tiles.registerPlugin( new GLTFExtensionsPlugin( {
			metadata: true,
			meshoptDecoder: MeshoptDecoder
		} ) );
		this.stylingPlugin = new SemanticStylingPlugin( {
			THREE: { Color, BufferAttribute },
			attribute: this.colormap ? this.colormap.attribute : null,
			style: this.getActiveColormapStyle()
		} );
		tiles.registerPlugin( this.stylingPlugin );
		tiles.setCamera( this.camera );
		const invalidate = () => this.requestRender();
		tiles.addEventListener( 'needs-update', invalidate );
		tiles.addEventListener( 'needs-render', invalidate );
		tiles.addEventListener( 'tiles-load-end', invalidate );
		tiles.addEventListener( 'load-model', event => {

			this.pendingModelLoads ++;
			// Styling runs asynchronously. Wait until the color attribute exists before
			// creating the viewer-owned materials that consume it.
			Promise.resolve().then( () => {

				if ( this.tiles !== tiles ) return;
				try {

					this.handleLoadModel( event );

				} finally {

					this.pendingModelLoads = Math.max( 0, this.pendingModelLoads - 1 );

				}

			} );

		} );
		tiles.addEventListener( 'dispose-model', event => {

			if ( this.tiles !== tiles ) return;
			if ( this.selectedObject && event.scene.getObjectById( this.selectedObject.id ) ) this.clearSelection();
			event.scene.traverse( child => {

				const materials = Array.isArray( child.material ) ? child.material : [ child.material ];
				materials.forEach( material => {

					if ( material && material[ VIEWER_OWNED_MATERIAL ] ) material.dispose();

				} );

			} );
			this.queueMarkerHeightCorrection();

		} );
		tiles.addEventListener( 'load-error', event => {

			if ( this.tiles !== tiles ) return;
			if ( event.tile === null ) {

				this.tilesError = event.error;
				this.emit( 'tiles-error', event.error );
				this.emit( 'object-picked', undefined );

			} else {

				console.warn( `Failed to load 3D Tiles content: ${ event.url }`, event.error );

			}
			this.queueMarkerHeightCorrection();
			this.requestRender();

		} );
		tiles.addEventListener( 'load-root-tileset', () => {

			if ( this.tiles !== tiles ) return;
			this.updateLocalFrame();
			this.updateTilesetBoundary();
			if ( initializeCamera ) this.initializeCameraPosition();
			this.requestRender();

		} );
		tiles.group.matrixAutoUpdate = false;
		this.scene.add( tiles.group );
		this.syncTileResolution();
		this.queueMarkerHeightCorrection();
		this.requestRender();

	}
	async castRay( clientX, clientY, snapTolerance = 0 ) {

		const raycaster = this.getPointerRay( clientX, clientY );
		if ( ! raycaster ) return;
		this.cancelFeatureSelection();
		const generation = ++ this.selectionGeneration;
		if ( this.pickMarker() ) return;

		this.clearSelection();
		const intersection = raycaster.intersectObject( this.tiles.group, true )
			.find( result => result.face && result.object.userData.meshFeatures );
		if ( ! intersection ) {

			this.emit( 'object-picked', undefined );
			this.rayIntersect.visible = false;
			this.requestRender();
			return;

		}

		const { face, object, point } = intersection;
		let closestPoint = point;
		if ( snapTolerance > 0 ) {

			const position = object.geometry.getAttribute( 'position' );
			const vertices = [ face.a, face.b, face.c ].map( index => {

				return new Vector3().fromBufferAttribute( position, index ).applyMatrix4( object.matrixWorld );

			} );
			closestPoint = vertices.reduce( ( closest, vertex ) => {

				return point.distanceTo( vertex ) < point.distanceTo( closest ) ? vertex : closest;

			}, point );
			if ( point.distanceTo( closestPoint ) > snapTolerance ) closestPoint = point;

		}

		let semanticFeature = null;
		try {

			semanticFeature = await getSemanticFeature( intersection );

		} catch ( error ) {

			console.warn( 'Unable to read structural metadata for the selected feature.', error );

		}
		if ( generation !== this.selectionGeneration ) return;
		if ( ! semanticFeature ) {

			this.emit( 'object-picked', undefined );
			this.rayIntersect.visible = false;
			this.requestRender();
			return;

		}

		const normal = face.normal.clone().applyNormalMatrix(
			pickerNormalMatrix.getNormalMatrix( object.matrixWorld )
		);
		const tilesFrame = this.getCoordinateFrame();
		const cartographic = worldToCartographic( tilesFrame.ellipsoid, tilesFrame.group, closestPoint );
		const surfaceFrame = getWorldFrame(
			tilesFrame.ellipsoid,
			tilesFrame.group,
			cartographic.lat,
			cartographic.lon,
			cartographic.height
		);
		// Store the pick in cartographic coordinates plus the surface normal
		// projected onto the local east/north/up axes, so the picker can be
		// re-anchored every frame as the map's local frame moves.
		this.pickerData = {
			lat: cartographic.lat,
			lon: cartographic.lon,
			height: cartographic.height,
			east: normal.dot( surfaceFrame.east ),
			north: normal.dot( surfaceFrame.north ),
			up: normal.dot( surfaceFrame.up )
		};
		this.updatePickerPosition();
		const surfaceUp = surfaceFrame.up;
		const azimuthAngle = Math.acos( Math.min( 1, Math.max( - 1, normal.dot( surfaceUp ) ) ) ) * 180 / Math.PI;
		const featureHeight = getHeightAboveFeatureBase(
			this.modelRoots.get( object ) || object,
			semanticFeature,
			closestPoint,
			surfaceUp
		);
		const displayedHeight = featureHeight === null ? cartographic.height : featureHeight;
		this.highlightFeature( object, semanticFeature );
		this.emit( 'object-picked', {
			featureId: semanticFeature.featureId,
			featureClass: semanticFeature.featureClass,
			attributes: semanticFeature.attributes,
			height: displayedHeight,
			heightReference: featureHeight === null ? 'WGS84_ELLIPSOID' : 'OBJECT_MIN_VERTEX',
			ellipsoidalHeight: cartographic.height,
			azimuthAngle,
			tileID: null,
			batchID: semanticFeature.featureId,
			pz: displayedHeight
		} );
		this.requestRender();

	}
	refreshBuildingNotice() {

		if ( this.startupLocationVisible ) return;
		const message = this.showBuildingTiles ?
			getBuildingNotice( this.tiles, this.buildingsVisible, this.tilesError, this.pendingModelLoads ) : null;
		this.emit( 'notice', { visible: Boolean( message ), key: message } );

	}
	updateBuildingVisibility() {

		if ( ! this.tiles || ! this.map ) return this.buildingsVisible;
		// Zoom is stable across pitch changes. Camera-to-center distance is not, and
		// caused the tiles to blink out when moving into an exact top-down view.
		const shouldShow = this.showBuildingTiles &&
			( ! this.cameraReady || ! this.tiles.root || this.map.getZoom() >= this.minTilesZoom );
		if ( shouldShow !== this.buildingsVisible ) {

			this.buildingsVisible = shouldShow;
			this.tiles.group.visible = shouldShow;
			if ( ! shouldShow ) {

				this.clearSelection();
				this.rayIntersect.visible = false;
				this.emit( 'object-picked', undefined );

			}
			this.queueMarkerHeightCorrection();

		}
		return shouldShow;

	}
	syncTileResolution() {

		if ( ! this.tiles || ! this.map ) return;
		const canvas = this.map.getCanvas();
		if ( canvas.width === this.viewportWidth && canvas.height === this.viewportHeight ) return;
		this.viewportWidth = canvas.width;
		this.viewportHeight = canvas.height;
		this.tiles.setResolution( this.camera, canvas.width, canvas.height );

	}
	getEllipsoid() {

		return this.tiles?.ellipsoid || WGS84_ELLIPSOID;

	}
	onSceneReady() {

		this.reinitTiles( true );
		this.showStartupLocationNotice();
		if ( this.initialCameraSet ) this.emitCompassRotation();
		if ( this.debugContainer ) this.initTweakPane();

	}
	onModelStyleLoad() {

		this.originalSymbolFilters.clear();
		if ( this.customBoundary && ! this.tilesetBoundary ) this.updateTilesetBoundary();
		else this.updateTilesetBoundaryLayer();

	}
	updateModelFrame() {

		if ( ! this.tiles ) return;
		this.tiles.group.matrix.copy( this.ecefGroup.matrix );
		this.tiles.group.updateMatrixWorld( true );

	}
	updateModels() {

		if ( ! this.tiles ) return;
		this.syncTileResolution();
		const buildingsVisible = this.updateBuildingVisibility();
		if ( buildingsVisible && ! this.tilesError ) this.tiles.update();
		this.updateFeatureSelection();
		this.refreshBuildingNotice();
		if ( this.tiles.lruCache?.itemSet ) this.lruCacheSize = this.tiles.lruCache.itemSet.size;

	}
	getModelSurface() {

		return this.tiles && ! this.tilesError && this.buildingsVisible ? this.tiles.group : null;

	}
	canPick() {

		return super.canPick() && Boolean( this.getModelSurface() );

	}
	disposeModels() {

		this.cancelFeatureSelection();

		if ( this.locationTimer !== null ) window.clearInterval( this.locationTimer );
		if ( this.tiles ) this.tiles.dispose();
		if ( this.pane ) this.pane.dispose();
		this.tiles = null;
	}

}
