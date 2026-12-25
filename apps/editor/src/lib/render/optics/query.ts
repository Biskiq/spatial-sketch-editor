import { BackSide, Box3, FrontSide, Matrix3, Ray, Triangle, Vector3 } from 'three';
import type { Vec3 } from '../atmosphere/types';
import { boxEntry, normalized, tuple } from './bounds';
import { intersectSurface } from './exact-surface';
import { evaluateHit, evaluateExactHit } from './hit';
import type { OpticalScene } from './scene';
import { castTriangles } from './triangle-cast';
import { dielectricFresnel, sheetTransmissionLinear } from '../optical/sheet-optics';
import { mediumIndex, type SolidMedium } from '../optical/solid-medium';
import { LAMBDA_MAX_NM, LAMBDA_MIN_NM, basis, projection, upsample } from '../transport/spectrum';
import {
	uncertainty,
	type DielectricPolicy,
	type DielectricQueryInfo,
	type OpticalHit,
	type Query,
	type QueryResult,
	type QueryWork,
	type RayInput,
} from './types';

const MAX_TESTS = 262_144;
const MAX_HITS = 4_096;
const MAX_OFFSET = 1e-6;
const ZERO: Vec3 = [0, 0, 0];
const ONE: Vec3 = [1, 1, 1];
const vec3 = (at: (axis: number) => number): Vec3 => [at(0), at(1), at(2)];
const tolerance = (t: number) => 32 * Number.EPSILON * Math.max(1, Math.abs(t));
const finite = (v: Vec3) => Number.isFinite(v[0]) && Number.isFinite(v[1]) && Number.isFinite(v[2]);
const comparePath = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function makeRay(input: RayInput, endpoint: Vec3 | undefined) {
	const origin = new Vector3().fromArray(input.origin);
	const direction = normalized(new Vector3().fromArray(input.direction));
	if (!direction || !finite(input.origin)) return null;
	if (input.from) {
		const { position, normal, positionError } = input.from;
		const n = new Vector3().fromArray(normal);
		if (
			!finite(position) ||
			!finite(normal) ||
			Math.abs(n.lengthSq() - 1) > 1e-6 ||
			positionError < 0 ||
			!Number.isFinite(positionError) ||
			2 * positionError > MAX_OFFSET ||
			!origin.equals(new Vector3().fromArray(position))
		)
			return null;
		origin.addScaledVector(n, (n.dot(direction) < 0 ? -2 : 2) * positionError);
	}
	let far = input.far ?? Infinity;
	if (endpoint) {
		const delta = new Vector3().fromArray(endpoint).sub(origin);
		if (delta.dot(direction) <= 0) return null;
		far = Math.hypot(delta.x, delta.y, delta.z);
		if (!normalized(delta)) return null;
		direction.copy(delta);
	}
	const near = input.near ?? 0;
	if (!Number.isFinite(near) || near < 0 || !(far > near)) return null;
	return { ray: new Ray(origin, direction), near, far };
}

type Candidate = OpticalHit | { distance: number; reason: string };

function collect(
	scene: OpticalScene,
	ray: Ray,
	near: number,
	far: number,
	nearest: boolean,
	blockBackfaces: boolean,
	limit: number,
	work: QueryWork,
	ignoreRefusedDielectrics = false,
) {
	let stop = far;
	let exhausted = false;
	const candidates: Candidate[] = [];
	const bound = () => Math.min(far, stop + tolerance(stop));
	const add = (hit: Candidate) => {
		candidates.push(hit);
		if (nearest || ('mediumInterface' in hit && hit.mediumInterface.kind === 'opaque'))
			stop = Math.min(stop, hit.distance);
		if (candidates.length >= MAX_HITS) exhausted = true;
	};
	const point = new Vector3();
	const outward = new Vector3();
	const localBox = new Box3();
	const triangle = new Triangle();
	const worldOrigin = tuple(ray.origin);
	const worldDirection = tuple(ray.direction);
	const local = new Ray();
	const { origin, direction } = local;
	const linear = new Matrix3();
	work.tlasNodes = scene.index.cast(ray, near, bound, (path) => {
		work.occurrences++;
		const occurrence = scene.occurrences.get(path)!;
		if (occurrence.exact) {
			const material = occurrence.materials[occurrence.mesh.ranges[0]!.range.materialIndex];
			if (!material) return false;
			if (work.triangles >= limit) {
				exhausted = true;
				return true;
			}
			work.triangles++;
			const roots = intersectSurface(worldOrigin, worldDirection, occurrence.exact);
			for (const [root, { distance, part }] of (roots ?? []).entries()) {
				const front = root === 0;
				const receives = front ? material.side !== BackSide : material.side !== FrontSide;
				if (!receives && !material.blockBothSides && !blockBackfaces) continue;
				if (distance < near || distance >= far || distance > bound()) continue;
				if (
					ignoreRefusedDielectrics &&
					material.surface.kind === 'dielectric' &&
					occurrence.solid?.status !== 'qualified'
				)
					continue;
				const hit = evaluateExactHit(
					occurrence,
					material,
					ray,
					{ distance, part },
					front,
					receives,
				);
				add(typeof hit === 'string' ? { distance, reason: hit } : hit);
				if (exhausted) return true;
			}
			return false;
		}
		direction.copy(ray.direction).applyMatrix3(linear.setFromMatrix4(occurrence.inverse));
		const scale = Math.hypot(direction.x, direction.y, direction.z);
		origin.copy(ray.origin).applyMatrix4(occurrence.inverse);
		if (
			!(scale > 0 && Number.isFinite(scale)) ||
			!finite(tuple(origin)) ||
			!Number.isFinite(near * scale) ||
			(Number.isFinite(far) && !Number.isFinite(far * scale))
		) {
			add({ distance: near, reason: 'unqualified-local-ray' });
			return exhausted;
		}
		direction.divideScalar(scale);
		const entry = (box: Box3) => boxEntry(box, local, near * scale, bound() * scale);
		for (const range of occurrence.mesh.ranges) {
			const material = occurrence.materials[range.range.materialIndex];
			if (!material) continue;
			exhausted = castTriangles(
				range.tree,
				local,
				near * scale,
				() => bound() * scale,
				limit,
				work,
				triangle,
				(face) => {
					triangle.getNormal(outward);
					if (!(outward.lengthSq() > 0)) return false; // zero raster area
					const dot = outward.dot(local.direction);
					const front = dot < 0;
					const receives = front ? material.side !== BackSide : material.side !== FrontSide;
					if (!receives && !material.blockBothSides && !blockBackfaces && dot !== 0) return false;
					const at = local.intersectTriangle(triangle.a, triangle.b, triangle.c, false, point);
					if (!at) {
						if (
							Math.abs(dot) <= 16 * Number.EPSILON &&
							Math.abs(outward.dot(point.subVectors(origin, triangle.a))) <=
								tolerance(origin.length())
						) {
							localBox
								.makeEmpty()
								.expandByPoint(triangle.a)
								.expandByPoint(triangle.b)
								.expandByPoint(triangle.c);
							const first = entry(localBox) / scale;
							if (first < far) add({ distance: first, reason: 'grazing-coplanar-ray' });
						}
						return exhausted;
					}
					const distance =
						((point.x - origin.x) * direction.x +
							(point.y - origin.y) * direction.y +
							(point.z - origin.z) * direction.z) /
						scale;
					if (!Number.isFinite(distance)) {
						add({ distance: near, reason: 'invalid-intersection' });
						return exhausted;
					}
					if (distance < near || distance >= far || distance > bound()) return false;
					if (
						ignoreRefusedDielectrics &&
						material.surface.kind === 'dielectric' &&
						occurrence.solid?.status !== 'qualified'
					)
						return exhausted;
					const hit = evaluateHit(
						occurrence,
						material,
						range,
						face,
						triangle,
						point,
						outward,
						distance,
						front,
						receives,
					);
					if (hit !== null) add(typeof hit === 'string' ? { distance, reason: hit } : hit);
					return exhausted;
				},
			);
			if (exhausted) return true;
		}
		return false;
	});
	return exhausted ? null : candidates.sort((a, b) => a.distance - b.distance);
}

