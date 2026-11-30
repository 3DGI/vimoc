const semiMajor = 6378137;
const flattening = 1 / 298.257223563;
const semiMinor = semiMajor * ( 1 - flattening );
const eccentricitySquared = flattening * ( 2 - flattening );

export const WGS84 = {

	getCartographicToPosition( lat, lon, height, target ) {

		const sinLat = Math.sin( lat );
		const radius = semiMajor / Math.sqrt( 1 - eccentricitySquared * sinLat ** 2 );
		const horizontal = ( radius + height ) * Math.cos( lat );
		return target.set(
			horizontal * Math.cos( lon ),
			horizontal * Math.sin( lon ),
			( radius * ( 1 - eccentricitySquared ) + height ) * sinLat
		);

	},

	getPositionToCartographic( { x, y, z }, target ) {

		const horizontal = Math.hypot( x, y );
		// Bowring's formula for points near the ellipsoid, including camera positions.
		const theta = Math.atan2( z * semiMajor, horizontal * semiMinor );
		const lat = Math.atan2(
			z + eccentricitySquared * semiMajor ** 2 / semiMinor * Math.sin( theta ) ** 3,
			horizontal - eccentricitySquared * semiMajor * Math.cos( theta ) ** 3
		);
		const sinLat = Math.sin( lat );
		target.lat = lat;
		target.lon = Math.atan2( y, x );
		target.height = horizontal * Math.cos( lat ) + z * sinLat -
			semiMajor * Math.sqrt( 1 - eccentricitySquared * sinLat ** 2 );
		return target;

	},

	getEastNorthUpAxes( lat, lon, east, north, up ) {

		const sinLat = Math.sin( lat );
		const cosLat = Math.cos( lat );
		const sinLon = Math.sin( lon );
		const cosLon = Math.cos( lon );
		east.set( - sinLon, cosLon, 0 );
		north.set( - sinLat * cosLon, - sinLat * sinLon, cosLat );
		up.set( cosLat * cosLon, cosLat * sinLon, sinLat );

	}

};
