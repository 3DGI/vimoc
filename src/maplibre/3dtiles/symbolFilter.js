function propertyExpression( name ) {

	if ( name === '$type' ) return [ 'geometry-type' ];
	if ( name === '$id' ) return [ 'id' ];
	return [ 'get', name ];

}

export function toExpressionFilter( filter ) {

	if ( ! Array.isArray( filter ) || filter.length === 0 ) return filter;
	const op = filter[ 0 ];
	switch ( op ) {

		case 'all':
		case 'any':
			return filter.length === 1 ? op !== 'any' : [ op, ...filter.slice( 1 ).map( toExpressionFilter ) ];
		case 'none':
			return filter.length === 1 ? true : [ '!', [ 'any', ...filter.slice( 1 ).map( toExpressionFilter ) ] ];
		case '==':
		case '!=':
			return filter.length === 3 && typeof filter[ 1 ] === 'string' && ! Array.isArray( filter[ 2 ] ) ?
				[ op, propertyExpression( filter[ 1 ] ), filter[ 2 ] ] :
				filter;
		case '<':
		case '<=':
		case '>':
		case '>=': {

			if ( filter.length !== 3 || typeof filter[ 1 ] !== 'string' || Array.isArray( filter[ 2 ] ) ) return filter;
			const prop = propertyExpression( filter[ 1 ] );
			return [ 'all', [ '==', [ 'typeof', prop ], typeof filter[ 2 ] ], [ op, prop, filter[ 2 ] ] ];

		}
		case 'in':
			if ( typeof filter[ 1 ] !== 'string' || Array.isArray( filter[ 2 ] ) ) return filter;
			return filter.length < 3 ? false : [ 'in', propertyExpression( filter[ 1 ] ), [ 'literal', filter.slice( 2 ) ] ];
		case '!in':
			return filter.length < 3 ? true : [ '!', [ 'in', propertyExpression( filter[ 1 ] ), [ 'literal', filter.slice( 2 ) ] ] ];
		case 'has':
			if ( filter[ 1 ] === '$type' ) return true;
			if ( filter[ 1 ] === '$id' ) return [ '!=', [ 'id' ], null ];
			return filter;
		case '!has':
			if ( filter[ 1 ] === '$type' ) return false;
			if ( filter[ 1 ] === '$id' ) return [ '==', [ 'id' ], null ];
			return [ '!', [ 'has', filter[ 1 ] ] ];
		default:
			return filter;

	}

}

export function combineWithWithinFilter( filter, polygon ) {

	const within = [ 'any', [ '==', [ 'geometry-type' ], 'Polygon' ], [ 'within', polygon ] ];
	return filter == null ? within : [ 'all', toExpressionFilter( filter ), within ];

}