function order(a: OpticalHit, b: OpticalHit) {
	const opaque = (hit: OpticalHit) => Number(hit.mediumInterface.kind === 'opaque');
	return (
		opaque(b) - opaque(a) ||
		comparePath(a.instancePath, b.instancePath) ||
		a.groupIndex - b.groupIndex ||
		a.sourceTriangle - b.sourceTriangle
	);
}

/**
 * One thin-sheet crossing's attenuation, at the segment's actual incidence.
 *
 * The producer stores the pane's linear colour filter; the query evaluates the
 * same `T_sheet` model the renderer draws, from the hit's own oriented normal.
 * A constant `transmission` (a homogeneous sheet) is used unchanged.
 */
function sheetAttenuation(hit: OpticalHit, direction: Vector3): readonly [number, number, number] {
	const face = hit.mediumInterface;
	if (face.kind !== 'thin-sheet') return [1, 1, 1];
	if (face.sheetColour === undefined) return face.transmission;
	const cosine = Math.abs(
		direction.x * hit.normal[0] + direction.y * hit.normal[1] + direction.z * hit.normal[2],
	);
	return sheetTransmissionLinear(Math.min(1, cosine), face.sheetColour);
}

function sameSheetFace(a: OpticalHit, b: OpticalHit) {
	return (
		a.sourceTriangle === b.sourceTriangle ||
		(a.vertices.filter((vertex) => b.vertices.includes(vertex)).length >= 2 &&
			a.barycentric.some((w) => Math.abs(w) <= 1e-7) &&
			b.barycentric.some((w) => Math.abs(w) <= 1e-7))
	);
}

/** The dielectric medium of a boundary hit, or null for any other interface. */
function dielectricMedium(hit: OpticalHit): SolidMedium | null {
	const face = hit.mediumInterface;
	return face.kind === 'dielectric' ? face.medium : null;
}

/**
 * Stable revision tag of one blocking caster: occurrence, material and medium.
 * Any edit to the caster's medium changes the tag and the scene dielectric key,
 * so a retained G4-owned zero can never outlive the caster that produced it.
 */
export function casterRevision(hit: OpticalHit): string {
	const medium = dielectricMedium(hit);
	if (hit.mediumInterface.kind === 'thin-sheet') {
		const face = hit.mediumInterface;
		return `${hit.instancePath}|${hit.materialId}|rough-sheet:${face.roughness ?? 0}`;
	}
	return `${hit.instancePath}|${hit.materialId}|${medium?.key ?? ''}`;
}

/** A qualified chord medium has positive reference distance and valid values. */
function validMedium(medium: SolidMedium): boolean {
	return (
		Number.isFinite(medium.distance) &&
		medium.distance > 0 &&
		medium.transmittance.every((t) => Number.isFinite(t) && t >= 0 && t <= 1) &&
		Number.isFinite(mediumIndex(medium)) &&
		mediumIndex(medium) > 0 &&
		Number.isFinite(medium.roughness) &&
		medium.roughness >= 0
	);
}

/** Beer–Lambert absorption of the active medium over one straight length. */
function absorbMedium(
	transmission: [number, number, number],
	medium: SolidMedium | undefined,
	length: number,
) {
	if (!medium || !(length > 0)) return;
	for (let k = 0; k < 3; k++) {
		const t = medium.transmittance[k]!;
		if (t >= 1) continue;
		if (t <= 0) {
			transmission[k] = 0;
			continue;
		}
		transmission[k]! *= Math.pow(t, length / medium.distance);
	}
}

