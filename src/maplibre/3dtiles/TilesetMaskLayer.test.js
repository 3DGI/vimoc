import { expect, mock, test } from 'bun:test';
import { TilesetMaskLayer, buildMaskGeometry } from './TilesetMaskLayer.js';

function createMockGl() {

	return {
		VERTEX_SHADER: 0x8B31,
		FRAGMENT_SHADER: 0x8B30,
		COMPILE_STATUS: 0x8B81,
		LINK_STATUS: 0x8B82,
		ARRAY_BUFFER: 0x8892,
		STATIC_DRAW: 0x88E4,
		FLOAT: 0x1406,
		TRIANGLES: 0x0004,
		BLEND: 0x0BE2,
		ONE: 1,
		ONE_MINUS_SRC_ALPHA: 0x0303,
		DEPTH_TEST: 0x0B71,
		CULL_FACE: 0x0B44,
		STENCIL_TEST: 0x0B90,
		EQUAL: 0x0202,
		KEEP: 0x1E00,
		createShader: mock( () => ( {} ) ),
		shaderSource: mock(),
		compileShader: mock(),
		getShaderParameter: mock( () => true ),
		deleteShader: mock(),
		createProgram: mock( () => ( {} ) ),
		attachShader: mock(),
		linkProgram: mock(),
		getProgramParameter: mock( () => true ),
		deleteProgram: mock(),
		getAttribLocation: mock( () => 0 ),
		getUniformLocation: mock( ( program, name ) => name ),
		createBuffer: mock( () => ( {} ) ),
		deleteBuffer: mock(),
		bindBuffer: mock(),
		bufferData: mock(),
		useProgram: mock(),
		uniformMatrix4fv: mock(),
		uniform4f: mock(),
		enable: mock(),
		disable: mock(),
		blendFunc: mock(),
		depthMask: mock(),
		stencilMask: mock(),
		stencilFunc: mock(),
		stencilOp: mock(),
		enableVertexAttribArray: mock(),
		disableVertexAttribArray: mock(),
		vertexAttribPointer: mock(),
		drawArrays: mock()
	};

}

const datasetBounds = { west: 4.8, south: 52.3, east: 5.0, north: 52.4 };

test( 'builds four non-overlapping mask trapezoids around the dataset bounds without terrain', () => {

	const { vertices } = buildMaskGeometry( datasetBounds, { getTerrain: () => null } );
	expect( vertices ).toHaveLength( 4 * 6 * 3 );
	for ( let i = 2; i < vertices.length; i += 3 ) expect( vertices[ i ] ).toBe( 0 );

} );

test( 'subdivides visible boundary edges and samples terrain elevation on inner vertices', () => {

	const map = {
		getTerrain: () => ( { source: 'dem' } ),
		getBounds: () => ( { getWest: () => 4.85, getEast: () => 4.95, getSouth: () => 52.38, getNorth: () => 52.42 } ),
		queryTerrainElevation: () => 50
	};
	const { vertices } = buildMaskGeometry( datasetBounds, map );
	expect( vertices.length ).toBeGreaterThan( 4 * 6 * 3 );
	expect( vertices[ 2 ] ).toBeGreaterThan( 0 );
	expect( vertices[ 5 ] ).toBe( 0 );

} );

test( 'renders without depth testing or depth writes and cleans up listeners and WebGL resources', () => {

	const gl = createMockGl();
	const listeners = {};
	const map = {
		getTerrain: () => null,
		on: ( name, fn ) => listeners[ name ] = fn,
		off: ( name, fn ) => { if ( listeners[ name ] === fn ) delete listeners[ name ]; },
		triggerRepaint: mock()
	};
	const layer = new TilesetMaskLayer( 'vimoc-tiles-mask' );
	layer.onAdd( map, gl );
	layer.setBounds( datasetBounds );

	const identity = [ 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1 ];
	layer.render( gl, { defaultProjectionData: { mainMatrix: identity } } );
	expect( gl.disable ).toHaveBeenCalledWith( gl.DEPTH_TEST );
	expect( gl.depthMask ).toHaveBeenCalledWith( false );
	expect( gl.enable ).toHaveBeenCalledWith( gl.STENCIL_TEST );
	expect( gl.stencilMask ).toHaveBeenCalledWith( 0x00 );
	expect( gl.stencilFunc ).toHaveBeenCalledWith( gl.EQUAL, 0, 0xff );
	expect( gl.stencilOp ).toHaveBeenCalledWith( gl.KEEP, gl.KEEP, gl.KEEP );
	expect( gl.drawArrays ).toHaveBeenCalledWith( gl.TRIANGLES, 0, 24 );
	expect( gl.disable ).toHaveBeenCalledWith( gl.STENCIL_TEST );

	layer.onRemove( map, gl );
	expect( Object.keys( listeners ) ).toHaveLength( 0 );
	expect( gl.deleteBuffer ).toHaveBeenCalledTimes( 1 );
	expect( gl.deleteProgram ).toHaveBeenCalledTimes( 1 );

} );
