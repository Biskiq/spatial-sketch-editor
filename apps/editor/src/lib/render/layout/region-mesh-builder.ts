import type { CompiledRegion } from '@portfolio/layout-core/geometry';
import {
	surfaceKey,
	type LayoutGeometrySurfaceRef,
	type LayoutRegionSurfaceRef,
} from '@portfolio/layout-core/plan';
import { BufferGeometry, Float32BufferAttribute, ShapeUtils, Vector2 } from 'three';

type RegionSurface = LayoutRegionSurfaceRef['face'];

/** Triangulate the compiled, outward-wound slab faces and keep their attribution. */
export function buildRegionMeshGeometry(
	region: CompiledRegion,
	origin: readonly [number, number, number] = [0, 0, 0],
): BufferGeometry {
	const geometry = new BufferGeometry();
	const positions: number[] = [];
	const normals: number[] = [];
	const uvs: number[] = [];
	const surfaceByTriangle: RegionSurface[] = [];
	const refsByTriangle: LayoutGeometrySurfaceRef[] = [];
	const physicalSurfaceRoles: string[] = [];
	const defaultFaces = ['top', 'underside', 'edge'] as const;
	const refsByMaterial: LayoutGeometrySurfaceRef[] = defaultFaces.map((face) => ({
		kind: 'region-face',
		regionId: region.regionId,
		face,
	}));
	const slotByKey = new Map(refsByMaterial.map((ref, index) => [surfaceKey(ref), index]));
	for (const { polygon, normal, surface, ref, provenance } of region.faces) {
		const reference =
			ref?.kind === 'room-soffit'
				? refsByMaterial[1]!
				: (ref ?? refsByMaterial[defaultFaces.indexOf(surface)]!);
		const key = surfaceKey(reference);
		let slot = slotByKey.get(key);
		if (slot === undefined) {
			slot = refsByMaterial.length;
			slotByKey.set(key, slot);
			refsByMaterial.push(reference);
		}

		const start = positions.length / 3;
		const triangles =
			surface === 'edge'
				? [
						[0, 1, 2],
						[0, 2, 3],
					]
				: ShapeUtils.triangulateShape(
						polygon.map(([x, , z]) => new Vector2(x - polygon[0]![0], z - polygon[0]![2])),
						[],
					);
		for (const triangle of triangles) {
			const [i, j, k] = triangle as [number, number, number];
			const [a, b, c] = [polygon[i]!, polygon[j]!, polygon[k]!];
			const windingY = (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]);
			const reverse = windingY * normal[1] < 0;
			for (const [x, y, z] of [a, reverse ? c : b, reverse ? b : c]) {
				positions.push(x - origin[0], y - origin[1], z - origin[2]);
				// Region faces are metre charts. Use the compiled world coordinates
				// before the origin subtraction so two rooms' charts agree. The top
				// chart looks down with v along -z; the underside mirrors z so the
				// image reads the same way from below. Edges have no meaningful chart.
				if (surface === 'top') uvs.push(x, -z);
				else if (surface === 'underside') uvs.push(x, z);
				else uvs.push(0, 0);
			}
			normals.push(...normal, ...normal, ...normal);
			surfaceByTriangle.push(surface);
			refsByTriangle.push(reference);
			const edge =
				provenance?.kind === 'void'
					? `void:${provenance.voidId}:${provenance.edge}`
					: provenance
						? `carrier:${provenance.edge}`
						: 'carrier';
			physicalSurfaceRoles.push(
				surface === 'edge'
					? `revision-local:region:${region.regionId}:edge:${edge}:${physicalSurfaceRoles.length}`
					: ref?.kind === 'room-soffit'
						? JSON.stringify(['room-soffit', ref.roomId])
						: key,
			);
		}
		geometry.addGroup(start, positions.length / 3 - start, slot);
	}
	geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
	geometry.setAttribute('normal', new Float32BufferAttribute(normals, 3));
	geometry.setAttribute('uv', new Float32BufferAttribute(uvs, 2));
	geometry.userData.hasCarrierContact = region.hasCarrierContact === true;
	geometry.userData.regionSurfaces = surfaceByTriangle;
	geometry.userData.surfaceRefs = refsByTriangle;
	geometry.userData.physicalSurfaceRoles = physicalSurfaceRoles;
	geometry.userData.materialRefs = refsByMaterial;
	return geometry;
}

export function regionSurfaceOf(
	geometry: BufferGeometry,
	faceIndex: number,
): RegionSurface | undefined {
	return (geometry.userData.regionSurfaces as readonly RegionSurface[] | undefined)?.[faceIndex];
}

export function regionSurfaceReferenceOf(
	geometry: BufferGeometry,
	faceIndex: number,
): LayoutGeometrySurfaceRef | undefined {
	return (geometry.userData.surfaceRefs as readonly LayoutGeometrySurfaceRef[] | undefined)?.[
		faceIndex
	];
}

export function regionMaterialReferences(
	geometry: BufferGeometry,
): readonly LayoutGeometrySurfaceRef[] {
	return geometry.userData.materialRefs as readonly LayoutGeometrySurfaceRef[];
}