/** Composite 8-point Gauss–Legendre nodes over the pinned basis knots. */
const CHORD_SPECTRAL_PANELS = [380, 480, 510, 570, 600, 780] as const;
const GL8_NODES = [
	-0.9602898564975363, -0.7966664774136267, -0.525532409916329, -0.1834346424956498,
	0.1834346424956498, 0.525532409916329, 0.7966664774136267, 0.9602898564975363,
] as const;
const GL8_WEIGHTS = [
	0.1012285362903763, 0.2223810344533745, 0.3137066458778873, 0.362683783378362, 0.362683783378362,
	0.3137066458778873, 0.2223810344533745, 0.1012285362903763,
] as const;
const CHORD_SPECTRAL_NODES: readonly { wavelengthNm: number; weightNm: number }[] = (() => {
	const out: { wavelengthNm: number; weightNm: number }[] = [];
	for (let i = 0; i < CHORD_SPECTRAL_PANELS.length - 1; i++) {
		const left = CHORD_SPECTRAL_PANELS[i]!;
		const right = CHORD_SPECTRAL_PANELS[i + 1]!;
		const center = 0.5 * (left + right);
		const half = 0.5 * (right - left);
		for (let j = 0; j < GL8_NODES.length; j++) {
			out.push({
				wavelengthNm: center + half * GL8_NODES[j]!,
				weightNm: half * GL8_WEIGHTS[j]!,
			});
		}
	}
	return out;
})();
/** Quadrature weight × basis × dual of each lane at each node, normalized per lane. */
const CHORD_LANE_WEIGHTS: readonly Vec3[] = (() => {
	const raw = CHORD_SPECTRAL_NODES.map((node) => {
		const b = basis(node.wavelengthNm);
		const w = projection(node.wavelengthNm);
		return vec3((k) => node.weightNm * b[k]! * w[k]!);
	});
	const norm = vec3((k) => raw.reduce((sum, lane) => sum + lane[k]!, 0));
	return raw.map((lane) => vec3((k) => (norm[k]! > 0 ? lane[k]! / norm[k]! : 0)));
})();
const CHORD_NODE_WAVELENGTHS: readonly number[] = CHORD_SPECTRAL_NODES.map(
	(node) => node.wavelengthNm,
);

type ChordModel = {
	readonly index: (medium: SolidMedium) => number;
	readonly absorb: (
		transmission: [number, number, number],
		medium: SolidMedium | undefined,
		length: number,
	) => void;
	readonly sheet: (hit: OpticalHit, direction: Vector3) => readonly [number, number, number];
	readonly extinction: (
		transmission: [number, number, number],
		extinction: Vec3,
		distance: number,
	) => [number, number, number];
};

const RGB_CHORD_MODEL: ChordModel = {
	index: (medium) => mediumIndex(medium),
	absorb: absorbMedium,
	sheet: sheetAttenuation,
	extinction: (transmission, extinction, distance) =>
		transmission.map(
			(value, k) => value * (extinction[k] === 0 ? 1 : Math.exp(-extinction[k]! * distance)),
		) as [number, number, number],
};

function spectralChordModel(wavelengthNm: number): ChordModel {
	const lambdaUm = wavelengthNm / 1000;
	return {
		index: (medium) => mediumIndex(medium, lambdaUm),
		absorb: (transmission, medium, length) => {
			if (!medium || !(length > 0)) return;
			const t = upsample(medium.transmittance, wavelengthNm);
			const factor = t >= 1 ? 1 : t <= 0 ? 0 : Math.pow(t, length / medium.distance);
			transmission[0] *= factor;
			transmission[1] *= factor;
			transmission[2] *= factor;
		},
		sheet: (hit, direction) => {
			const value = upsample(sheetAttenuation(hit, direction), wavelengthNm);
			return [value, value, value];
		},
		extinction: (transmission, extinction, distance) => {
			const sigma = upsample(extinction, wavelengthNm);
			const factor = sigma === 0 ? 1 : Math.exp(-sigma * distance);
			return [transmission[0] * factor, transmission[1] * factor, transmission[2] * factor];
		},
	};
}

const dispersive = ({ refraction }: SolidMedium) =>
	refraction.kind !== 'constant' && refraction.b !== 0;

/**
 * Chord transmittance at every node. The path depends on wavelength only through the index, so
 * without a dispersive medium one trace yields them all: its Fresnel factor is common, and each
 * coloured factor is kept as the RGB value it is upsampled from. Dispersion needs a trace a node.
 */
function chordNodeTransmissions(
	trace: (model: ChordModel) => ReturnType<typeof traceChordModel>,
):
	| { readonly values: readonly number[] }
	| { readonly failed: ReturnType<typeof traceChordModel> } {
	let disperses = false;
	const powers: { readonly rgb: Vec3; readonly exponent: number }[] = [];
	const sheets: Vec3[] = [];
	const haze = { extinction: ZERO, distance: 0 };
	const traced = trace({
		index: (medium) => {
			disperses ||= dispersive(medium);
			return mediumIndex(medium);
		},
		absorb: (_, medium, length) => {
			if (medium && length > 0)
				powers.push({ rgb: medium.transmittance, exponent: length / medium.distance });
		},
		sheet: (hit, direction) => {
			sheets.push(sheetAttenuation(hit, direction));
			return ONE;
		},
		extinction: (transmission, extinction, distance) => {
			Object.assign(haze, { extinction, distance });
			return transmission;
		},
	});
	if (traced.status === 'uncertain') return { failed: traced };
	if (disperses) {
		const values: number[] = [];
		for (const wavelengthNm of CHORD_NODE_WAVELENGTHS) {
			const node = trace(spectralChordModel(wavelengthNm));
			if (node.status === 'uncertain') return { failed: node };
			values.push(node.transmission[0]!);
		}
		return { values };
	}
	const { extinction, distance } = haze;
	const fogged = extinction.some((value) => value > 0);
	return {
		values: CHORD_NODE_WAVELENGTHS.map((wavelengthNm) => {
			let value = traced.transmission[0]!;
			for (const { rgb, exponent } of powers) {
				const t = upsample(rgb, wavelengthNm);
				value *= t >= 1 ? 1 : t <= 0 ? 0 : Math.pow(t, exponent);
			}
			for (const rgb of sheets) value *= upsample(rgb, wavelengthNm);
			return fogged ? value * Math.exp(-upsample(extinction, wavelengthNm) * distance) : value;
		}),
	};
}

