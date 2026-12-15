const EARTH_CIRCUMFERENCE = 2 * Math.PI * 6371008.8;
const MASK_COLOR = [ 0x17 / 255, 0x21 / 255, 0x2b / 255, 0.75 ];
const EDGE_SAMPLES = 32;
const FLOATS_PER_VERTEX = 3;

const VERTEX_SHADER_SOURCE = `
precision highp float;

attribute vec3 a_pos;
uniform mat4 u_matrix;

void main() {
	gl_Position = u_matrix * vec4( a_pos, 1.0 );
}
`;

const FRAGMENT_SHADER_SOURCE = `
precision mediump float;

uniform vec4 u_color;

void main() {
	gl_FragColor = vec4( u_color.rgb * u_color.a, u_color.a );
}
`;

function lngLatToMercator( [ lng, lat ], altitude ) {

	return {
		x: ( 180 + lng ) / 360,
		y: ( 180 - 180 / Math.PI * Math.log( Math.tan( Math.PI / 4 + lat * Math.PI / 360 ) ) ) / 360,
		z: altitude / ( EARTH_CIRCUMFERENCE * Math.cos( lat * Math.PI / 180 ) )
	};

}

function compileShader( gl, type, source ) {

	const shader = gl.createShader( type );
	gl.shaderSource( shader, source );
	gl.compileShader( shader );
	if ( ! gl.getShaderParameter( shader, gl.COMPILE_STATUS ) ) {

		const info = gl.getShaderInfoLog( shader );
		gl.deleteShader( shader );
		throw new Error( `TilesetMaskLayer shader error: ${ info }` );

	}
	return shader;

}

function translateMatrix64( mainMatrix, [ ox, oy, oz ] ) {

	const out = new Float32Array( 16 );
	for ( let i = 0; i < 12; i ++ ) out[ i ] = mainMatrix[ i ];
	for ( let row = 0; row < 4; row ++ ) {

		out[ 12 + row ] =
			mainMatrix[ row ] * ox +
			mainMatrix[ 4 + row ] * oy +
			mainMatrix[ 8 + row ] * oz +
			mainMatrix[ 12 + row ];

	}
	return out;

}

function sampleParameters( start, end, viewMin, viewMax, fixed, fixedMin, fixedMax ) {

	if ( fixed < fixedMin || fixed > fixedMax ) return [ 0, 1 ];
	const span = end - start;
	const tA = ( viewMin - start ) / span;
	const tB = ( viewMax - start ) / span;
	const tLo = Math.max( 0, Math.min( tA, tB ) );
	const tHi = Math.min( 1, Math.max( tA, tB ) );
	if ( tHi <= tLo ) return [ 0, 1 ];
	const ts = [ 0 ];
	for ( let i = 0; i <= EDGE_SAMPLES; i ++ ) {

		const t = tLo + ( tHi - tLo ) * ( i / EDGE_SAMPLES );
		if ( t > 1e-6 && t < 1 - 1e-6 ) ts.push( t );

	}
	ts.push( 1 );
	return ts;

}

export function buildMaskGeometry( { west, south, east, north }, map ) {

	const nw = lngLatToMercator( [ west, north ], 0 );
	const se = lngLatToMercator( [ east, south ], 0 );
	const origin = [ ( nw.x + se.x ) / 2, ( nw.y + se.y ) / 2, 0 ];
	const outerWest = origin[ 0 ] - 1;
	const outerEast = origin[ 0 ] + 1;

	const hasTerrain = Boolean( map.getTerrain() );
	let viewBounds = null;
	if ( hasTerrain ) {

		const bounds = map.getBounds();
		const padX = ( bounds.getEast() - bounds.getWest() ) * 0.25;
		const padY = ( bounds.getNorth() - bounds.getSouth() ) * 0.25;
		viewBounds = {
			west: bounds.getWest() - padX,
			east: bounds.getEast() + padX,
			south: bounds.getSouth() - padY,
			north: bounds.getNorth() + padY
		};

	}
	const sampleElevation = hasTerrain ? point => {

		const elevation = map.queryTerrainElevation( point );
		return Number.isFinite( elevation ) ? elevation : 0;

	} : () => 0;

	const sides = [
		{ a: [ west, north ], b: [ east, north ], oa: [ outerWest, 0 ], ob: [ outerEast, 0 ], horizontal: true },
		{ a: [ east, north ], b: [ east, south ], oa: [ outerEast, 0 ], ob: [ outerEast, 1 ], horizontal: false },
		{ a: [ east, south ], b: [ west, south ], oa: [ outerEast, 1 ], ob: [ outerWest, 1 ], horizontal: true },
		{ a: [ west, south ], b: [ west, north ], oa: [ outerWest, 1 ], ob: [ outerWest, 0 ], horizontal: false }
	];

	const vertices = [];
	const pushVertex = ( x, y, z ) => vertices.push( x - origin[ 0 ], y - origin[ 1 ], z );

	for ( const { a, b, oa, ob, horizontal } of sides ) {

		const ts = viewBounds ? (
			horizontal ?
				sampleParameters( a[ 0 ], b[ 0 ], viewBounds.west, viewBounds.east, a[ 1 ], viewBounds.south, viewBounds.north ) :
				sampleParameters( a[ 1 ], b[ 1 ], viewBounds.south, viewBounds.north, a[ 0 ], viewBounds.west, viewBounds.east )
		) : [ 0, 1 ];

		const points = ts.map( t => {

			const lng = a[ 0 ] + ( b[ 0 ] - a[ 0 ] ) * t;
			const lat = a[ 1 ] + ( b[ 1 ] - a[ 1 ] ) * t;
			const inner = lngLatToMercator( [ lng, lat ], sampleElevation( [ lng, lat ] ) );
			return {
				ix: inner.x,
				iy: inner.y,
				iz: inner.z,
				ox: oa[ 0 ] + ( ob[ 0 ] - oa[ 0 ] ) * t,
				oy: oa[ 1 ] + ( ob[ 1 ] - oa[ 1 ] ) * t
			};

		} );

		for ( let i = 0; i < points.length - 1; i ++ ) {

			const p0 = points[ i ];
			const p1 = points[ i + 1 ];
			pushVertex( p0.ix, p0.iy, p0.iz );
			pushVertex( p0.ox, p0.oy, 0 );
			pushVertex( p1.ox, p1.oy, 0 );
			pushVertex( p0.ix, p0.iy, p0.iz );
			pushVertex( p1.ox, p1.oy, 0 );
			pushVertex( p1.ix, p1.iy, p1.iz );

		}

	}

	return { origin, vertices: new Float32Array( vertices ) };

}

