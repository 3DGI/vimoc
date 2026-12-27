import {
	AmbientLight,
	Color,
	CylinderGeometry,
	FogExp2,
	GreaterDepth,
	Group,
	HemisphereLight,
	LinearToneMapping,
	MathUtils,
	Matrix4,
	Mesh,
	MeshBasicMaterial,
	PerspectiveCamera,
	Raycaster,
	Scene,
	Sprite,
	SpriteMaterial,
	SRGBColorSpace,
	TextureLoader,
	TorusGeometry,
	Vector2,
	Vector3,
	WebGLRenderer
} from 'three';
import { AttributionControl, Map as MapLibreMap, MercatorCoordinate, setWorkerUrl } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import markerSprite from './assets/locationmarker.png';
import {
	cameraFrameToPosition,
	cameraPositionToFrame,
	getSurfacePoint,
	getWorldFrame,
	setEcefToLocalFrame,
	worldToCartographic
} from './utils/globeCoordinates.js';
import { WGS84 } from './utils/wgs84.js';

setWorkerUrl( new URL( 'maplibre-gl/dist/maplibre-gl-worker.mjs', import.meta.url ).toString() );

const HIGHLIGHT_COLOR = 0xFFC107;
const MAX_MAP_PITCH = 80;
const MAP_FAR_Z = 100000;
const TERRAIN_SOURCE_ID = 'mapterhorn-dem';
const HILLSHADE_LAYER_ID = 'mapterhorn-hillshade';
const PICKER_LOCAL_NORMAL = new Vector3( 0, 0, 1 );
const MARKER_HEIGHT_OFFSET = 0.5;
const MARKER_OCCLUDED_OPACITY = 0.35;

export function readCameraPosition( position ) {

	if ( ! position ) return null;
	const { lng, lat, placeMarker } = position;
	const ox = Number.parseFloat( position.ox );
	const oy = Number.parseFloat( position.oy );
	const oz = Number.parseFloat( position.oz );
	if ( ! [ lng, lat, ox, oy, oz ].every( Number.isFinite ) || Math.abs( lat ) > 90 ) return null;
	return { lng, lat, ox, oy, oz, placeMarker };

}

function getWaterLayer( layers ) {

	return layers.find( layer => {

		return [ 'fill', 'line' ].includes( layer.type ) &&
			[ 'water', 'waterway' ].includes( layer[ 'source-layer' ] );

	} );

}

export function disposeMaterial( material ) {

	if ( Array.isArray( material ) ) {

		material.forEach( item => item.dispose() );

	} else if ( material ) {

		material.dispose();

	}

}

export class MapThreeViewer {