type ChordFrame = {
	path: string;
	medium: SolidMedium;
	/** Unit propagation direction inside this medium (Snell-refracted at entry). */
	direction: Vector3;
	/** Point where the current segment inside this medium began. */
	position: Vector3;
};

/** Normal-facing-incident-side helper for Snell refraction and incidence cosine. */
function incidentNormal(direction: Vector3, normal: readonly number[], target = new Vector3()) {
	target.set(normal[0]!, normal[1]!, normal[2]!);
	if (target.dot(direction) > 0) target.negate();
	return target;
}

/**
 * Refract `direction` through an interface whose normal faces the incoming side.
 * Returns null on total internal reflection. The returned vector is unit length
 * inside the next medium and preserves the incident tangential component scaled
 * by n1/n2.
 */
function refractDirection(
	direction: Vector3,
	normal: Vector3,
	n1: number,
	n2: number,
): Vector3 | null {
	const cosIncident = Math.max(0, -direction.dot(normal));
	const eta = n1 / n2;
	const sin2Transmitted = eta * eta * Math.max(0, 1 - cosIncident * cosIncident);
	if (!(sin2Transmitted < 1)) return null;
	const cosTransmitted = Math.sqrt(1 - sin2Transmitted);
	const out = direction
		.clone()
		.multiplyScalar(eta)
		.addScaledVector(normal, eta * cosIncident - cosTransmitted);
	if (!(out.lengthSq() > 0) || !finite(tuple(out))) return null;
	return out.normalize();
}

/**
 * Length along unit `direction` inside a medium from `from` to the plane through
 * `point` with normal `normal`. This is the Snell-refracted segment length
 * `d / cosθ_t` for a planar interface pair.
 */
function refractedSegmentLength(
	from: Vector3,
	direction: Vector3,
	point: readonly number[],
	normal: readonly number[],
): number {
	const n = incidentNormal(direction, normal);
	const cos = Math.abs(direction.dot(n));
	if (!(cos > 1e-12)) return Number.NaN;
	const delta = new Vector3(point[0]! - from.x, point[1]! - from.y, point[2]! - from.z);
	return Math.abs(delta.dot(n)) / cos;
}

type PreparedRay = { readonly ray: Ray; readonly near: number; readonly far: number };

