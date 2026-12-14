import { BackSide, Box3, FrontSide, Matrix3, Ray, Vector3 } from 'three';
import type { Vec3 } from '../atmosphere/types';
import { opticalTriangleCast } from '../bvh-adapter';
import { boxEntry, normalized } from './bounds';
import { evaluateHit } from './hit';
import type { OpticalScene } from './scene';
import { sheetTransmissionLinear } from '../optical/sheet-optics';
import {
	uncertainty,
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
const tolerance = (t: number) => 32 * Number.EPSILON * Math.max(1, Math.abs(t));
const finite = (v: Vec3) => v.every(Number.isFinite);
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
	work.tlasNodes = scene.index.cast(ray, near, bound, (path) => {
		work.occurrences++;
		const occurrence = scene.occurrences.get(path)!;
		const direction = ray.direction
			.clone()
			.applyMatrix3(new Matrix3().setFromMatrix4(occurrence.inverse));
		const scale = Math.hypot(direction.x, direction.y, direction.z);
		const origin = ray.origin.clone().applyMatrix4(occurrence.inverse);
		if (
			!(scale > 0 && Number.isFinite(scale)) ||
			!finite(origin.toArray()) ||
			!Number.isFinite(near * scale) ||
			(Number.isFinite(far) && !Number.isFinite(far * scale))
		) {
			add({ distance: near, reason: 'unqualified-local-ray' });
			return exhausted;
		}
		const local = new Ray(origin, direction.divideScalar(scale));
		const entry = (box: Box3) => boxEntry(box, local, near * scale, bound() * scale);
		for (const range of occurrence.mesh.ranges) {
			const material = occurrence.materials[range.range.materialIndex];
			if (!material) continue;
			opticalTriangleCast(
				range.tree,
				entry,
				(box) => {
					work.blasNodes++;
					return entry(box) !== Infinity;
				},
				(triangle, face) => {
					if (work.triangles >= limit) {
						exhausted = true;
						return true;
					}
					work.triangles++;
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
					const distance = point.clone().sub(origin).dot(local.direction) / scale;
					if (!Number.isFinite(distance)) {
						add({ distance: near, reason: 'invalid-intersection' });
						return exhausted;
					}
					if (distance < near || distance >= far || distance > bound()) return false;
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
			direction: delta.toArray(),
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
	);
	if (!candidates) return uncertainty('traversal-exhausted', work);
	const transmission: [number, number, number] = [1, 1, 1];
	let terminal: OpticalHit | null = null;
	let cursor = 0;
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
			break;
		}
		// A straight segment cannot cross a refracting boundary: the path that
		// reaches the far side bends, and only G3's refracted path carries it.
		if (coincident.some((hit) => hit.mediumInterface.kind === 'dielectric'))
			return uncertainty('refracted-path-required', work);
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
			const attenuation = sheetAttenuation(hit, ray.direction);
			attenuation.forEach((value, k) => {
				transmission[k]! *= value;
			});
		}
	}
	if (nearest) return { status: 'clear', confidence: 'qualified', work };
	const distance = terminal ? terminal.distance : far;
	if (!Number.isFinite(distance) && extinction.some((value) => value > 0))
		return uncertainty('unbounded-homogeneous-medium', work);
	const attenuated = transmission.map(
		(value, k) => value * (extinction[k] === 0 ? 1 : Math.exp(-extinction[k]! * (distance - near))),
	) as [number, number, number];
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
		work,
	};
}