// Custom WebGL mask drawn above symbols so exterior labels fade without splitting MapLibre's terrain RTT stack.
export class TilesetMaskLayer {

	constructor( id ) {

		this.id = id;
		this.type = 'custom';
		this.renderingMode = '3d';
		this.map = null;
		this.program = null;
		this.locations = null;
		this.buffer = null;
		this.vertexCount = 0;
		this.origin = [ 0, 0, 0 ];
		this.bounds = null;
		this.dirty = true;
		this.terrainDataPending = false;
		this.onMoveEnd = () => {

			this.terrainDataPending = false;
			if ( this.map?.getTerrain() ) this.markDirty();

		};
		this.onTerrainChange = () => {

			this.terrainDataPending = false;
			this.markDirty();

		};
		this.onSourceData = event => {

			if ( event.sourceDataType !== 'metadata' && event.sourceId === this.map?.getTerrain()?.source ) {

				this.terrainDataPending = true;

			}

		};
		this.onIdle = () => {

			if ( ! this.terrainDataPending ) return;
			this.terrainDataPending = false;
			this.markDirty();

		};

	}
	setBounds( bounds ) {

		this.bounds = bounds;
		this.markDirty();

	}
	markDirty() {

		this.dirty = true;
		if ( this.map ) this.map.triggerRepaint();

	}
	onAdd( map, gl ) {

		this.map = map;
		const vertexShader = compileShader( gl, gl.VERTEX_SHADER, VERTEX_SHADER_SOURCE );
		const fragmentShader = compileShader( gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER_SOURCE );
		const program = gl.createProgram();
		gl.attachShader( program, vertexShader );
		gl.attachShader( program, fragmentShader );
		gl.linkProgram( program );
		gl.deleteShader( vertexShader );
		gl.deleteShader( fragmentShader );
		if ( ! gl.getProgramParameter( program, gl.LINK_STATUS ) ) {

			const info = gl.getProgramInfoLog( program );
			gl.deleteProgram( program );
			throw new Error( `TilesetMaskLayer link error: ${ info }` );

		}
		this.program = program;
		this.locations = {
			aPos: gl.getAttribLocation( program, 'a_pos' ),
			uMatrix: gl.getUniformLocation( program, 'u_matrix' ),
			uColor: gl.getUniformLocation( program, 'u_color' )
		};
		this.buffer = gl.createBuffer();
		this.dirty = true;
		map.on( 'moveend', this.onMoveEnd );
		map.on( 'terrain', this.onTerrainChange );
		map.on( 'sourcedata', this.onSourceData );
		map.on( 'idle', this.onIdle );

	}
	uploadGeometry( gl ) {

		const { origin, vertices } = buildMaskGeometry( this.bounds, this.map );
		this.origin = origin;
		this.vertexCount = vertices.length / FLOATS_PER_VERTEX;
		gl.bindBuffer( gl.ARRAY_BUFFER, this.buffer );
		gl.bufferData( gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW );
		this.dirty = false;

	}
	render( gl, args ) {

		if ( ! this.bounds ) return;
		if ( this.dirty ) this.uploadGeometry( gl );

		gl.useProgram( this.program );
		gl.uniformMatrix4fv(
			this.locations.uMatrix,
			false,
			translateMatrix64( args.defaultProjectionData.mainMatrix, this.origin )
		);
		gl.uniform4f( this.locations.uColor, ...MASK_COLOR );

		gl.enable( gl.BLEND );
		gl.blendFunc( gl.ONE, gl.ONE_MINUS_SRC_ALPHA );
		gl.disable( gl.DEPTH_TEST );
		gl.depthMask( false );
		gl.disable( gl.CULL_FACE );
		gl.enable( gl.STENCIL_TEST );
		gl.stencilMask( 0x00 );
		gl.stencilFunc( gl.EQUAL, 0, 0xff );
		gl.stencilOp( gl.KEEP, gl.KEEP, gl.KEEP );

		const { aPos } = this.locations;
		gl.bindBuffer( gl.ARRAY_BUFFER, this.buffer );
		gl.enableVertexAttribArray( aPos );
		gl.vertexAttribPointer( aPos, FLOATS_PER_VERTEX, gl.FLOAT, false, 0, 0 );
		gl.drawArrays( gl.TRIANGLES, 0, this.vertexCount );
		gl.disableVertexAttribArray( aPos );
		gl.disable( gl.STENCIL_TEST );

	}
	onRemove( map, gl ) {

		map.off( 'moveend', this.onMoveEnd );
		map.off( 'terrain', this.onTerrainChange );
		map.off( 'sourcedata', this.onSourceData );
		map.off( 'idle', this.onIdle );
		gl.deleteBuffer( this.buffer );
		gl.deleteProgram( this.program );
		this.buffer = null;
		this.program = null;
		this.locations = null;
		this.vertexCount = 0;
		this.map = null;

	}

}