function traceChordModel(
	query: Extract<Query, { kind: 'incident' | 'segment' }>,
	prepared: PreparedRay,
	candidates: readonly Candidate[],
	work: QueryWork,
	model: ChordModel,
):
	| Extract<QueryResult, { status: 'incident' | 'segment' }>
	| { status: 'uncertain'; reason: string; work: QueryWork } {
	const { ray, near, far } = prepared;
	const extinction = query.extinction ?? ZERO;
	const transmission: [number, number, number] = [1, 1, 1];
	let terminal: OpticalHit | null = null;
	let cursor = 0;
	const stack: ChordFrame[] = [];
	let directionInMedium = ray.direction.clone();
	let lastDistance = near;
	let crossings = 0;
	const media: string[] = [];
	let tir = false;
	let g4Owned = false;
	let g4Caster: string | null = null;
	const info = (): DielectricQueryInfo | undefined =>
		crossings === 0 && !g4Owned
			? undefined
			: {
					policy: 'chord',
					crossings,
					media,
					g4Owned,
					caster: g4Caster,
					tir,
				};
	const fail = (reason: string) => ({ status: 'uncertain' as const, reason, work });
	while (cursor < candidates.length) {
		const distance = candidates[cursor]!.distance;
		const coincident: OpticalHit[] = [];
		while (
			cursor < candidates.length &&
			candidates[cursor]!.distance <= distance + tolerance(distance)
		) {
			const candidate = candidates[cursor++]!;
			if ('reason' in candidate) return fail(candidate.reason);
			coincident.push(candidate);
		}
		coincident.sort(order);
		const first = coincident[0]!;
		if (first.mediumInterface.kind === 'opaque') {
			terminal = first;
			const top = stack[stack.length - 1];
			if (top) {
				const length = refractedSegmentLength(
					top.position,
					top.direction,
					first.position,
					first.normal,
				);
				model.absorb(
					transmission,
					top.medium,
					Number.isFinite(length)
						? Math.max(0, length)
						: Math.max(0, first.distance - lastDistance),
				);
			}
			break;
		}
		const dielectricHits = coincident.filter((hit) => hit.mediumInterface.kind === 'dielectric');
		if (dielectricHits.length) {
			if (coincident.some((hit) => hit.mediumInterface.kind === 'thin-sheet'))
				return fail('ambiguous-coincident-dielectric');
			const faces = new Map<string, OpticalHit>();
			for (const hit of dielectricHits) {
				const prior = faces.get(hit.instancePath);
				if (prior) {
					if (!sameSheetFace(prior, hit)) return fail('ambiguous-coincident-dielectric');
					continue;
				}
				faces.set(hit.instancePath, hit);
			}
			const ordered = orderCoincidentDielectricHits(
				[...faces.values()],
				stack.map((frame) => frame.path),
			);
			for (const hit of ordered) {
				const medium = dielectricMedium(hit)!;
				if (!validMedium(medium)) return fail('chord-invalid-medium');
				if (hit.side === 'front') {
					const currentTop = stack[stack.length - 1];
					if (currentTop) {
						const length = refractedSegmentLength(
							currentTop.position,
							currentTop.direction,
							hit.position,
							hit.normal,
						);
						model.absorb(
							transmission,
							currentTop.medium,
							Number.isFinite(length) ? Math.max(0, length) : Math.max(0, distance - lastDistance),
						);
					}
					const n1 = currentTop ? model.index(currentTop.medium) : 1;
					const n2 = model.index(medium);
					const nNorm = incidentNormal(directionInMedium, hit.normal);
					const cosine = Math.min(1, Math.max(0, -directionInMedium.dot(nNorm)));
					const reflectance = dielectricFresnel(cosine, n1, n2);
					if (!Number.isFinite(reflectance)) return fail('chord-invalid-fresnel');
					const factor = 1 - reflectance;
					if (factor <= 0) tir = true;
					for (let k = 0; k < 3; k++) transmission[k]! *= Math.max(0, factor);
					const incoming = stack.length ? currentTop!.direction : directionInMedium;
					const refracted = refractDirection(incoming, nNorm, n1, n2);
					const insideDirection = refracted ?? incoming.clone();
					stack.push({
						path: hit.instancePath,
						medium,
						direction: insideDirection,
						position: new Vector3().fromArray(hit.position),
					});
					directionInMedium = insideDirection;
					crossings++;
					media.push(`${hit.instancePath}#${medium.key}`);
				} else {
					const top = stack[stack.length - 1];
					if (!top || top.path !== hit.instancePath) return fail('chord-stack-mismatch');
					const length = refractedSegmentLength(
						top.position,
						top.direction,
						hit.position,
						hit.normal,
					);
					model.absorb(
						transmission,
						top.medium,
						Number.isFinite(length) ? Math.max(0, length) : Math.max(0, distance - lastDistance),
					);
					const outer = stack[stack.length - 2]?.medium;
					const n1 = model.index(top.medium);
					const n2 = outer ? model.index(outer) : 1;
					const nNorm = incidentNormal(top.direction, hit.normal);
					const cosine = Math.min(1, Math.max(0, -top.direction.dot(nNorm)));
					const reflectance = dielectricFresnel(cosine, n1, n2);
					if (!Number.isFinite(reflectance)) return fail('chord-invalid-fresnel');
					const factor = 1 - reflectance;
					if (factor <= 0) tir = true;
					for (let k = 0; k < 3; k++) transmission[k]! *= Math.max(0, factor);
					const refractedOut = refractDirection(top.direction, nNorm, n1, n2);
					stack.pop();
					const outerFrame = stack[stack.length - 1];
					const outgoing = refractedOut ?? top.direction.clone();
					if (outerFrame) {
						outerFrame.position.copy(new Vector3().fromArray(hit.position));
						outerFrame.direction.copy(outgoing);
					}
					directionInMedium = outgoing;
					crossings++;
				}
			}
			lastDistance = distance;
			continue;
		}
		const seen = new Map<string, OpticalHit>();
		for (const hit of coincident) {
			if (hit.mediumInterface.kind !== 'thin-sheet') continue;
			const key = JSON.stringify([hit.instancePath, hit.materialId]);
			const previous = seen.get(key);
			if (previous) {
				if (!sameSheetFace(previous, hit)) return fail('ambiguous-coincident-sheet');
				continue;
			}
			seen.set(key, hit);
			if ((hit.mediumInterface.roughness ?? 0) > 0) {
				return {
					status: query.kind,
					confidence: 'qualified',
					termination: 'surface',
					hit,
					transmission: ZERO,
					dielectric: {
						policy: 'chord',
						crossings: 1,
						media: [`${hit.instancePath}#rough-sheet:${hit.mediumInterface.roughness}`],
						g4Owned: true,
						caster: casterRevision(hit),
						tir: false,
					},
					work,
				};
			}
			const attenuation = model.sheet(hit, ray.direction);
			for (let k = 0; k < 3; k++) transmission[k]! *= attenuation[k]!;
		}
	}
	const distance = terminal ? terminal.distance : far;
	if (terminal) {
		// Absorption was already applied when the opaque terminal was reached.
	} else if (stack.length) {
		if (!Number.isFinite(far)) return fail('chord-unclosed-medium');
		const top = stack[stack.length - 1]!;
		const end = prepared.ray.origin.clone().addScaledVector(ray.direction, far);
		const projected = Math.abs(end.clone().sub(top.position).dot(top.direction));
		model.absorb(
			transmission,
			top.medium,
			Number.isFinite(projected) ? Math.max(0, projected) : Math.max(0, far - lastDistance),
		);
	}
	if (!Number.isFinite(distance) && extinction.some((value) => value > 0))
		return fail('unbounded-homogeneous-medium');
	const attenuated = model.extinction(transmission, extinction, Math.max(0, distance - near));
	const finalTransmission = terminal && query.kind === 'segment' ? ZERO : attenuated;
	const dielectric = info();
	return {
		status: query.kind,
		confidence: 'qualified',
		termination: terminal
			? 'surface'
			: query.kind === 'segment' || Number.isFinite(far)
				? 'endpoint'
				: 'environment',
		hit: terminal,
		transmission: finalTransmission,
		...(dielectric ? { dielectric } : {}),
		work,
	};
}

