function propertyExpression( name ) {

	if ( name === '$type' ) return [ 'geometry-type' ];
	if ( name === '$id' ) return [ 'id' ];
	return [ 'get', name ];

}

function classifyFilter( filter ) {

	if ( typeof filter === 'boolean' ) return 'neutral';
	if ( ! Array.isArray( filter ) || filter.length === 0 ) return 'legacy';
	switch ( filter[ 0 ] ) {

		case 'has':
			if ( filter.length < 2 || filter[ 1 ] === '$id' || filter[ 1 ] === '$type' ) return 'legacy';
			return filter.length === 2 ? 'neutral' : 'expression';
		case 'in':
			return filter.length >= 3 && ( typeof filter[ 1 ] !== 'string' || Array.isArray( filter[ 2 ] ) ) ?
				'expression' :
				'legacy';
		case '!in':
		case '!has':
		case 'none':
			return 'legacy';
		case '==':
		case '!=':
		case '>':
		case '>=':
		case '<':
		case '<=':
			return filter.length !== 3 || Array.isArray( filter[ 1 ] ) || Array.isArray( filter[ 2 ] ) ?
				'expression' :
				'legacy';
		case 'any':
		case 'all': {

			let sawLegacy = false;
			for ( const child of filter.slice( 1 ) ) {

				const childKind = classifyFilter( child );
				if ( childKind === 'expression' ) return 'expression';
				if ( childKind === 'legacy' ) sawLegacy = true;

			}
			return sawLegacy ? 'legacy' : 'neutral';

		}
		default:
			return 'expression';

	}

}

export function toExpressionFilter( filter ) {

	if ( classifyFilter( filter ) !== 'legacy' ) return filter;
	const op = filter[ 0 ];
	if ( filter.length <= 1 ) return op !== 'any';
	switch ( op ) {

		case 'all':
			return [ 'all', ...filter.slice( 1 ).map( toExpressionFilter ) ];
		case 'any':
			return [ 'any', ...filter.slice( 1 ).map( toExpressionFilter ) ];
		case 'none':
			return [ '!', [ 'any', ...filter.slice( 1 ).map( toExpressionFilter ) ] ];
		case '==':
		case '!=':
			return [ op, propertyExpression( filter[ 1 ] ), filter[ 2 ] ];
		case '<':
		case '<=':
		case '>':
		case '>=': {

			const prop = propertyExpression( filter[ 1 ] );
			return [ 'all', [ '==', [ 'typeof', prop ], typeof filter[ 2 ] ], [ op, prop, filter[ 2 ] ] ];

		}
		case 'in':
			return filter.length < 3 ? false : [ 'in', propertyExpression( filter[ 1 ] ), [ 'literal', filter.slice( 2 ) ] ];
		case '!in':
			return filter.length < 3 ? true : [ '!', [ 'in', propertyExpression( filter[ 1 ] ), [ 'literal', filter.slice( 2 ) ] ] ];
		case 'has':
			if ( filter[ 1 ] === '$type' ) return true;
			if ( filter[ 1 ] === '$id' ) return [ '!=', [ 'id' ], null ];
			return [ 'has', filter[ 1 ] ];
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