	constructor( container, options = {}, startMap = true ) {

		if ( ! container ) throw new Error( 'MapThreeViewer requires a container element.' );
		this.container = container;
		this.layerId = options.layerId || 'vimoc-models';
		this.config = {
			mapStyleUrl: 'https://tiles.openfreemap.org/styles/liberty',
			terrainEncoding: 'terrarium',
			...options.config
		};
		this.enablePicking = options.enablePicking !== false;
		this.showPickingWidget = options.showPickingWidget !== false;
		this.pickColor = new Color( options.pickColor ?? HIGHLIGHT_COLOR );
		this.basemapPreset = options.basemapPreset || 'openfreemap';
		this.basemapStyles = options.basemapStyles || {};
		this.basemapStyle = null;
		this.attribution = options.attribution;
		this.locale = options.locale || 'en';
		this.initialCamera = options.initialCamera || null;
		this.initialMapView = options.initialMapView || {};
		this.markerUrl = options.markerUrl || markerSprite;
		this.pendingMarker = null;
		this.pendingCameraEmit = false;
		this.listeners = new Map();

		this.map = null;
		this.attributionControl = null;
		this.customLayer = null;
		this.renderer = null;
		this.scene = null;
		this.markerScene = null;
		this.camera = null;
		this.renderCamera = null;
		this.ecefGroup = new Group();
		this.localTransform = new Matrix4();
		this.projectionMatrix = new Matrix4();
		this.viewMatrix = new Matrix4();
		this.mouse = new Vector2();
		this.raycaster = new Raycaster();
		this.markerHeightRaycaster = new Raycaster();
		this.rayIntersect = null;
		this.pickerData = null;
		this.cameraReady = false;
		this.initialCameraSet = false;
		this.markerHeightNeedsUpdate = false;
		this.markerName = 'geocoding-marker';
		this.selectionGeneration = 0;
		this.cameraUpdateTimer = null;
		this.cameraApplyTimer = null;
		this.applyingCameraPosition = false;
		this.resizeObserver = null;
		this.pointerStart = null;
		this.basemapGeneration = 0;
		this.destroying = false;

		this.hemisphereIntensity = 1.75;
		this.ambientIntensity = 0.9;
		this.exposure = 1.1;
		this.enableFog = false;
		this.fogDensity = 0.0000004;
		this.fogColor = '#eeeeee';
		this.castOnHover = options.pickOnHover === true;
		this.showTerrain = options.showTerrain !== false;
		this.showHillshade = options.showHillshade !== false;
		for ( const name of [
			'updateMapClippingPlanes', 'onStyleLoad', 'onMapMove', 'onMapMoveEnd',
			'onSourceData', 'onMapError', 'onPointerMove', 'onPointerDown', 'onPointerUp'
		] ) this[ name ] = this[ name ].bind( this );

		if ( startMap ) this.initMap();

	}
	/** Subscribe to viewer events. Returns an unsubscribe function. */
	on( name, listener ) {

		if ( ! this.listeners.has( name ) ) this.listeners.set( name, new Set() );
		this.listeners.get( name ).add( listener );
		return () => this.listeners.get( name )?.delete( listener );

	}
	emit( name, value ) {

		for ( const listener of this.listeners.get( name ) || [] ) listener( value );

	}
	setBasemapPreset( value ) {

		if ( value === this.basemapPreset && ! this.basemapStyle ) return;
		this.basemapPreset = value;
		this.basemapStyle = null;
		this.reinitBasemap();

	}
	setBasemapStyle( style ) {

		this.basemapStyle = style;
		this.reinitBasemap();

	}
	setLocale( value ) {

		if ( value === this.locale ) return;
		this.locale = value;
		this.updateBasemapLanguage();

	}
	setAttribution( value ) {

		this.attribution = value;
		this.refreshAttributionControl();

	}
	destroy() {

		this.disposeScene();
		this.listeners.clear();

	}
	createAttributionControl() {

		const options = this.attribution ? { customAttribution: this.attribution } : {};
		return new AttributionControl( options );

	}
	refreshAttributionControl() {

		if ( ! this.map ) return;
		if ( this.attributionControl ) this.map.removeControl( this.attributionControl );
		this.attributionControl = this.createAttributionControl();
		this.map.addControl( this.attributionControl );

	}
	getBasemapStyle() {

		const style = this.basemapStyle || this.basemapStyles[ this.basemapPreset ];
		return typeof style === 'function' ? style() : style || this.config.mapStyleUrl;

	}
	updateBasemapLanguage( locale = this.locale ) {

		if ( ! this.map || this.destroying || this.basemapPreset !== 'openfreemap' ) return;
		const style = this.map.getStyle();
		if ( ! style ) return;
		const language = typeof locale === 'string' && locale ? locale.split( /[-_]/ )[ 0 ].toLowerCase() : 'en';
		( style.layers || [] ).filter( layer => {

			return layer.type === 'symbol' && layer[ 'source-layer' ] === 'place';

		} ).forEach( layer => {

			this.map.setLayoutProperty( layer.id, 'text-field', [
				'coalesce',
				[ 'get', `name:${ language }` ],
				[ 'get', 'name' ],
				[ 'get', 'name:latin' ]
			] );

		} );

	}
	initMap() {

		this.customLayer = {
			id: this.layerId,
			type: 'custom',
			renderingMode: '3d',
			onAdd: ( map, gl ) => this.onThreeLayerAdd( map, gl ),
			render: ( gl, args ) => this.renderThreeLayer( gl, args ),
			onRemove: () => {}
		};
		this.map = new MapLibreMap( {
			container: this.container,
			center: this.initialMapView.center ?? [ 0, 0 ],
			zoom: this.initialMapView.zoom ?? 2,
			pitch: this.initialMapView.pitch ?? 0,
			dragRotate: { around: 'center', movement: 'linear' },
			doubleClickZoom: false,
			reduceMotion: true,
			maxPitch: MAX_MAP_PITCH,
			// Slice vector tiles at close zooms to keep repeated road icons
			// within MapLibre's 16-bit symbol index limit.
			zoomLevelsToOverscale: 4,
			attributionControl: false,
			canvasContextAttributes: { antialias: true }
		} );
		this.updateMapClippingPlanes();
		this.map.on( 'resize', this.updateMapClippingPlanes );
		this.refreshAttributionControl();
		const startupCamera = this.getStartupCamera();
		if ( startupCamera ) this.setCameraPosition( startupCamera );
		this.map.on( 'style.load', this.onStyleLoad );
		this.map.on( 'move', this.onMapMove );
		this.map.on( 'moveend', this.onMapMoveEnd );
		this.map.on( 'sourcedata', this.onSourceData );
		this.map.on( 'error', this.onMapError );
		this.map.setStyle( this.getBasemapStyle() );

		const canvas = this.map.getCanvas();
		canvas.addEventListener( 'pointermove', this.onPointerMove, false );
		canvas.addEventListener( 'pointerdown', this.onPointerDown, false );
		canvas.addEventListener( 'pointerup', this.onPointerUp, false );
		if ( window.ResizeObserver ) {

			this.resizeObserver = new window.ResizeObserver( () => this.map && this.map.resize() );
			this.resizeObserver.observe( this.container );

		}

	}
	updateMapClippingPlanes() {

		if ( ! this.map || this.destroying ) return;
		// Match MapLibre's near plane in CSS pixels, including after a resize.
		// A fixed near plane of 1 compresses depth differences enough to let
		// street labels behind hills survive its terrain occlusion tolerance.
		// Use the same clipping range for the map and the Three.js scene.
		// MapLibre 6 keeps the transform on its internal camera and has no
		// public clipping-plane API. Apply the override to pending camera state
		// too, so subsequent movement cannot restore an older clipping range.
		this.map._camera.applyTransformChange( transform => {

			if ( transform.height > 0 ) transform.overrideNearFarZ( transform.height / 50, MAP_FAR_Z );

		} );

	}
	onStyleLoad() {

		if ( ! this.map || this.destroying ) return;
		this.updateBasemapLanguage();
		const layers = this.map.getStyle().layers || [];
		layers.filter( layer => {

			return layer.type === 'fill-extrusion' || layer.id.toLowerCase().includes( 'building' ) ||
				( this.basemapPreset === 'openfreemap' && layer[ 'source-layer' ] === 'poi' );

		} ).forEach( layer => this.map.setLayoutProperty( layer.id, 'visibility', 'none' ) );

		const labelLayer = layers.find( layer => layer.type === 'symbol' );
		const beforeId = labelLayer && labelLayer.id;
		if ( this.config.terrainTileJsonUrl ) {

			if ( ! this.map.getSource( TERRAIN_SOURCE_ID ) ) {

				this.map.addSource( TERRAIN_SOURCE_ID, {
					type: 'raster-dem',
					url: this.config.terrainTileJsonUrl,
					encoding: this.config.terrainEncoding
				} );

			}
			if ( ! this.map.getLayer( HILLSHADE_LAYER_ID ) ) {

				this.map.addLayer( {
					id: HILLSHADE_LAYER_ID,
					type: 'hillshade',
					source: TERRAIN_SOURCE_ID,
					paint: {
						'hillshade-shadow-color': '#473B24',
						'hillshade-exaggeration': 0.5,
						'hillshade-illumination-anchor': 'map'
					}
				}, beforeId );

			}
			this.map.setPaintProperty( HILLSHADE_LAYER_ID, 'hillshade-illumination-anchor', 'map' );
			this.setTerrainVisibility( this.showTerrain );
			this.setHillshadeVisibility( this.showHillshade );
		}

		if ( ! this.map.getLayer( this.layerId ) ) this.map.addLayer( this.customLayer, beforeId );
		// Symbols can be interleaved with geometry (Liberty draws bridges
		// after its road arrows). Put 3D above all basemap geometry,
		// then restore symbols in their original order on either side of 3D.
		this.map.moveLayer( this.layerId );
		// Vector water covers hillshade; subsequent roads and bridges keep
		// their original order above water. Raster basemaps have no water mask.
		const waterLayer = getWaterLayer( layers );
		if ( this.map.getLayer( HILLSHADE_LAYER_ID ) ) {

			this.map.moveLayer( HILLSHADE_LAYER_ID, waterLayer ? waterLayer.id : this.layerId );

		}
		layers.filter( layer => layer.type === 'symbol' ).forEach( layer => {

			const layout = layer.layout || {};
			const alignment = layout[ layout[ 'text-field' ] ? 'text-rotation-alignment' : 'icon-rotation-alignment' ] || 'auto';
			const mapAligned = alignment === 'map' ||
				( alignment === 'auto' && [ 'line', 'line-center' ].includes( layout[ 'symbol-placement' ] ) );
			// Only map-aligned road and water symbols belong below buildings.
			// Viewport-aligned shields and point labels stay above, like place names.
			const groundSymbol = this.basemapPreset === 'openfreemap' &&
				[ 'transportation', 'transportation_name', 'waterway', 'water_name' ].includes( layer[ 'source-layer' ] ) && mapAligned;
			this.map.moveLayer( layer.id, groundSymbol ? this.layerId : undefined );

		} );
		this.onModelStyleLoad();
		this.queueMarkerHeightCorrection();
		this.requestRender();

	}
	transformBasemapStyle( previousStyle, nextStyle ) {

		if ( ! this.config.terrainTileJsonUrl ) return nextStyle;

		const previousSources = previousStyle && previousStyle.sources || {};
		const terrainSource = previousSources[ TERRAIN_SOURCE_ID ] || {
			type: 'raster-dem',
			url: this.config.terrainTileJsonUrl,
			encoding: this.config.terrainEncoding
		};
		const previousLayers = previousStyle && previousStyle.layers || [];
		const hillshadeLayer = { ...( previousLayers.find( layer => layer.id === HILLSHADE_LAYER_ID ) || {
			id: HILLSHADE_LAYER_ID,
			type: 'hillshade',
			paint: {
				'hillshade-shadow-color': '#473B24',
				'hillshade-exaggeration': 0.5,
				'hillshade-illumination-anchor': 'map'
			}
		} ), source: TERRAIN_SOURCE_ID };
		hillshadeLayer.paint = { ...hillshadeLayer.paint, 'hillshade-illumination-anchor': 'map' };
		const layers = ( nextStyle.layers || [] ).filter( layer => layer.id !== HILLSHADE_LAYER_ID );
		const waterLayer = getWaterLayer( layers );
		const beforeIndex = waterLayer ? layers.indexOf( waterLayer ) : layers.findIndex( layer => layer.type === 'symbol' );
		layers.splice( beforeIndex === - 1 ? layers.length : beforeIndex, 0, hillshadeLayer );
		const style = Object.assign( {}, nextStyle, {
			sources: Object.assign( {}, nextStyle.sources, {
				[ TERRAIN_SOURCE_ID ]: terrainSource
			} ),
			layers
		} );
		if ( this.showTerrain ) {

			style.terrain = previousStyle && previousStyle.terrain || {
				source: TERRAIN_SOURCE_ID,
				exaggeration: 1
			};

		} else {

			delete style.terrain;

		}
		return style;

	}
	reinitBasemap() {

		if ( ! this.map ) return;
		const generation = ++ this.basemapGeneration;
		if ( ! this.map.getStyle() ) {

			this.map.once( 'style.load', () => {

				if ( this.map && ! this.destroying && generation === this.basemapGeneration ) this.reinitBasemap();

			} );
			return;

		}
		// A custom layer cannot safely survive a style's projection teardown. Remove it
		// synchronously and let onStyleLoad attach it to the replacement style.
		if ( this.map.getLayer( this.layerId ) ) this.map.removeLayer( this.layerId );
		this.map.setCenterClampedToGround( true );
		this.map.setStyle( this.getBasemapStyle(), {
			transformStyle: ( previousStyle, nextStyle ) => this.transformBasemapStyle( previousStyle, nextStyle )
		} );

	}
	onMapError( event ) {

		if ( event && event.error ) console.warn( 'MapLibre source or rendering error.', event.error );

	}
	onSourceData( event ) {

		if ( event.sourceId === TERRAIN_SOURCE_ID && event.isSourceLoaded ) this.queueMarkerHeightCorrection();

	}
	onMapMove() {

		this.emitCompassRotation();
		this.requestRender();

	}
	onMapMoveEnd() {

		if ( this.initialCameraSet && ! this.applyingCameraPosition ) this.scheduleCameraUpdate();

	}
	onThreeLayerAdd( map, gl ) {

		if ( this.renderer ) return;
		this.renderer = new WebGLRenderer( {
			canvas: map.getCanvas(),
			context: gl,
			antialias: true
		} );
		this.renderer.autoClear = false;
		this.renderer.outputColorSpace = SRGBColorSpace;
		this.renderer.toneMapping = LinearToneMapping;
		this.renderer.toneMappingExposure = this.exposure;

		this.scene = new Scene();
		this.markerScene = new Scene();
		this.fog = new FogExp2( this.fogColor, this.fogDensity );
		this.camera = new PerspectiveCamera();
		this.camera.matrixAutoUpdate = false;
		this.camera.matrixWorldAutoUpdate = false;
		this.renderCamera = new PerspectiveCamera();
		this.renderCamera.matrixAutoUpdate = false;
		this.renderCamera.matrixWorldAutoUpdate = false;

		this.ambLight = new AmbientLight( 0xffffff, this.ambientIntensity );
		this.hemisphereLight = new HemisphereLight( 0xffffff, 0x777777, this.hemisphereIntensity );
		this.hemisphereLight.position.set( 0.6, 1, - 0.4 );
		this.scene.add( this.ambLight, this.hemisphereLight );

		this.rayIntersect = new Mesh();
		const rayIntersectMaterial = new MeshBasicMaterial( { color: 0xe91e63 } );
		const rayMesh = new Mesh( new CylinderGeometry( 0.25, 0.25, 6 ), rayIntersectMaterial );
		rayMesh.rotation.x = Math.PI / 2;
		rayMesh.position.z += 3;
		this.rayIntersect.add( rayMesh );
		const rayRing = new Mesh( new TorusGeometry( 1.5, 0.2, 16, 100 ), rayIntersectMaterial );
		rayRing.position.z = 0.05;
		this.rayIntersect.add( rayRing );
		this.rayIntersect.visible = false;
		this.scene.add( this.rayIntersect );

		if ( this.pendingMarker ) this.placeMarkerAtCartographic( this.pendingMarker.lat, this.pendingMarker.lon );
		this.onSceneReady();

	}
	updateLocalFrame( lngLat = null ) {

		if ( ! this.map ) return false;
		lngLat = lngLat || this.map.getCenter();
		const lng = Number( lngLat.lng );
		const lat = Number( lngLat.lat );
		if ( ! Number.isFinite( lng ) || ! Number.isFinite( lat ) ) return false;
		setEcefToLocalFrame(
			this.getEllipsoid(),
			this.ecefGroup,
			MathUtils.degToRad( lat ),
			MathUtils.degToRad( lng )
		);
		const mercator = MercatorCoordinate.fromLngLat( [ lng, lat ], 0 );
		const scale = mercator.meterInMercatorCoordinateUnits();
		this.localTransform.makeTranslation( mercator.x, mercator.y, mercator.z )
			.scale( new Vector3( scale, - scale, scale ) )
			.multiply( new Matrix4().makeRotationX( Math.PI / 2 ) );
		if ( this.scene ) {

			this.updateModelFrame();
			this.updateMarkerPosition();

		}
		return true;

	}
	renderThreeLayer( gl, args ) {

		if ( ! this.renderer || ! this.scene || ! this.camera ) return;
		if ( ! this.updateLocalFrame() ) return;
		const modelViewProjection = new Matrix4()
			.fromArray( args.defaultProjectionData.mainMatrix )
			.multiply( this.localTransform );
		this.projectionMatrix.fromArray( args.projectionMatrix );
		this.viewMatrix.copy( this.projectionMatrix ).invert().multiply( modelViewProjection );
		this.camera.projectionMatrix.copy( this.projectionMatrix );
		this.camera.projectionMatrixInverse.copy( this.projectionMatrix ).invert();
		this.camera.matrixWorldInverse.copy( this.viewMatrix );
		this.camera.matrixWorld.copy( this.viewMatrix ).invert();
		this.camera.position.setFromMatrixPosition( this.camera.matrixWorld );
		// Keep the split projection/view camera for model updates and raycasting, but
		// draw with MapLibre's precomposed matrix. Factoring and recombining that
		// matrix in shader float precision produces depth values that do not reliably
		// match the terrain already stored in MapLibre's shared depth buffer.
		this.renderCamera.projectionMatrix.copy( modelViewProjection );
		this.renderCamera.projectionMatrixInverse.copy( modelViewProjection ).invert();
		this.renderCamera.matrixWorld.copy( this.camera.matrixWorld );
		this.renderCamera.matrixWorldInverse.identity();
		this.renderCamera.position.copy( this.camera.position );
		this.cameraReady = true;
		if ( this.pendingCameraEmit ) this.scheduleCameraUpdate();
		this.updateModels();
		if ( this.markerHeightNeedsUpdate ) {

			this.markerHeightNeedsUpdate = false;
			this.correctMarkerHeight();

		}
		this.updatePickerPosition();
		this.scene.fog = this.enableFog ? this.fog : null;
		this.renderer.resetState();
		this.renderer.render( this.scene, this.renderCamera );
		// Sprites need the split view and projection matrices to keep a
		// constant screen size; the map's combined matrix makes them microscopic.
		this.renderer.render( this.markerScene, this.camera );
		this.renderer.resetState();

	}
	requestRender() {

		if ( this.map && ! this.destroying ) this.map.triggerRepaint();

	}
	setTerrainVisibility( visible ) {

		this.showTerrain = visible;
		if ( ! this.map || ! this.map.getSource( TERRAIN_SOURCE_ID ) ) return;
		const terrain = this.map.getTerrain();
		if ( visible ) {

			if ( ! terrain || terrain.source !== TERRAIN_SOURCE_ID || terrain.exaggeration !== 1 ) {

				this.map.setTerrain( { source: TERRAIN_SOURCE_ID, exaggeration: 1 } );

			}

		} else if ( terrain ) {

			this.map.setTerrain( null );

		}
		this.queueMarkerHeightCorrection();
		this.requestRender();

	}
	setHillshadeVisibility( visible ) {

		this.showHillshade = visible;
		if ( ! this.map || ! this.map.getLayer( HILLSHADE_LAYER_ID ) ) return;
		this.map.setLayoutProperty( HILLSHADE_LAYER_ID, 'visibility', visible ? 'visible' : 'none' );
		this.requestRender();

	}
	getTerrainElevation( lng, lat ) {

		if ( ! this.map || ! this.showTerrain ) return 0;
		return this.map.queryTerrainElevation( [ lng, lat ] ) || 0;

	}
	getViewPivot() {

		const coordinateFrame = this.getCoordinateFrame();
		if ( ! coordinateFrame || ! this.map ) return null;
		const center = this.map.getCenter();
		const elevation = this.getTerrainElevation( center.lng, center.lat );
		return getWorldFrame(
			coordinateFrame.ellipsoid,
			coordinateFrame.group,
			MathUtils.degToRad( center.lat ),
			MathUtils.degToRad( center.lng ),
			elevation
		).position;

	}
	setCameraPosition( value ) {

		const position = readCameraPosition( value );
		if ( ! position ) return;

		if ( this.cameraUpdateTimer !== null ) {

			window.clearTimeout( this.cameraUpdateTimer );
			this.cameraUpdateTimer = null;

		}
		if ( this.cameraApplyTimer !== null ) {

			window.clearTimeout( this.cameraApplyTimer );
			this.cameraApplyTimer = null;

		}
		if ( ! this.map ) return;
		const coordinateFrame = this.getCoordinateFrame();
		const { lng, lat } = position;
		this.updateLocalFrame( { lng, lat } );
		const frame = cameraPositionToFrame( coordinateFrame.ellipsoid, coordinateFrame.group, position );
		const cameraCartographic = worldToCartographic(
			coordinateFrame.ellipsoid,
			coordinateFrame.group,
			frame.cameraPosition
		);
		const wrappedCameraLng = MathUtils.radToDeg( cameraCartographic.lon );
		// Put the camera and target in the same world copy across the antimeridian.
		const cameraLng = wrappedCameraLng + 360 * Math.round( ( lng - wrappedCameraLng ) / 360 );
		const targetElevation = this.getTerrainElevation( lng, lat );
		const options = this.map.calculateCameraOptionsFromTo(
			[ cameraLng, MathUtils.radToDeg( cameraCartographic.lat ) ],
			cameraCartographic.height + targetElevation,
			[ lng, lat ],
			targetElevation
		);
		// Near vertical views have no reliable heading after the ECEF round trip.
		if ( Math.hypot( position.ox, position.oz ) <= Math.max( 0.0001, position.oy * 0.000001 ) ) {

			options.bearing = 0;
			options.pitch = 0;

		}

		this.initialCameraSet = true;
		this.applyingCameraPosition = true;
		this.map.jumpTo( options );
		this.cameraApplyTimer = window.setTimeout( () => {

			this.cameraApplyTimer = null;
			this.applyingCameraPosition = false;
			this.scheduleCameraUpdate();
			this.requestRender();

		}, 0 );
		if ( position.placeMarker === true || position.placeMarker === 'true' ) {

			this.placeMarkerAtCartographic( frame.lat, frame.lon );

		}
		this.emitCompassRotation();
		this.requestRender();

	}
	emitCameraPosition() {

		const coordinateFrame = this.getCoordinateFrame();
		if ( ! coordinateFrame || ! this.map || ! this.cameraReady || ! this.initialCameraSet ) return;
		const target = this.getViewPivot();
		if ( ! target ) return;
		const cameraPosition = new Vector3().setFromMatrixPosition( this.camera.matrixWorld );
		const position = cameraFrameToPosition(
			coordinateFrame.ellipsoid,
			coordinateFrame.group,
			cameraPosition,
			target
		);
		this.emit( 'cam-offset', { x: position.ox, y: position.oy, z: position.oz } );

		this.emit( 'camera-change', position );

	}
	scheduleCameraUpdate() {

		if ( this.cameraUpdateTimer !== null ) window.clearTimeout( this.cameraUpdateTimer );
		if ( ! this.cameraReady ) {

			this.pendingCameraEmit = true;
			return;

		}
		this.pendingCameraEmit = false;
		this.cameraUpdateTimer = window.setTimeout( () => {

			this.cameraUpdateTimer = null;
			this.emitCameraPosition();

		}, 250 );

	}
	placeMarkerAtCartographic( lat, lon ) {

		if ( ! this.markerScene ) {

			this.pendingMarker = { lat, lon };
			return;

		}
		this.removeMarker();
		const map = new TextureLoader().load( this.markerUrl, () => this.requestRender() );
		map.colorSpace = SRGBColorSpace;
		const shared = {
			map,
			depthWrite: false,
			depthTest: true,
			polygonOffset: true,
			polygonOffsetFactor: - 1,
			polygonOffsetUnits: - 1,
			sizeAttenuation: false
		};
		const marker = new Group();
		marker.name = this.markerName;
		marker.userData.lat = lat;
		marker.userData.lon = lon;
		marker.userData.height = 0;

		const occluded = new Sprite( new SpriteMaterial( {
			...shared,
			depthFunc: GreaterDepth,
			opacity: MARKER_OCCLUDED_OPACITY
		} ) );
		occluded.scale.set( 0.04, 0.10, 1 );
		occluded.renderOrder = 0;

		const visible = new Sprite( new SpriteMaterial( shared ) );
		visible.scale.set( 0.04, 0.10, 1 );
		visible.renderOrder = 1;

		marker.add( occluded, visible );
		this.markerScene.add( marker );
		this.updateMarkerPosition();
		this.queueMarkerHeightCorrection();
		this.requestRender();

	}
	updateMarkerPosition() {

		const marker = this.markerScene && this.markerScene.getObjectByName( this.markerName );
		const coordinateFrame = this.getCoordinateFrame();
		if ( ! marker || ! coordinateFrame ) return;
		marker.position.copy( getWorldFrame(
			coordinateFrame.ellipsoid,
			coordinateFrame.group,
			marker.userData.lat,
			marker.userData.lon,
			marker.userData.height + MARKER_HEIGHT_OFFSET
		).position );

	}
	queueMarkerHeightCorrection() {

		if ( ! this.markerScene || ! this.markerScene.getObjectByName( this.markerName ) ) return;
		this.markerHeightNeedsUpdate = true;
		this.requestRender();

	}
	correctMarkerHeight() {

		const marker = this.markerScene && this.markerScene.getObjectByName( this.markerName );
		const coordinateFrame = this.getCoordinateFrame();
		if ( ! marker || ! coordinateFrame ) return false;
		const { lat, lon } = marker.userData;
		const frame = getWorldFrame( coordinateFrame.ellipsoid, coordinateFrame.group, lat, lon );
		const surfacePoint = getSurfacePoint(
			this.getModelSurface(),
			frame.position,
			frame.up,
			this.markerHeightRaycaster
		);
		if ( surfacePoint ) {

			marker.userData.height = worldToCartographic(
				coordinateFrame.ellipsoid,
				coordinateFrame.group,
				surfacePoint
			).height;

		} else {

			marker.userData.height = this.getTerrainElevation(
				MathUtils.radToDeg( lon ),
				MathUtils.radToDeg( lat )
			);

		}
		this.updateMarkerPosition();
		this.requestRender();
		return true;

	}
	removeMarker() {

		this.pendingMarker = null;
		this.markerHeightNeedsUpdate = false;
		if ( ! this.markerScene ) return;
		const marker = this.markerScene.getObjectByName( this.markerName );
		if ( ! marker ) return;
		this.markerScene.remove( marker );
		const textures = new Set();
		marker.traverse( child => {

			if ( ! child.material ) return;
			if ( child.material.map ) textures.add( child.material.map );
			child.material.dispose();

		} );
		textures.forEach( texture => texture.dispose() );
		this.requestRender();

	}
	updatePickerPosition() {

		if ( ! this.rayIntersect ) return;
		this.rayIntersect.visible = this.enablePicking && this.showPickingWidget && Boolean( this.pickerData );
		if ( ! this.rayIntersect.visible ) return;
		const coordinateFrame = this.getCoordinateFrame();
		if ( ! coordinateFrame ) return;
		const { lat, lon, height, east, north, up } = this.pickerData;
		const frame = getWorldFrame( coordinateFrame.ellipsoid, coordinateFrame.group, lat, lon, height );
		this.rayIntersect.position.copy( frame.position );
		const normal = frame.east.multiplyScalar( east )
			.addScaledVector( frame.north, north )
			.addScaledVector( frame.up, up )
			.normalize();
		this.rayIntersect.quaternion.setFromUnitVectors( PICKER_LOCAL_NORMAL, normal );

	}
	setPickingEnabled( enabled ) {

		if ( this.enablePicking === enabled ) return;
		this.enablePicking = enabled;
		this.selectionGeneration ++;
		if ( ! enabled ) {

			this.clearSelection();
			this.emit( 'object-picked', undefined );

		}
		this.requestRender();

	}
	setPickingWidgetVisibility( visible ) {

		this.showPickingWidget = visible;
		this.updatePickerPosition();
		this.requestRender();

	}
	setPickOnHover( enabled ) {

		this.castOnHover = enabled;

	}
	setPickColor( color ) {

		this.pickColor.set( color );
		this.requestRender();

	}
	pointCameraToNorth() {

		if ( this.map ) this.map.easeTo( { bearing: 0, duration: 600 } );

	}
	emitCompassRotation() {

		if ( this.map ) this.emit( 'cam-rotation-z', - MathUtils.degToRad( this.map.getBearing() ) );

	}
	onPointerMove( event ) {

		if ( ! this.canPick() ) return;
		if ( this.castOnHover || event.ctrlKey ) this.castRay( event.clientX, event.clientY, event.altKey ? 5 : 0 );

	}
	onPointerDown( event ) {

		this.pointerStart = this.canPick() ? [ event.clientX, event.clientY ] : null;

	}
	onPointerUp( event ) {

		const start = this.pointerStart;
		this.pointerStart = null;
		if ( this.canPick() && start && start[ 0 ] === event.clientX && start[ 1 ] === event.clientY ) {

			this.castRay( event.clientX, event.clientY );

		}

	}
	getCoordinateFrame() {

		return { ellipsoid: this.getEllipsoid(), group: this.ecefGroup };

	}
	getPointerRay( clientX, clientY ) {

		if ( ! this.canPick() ) return null;
		const rect = this.map.getCanvas().getBoundingClientRect();
		this.mouse.x = ( ( clientX - rect.left ) / rect.width ) * 2 - 1;
		this.mouse.y = - ( ( clientY - rect.top ) / rect.height ) * 2 + 1;
		this.raycaster.setFromCamera( this.mouse, this.camera );

		return this.raycaster;

	}
	pickMarker() {

		const marker = this.markerScene.getObjectByName( this.markerName );
		if ( marker ) {

			const markerResults = this.raycaster.intersectObject( marker, true );
			if ( markerResults.length && markerResults[ 0 ].uv && markerResults[ 0 ].uv.y >= 0.5 ) {

				this.removeMarker();
				this.requestRender();
				return true;

			}

		}

		return false;

	}
	getEllipsoid() {

		return WGS84;

	}
	getStartupCamera() {

		return readCameraPosition( this.initialCamera );

	}
	onSceneReady() {

		this.initialCameraSet = true;
		this.emitCompassRotation();

	}
	onModelStyleLoad() {}
	updateModelFrame() {}
	updateModels() {}
	disposeModels() {}
	getModelSurface() {

		return null;

	}
	canPick() {

		return this.enablePicking && this.cameraReady;

	}
	castRay() {}
	clearSelection() {

		this.pickerData = null;
		if ( this.rayIntersect ) this.rayIntersect.visible = false;

	}
	disposeScene() {

		if ( this.destroying ) return;
		this.destroying = true;
		this.selectionGeneration ++;
		if ( this.cameraUpdateTimer !== null ) window.clearTimeout( this.cameraUpdateTimer );
		if ( this.cameraApplyTimer !== null ) window.clearTimeout( this.cameraApplyTimer );
		if ( this.resizeObserver ) this.resizeObserver.disconnect();
		if ( this.map ) {

			const canvas = this.map.getCanvas();
			canvas.removeEventListener( 'pointermove', this.onPointerMove, false );
			canvas.removeEventListener( 'pointerdown', this.onPointerDown, false );
			canvas.removeEventListener( 'pointerup', this.onPointerUp, false );

		}
		this.removeMarker();
		this.clearSelection();
		this.disposeModels();
		if ( this.rayIntersect ) {

			this.rayIntersect.traverse( child => {

				if ( child.geometry ) child.geometry.dispose();
				disposeMaterial( child.material );

			} );

		}
		if ( this.renderer ) this.renderer.dispose();
		if ( this.map ) this.map.remove();
		this.map = null;
		this.renderer = null;
		this.scene = null;
		this.markerScene = null;
		this.renderCamera = null;
		this.camera = null;
		this.cameraReady = false;

	}

}