function resolveSpectralChord(
	query: Extract<Query, { kind: 'incident' | 'segment' }>,
	prepared: PreparedRay,
	candidates: readonly Candidate[],
	work: QueryWork,
): QueryResult | null {
	const requested = query.spectral;
	if (!requested || query.dielectrics !== 'chord') return null;
	if (requested.kind === 'monochromatic') {
		if (
			!Number.isFinite(requested.wavelengthNm) ||
			requested.wavelengthNm < LAMBDA_MIN_NM ||
			requested.wavelengthNm > LAMBDA_MAX_NM
		)
			return uncertainty('invalid-spectral-wavelength', work);
		const traced = traceChordModel(
			query,
			prepared,
			candidates,
			work,
			spectralChordModel(requested.wavelengthNm),
		);
		if (traced.status === 'uncertain') return traced;
		const value = traced.transmission[0]!;
		return {
			...traced,
			transmission: [value, value, value],
			...(traced.dielectric
				? {
						dielectric: {
							...traced.dielectric,
							spectral: {
								kind: 'monochromatic' as const,
								wavelengthNm: requested.wavelengthNm,
								transmission: value,
							},
						},
					}
				: {}),
		};
	}
	const ordinary = traceChordModel(query, prepared, candidates, work, RGB_CHORD_MODEL);
	if (ordinary.status === 'uncertain') return ordinary;
	const ordinaryInfo = ordinary.dielectric;
	if (!ordinaryInfo || ordinaryInfo.policy !== 'chord') return ordinary;
	let nodeTransmissions: readonly number[];
	if (ordinaryInfo.g4Owned) {
		nodeTransmissions = CHORD_SPECTRAL_NODES.map(() => 0);
	} else {
		const nodes = chordNodeTransmissions((model) =>
			traceChordModel(query, prepared, candidates, work, model),
		);
		if ('failed' in nodes) return nodes.failed;
		nodeTransmissions = nodes.values;
	}
	const laneWeights: [number, number, number] = [0, 0, 0];
	let scalar = 0;
	for (let i = 0; i < CHORD_SPECTRAL_NODES.length; i++) {
		const t = nodeTransmissions[i]!;
		scalar += CHORD_SPECTRAL_NODES[i]!.weightNm * t;
		for (let k = 0; k < 3; k++) laneWeights[k]! += CHORD_LANE_WEIGHTS[i]![k]! * t;
	}
	return {
		...ordinary,
		dielectric: {
			...ordinaryInfo,
			spectral: {
				kind: 'dual-lane',
				quadrature: 'composite-gauss-legendre-8x5',
				nodeCount: CHORD_SPECTRAL_NODES.length,
				nodeWavelengthsNm: CHORD_NODE_WAVELENGTHS,
				nodeTransmissions,
				laneWeights,
				scalarTransmission: scalar / (LAMBDA_MAX_NM - LAMBDA_MIN_NM),
			},
		},
	};
}

