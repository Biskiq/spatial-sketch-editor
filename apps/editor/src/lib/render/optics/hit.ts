import { Matrix3, Triangle, Vector3 } from 'three';
import type { Vec3 } from '../atmosphere/types';
import { readCoverage } from '../skylight/surface-coverage';
import { normalized } from './bounds';
import type { BuiltOccurrence } from './scene';
import type { OpticalHit, OpticalMaterial } from './types';

type Vertices = OpticalHit['vertices'];
type Attributes = BuiltOccurrence['mesh']['data']['attributes'];

function interpolated(
	attributes: Attributes,
	name: string,
	ids: Vertices,
	weights: Vec3,
): number[] | null {
	const attr = attributes[name];
	if (!attr) return null;
	return Array.from({ length: attr.size }, (_, component) =>
		ids.reduce((sum, id, i) => sum + attr.values[id * attr.size + component]! * weights[i]!, 0),
	);
}

function opacityAt(
	material: OpticalMaterial,
	attributes: Attributes,
	ids: Vertices,
	weights: Vec3,
) {
	const coverage = material.coverage;
	if (!coverage) return 1;
	let opacity = coverage.opacity;
	if (coverage.vertex) opacity *= interpolated(attributes, 'color', ids, weights)?.[3] ?? 1;
	for (const texture of [coverage.map, coverage.alpha]) {
		if (!texture) continue;
		const name = texture.channel === 0 ? 'uv' : 'uv' + texture.channel;
		const uv = interpolated(attributes, name, ids, weights);
		if (!uv || uv.length !== 2) return 'unavailable-coverage-uv';
		opacity *= readCoverage(texture, uv[0]!, uv[1]!);
	}
	if (!Number.isFinite(opacity)) return 'invalid-coverage';
	return opacity > coverage.cutoff ? opacity : null;
}

export function evaluateHit(
	occurrence: BuiltOccurrence,
	material: OpticalMaterial,
	range: BuiltOccurrence['mesh']['ranges'][number],
	face: number,
	triangle: Triangle,
	localPosition: Vector3,
	outward: Vector3,
	distance: number,
	front: boolean,
	receives: boolean,
): OpticalHit | null | string {
	if (material.surface.kind === 'unsupported') return material.surface.reason;
	const { attributes } = occurrence.mesh.data;
	const weights = triangle.getBarycoord(localPosition, new Vector3())?.toArray();
	if (
		!weights ||
		!weights.every((weight) => Number.isFinite(weight) && weight >= -1e-7 && weight <= 1 + 1e-7)
	)
		return 'unqualified-barycentric';
	const ids: Vertices = [
		range.primitive.indices[face * 3]!,
		range.primitive.indices[face * 3 + 1]!,
		range.primitive.indices[face * 3 + 2]!,
	];
	const opacity = opacityAt(material, attributes, ids, weights);
	if (typeof opacity !== 'number') return opacity;

	const normal = normalized(outward.applyMatrix3(occurrence.normal));
	if (!normal) return 'unqualified-normal';
	const vertexNormal = interpolated(attributes, 'normal', ids, weights);
	const shading = vertexNormal
		? new Vector3().fromArray(vertexNormal).applyMatrix3(occurrence.normal)
		: normal.clone();
	if (!normalized(shading)) shading.copy(normal);
	if (shading.dot(normal) < 0) shading.negate();
	if (!front) shading.negate();
	const attribute = interpolated(attributes, 'tangent', ids, weights);
	const tangent = attribute
		? new Vector3()
				.fromArray(attribute)
				.applyMatrix3(new Matrix3().setFromMatrix4(occurrence.world))
		: new Vector3()
				.subVectors(triangle.b, triangle.a)
				.applyMatrix3(new Matrix3().setFromMatrix4(occurrence.world));
	tangent.addScaledVector(shading, -tangent.dot(shading));
	if (!normalized(tangent)) {
		const up = new Vector3(Math.abs(shading.x) < 0.8 ? 1 : 0, Math.abs(shading.x) < 0.8 ? 0 : 1, 0);
		tangent.crossVectors(up, shading).normalize();
	}
	const sourceTriangle = range.primitive.sourceTriangle[face]!;
	const position = localPosition.clone().applyMatrix4(occurrence.world).toArray();
	const m = occurrence.world.elements;
	const error = Math.max(
		1,
		...[0, 1, 2].map(
			(axis) =>
				Math.abs(m[axis]! * localPosition.x) +
				Math.abs(m[axis + 4]! * localPosition.y) +
				Math.abs(m[axis + 8]! * localPosition.z) +
				Math.abs(m[axis + 12]!),
		),
	);
	const uv: Record<string, [number, number]> = {};
	for (const name of Object.keys(attributes)) {
		if (!/^uv[0-3]?$/.test(name)) continue;
		const coords = interpolated(attributes, name, ids, weights);
		if (coords?.length === 2) uv[name] = [coords[0]!, coords[1]!];
	}
	const { record } = occurrence;
	return {
		distance,
		position,
		positionError: 16 * Number.EPSILON * error,
		instancePath: record.path,
		identity: record.identity,
		meshRevision: record.mesh,
		sourceTriangle,
		groupIndex: range.range.groupIndex,
		materialIndex: range.range.materialIndex,
		materialId: material.drawableId ?? material.id,
		role: record.roles?.[sourceTriangle] ?? null,
		vertices: ids,
		barycentric: weights,
		side: front ? 'front' : 'back',
		receives,
		normal: normal.toArray(),
		windingParity: occurrence.parity,
		shading: {
			normal: shading.toArray(),
			tangent: tangent.toArray(),
			tangentParity:
				(attribute?.[3] ?? 1) < 0 ? (occurrence.parity === 1 ? -1 : 1) : occurrence.parity,
		},
		uv,
		coverage: { opacity, mip: 0 },
		mediumInterface: material.surface,
	};
}
