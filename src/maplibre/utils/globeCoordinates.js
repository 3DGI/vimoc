import { MathUtils, Matrix4, Vector3 } from 'three';

export function getWorldFrame( ellipsoid, ellipsoidGroup, lat, lon, height = 0 ) {

	ellipsoidGroup.updateWorldMatrix( true, false );
	const position = ellipsoid.getCartographicToPosition( lat, lon, height, new Vector3() )
		.applyMatrix4( ellipsoidGroup.matrixWorld );
	const east = new Vector3();
	const north = new Vector3();
	const up = new Vector3();
	ellipsoid.getEastNorthUpAxes( lat, lon, east, north, up );
	east.transformDirection( ellipsoidGroup.matrixWorld );
	north.transformDirection( ellipsoidGroup.matrixWorld );
	up.transformDirection( ellipsoidGroup.matrixWorld );

	return { position, east, north, up };

}

export function setEcefToLocalFrame( ellipsoid, ellipsoidGroup, lat, lon, height = 0 ) {

	const origin = ellipsoid.getCartographicToPosition( lat, lon, height, new Vector3() );
	const sinLon = Math.sin( lon );
	const cosLon = Math.cos( lon );
	const sinLat = Math.sin( lat );
	const cosLat = Math.cos( lat );
	const rotation = new Matrix4().set(
		- sinLon, cosLon, 0, 0,
		cosLat * cosLon, cosLat * sinLon, sinLat, 0,
		sinLat * cosLon, sinLat * sinLon, - cosLat, 0,
		0, 0, 0, 1
	);
	const translation = new Matrix4().makeTranslation( - origin.x, - origin.y, - origin.z );
	ellipsoidGroup.matrix.copy( rotation.multiply( translation ) );
	ellipsoidGroup.matrixAutoUpdate = false;
	ellipsoidGroup.updateMatrixWorld( true );
	return ellipsoidGroup.matrix;

}

export function getSurfacePoint( surfaceOrSurfaces, position, up, raycaster, rayHeight = 10000 ) {

	if ( ! surfaceOrSurfaces || ! raycaster ) return null;
	const direction = raycaster.ray.direction.copy( up ).normalize();
	raycaster.ray.origin.copy( position ).addScaledVector( direction, rayHeight );
	direction.multiplyScalar( - 1 );
	raycaster.near = 0;
	raycaster.far = rayHeight * 2;
	raycaster.firstHitOnly = true;

	const surfaces = Array.isArray( surfaceOrSurfaces ) ? surfaceOrSurfaces : [ surfaceOrSurfaces ];
	for ( const item of surfaces ) {

		if ( ! item ) continue;
		const intersection = raycaster.intersectObject( item, true )[ 0 ];
		if ( intersection ) return intersection.point.clone();

	}
	return null;

}

export function worldToCartographic( ellipsoid, ellipsoidGroup, worldPosition ) {

	ellipsoidGroup.updateWorldMatrix( true, false );
	const localPosition = ellipsoidGroup.worldToLocal( worldPosition.clone() );
	return ellipsoid.getPositionToCartographic( localPosition, {} );

}

export function cameraPositionToFrame( ellipsoid, ellipsoidGroup, position ) {

	const { lng, ox, oy, oz } = position;
	const lat = MathUtils.degToRad( position.lat );
	const lon = MathUtils.degToRad( lng );
	const frame = getWorldFrame( ellipsoid, ellipsoidGroup, lat, lon );
	const cameraPosition = frame.position.clone()
		.addScaledVector( frame.east, ox )
		.addScaledVector( frame.up, oy )
		.addScaledVector( frame.north, - oz );

	return {
		target: frame.position,
		cameraPosition,
		up: frame.up,
		lat,
		lon
	};

}

export function cameraFrameToPosition( ellipsoid, ellipsoidGroup, cameraPosition, target ) {

	const { lat, lon } = worldToCartographic( ellipsoid, ellipsoidGroup, target );
	const frame = getWorldFrame( ellipsoid, ellipsoidGroup, lat, lon );
	const offset = cameraPosition.clone().sub( target );

	return {
		lng: MathUtils.radToDeg( lon ),
		lat: MathUtils.radToDeg( lat ),
		ox: offset.dot( frame.east ),
		oy: offset.dot( frame.up ),
		oz: - offset.dot( frame.north )
	};

}

export function getCompassRotation( ellipsoid, ellipsoidGroup, camera, target ) {

	const { lat, lon } = worldToCartographic( ellipsoid, ellipsoidGroup, target );
	const { east, north, up } = getWorldFrame( ellipsoid, ellipsoidGroup, lat, lon );
	const direction = camera.getWorldDirection( new Vector3() );
	direction.addScaledVector( up, - direction.dot( up ) );
	if ( direction.lengthSq() === 0 ) return 0;
	direction.normalize();
	return - Math.atan2( direction.dot( east ), direction.dot( north ) );

}

export function getNorthFacingCameraPosition( ellipsoid, ellipsoidGroup, cameraPosition, target ) {

	const { lat, lon } = worldToCartographic( ellipsoid, ellipsoidGroup, target );
	const { north, up } = getWorldFrame( ellipsoid, ellipsoidGroup, lat, lon );
	const offset = cameraPosition.clone().sub( target );
	const verticalDistance = offset.dot( up );
	const horizontal = offset.clone().addScaledVector( up, - verticalDistance );
	const horizontalDistance = horizontal.length();

	return target.clone()
		.addScaledVector( north, - horizontalDistance )
		.addScaledVector( up, verticalDistance );

}