export function queryOpticalScene(scene: OpticalScene, query: Query): QueryResult {
	const work: QueryWork = { tlasNodes: 0, occurrences: 0, blasNodes: 0, triangles: 0 };
	const nearest = query.kind === 'nearest';
	const extinction = nearest ? ZERO : (query.extinction ?? ZERO);
	if (!finite(extinction) || extinction.some((x) => x < 0))
		return uncertainty('invalid-extinction', work);
	let input: RayInput;
	if (query.kind === 'segment') {
		if (!finite(query.start) || !finite(query.end) || query.mip !== 0)
			return uncertainty('invalid-segment', work);
		const delta = new Vector3().fromArray(query.end).sub(new Vector3().fromArray(query.start));
		if (delta.x === 0 && delta.y === 0 && delta.z === 0)
			return {
				status: 'segment',
				confidence: 'qualified',
				termination: 'endpoint',
				hit: null,
				transmission: ONE,
				work,
			};
		input = {
			origin: query.start,
			direction: tuple(delta),
			mip: query.mip,
			from: query.from,
			maxTriangleTests: query.maxTriangleTests,
			blockBackfaces: query.blockBackfaces,
		};
	} else {
		input = query.ray;
	}
	if (scene.unqualified.length)
		return uncertainty('unbounded-participant:' + scene.unqualified[0], work);
	if (input.mip !== 0) return uncertainty('unsupported-coverage-footprint', work);
	const prepared = makeRay(input, query.kind === 'segment' ? query.end : undefined);
	if (!prepared) return uncertainty('invalid-ray-or-origin-offset', work);
	const limit = input.maxTriangleTests ?? MAX_TESTS;
	if (!Number.isSafeInteger(limit) || limit < 0) return uncertainty('invalid-query-budget', work);
	const { ray, near, far } = prepared;
	const candidates = collect(
		scene,
		ray,
		near,
		far,
		nearest,
		input.blockBackfaces === true,
		Math.min(limit, MAX_TESTS),
		work,
		nearest && query.kind === 'nearest' && query.ignoreRefusedDielectrics === true,
	);
	if (!candidates) return uncertainty('traversal-exhausted', work);
	if (
		(query.kind === 'incident' || query.kind === 'segment') &&
		query.spectral &&
		query.dielectrics === 'chord'
	) {
		const spectral = resolveSpectralChord(query, prepared, candidates, work);
		if (spectral) return spectral;
	}
	const transmission: [number, number, number] = [1, 1, 1];
	let terminal: OpticalHit | null = null;
	let cursor = 0;
	const policy: DielectricPolicy = nearest ? 'refuse' : (query.dielectrics ?? 'refuse');
	// Guarded straight-chord state (policy `chord`), occurrence-keyed by instancePath.
	// Each frame carries the Snell-refracted direction and segment start inside
	// its medium, so exit Fresnel uses the internal cosine and Beer uses the
	// refracted path length rather than the unrefracted external ray.
	const stack: ChordFrame[] = [];
	let directionInMedium = ray.direction.clone();
	let lastDistance = near;
	let crossings = 0;
	const media: string[] = [];
	let tir = false;
	let g4Owned = false;
	let g4Caster: string | null = null;
	const dielectricInfo = (): DielectricQueryInfo | undefined =>
		policy === 'refuse' || (crossings === 0 && !g4Owned)
			? undefined
			: {
					policy,
					crossings,
					media,
					g4Owned,
					caster: g4Caster,
					tir,
				};
	while (cursor < candidates.length) {
		const distance = candidates[cursor]!.distance;
		const coincident: OpticalHit[] = [];
		while (
			cursor < candidates.length &&
			candidates[cursor]!.distance <= distance + tolerance(distance)
		) {
			const candidate = candidates[cursor++]!;
			if ('reason' in candidate) return uncertainty(candidate.reason, work);
			coincident.push(candidate);
		}
		coincident.sort(order);
		const first = coincident[0]!;
		if (nearest) return { status: 'hit', confidence: 'qualified', hit: first, work };
		if (first.mediumInterface.kind === 'opaque') {
			terminal = first;
			if (policy === 'chord') {
				const top = stack[stack.length - 1];
				if (top) {
					const length = refractedSegmentLength(
						top.position,
						top.direction,
						first.position,
						first.normal,
					);
					absorbMedium(
						transmission,
						top.medium,
						Number.isFinite(length)
							? Math.max(0, length)
							: Math.max(0, first.distance - lastDistance),
					);
				}
			}
			break;
		}
		const dielectricHits = coincident.filter((hit) => hit.mediumInterface.kind === 'dielectric');
		if (dielectricHits.length) {
			if (policy === 'refuse') return uncertainty('refracted-path-required', work);
			if (policy === 'g4-owned-zero') {
				// A definite retained G4-owned zero: the straight path stops at the
				// first dielectric boundary and is tagged with that caster's revision.
				const block = dielectricHits[0]!;
				const medium = dielectricMedium(block)!;
				return {
					status: query.kind,
					confidence: 'qualified',
					termination: 'surface',
					hit: block,
					transmission: ZERO,
					dielectric: {
						policy,
						crossings: 1,
						media: [medium.key],
						g4Owned: true,
						caster: casterRevision(block),
						tir: false,
					},
					work,
				};
			}
			// `chord`: a paid straight chord through qualified solids. Coincident
			// solid/sheet crossings are ambiguous. Duplicate boundary triangles on the
			// same occurrence (a shared tessellation edge/vertex) are one face; two
			// different faces of one occurrence at one distance are ambiguous.
			if (coincident.some((hit) => hit.mediumInterface.kind === 'thin-sheet'))
				return uncertainty('ambiguous-coincident-dielectric', work);
			const faces = new Map<string, OpticalHit>();
			for (const hit of dielectricHits) {
				const prior = faces.get(hit.instancePath);
				if (prior) {
					if (!sameSheetFace(prior, hit))
						return uncertainty('ambiguous-coincident-dielectric', work);
					continue;
				}
				faces.set(hit.instancePath, hit);
			}
			// Coincident multi-occurrence boundaries: process exits before entries
			// (and innermost exits first) so touching solids never depend on BVH
			// hit order or spuriously report a stack mismatch. Within one side,
			// order by occurrence path and face address deterministically.
			const ordered = orderCoincidentDielectricHits(
				[...faces.values()],
				stack.map((frame) => frame.path),
			);
			for (const hit of ordered) {
				const medium = dielectricMedium(hit)!;
				if (!validMedium(medium)) return uncertainty('chord-invalid-medium', work);
				if (hit.side === 'front') {
					// Entry: absorb in the enclosing medium up to this boundary, then
					// refract from the current direction into the new medium.
					const currentTop = stack[stack.length - 1];
					if (currentTop) {
						const length = refractedSegmentLength(
							currentTop.position,
							currentTop.direction,
							hit.position,
							hit.normal,
						);
						absorbMedium(
							transmission,
							currentTop.medium,
							Number.isFinite(length) ? Math.max(0, length) : Math.max(0, distance - lastDistance),
						);
					}
					const n1 = currentTop ? mediumIndex(currentTop.medium) : 1;
					const n2 = mediumIndex(medium);
					const nNorm = incidentNormal(directionInMedium, hit.normal);
					const cosine = Math.min(1, Math.max(0, -directionInMedium.dot(nNorm)));
					const reflectance = dielectricFresnel(cosine, n1, n2);
					if (!Number.isFinite(reflectance)) return uncertainty('chord-invalid-fresnel', work);
					const factor = 1 - reflectance;
					if (factor <= 0) tir = true;
					for (let k = 0; k < 3; k++) transmission[k]! *= Math.max(0, factor);
					const incoming = stack.length ? currentTop!.direction : directionInMedium;
					const refracted = refractDirection(incoming, nNorm, n1, n2);
					const insideDirection = refracted ?? incoming.clone();
					stack.push({
						path: hit.instancePath,
						medium,
						direction: insideDirection,
						position: new Vector3().fromArray(hit.position),
					});
					directionInMedium = insideDirection;
					crossings++;
					media.push(`${hit.instancePath}#${medium.key}`);
				} else {
					// Exit must match the innermost active occurrence (occurrence-keyed,
					// so nested identical occurrences stay distinct).
					const top = stack[stack.length - 1];
					if (!top || top.path !== hit.instancePath)
						return uncertainty('chord-stack-mismatch', work);
					const length = refractedSegmentLength(
						top.position,
						top.direction,
						hit.position,
						hit.normal,
					);
					absorbMedium(
						transmission,
						top.medium,
						Number.isFinite(length) ? Math.max(0, length) : Math.max(0, distance - lastDistance),
					);
					const outer = stack[stack.length - 2]?.medium;
					const n1 = mediumIndex(top.medium);
					const n2 = outer ? mediumIndex(outer) : 1;
					const nNorm = incidentNormal(top.direction, hit.normal);
					const cosine = Math.min(1, Math.max(0, -top.direction.dot(nNorm)));
					const reflectance = dielectricFresnel(cosine, n1, n2);
					if (!Number.isFinite(reflectance)) return uncertainty('chord-invalid-fresnel', work);
					const factor = 1 - reflectance;
					if (factor <= 0) tir = true;
					for (let k = 0; k < 3; k++) transmission[k]! *= Math.max(0, factor);
					const refractedOut = refractDirection(top.direction, nNorm, n1, n2);
					stack.pop();
					const outerFrame = stack[stack.length - 1];
					const outgoing = refractedOut ?? top.direction.clone();
					if (outerFrame) {
						outerFrame.position.copy(new Vector3().fromArray(hit.position));
						outerFrame.direction.copy(outgoing);
					}
					directionInMedium = outgoing;
					crossings++;
				}
			}
			lastDistance = distance;
			continue;
		}
		const seen = new Map<string, OpticalHit>();
		for (const hit of coincident) {
			if (hit.mediumInterface.kind !== 'thin-sheet') continue;
			const key = JSON.stringify([hit.instancePath, hit.materialId]);
			const previous = seen.get(key);
			if (previous) {
				if (!sameSheetFace(previous, hit)) return uncertainty('ambiguous-coincident-sheet', work);
				continue;
			}
			seen.set(key, hit);
			if ((hit.mediumInterface.roughness ?? 0) > 0 && policy !== 'refuse') {
				// A8 routing: rough-sheet transmission belongs to G4, not D1's
				// straight-T path. D1's g4-owned-zero and chord policies stop at a
				// qualified G4-owned zero; nearest queries and other callers keep
				// their pre-existing straight-sheet visibility behavior.
				return {
					status: query.kind,
					confidence: 'qualified',
					termination: 'surface',
					hit,
					transmission: ZERO,
					dielectric: {
						policy,
						crossings: 1,
						media: [`${hit.instancePath}#rough-sheet:${hit.mediumInterface.roughness}`],
						g4Owned: true,
						caster: casterRevision(hit),
						tir: false,
					},
					work,
				};
			}
			const attenuation = sheetAttenuation(hit, ray.direction);
			attenuation.forEach((value, k) => {
				transmission[k]! *= value;
			});
		}
	}
	if (nearest) return { status: 'clear', confidence: 'qualified', work };
	const distance = terminal ? terminal.distance : far;
	if (policy === 'chord') {
		if (terminal) {
			// Absorption was already applied when the opaque terminal was reached.
		} else if (stack.length) {
			if (!Number.isFinite(far)) return uncertainty('chord-unclosed-medium', work);
			const top = stack[stack.length - 1]!;
			const end = new Vector3().fromArray(input.origin).addScaledVector(ray.direction, far);
			const projected = Math.abs(end.clone().sub(top.position).dot(top.direction));
			absorbMedium(
				transmission,
				top.medium,
				Number.isFinite(projected) ? Math.max(0, projected) : Math.max(0, far - lastDistance),
			);
		}
	}
	if (!Number.isFinite(distance) && extinction.some((value) => value > 0))
		return uncertainty('unbounded-homogeneous-medium', work);
	const attenuated = transmission.map(
		(value, k) => value * (extinction[k] === 0 ? 1 : Math.exp(-extinction[k]! * (distance - near))),
	) as [number, number, number];
	const info = dielectricInfo();
	return {
		status: query.kind,
		confidence: 'qualified',
		hit: terminal,
		termination: terminal
			? 'surface'
			: query.kind === 'segment' || Number.isFinite(far)
				? 'endpoint'
				: 'environment',
		transmission: terminal && query.kind === 'segment' ? ZERO : attenuated,
		...(info ? { dielectric: info } : {}),
		work,
	};
}

