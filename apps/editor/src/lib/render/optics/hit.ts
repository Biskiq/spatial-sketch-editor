import { Matrix3, Triangle, Vector3, type Ray } from 'three';
import type { Vec3 } from '../atmosphere/types';
import { readCoverage } from '../skylight/surface-coverage';
import { normalized, tuple } from './bounds';
import { surfacePoint, type SurfaceRoot } from './exact-surface';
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
	const { size, values } = attr;
	const out: number[] = [];
	for (let component = 0; component < size; component++)
		out.push(
			0 +
				values[ids[0] * size + component]! * weights[0] +
				values[ids[1] * size + component]! * weights[1] +
				values[ids[2] * size + component]! * weights[2],
		);
	return out;
}

const UV_NAMES = new WeakMap<Attributes, readonly string[]>();
function uvNames(attributes: Attributes): readonly string[] {
	let names = UV_NAMES.get(attributes);
	if (!names) {
		names = Object.keys(attributes).filter((name) => /^uv[0-3]?$/.test(name));
		UV_NAMES.set(attributes, names);
	}
	return names;
}

export function opacityAt(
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

function shadingBasis(
	occurrence: BuiltOccurrence,
	triangle: Triangle,
	normal: Vector3,
	attribute: number[] | null,
): OpticalHit['shading']['basis'] {
	const linear = new Matrix3().setFromMatrix4(occurrence.world);
	const handedness = attribute?.[3];
	if (attribute && handedness !== undefined && Math.abs(Math.abs(handedness) - 1) <= 1e-7) {
		const tangent = new Vector3().fromArray(attribute).applyMatrix3(linear);
		tangent.addScaledVector(normal, -tangent.dot(normal));
		if (normalized(tangent))
			return {
				kind: 'mesh-tangent',
				tangent: tuple(tangent),
				parity: handedness < 0 ? (occurrence.parity === 1 ? -1 : 1) : occurrence.parity,
			};
	}
	const axis = new Vector3().subVectors(triangle.b, triangle.a).applyMatrix3(linear);
	axis.addScaledVector(normal, -axis.dot(normal));
	if (!normalized(axis)) {
		const seed = Math.abs(normal.x) < 0.8 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
		axis.crossVectors(seed, normal).normalize();
	}
	return { kind: 'sampling', axis: tuple(axis) };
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
	// A dielectric face is a medium boundary only on an admitted solid.
	if (material.surface.kind === 'dielectric' && occurrence.solid?.status !== 'qualified')
		return occurrence.solid?.status === 'refused' ? occurrence.solid.reason : 'solid-unadmitted';
	const { attributes } = occurrence.mesh.data;
	const barycentric = triangle.getBarycoord(localPosition, new Vector3());
	const weights = barycentric && tuple(barycentric);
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
	const basis = shadingBasis(
		occurrence,
		triangle,
		shading,
		interpolated(attributes, 'tangent', ids, weights),
	);
	const sourceTriangle = range.primitive.sourceTriangle[face]!;
	const position = tuple(localPosition.clone().applyMatrix4(occurrence.world));
	const m = occurrence.world.elements;
	let error = 1;
	for (let axis = 0; axis < 3; axis++)
		error = Math.max(
			error,
			Math.abs(m[axis]! * localPosition.x) +
				Math.abs(m[axis + 4]! * localPosition.y) +
				Math.abs(m[axis + 8]! * localPosition.z) +
				Math.abs(m[axis + 12]!),
		);
	const uv: Record<string, [number, number]> = {};
	for (const name of uvNames(attributes)) {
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
		localRole: record.localRoles?.[sourceTriangle] ?? null,
		vertices: ids,
		barycentric: weights,
		side: front ? 'front' : 'back',
		receives,
		normal: tuple(normal),
		windingParity: occurrence.parity,
		shading: { normal: tuple(shading), basis },
		uv,
		coverage: { opacity, mip: 0 },
		mediumInterface: material.surface,
	};
}

/**
 * A hit on an occurrence's exact surface. The position is re-projected onto the part it
 * lies on, so its error does not grow with the ray's length or grazing angle. The surface
 * has no vertices; its smooth part is the triangle address.
 */
export function evaluateExactHit(
	occurrence: BuiltOccurrence,
	material: OpticalMaterial,
	ray: Ray,
	{ distance, part }: SurfaceRoot,
	front: boolean,
	receives: boolean,
): OpticalHit | string {
	if (material.surface.kind === 'unsupported') return material.surface.reason;
	if (material.surface.kind === 'dielectric' && occurrence.solid?.status !== 'qualified')
		return occurrence.solid?.status === 'refused' ? occurrence.solid.reason : 'solid-unadmitted';
	const surface = occurrence.exact!;
	const at = surfacePoint(surface, part, tuple(ray.at(distance, new Vector3())));
	if (!at) return 'unqualified-normal';
	const { centre, radius } = surface;
	const extent = surface.kind === 'sphere' ? radius : radius + surface.half;
	const normal = new Vector3().fromArray(at.normal);
	const position: [number, number, number] = [...at.position];
	const shading = front ? normal.clone() : normal.clone().negate();
	const seed = Math.abs(normal.x) < 0.8 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
	const axis = seed.addScaledVector(normal, -seed.dot(normal)).normalize();
	const { record, mesh } = occurrence;
	const { groupIndex, materialIndex } = mesh.ranges[0]!.range;
	return {
		distance,
		position,
		positionError:
			16 * Number.EPSILON * Math.max(1, ...centre.map((c) => Math.abs(c) + 2 * extent)),
		instancePath: record.path,
		identity: record.identity,
		meshRevision: record.mesh,
		sourceTriangle: part,
		groupIndex,
		materialIndex,
		materialId: material.drawableId ?? material.id,
		localRole: record.localRoles?.[0] ?? null,
		vertices: [0, 0, 0],
		barycentric: [1, 0, 0],
		side: front ? 'front' : 'back',
		receives,
		normal: tuple(normal),
		windingParity: occurrence.parity,
		shading: { normal: tuple(shading), basis: { kind: 'sampling', axis: tuple(axis) } },
		uv: {},
		coverage: { opacity: 1, mip: 0 },
		mediumInterface: material.surface,
	};
}
