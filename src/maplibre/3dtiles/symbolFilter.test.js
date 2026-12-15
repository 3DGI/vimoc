import { expect, test } from 'bun:test';
import { combineWithWithinFilter, toExpressionFilter } from './symbolFilter.js';

const aoi = {
	type: 'Polygon',
	coordinates: [[[ 4.8, 52.3 ], [ 5.0, 52.3 ], [ 5.0, 52.4 ], [ 4.8, 52.4 ], [ 4.8, 52.3 ]]]
};
const withinGuard = [ 'any', [ '==', [ 'geometry-type' ], 'Polygon' ], [ 'within', aoi ] ];

test( 'returns the within guard directly when a symbol layer has no filter', () => {

	expect( combineWithWithinFilter( undefined, aoi ) ).toEqual( withinGuard );
	expect( combineWithWithinFilter( null, aoi ) ).toEqual( withinGuard );

} );

test( 'preserves existing expression filters when combining with within', () => {

	const expr1 = [ '==', [ 'get', 'class' ], 'city' ];
	const expr2 = [ 'in', [ 'get', 'class' ], [ 'literal', [ 'a', 'b' ] ] ];
	const expr3 = [ '!', [ 'has', 'name' ] ];

	expect( combineWithWithinFilter( expr1, aoi ) ).toEqual( [ 'all', expr1, withinGuard ] );
	expect( combineWithWithinFilter( expr2, aoi ) ).toEqual( [ 'all', expr2, withinGuard ] );
	expect( combineWithWithinFilter( expr3, aoi ) ).toEqual( [ 'all', expr3, withinGuard ] );

} );

test( 'converts legacy filters to expression syntax before combining with within', () => {

	expect( toExpressionFilter( [ '==', '$type', 'Point' ] ) ).toEqual( [ '==', [ 'geometry-type' ], 'Point' ] );
	expect( toExpressionFilter( [ '!=', 'class', 'ocean' ] ) ).toEqual( [ '!=', [ 'get', 'class' ], 'ocean' ] );
	expect( toExpressionFilter( [ '<=', 'rank', 3 ] ) ).toEqual( [
		'all',
		[ '==', [ 'typeof', [ 'get', 'rank' ] ], 'number' ],
		[ '<=', [ 'get', 'rank' ], 3 ]
	] );
	expect( toExpressionFilter( [ 'in', 'class', 'city', 'town' ] ) ).toEqual( [
		'in',
		[ 'get', 'class' ],
		[ 'literal', [ 'city', 'town' ] ]
	] );
	expect( toExpressionFilter( [ '!in', 'class', 'sea' ] ) ).toEqual( [
		'!',
		[ 'in', [ 'get', 'class' ], [ 'literal', [ 'sea' ] ] ]
	] );
	expect( toExpressionFilter( [ 'has', 'name' ] ) ).toEqual( [ 'has', 'name' ] );
	expect( toExpressionFilter( [ '!has', 'name' ] ) ).toEqual( [ '!', [ 'has', 'name' ] ] );
	expect( toExpressionFilter( [ 'all', [ '==', '$type', 'Point' ], [ '!in', 'class', 'sea' ] ] ) ).toEqual( [
		'all',
		[ '==', [ 'geometry-type' ], 'Point' ],
		[ '!', [ 'in', [ 'get', 'class' ], [ 'literal', [ 'sea' ] ] ] ]
	] );
	expect( toExpressionFilter( [ 'none', [ '==', 'class', 'sea' ], [ 'has', 'hide' ] ] ) ).toEqual( [
		'!',
		[ 'any', [ '==', [ 'get', 'class' ], 'sea' ], [ 'has', 'hide' ] ]
	] );
	expect( combineWithWithinFilter( [ 'in', 'class', 'city', 'town' ], aoi ) ).toEqual( [
		'all',
		[ 'in', [ 'get', 'class' ], [ 'literal', [ 'city', 'town' ] ] ],
		withinGuard
	] );

} );