/**
 * Deterministic order for dielectric boundaries that coincide at one distance:
 * exits (`back`) before entries (`front`), innermost exits first, then path and
 * face address. Touching mA -> mB stacks therefore never depend on BVH order.
 */
export function orderCoincidentDielectricHits<T extends OpticalHit>(
	hits: readonly T[],
	stackPaths: readonly string[],
): T[] {
	return [...hits].sort((a, b) => {
		const side = (hit: OpticalHit) => (hit.side === 'back' ? 0 : 1);
		const bySide = side(a) - side(b);
		if (bySide !== 0) return bySide;
		if (a.side === 'back') {
			let depthA = -1;
			let depthB = -1;
			for (let i = stackPaths.length - 1; i >= 0; i -= 1) {
				if (depthA < 0 && stackPaths[i] === a.instancePath) depthA = i;
				if (depthB < 0 && stackPaths[i] === b.instancePath) depthB = i;
			}
			if (depthA !== depthB) return depthB - depthA;
		}
		return (
			comparePath(a.instancePath, b.instancePath) ||
			a.groupIndex - b.groupIndex ||
			a.materialIndex - b.materialIndex ||
			a.sourceTriangle - b.sourceTriangle
		);
	});
}

/**
 * G4 Stage 6b WS1 · scene-wide dielectric revision key.
 *
 * Conservative dependency key for D1 chord rows and G4 caster admission: every
 * admitted or refused optical-solid occurrence contributes its path, material,
 * medium key and admission state. A medium, IOR, absorption, roughness or solid
 * admission edit changes the key, so retained chord-weighted rows cannot outlive
 * the caster that produced them. A glass-free scene has the constant empty key.
 */
export function dielectricSceneSignature(scene: OpticalScene): string {
	const parts: string[] = [];
	for (const [path, occurrence] of scene.occurrences) {
		const seen = new Set<object>();
		for (const material of occurrence.materials) {
			if (!material || seen.has(material)) continue;
			seen.add(material);
			if (material.surface.kind === 'thin-sheet') {
				const face = material.surface;
				if ((face.roughness ?? 0) > 0)
					parts.push(
						`${path}|${material.id}|rough-sheet:${face.roughness}|${(face.sheetColour ?? face.transmission).join(',')}`,
					);
				continue;
			}
			if (material.surface.kind !== 'dielectric') continue;
			const solid = occurrence.solid;
			const state =
				solid?.status === 'qualified'
					? `qualified:${solid.medium.key}`
					: solid?.status === 'refused'
						? `refused:${solid.reason}`
						: 'unadmitted';
			parts.push(`${path}|${material.id}|${material.surface.medium.key}|${state}`);
		}
	}
	return parts.sort().join('\n');
}
