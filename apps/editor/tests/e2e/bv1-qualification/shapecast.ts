// @ts-nocheck — adapted from the pinned upstream WebGPU fixture; validated by the runner.
import { BoxGeometry, BufferGeometry, Float32BufferAttribute, Mesh, Vector3 } from 'three';
import { WebGPURenderer, StorageBufferAttribute } from 'three/webgpu';
import { storage } from 'three/tsl';
import {
	NOT_INTERSECTED,
	INTERSECTED,
	STOP_TRAVERSAL,
	MeshBVH,
	buildOpticalMeshBVH,
	createOpticalBvhComputeData,
	getOpticalBvhRefusal,
	loadOpticsBvhWebgpu,
} from '../../../src/lib/render/bvh-adapter';

declare global {
	interface Navigator {
		gpu?: any;
	}
	interface Window {
		adapterInfo: Record<string, unknown>;
		ready: boolean;
		initError?: string;
		testRays: () => Promise<number[]>;
		testGetVertex: () => Promise<{ values: number[]; expected: number[] }>;
		testTriangleIndices: () => Promise<unknown>;
		testIdentity: () => Promise<unknown>;
		testRefitRebuild: () => Promise<unknown>;
		testFailurePaths: () => Promise<unknown>;
	}
}

async function init() {

	const {
		wgslTagFn,
		rayStruct,
		rayIntersectionResultStruct,
		pointQueryResultStruct,
	} = await loadOpticsBvhWebgpu();

	const geometry = new BoxGeometry();
	geometry.clearGroups();
	geometry.boundsTree = buildOpticalMeshBVH( geometry, { targetLeafSize: 1 } );
	const meshes = [ new Mesh( geometry ), new Mesh( geometry ) ];
	meshes[ 0 ].scale.set( 2, 3, 4 );
	meshes[ 1 ].position.z = - 5;
	meshes.forEach( mesh => mesh.updateMatrixWorld( true ) );
	const data = await createOpticalBvhComputeData( meshes );
	await data.update();

	const adapter = await navigator.gpu?.requestAdapter();
	if ( ! adapter ) throw new Error( 'A hardware WebGPU adapter is required.' );
	window.adapterInfo = { vendor: adapter.info.vendor, architecture: adapter.info.architecture, device: adapter.info.device, description: adapter.info.description };
	if ( adapter.info.isFallbackAdapter || /swiftshader|llvmpipe|lavapipe|software/i.test( JSON.stringify( window.adapterInfo ) ) ) {

		throw new Error( 'Software WebGPU adapters are not supported by these tests.' );

	}

	// Use the verified adapter's device so the renderer cannot select a fallback adapter.
	const device = await adapter.requestDevice();
	const renderer = new WebGPURenderer( { device } );
	await renderer.init();

	async function readCompute( fn, count ) {

		const attribute = new StorageBufferAttribute( count, 1, Uint32Array );
		const output = storage( attribute, 'uint', count );
		const kernel = fn( output ).compute( 1 );
		renderer.backend.device.pushErrorScope( 'validation' );
		await renderer.computeAsync( kernel );
		const result = Array.from( new Uint32Array( await renderer.getArrayBufferAsync( attribute ) ) );
		const error = await renderer.backend.device.popErrorScope();
		if ( error ) throw new Error( error.message );
		return result;

	}

	// Records which packed storage attributes are disposed, so lifecycle tests
	// assert an observed release instead of a constant.
	function trackRelease( computeData ) {

		const released = [];
		for ( const key in computeData.storage ) {

			const attribute = computeData.storage[ key ].value;
			if ( attribute && typeof attribute.dispose === 'function' ) {

				const dispose = attribute.dispose.bind( attribute );
				attribute.dispose = () => {

					if ( ! released.includes( key ) ) released.push( key );
					dispose();

				};

			}

		}
		return released;

	}

	function bytesOf( computeData ) {

		return {
			geometry: computeData.storage.geometry.value.array.byteLength,
			nodes: computeData.storage.nodes.value.array.byteLength,
			objects: computeData.storage.objects.value.array.byteLength,
		};

	}

	window.testRays = async () => readCompute( output => wgslTagFn`
		fn rays() -> void {
			var ray: ${ rayStruct };
			ray.origin = vec3f( 0.1, 0.1, 5.0 );
			ray.direction = vec3f( 0.0, 0.0, -1.0 );
			var first: ${ rayIntersectionResultStruct };
			${ output }[ 0 ] = u32( ${ data.fns.raycastAnyHit }( ray ) );
			${ output }[ 1 ] = u32( ${ data.fns.raycastFirstHit }( ray, &first ) );
			${ output }[ 2 ] = u32( first.dist * 100.0 );
			ray.maxDist = 3.0;
			${ output }[ 3 ] = u32( ${ data.fns.raycastAnyHit }( ray ) );
			var bounded: ${ rayIntersectionResultStruct };
			${ output }[ 4 ] = u32( ${ data.fns.raycastFirstHit }( ray, &bounded ) );
			ray.maxDist = 3.1;
			${ output }[ 5 ] = u32( ${ data.fns.raycastAnyHit }( ray ) );
			ray.origin.x = 10.0;
			${ output }[ 6 ] = u32( ${ data.fns.raycastAnyHit }( ray ) );
			${ output }[ 7 ] = ${ NOT_INTERSECTED }u;
			${ output }[ 8 ] = ${ INTERSECTED }u;
			${ output }[ 9 ] = ${ STOP_TRAVERSAL }u;
		}
	`(), 10 );

	// A layout with members smaller than vec4f. Returns every vertex read through getVertex, a
	// sampleTrianglePoint at each triangle's first corner, the raycast and closest point results and
	// every position read through getVertexPosition, with the CPU values.
	window.testGetVertex = async () => {

		const vertexGeometry = new BoxGeometry();
		vertexGeometry.clearGroups();
		const uv1 = vertexGeometry.attributes.uv.clone();
		uv1.array.forEach( ( v, i, arr ) => arr[ i ] = v + 100 );
		vertexGeometry.setAttribute( 'uv1', uv1 );
		const vertexData = await createOpticalBvhComputeData( new Mesh( vertexGeometry ), { attributes: { uv: 'vec2f', position: 'vec3f', uv1: 'vec2f', normal: 'vec3f' } } );
		await vertexData.update();

		const { position, uv, normal } = vertexGeometry.attributes;
		const count = position.count;
		const triangle = vertexGeometry.index.array.slice( 0, 3 );
		const bits = await readCompute( output => wgslTagFn`
			fn vertices() -> void {
				for ( var i = 0u; i < ${ count }u; i ++ ) {
					let v = ${ vertexData.fns.getVertex }( i, ${ vertexData.storage.objects }[ 0 ].attributesOffset );
					let values = array<f32, 10>( v.position.x, v.position.y, v.position.z, v.uv.x, v.uv.y, v.uv1.x, v.uv1.y, v.normal.x, v.normal.y, v.normal.z );
					for ( var j = 0u; j < 10u; j ++ ) {
						${ output }[ i * 10u + j ] = bitcast<u32>( values[ j ] );
					}
				}
				let s = ${ vertexData.fns.sampleTrianglePoint }( vec3f( 1.0, 0.0, 0.0 ), vec3u( ${ triangle[ 0 ] }u, ${ triangle[ 1 ] }u, ${ triangle[ 2 ] }u ), ${ vertexData.storage.objects }[ 0 ].attributesOffset );
				let sampled = array<f32, 10>( s.position.x, s.position.y, s.position.z, s.uv.x, s.uv.y, s.uv1.x, s.uv1.y, s.normal.x, s.normal.y, s.normal.z );
				for ( var j = 0u; j < 10u; j ++ ) {
					${ output }[ ${ count * 10 }u + j ] = bitcast<u32>( sampled[ j ] );
				}
				var ray: ${ rayStruct };
				ray.origin = vec3f( 0.1, 0.1, 5.0 );
				ray.direction = vec3f( 0.0, 0.0, -1.0 );
				var hit: ${ rayIntersectionResultStruct };
				let didHit = ${ vertexData.fns.raycastFirstHit }( ray, &hit );
				${ output }[ ${ count * 10 + 10 }u ] = bitcast<u32>( select( -1.0, hit.dist, didHit ) );
				ray.maxDist = 4.4;
				${ output }[ ${ count * 10 + 11 }u ] = bitcast<u32>( select( 0.0, 1.0, ${ vertexData.fns.raycastAnyHit }( ray ) ) );
				ray.maxDist = 4.6;
				${ output }[ ${ count * 10 + 12 }u ] = bitcast<u32>( select( 0.0, 1.0, ${ vertexData.fns.raycastAnyHit }( ray ) ) );
				var point: ${ pointQueryResultStruct };
				let found = ${ vertexData.fns.closestPointToPoint }( ray.origin, &point );
				${ output }[ ${ count * 10 + 13 }u ] = bitcast<u32>( select( -1.0, point.distanceSq, found ) );
				for ( var i = 0u; i < ${ count }u; i ++ ) {
					let p = ${ vertexData.fns.getVertexPosition }( i, ${ vertexData.storage.objects }[ 0 ].attributesOffset );
					${ output }[ ${ count * 10 + 14 }u + i * 3u + 0u ] = bitcast<u32>( p.x );
					${ output }[ ${ count * 10 + 14 }u + i * 3u + 1u ] = bitcast<u32>( p.y );
					${ output }[ ${ count * 10 + 14 }u + i * 3u + 2u ] = bitcast<u32>( p.z );
				}
			}
		`(), count * 13 + 14 );

		const values = Array.from( new Float32Array( new Uint32Array( bits ).buffer ) );
		const expected = [];
		for ( let i = 0; i < count; i ++ ) {

			expected.push( position.getX( i ), position.getY( i ), position.getZ( i ), uv.getX( i ), uv.getY( i ), uv1.getX( i ), uv1.getY( i ), normal.getX( i ), normal.getY( i ), normal.getZ( i ) );

		}

		expected.push( ...expected.slice( triangle[ 0 ] * 10, triangle[ 0 ] * 10 + 10 ) );
		expected.push( 4.5, 0, 1, 4.5 * 4.5 );
		for ( let i = 0; i < count; i ++ ) {

			expected.push( position.getX( i ), position.getY( i ), position.getZ( i ) );

		}

		return { values, expected: expected.map( Math.fround ) };

	};

	// An indexed and a non-indexed geometry in one scene, so each object reads its own block of the
	// geometry buffer. Returns every triangle's positions read through getTriangleIndices, plus a first
	// hit on each mesh and its indices, with the CPU values.
	window.testTriangleIndices = async () => {

		// without groups each geometry is one bvh root, so each mesh is one object index
		const indexed = new BoxGeometry();
		const nonIndexed = new BoxGeometry( 2, 2, 2 ).toNonIndexed();
		indexed.clearGroups();
		nonIndexed.clearGroups();
		const triMeshes = [ new Mesh( indexed ), new Mesh( nonIndexed ) ];
		triMeshes[ 1 ].position.x = 5;
		triMeshes.forEach( mesh => mesh.updateMatrixWorld( true ) );
		const triData = await createOpticalBvhComputeData( triMeshes, { attributes: { position: 'vec3f' } } );
		await triData.update();

		// both boxes have the same triangle count, so the objects can be read in either order
		const objectTriCount = indexed.index.count / 3;
		const triCount = ( indexed.index.count + nonIndexed.attributes.position.count ) / 3;
		const bits = await readCompute( output => wgslTagFn`
			fn triangles() -> void {
				for ( var t = 0u; t < ${ triCount }u; t ++ ) {
					let objectIndex = t / ${ objectTriCount }u;
					let info = &${ triData.storage.objects }[ objectIndex ];
					let indices = ${ triData.fns.getTriangleIndices }( t % ${ objectTriCount }u, info.indexOffset );
					for ( var k = 0u; k < 3u; k ++ ) {
						let p = ${ triData.fns.getVertexPosition }( indices[ k ], info.attributesOffset );
						${ output }[ t * 9u + k * 3u + 0u ] = bitcast<u32>( p.x );
						${ output }[ t * 9u + k * 3u + 1u ] = bitcast<u32>( p.y );
						${ output }[ t * 9u + k * 3u + 2u ] = bitcast<u32>( p.z );
					}
				}
				var ray: ${ rayStruct };
				ray.origin = vec3f( 0.1, 0.1, 5.0 );
				ray.direction = vec3f( 0.0, 0.0, -1.0 );
				for ( var m = 0u; m < 2u; m ++ ) {
					ray.origin.x = 0.1 + f32( m ) * 5.0;
					var hit: ${ rayIntersectionResultStruct };
					let didHit = ${ triData.fns.raycastFirstHit }( ray, &hit );
					let base = ${ triCount * 9 }u + m * 4u;
					${ output }[ base ] = bitcast<u32>( select( -1.0, hit.dist, didHit ) );
					let hitInfo = &${ triData.storage.objects }[ hit.objectIndex ];
					let expected = ${ triData.fns.getTriangleIndices }( hit.indices.w, hitInfo.indexOffset );
					${ output }[ base + 1u ] = u32( all( expected == hit.indices.xyz ) );
					let p = ${ triData.fns.getVertexPosition }( hit.indices.x, hitInfo.attributesOffset );
					${ output }[ base + 2u ] = bitcast<u32>( abs( p.x ) );
					${ output }[ base + 3u ] = bitcast<u32>( abs( p.z ) );
				}
			}
		`(), triCount * 9 + 8 );

		const values = new Float32Array( new Uint32Array( bits ).buffer );
		const toKey = triangle => Array.from( triangle ).join();
		const triangles = [];
		for ( let t = 0; t < triCount; t ++ ) {

			triangles.push( toKey( values.slice( t * 9, t * 9 + 9 ) ) );

		}

		const expectedTriangles = [];
		[ indexed, nonIndexed ].forEach( geo => {

			const { position } = geo.attributes;
			const count = geo.index ? geo.index.count : position.count;
			for ( let i = 0; i < count; i += 3 ) {

				const triangle = [];
				for ( let k = 0; k < 3; k ++ ) {

					const v = geo.index ? geo.index.getX( i + k ) : i + k;
					triangle.push( position.getX( v ), position.getY( v ), position.getZ( v ) );

				}

				expectedTriangles.push( toKey( triangle.map( Math.fround ) ) );

			}

		} );

		const hits = new Uint32Array( bits ).slice( triCount * 9 );
		const hitValues = values.slice( triCount * 9 );
		return {
			triangles: triangles.sort(),
			expectedTriangles: expectedTriangles.sort(),
			// distance, indices match getTriangleIndices, |x| and |z| of the hit triangle's first vertex
			hits: [ hitValues[ 0 ], hits[ 1 ], hitValues[ 2 ], hitValues[ 3 ], hitValues[ 4 ], hits[ 5 ], hitValues[ 6 ], hitValues[ 7 ] ],
		};

	};

	// Occurrence, original-triangle and material-group identity over shared index
	// storage, interleaved attributes and a disjoint draw range.
	window.testIdentity = async () => {

		const geometry = new BufferGeometry();
		const positions = [];
		const uvs = [];
		const uv1s = [];
		const indices = [];
		for ( let t = 0; t < 9; t ++ ) {

			const cx = t - 3;
			for ( let k = 0; k < 3; k ++ ) {

				indices.push( positions.length / 3 );
				positions.push( cx + ( k === 1 ? 0.1 : k === 2 ? - 0.1 : 0 ), k === 2 ? 0.1 : - 0.1, 0 );
				uvs.push( cx + k * 0.1, t + k * 0.01 );
				uv1s.push( cx + k * 0.1 + 100, t + k * 0.01 + 100 );

			}

		}

		geometry.setAttribute( 'position', new Float32BufferAttribute( positions, 3 ) );
		geometry.setAttribute( 'uv', new Float32BufferAttribute( uvs, 2 ) );
		geometry.setAttribute( 'uv1', new Float32BufferAttribute( uv1s, 2 ) );
		geometry.setIndex( indices );
		geometry.addGroup( 0, 6, 0 );
		geometry.addGroup( 9, 6, 1 );
		geometry.addGroup( 18, 6, 2 );
		geometry.setDrawRange( 3, 21 );

		const sharedBvh = buildOpticalMeshBVH( geometry, { targetLeafSize: 1 } );
		geometry.boundsTree = sharedBvh;

		const a = new Mesh( geometry );
		a.name = 'identity-a';
		const b = new Mesh( geometry );
		b.name = 'identity-b';
		b.position.x = 20;
		b.scale.x = - 1;
		[ a, b ].forEach( mesh => mesh.updateMatrixWorld( true ) );

		const data = await createOpticalBvhComputeData( [ a, b ], { attributes: { position: 'vec3f', uv: 'vec2f', uv1: 'vec2f' } } );
		await data.update();

		const recordA = data.getObjectInfo( a );
		const recordB = data.getObjectInfo( b );
		const slotToOriginal = Array.from( sharedBvh._indirectBuffer );
		const active = [];
		for ( let t = 0; t < 9; t ++ ) {

			const start = t * 3;
			if ( start < geometry.drawRange.start || start + 3 > geometry.drawRange.start + geometry.drawRange.count ) continue;
			const group = geometry.groups.find( g => start >= g.start && start < g.start + g.count );
			if ( group ) active.push( { triangle: t, materialIndex: group.materialIndex } );

		}

		const rays = [];
		for ( const triangle of [ 1, 3, 6 ] ) {

			rays.push( { x: triangle - 3, mesh: a } );
			rays.push( { x: 20 - ( triangle - 3 ), mesh: b } );

		}
		for ( const triangle of [ 0, 2, 5, 8 ] ) rays.push( { x: triangle - 3, mesh: a, excluded: true } );

		const stride = 15;
		const f = v => v.toFixed( 6 );
		const origins = rays.map( r => `vec3f( ${ f( r.x ) }, 0.0, 5.0 )` ).join( ', ' );
		const bits = await readCompute( output => wgslTagFn`
			fn identity() -> void {
				let origins = array<vec3f, ${ rays.length }>( ${ origins } );
				var ray: ${ rayStruct };
				var hit: ${ rayIntersectionResultStruct };
				for ( var i = 0u; i < ${ rays.length }u; i ++ ) {
					ray.origin = origins[ i ];
					ray.direction = vec3f( 0.0, 0.0, - 1.0 );
					ray.maxDist = 0.0;
					hit.didHit = false;
					let found = ${ data.fns.raycastFirstHit }( ray, &hit );
					${ output }[ i * ${ stride }u + 0u ] = u32( found );
					${ output }[ i * ${ stride }u + 1u ] = bitcast<u32>( select( - 1.0, hit.dist, found ) );
					${ output }[ i * ${ stride }u + 2u ] = select( 0u, hit.objectIndex, found );
					${ output }[ i * ${ stride }u + 3u ] = select( 0u, hit.indices.w, found );
					${ output }[ i * ${ stride }u + 4u ] = select( 0u, hit.indices.x, found );
					${ output }[ i * ${ stride }u + 5u ] = select( 0u, hit.indices.y, found );
					${ output }[ i * ${ stride }u + 6u ] = select( 0u, hit.indices.z, found );
					var uvx: f32;
					var uvy: f32;
					var uv1x: f32;
					var uv1y: f32;
					var indexOffset: u32;
					var attributesOffset: u32;
					var firstUv: f32;
					var firstUv1: f32;
					if ( found ) {
						let record = ${ data.storage.objects }[ hit.objectIndex ];
						let sample = ${ data.fns.sampleTrianglePoint }( hit.barycoord, hit.indices.xyz, record.attributesOffset );
						let vertex = ${ data.fns.getVertex }( hit.indices.x, record.attributesOffset );
						uvx = sample.uv.x;
						uvy = sample.uv.y;
						uv1x = sample.uv1.x;
						uv1y = sample.uv1.y;
						indexOffset = record.indexOffset;
						attributesOffset = record.attributesOffset;
						firstUv = vertex.uv.x;
						firstUv1 = vertex.uv1.x;
					}
					${ output }[ i * ${ stride }u + 7u ] = bitcast<u32>( uvx );
					${ output }[ i * ${ stride }u + 8u ] = bitcast<u32>( uvy );
					${ output }[ i * ${ stride }u + 9u ] = bitcast<u32>( uv1x );
					${ output }[ i * ${ stride }u + 10u ] = bitcast<u32>( uv1y );
					${ output }[ i * ${ stride }u + 11u ] = indexOffset;
					${ output }[ i * ${ stride }u + 12u ] = attributesOffset;
					${ output }[ i * ${ stride }u + 13u ] = bitcast<u32>( firstUv );
					${ output }[ i * ${ stride }u + 14u ] = bitcast<u32>( firstUv1 );
				}
			}
		`(), rays.length * stride );

		const floats = new Float32Array( new Uint32Array( bits ).buffer );
		const uints = new Uint32Array( bits );
		const gpu = rays.map( ( _, i ) => ( {
			hit: uints[ i * stride + 0 ],
			distance: floats[ i * stride + 1 ],
			objectIndex: uints[ i * stride + 2 ],
			slot: uints[ i * stride + 3 ],
			indices: [ uints[ i * stride + 4 ], uints[ i * stride + 5 ], uints[ i * stride + 6 ] ],
			uv: [ floats[ i * stride + 7 ], floats[ i * stride + 8 ] ],
			uv1: [ floats[ i * stride + 9 ], floats[ i * stride + 10 ] ],
			indexOffset: uints[ i * stride + 11 ],
			attributesOffset: uints[ i * stride + 12 ],
			firstUv: floats[ i * stride + 13 ],
			firstUv1: floats[ i * stride + 14 ],
		} ) );

		function brute() {

			return rays.map( ray => {

				const origin = new Vector3( ray.x, 0, 5 );
				const direction = new Vector3( 0, 0, - 1 );
				let best = null;
				for ( const { triangle, materialIndex } of active ) {

					const ids = [ 0, 1, 2 ].map( k => geometry.index.getX( triangle * 3 + k ) );
					const v = ids.map( id => new Vector3().fromBufferAttribute( geometry.attributes.position, id ).applyMatrix4( ray.mesh.matrixWorld ) );
					const e1 = v[ 1 ].clone().sub( v[ 0 ] );
					const e2 = v[ 2 ].clone().sub( v[ 0 ] );
					const p = direction.clone().cross( e2 );
					const det = e1.dot( p );
					if ( Math.abs( det ) < 1e-12 ) continue;
					const inv = 1 / det;
					const tvec = origin.clone().sub( v[ 0 ] );
					const u = tvec.dot( p ) * inv;
					if ( u < 0 || u > 1 ) continue;
					const q = tvec.clone().cross( e1 );
					const w = direction.dot( q ) * inv;
					if ( w < 0 || u + w > 1 ) continue;
					const t = e2.dot( q ) * inv;
					if ( t <= 1e-6 ) continue;
					if ( best === null || t < best.t ) best = { t, u, w, ids, triangle, materialIndex };

				}

				if ( best === null ) return { hit: 0, distance: - 1, objectIndex: 0, triangle: - 1, materialIndex: - 1, indices: [ 0, 0, 0 ], uv: [ 0, 0 ], uv1: [ 0, 0 ], indexOffset: 0, attributesOffset: 0, firstUv: 0, firstUv1: 0 };
				const record = data.getObjectInfo( ray.mesh );
				const weights = [ 1 - best.u - best.w, best.u, best.w ];
				let uvx = 0, uvy = 0, uv1x = 0, uv1y = 0;
				best.ids.forEach( ( id, k ) => {

					uvx += weights[ k ] * geometry.attributes.uv.getX( id );
					uvy += weights[ k ] * geometry.attributes.uv.getY( id );
					uv1x += weights[ k ] * geometry.attributes.uv1.getX( id );
					uv1y += weights[ k ] * geometry.attributes.uv1.getY( id );

				} );
				return {
					hit: 1,
					distance: best.t,
					objectIndex: record.objectIndex,
					triangle: best.triangle,
					materialIndex: best.materialIndex,
					indices: best.ids,
					uv: [ uvx, uvy ],
					uv1: [ uv1x, uv1y ],
					indexOffset: record.indexOffset,
					attributesOffset: record.attributesOffset,
					firstUv: geometry.attributes.uv.getX( best.ids[ 0 ] ),
					firstUv1: geometry.attributes.uv1.getX( best.ids[ 0 ] ),
				};

			} );

		}

		const cpu = brute();
		const mismatches = [];
		gpu.forEach( ( g, i ) => {

			const c = cpu[ i ];
			if ( g.hit !== c.hit ) mismatches.push( `ray ${ i }: hit ${ g.hit } != ${ c.hit }` );
			if ( c.hit === 0 ) return;
			const original = slotToOriginal[ g.slot ];
			if ( g.objectIndex !== c.objectIndex ) mismatches.push( `ray ${ i }: occurrence ${ g.objectIndex } != ${ c.objectIndex }` );
			if ( original !== c.triangle ) mismatches.push( `ray ${ i }: triangle ${ original } != ${ c.triangle }` );
			const group = geometry.groups.find( x => original * 3 >= x.start && original * 3 < x.start + x.count );
			if ( group?.materialIndex !== c.materialIndex ) mismatches.push( `ray ${ i }: material group ${ group?.materialIndex } != ${ c.materialIndex }` );
			if ( g.indices.some( ( id, k ) => id !== c.indices[ k ] ) ) mismatches.push( `ray ${ i }: indices ${ g.indices } != ${ c.indices }` );
			if ( Math.abs( g.distance - c.distance ) > 1e-4 ) mismatches.push( `ray ${ i }: distance ${ g.distance } != ${ c.distance }` );
			if ( Math.abs( g.uv[ 0 ] - c.uv[ 0 ] ) > 1e-3 || Math.abs( g.uv[ 1 ] - c.uv[ 1 ] ) > 1e-3 ) mismatches.push( `ray ${ i }: uv ${ g.uv } != ${ c.uv }` );
			if ( Math.abs( g.uv1[ 0 ] - c.uv1[ 0 ] ) > 1e-3 || Math.abs( g.uv1[ 1 ] - c.uv1[ 1 ] ) > 1e-3 ) mismatches.push( `ray ${ i }: uv1 ${ g.uv1 } != ${ c.uv1 }` );
			if ( g.indexOffset !== c.indexOffset || g.attributesOffset !== c.attributesOffset ) mismatches.push( `ray ${ i }: offsets ${ g.indexOffset },${ g.attributesOffset } != ${ c.indexOffset },${ c.attributesOffset }` );
			if ( g.firstUv !== c.firstUv ) mismatches.push( `ray ${ i }: first uv ${ g.firstUv } != ${ c.firstUv }` );
			if ( g.firstUv1 !== c.firstUv1 ) mismatches.push( `ray ${ i }: first uv1 ${ g.firstUv1 } != ${ c.firstUv1 }` );

		} );

		return {
			layout: data.attributeLayout,
			records: data.getAllObjectInfo().map( info => ( { name: info.object.name, objectIndex: info.objectIndex, group: info.group, indexOffset: info.indexOffset, attributesOffset: info.attributesOffset, primitiveCount: info.primitiveCount } ) ),
			active,
			slotToOriginal,
			gpu,
			cpu,
			mismatches,
			excludedHits: gpu.slice( 6 ).filter( hit => hit.hit !== 0 ).length,
			occurrences: new Set( [ recordA.objectIndex, recordB.objectIndex ] ).size,
		};

	};

	// Two-instance fixture: shared index storage, nonuniform and mirrored
	// transforms, indexed/unindexed geometry, refit and topology rebuild.
	window.testRefitRebuild = async () => {

		function withUv1( geometry ) {

			geometry.clearGroups();
			const uv1 = geometry.attributes.uv.clone();
			uv1.array.forEach( ( v, i, arr ) => arr[ i ] = v + 100 );
			geometry.setAttribute( 'uv1', uv1 );
			geometry.boundsTree = buildOpticalMeshBVH( geometry );
			return geometry;

		}

		const shared = withUv1( new BoxGeometry( 1, 1, 1 ) );

		const a = new Mesh( shared );
		a.position.set( - 1.5, 0, 0 );
		a.scale.set( 2, 1.5, 1 );
		const b = new Mesh( shared );
		b.position.set( 1.5, 0, 0 );
		b.scale.set( - 1, 1, 1 );
		const nonIndexed = withUv1( new BoxGeometry( 0.5, 0.5, 0.5 ).toNonIndexed() );
		const c = new Mesh( nonIndexed );
		c.position.set( 0, 0, - 3 );
		a.name = 'a';
		b.name = 'b';
		c.name = 'c';
		const meshes = [ a, b, c ];
		meshes.forEach( m => m.updateMatrixWorld( true ) );

		const data = await createOpticalBvhComputeData( meshes, { attributes: { position: 'vec3f', uv: 'vec2f', uv1: 'vec2f' } } );
		await data.update();

		const rays = [
			{ origin: [ - 1.5, 0, 5 ], direction: [ 0, 0, - 1 ], maxDist: 0 },
			{ origin: [ 1.5, 0, 5 ], direction: [ 0, 0, - 1 ], maxDist: 0 },
			{ origin: [ 0, 0, 5 ], direction: [ 0, 0, - 1 ], maxDist: 0 },
			{ origin: [ - 1.5, 0, 5 ], direction: [ 0, 0, - 1 ], maxDist: 4.5 },
			{ origin: [ - 1.5, 0, 5 ], direction: [ 0, 0, - 1 ], maxDist: 4.51 },
		];

		function brute() {

			return rays.map( ray => {

				const o = new Vector3( ...ray.origin );
				const d = new Vector3( ...ray.direction ).normalize();
				let best = null;
				for ( const mesh of meshes ) {

					const position = mesh.geometry.attributes.position;
					const index = mesh.geometry.index;
					const count = index ? index.count : position.count;
					for ( let i = 0; i < count; i += 3 ) {

						const tri = i / 3;
						const ids = [ 0, 1, 2 ].map( k => index ? index.getX( i + k ) : i + k );
						const v = ids.map( id => new Vector3().fromBufferAttribute( position, id ).applyMatrix4( mesh.matrixWorld ) );
						const e1 = v[ 1 ].clone().sub( v[ 0 ] );
						const e2 = v[ 2 ].clone().sub( v[ 0 ] );
						const p = d.clone().cross( e2 );
						const det = e1.dot( p );
						if ( Math.abs( det ) < 1e-12 ) continue;
						const inv = 1 / det;
						const tvec = o.clone().sub( v[ 0 ] );
						const u = tvec.dot( p ) * inv;
						if ( u < 0 || u > 1 ) continue;
						const q = tvec.clone().cross( e1 );
						const w = d.dot( q ) * inv;
						if ( w < 0 || u + w > 1 ) continue;
						const t = e2.dot( q ) * inv;
						if ( t <= 1e-6 ) continue;
						if ( ray.maxDist > 0 && t >= ray.maxDist ) continue;
						if ( best === null || t < best.t ) best = { t, u, w, ids, mesh, tri };

					}

				}

				if ( best === null ) return { hit: 0, distance: - 1, name: '', triangle: - 1, indices: [ - 1, - 1, - 1 ], uv1: [ 0, 0 ] };
				const uv1 = best.mesh.geometry.attributes.uv1;
				const weights = [ 1 - best.u - best.w, best.u, best.w ];
				let uvx = 0, uvy = 0;
				best.ids.forEach( ( id, k ) => {

					uvx += weights[ k ] * uv1.getX( id );
					uvy += weights[ k ] * uv1.getY( id );

				} );
				return { hit: 1, distance: best.t, name: best.mesh.name, triangle: best.tri, indices: best.ids.map( id => id ), uv1: [ uvx, uvy ] };

			} );

		}

		async function dispatch() {

			const stride = 9;
			const f = ( v ) => v.toFixed( 6 );
			const origins = rays.map( r => `vec3f( ${ r.origin.map( f ).join( ', ' ) } )` ).join( ', ' );
			const directions = rays.map( r => `vec3f( ${ r.direction.map( f ).join( ', ' ) } )` ).join( ', ' );
			const distances = rays.map( r => f( r.maxDist ) ).join( ', ' );
			const bits = await readCompute( output => wgslTagFn`
				fn fixture() -> void {
					let origins = array<vec3f, ${ rays.length }>( ${ origins } );
					let directions = array<vec3f, ${ rays.length }>( ${ directions } );
					let distances = array<f32, ${ rays.length }>( ${ distances } );
					var ray: ${ rayStruct };
					var hit: ${ rayIntersectionResultStruct };
					var found: bool;
					var uvx: f32;
					var uvy: f32;
					for ( var i = 0u; i < ${ rays.length }u; i ++ ) {
						ray.origin = origins[ i ];
						ray.direction = directions[ i ];
						ray.maxDist = distances[ i ];
						hit.didHit = false;
						found = ${ data.fns.raycastFirstHit }( ray, &hit );
						uvx = 0.0;
						uvy = 0.0;
						if ( found ) {
							let record = ${ data.storage.objects }[ hit.objectIndex ];
							let sample = ${ data.fns.sampleTrianglePoint }( hit.barycoord, hit.indices.xyz, record.attributesOffset );
							uvx = sample.uv1.x;
							uvy = sample.uv1.y;
						}
						${ output }[ i * ${ stride }u + 0u ] = u32( found );
						${ output }[ i * ${ stride }u + 1u ] = bitcast<u32>( select( - 1.0, hit.dist, found ) );
						${ output }[ i * ${ stride }u + 2u ] = select( 0u, hit.objectIndex, found );
						${ output }[ i * ${ stride }u + 3u ] = select( 0u, hit.indices.x, found );
						${ output }[ i * ${ stride }u + 4u ] = select( 0u, hit.indices.y, found );
						${ output }[ i * ${ stride }u + 5u ] = select( 0u, hit.indices.z, found );
						${ output }[ i * ${ stride }u + 6u ] = bitcast<u32>( uvx );
						${ output }[ i * ${ stride }u + 7u ] = bitcast<u32>( uvy );
						${ output }[ i * ${ stride }u + 8u ] = select( 0u, hit.indices.w, found );
					}
				}
			`(), rays.length * stride );
			const floats = new Float32Array( new Uint32Array( bits ).buffer );
			const uints = new Uint32Array( bits );
			const result = rays.map( ( _, i ) => ( {
				hit: uints[ i * stride + 0 ],
				distance: floats[ i * stride + 1 ],
				objectIndex: uints[ i * stride + 2 ],
				slot: uints[ i * stride + 8 ],
				indices: [ uints[ i * stride + 3 ], uints[ i * stride + 4 ], uints[ i * stride + 5 ] ],
				uv1: [ floats[ i * stride + 6 ], floats[ i * stride + 7 ] ],
			} ) );
			return result;

		}

		function compare( gpu, cpu ) {

			const mismatches = [];
			gpu.forEach( ( g, i ) => {

				const c = cpu[ i ];
				if ( g.hit !== c.hit ) mismatches.push( `ray ${ i }: hit ${ g.hit } != ${ c.hit }` );
				if ( c.hit === 1 ) {

					const record = data.getAllObjectInfo()[ g.objectIndex ];
					if ( ! record || record.object.name !== c.name ) mismatches.push( `ray ${ i }: occurrence ${ record?.object.name } != ${ c.name }` );
					const original = record?.object.geometry.boundsTree?._indirectBuffer[ g.slot ];
					if ( original !== c.triangle ) mismatches.push( `ray ${ i }: triangle ${ original } != ${ c.triangle }` );
					if ( Math.abs( g.distance - c.distance ) > 1e-4 ) mismatches.push( `ray ${ i }: distance ${ g.distance } != ${ c.distance }` );
					if ( g.indices.some( ( id, k ) => id !== c.indices[ k ] ) ) mismatches.push( `ray ${ i }: indices ${ g.indices } != ${ c.indices }` );
					if ( Math.abs( g.uv1[ 0 ] - c.uv1[ 0 ] ) > 1e-3 || Math.abs( g.uv1[ 1 ] - c.uv1[ 1 ] ) > 1e-3 ) mismatches.push( `ray ${ i }: uv1 ${ g.uv1 } != ${ c.uv1 }` );

				}

			} );
			return mismatches;

		}

		const first = { gpu: await dispatch(), cpu: brute() };
		first.mismatches = compare( first.gpu, first.cpu );

		// Negative controls: a wrong index mapping and an incorrect endpoint
		// inequality must be detected by the same comparison.
		const wrongMapping = first.gpu.map( hit => ( { ...hit, indices: [ hit.indices[ 0 ] + 1, hit.indices[ 1 ], hit.indices[ 2 ] ] } ) );
		const wrongEndpoint = first.gpu.map( ( hit, i ) => i === 4 ? { ...hit, hit: 0 } : hit );
		const wrongOccurrence = first.gpu.map( ( hit, i ) => i === 0 ? { ...hit, objectIndex: ( hit.objectIndex + 1 ) % data.getAllObjectInfo().length } : hit );
		const wrongTriangle = first.gpu.map( ( hit, i ) => i === 0 ? { ...hit, slot: ( hit.slot + 6 ) % a.geometry.boundsTree._indirectBuffer.length } : hit );
		const negative = {
			wrongMapping: compare( wrongMapping, first.cpu ),
			wrongEndpoint: compare( wrongEndpoint, first.cpu ),
			wrongOccurrence: compare( wrongOccurrence, first.cpu ),
			wrongTriangle: compare( wrongTriangle, first.cpu ),
		};

		b.position.z -= 1;
		b.updateMatrixWorld( true );
		data.updateTransforms();
		const refit = { gpu: await dispatch(), cpu: brute() };
		refit.mismatches = compare( refit.gpu, refit.cpu );

		a.geometry = withUv1( new BoxGeometry( 2.5, 0.4, 1 ) );
		a.updateMatrixWorld( true );
		await data.update();
		const rebuild = { gpu: await dispatch(), cpu: brute() };
		rebuild.mismatches = compare( rebuild.gpu, rebuild.cpu );

		// Controlled stale completion: hold the first update's BVH promise, let the
		// latest update install, then release the stale one. The stale write must drop.
		a.geometry = withUv1( new BoxGeometry( 2.5, 0.4, 0.5 ) );
		a.updateMatrixWorld( true );
		const originalGetBVH = data.getBVH.bind( data );
		let gate = null;
		data.getBVH = ( object, instanceId, range ) => {

			const bvh = originalGetBVH( object, instanceId, range );
			if ( gate ) {

				const held = gate;
				gate = null;
				return held.promise.then( () => bvh );

			}
			return bvh;

		};
		let releaseGate;
		const gatePromise = new Promise( resolve => releaseGate = resolve );
		gate = { promise: gatePromise };
		const stale = data.update();
		a.geometry = withUv1( new BoxGeometry( 2.5, 0.4, 1.5 ) );
		a.updateMatrixWorld( true );
		const latest = data.update();
		await latest;
		const installed = data.storage.geometry.value;
		const during = { gpu: await dispatch(), cpu: brute() };
		during.mismatches = compare( during.gpu, during.cpu );
		releaseGate();
		let staleResolved = false;
		await stale.then( () => staleResolved = true );
		const staleCompletion = {
			resolved: staleResolved,
			during,
			storageUnchanged: data.storage.geometry.value === installed,
		};
		data.getBVH = originalGetBVH;
		const ordered = { gpu: await dispatch(), cpu: brute() };
		ordered.mismatches = compare( ordered.gpu, ordered.cpu );

		const bytes = {
			geometry: data.storage.geometry.value.array.byteLength,
			nodes: data.storage.nodes.value.array.byteLength,
			objects: data.storage.objects.value.array.byteLength,
			attributeStride: data.attributeLayout.stride,
		};

		// Refusal checks against the real device limits and a fixed generation budget.
		const layout = {
			...bytes,
			primitiveCount: data.getAllObjectInfo().reduce( ( total, info ) => total + info.primitiveCount, 0 ),
			nodeCount: bytes.nodes / 64,
		};
		const limits = {
			maxBufferSize: device.limits.maxBufferSize,
			maxStorageBufferBindingSize: device.limits.maxStorageBufferBindingSize,
		};
		const budget = { maxPrimitives: 64, maxNodes: 4096 };
		const limitsCheck = {
			layout,
			limits,
			budget,
			actual: getOpticalBvhRefusal( layout, limits, budget ),
			binding: getOpticalBvhRefusal( { ...layout, geometryBytes: limits.maxStorageBufferBindingSize + 4 }, limits, budget ),
			buffer: getOpticalBvhRefusal( { ...layout, nodesBytes: limits.maxBufferSize + 4 }, limits, budget ),
			generationPrimitives: getOpticalBvhRefusal( layout, limits, { ...budget, maxPrimitives: layout.primitiveCount - 1 } ),
			generationNodes: getOpticalBvhRefusal( layout, limits, { ...budget, maxNodes: layout.nodeCount - 1 } ),
		};

		// Dispose during a pending update: the pending write is dropped and every
		// packed attribute is observed disposing.
		a.geometry = withUv1( new BoxGeometry( 2.5, 0.4, 0.75 ) );
		a.updateMatrixWorld( true );
		const disposalReleased = trackRelease( data );
		const pending = data.update();
		const disposed = data.storage.geometry.value;
		data.dispose();
		let disposalResolved = false;
		await pending.then( () => disposalResolved = true );
		const disposal = {
			resolved: disposalResolved,
			released: disposalReleased.toSorted(),
			storageUnchanged: data.storage.geometry.value === disposed,
		};

		return {
			first,
			refit,
			rebuild,
			ordered,
			staleCompletion,
			negative,
			limits: limitsCheck,
			objects: data.getAllObjectInfo().map( info => ( { name: info.object.name, objectIndex: info.objectIndex, indexOffset: info.indexOffset, attributesOffset: info.attributesOffset, primitiveCount: info.primitiveCount } ) ),
			bytes,
			disposal,
		};

	};

	// Failure paths: a real device loss and an over-depth rebuild refusal.
	// Both must release the packed scratch they allocated.
	window.testFailurePaths = async () => {

		async function allocate( computeRenderer, computeData ) {

			const attribute = new StorageBufferAttribute( 1, 1, Uint32Array );
			const output = storage( attribute, 'uint', 1 );
			const kernel = wgslTagFn`
				fn run() -> void {
					let p = ${ computeData.fns.getVertexPosition }( 0u, ${ computeData.storage.objects }[ 0 ].attributesOffset );
					${ output }[ 0 ] = bitcast<u32>( p.x );
				}
			`().compute( 1 );
			await computeRenderer.computeAsync( kernel );

		}

		// 1 · A completed dispatch, then a real device loss.
		const lossAdapter = await navigator.gpu.requestAdapter();
		const lossDevice = await lossAdapter.requestDevice();
		const lossRenderer = new WebGPURenderer( { device: lossDevice } );
		await lossRenderer.init();
		const lossData = await createOpticalBvhComputeData( new Mesh( new BoxGeometry() ) );
		await lossData.update();
		await allocate( lossRenderer, lossData );
		const lossBytes = bytesOf( lossData );
		const lossReleased = trackRelease( lossData );
		const lost = lossDevice.lost;
		lossDevice.destroy();
		const lostInfo = await lost;
		const lossPending = lossData.update();
		lossData.dispose();
		const lossDisposed = lossData.storage.geometry.value;
		let lossPendingResolved = false;
		await lossPending.then( () => lossPendingResolved = true );
		const lossPendingDropped = lossData.storage.geometry.value === lossDisposed;
		try { lossRenderer.dispose(); } catch { /* device is already lost */ }

		// 2 · A failed over-depth rebuild releases the previous packed scratch.
		const deepData = await createOpticalBvhComputeData( new Mesh( new BoxGeometry() ) );
		await deepData.update();
		const deepBytes = bytesOf( deepData );
		const deepReleased = trackRelease( deepData );

		const deepGeometry = new BufferGeometry();
		const skew = [];
		for ( let i = 0; i < 200; i ++ ) {

			const x = Math.pow( 1.5, i );
			skew.push( x, 0, 0, x + 0.001, 0, 0, x, 0.001, 0 );

		}
		deepGeometry.setAttribute( 'position', new Float32BufferAttribute( skew, 3 ) );
		deepGeometry.boundsTree = new MeshBVH( deepGeometry, { maxDepth: 200, targetLeafSize: 1, indirect: true } );
		deepData.objects[ 0 ].geometry = deepGeometry;
		deepData.objects[ 0 ].updateMatrixWorld( true );

		let depthError = null;
		try {

			await deepData.update();

		} catch ( error ) {

			depthError = String( error?.message ?? error );

		}
		deepData.dispose();

		return {
			deviceLoss: {
				reason: lostInfo.reason,
				message: lostInfo.message,
				bytes: lossBytes,
				released: lossReleased.toSorted(),
				pendingUpdateDropped: lossPendingDropped,
				pendingResolved: lossPendingResolved,
			},
			depth: {
				bytes: deepBytes,
				error: depthError,
				rejected: /depth|stack/i.test( depthError ?? '' ),
				released: deepReleased.toSorted(),
			},
		};

	};

	window.ready = true;

}

init().catch( error => {

	window.initError = error.message;
	console.error( error );

} );
