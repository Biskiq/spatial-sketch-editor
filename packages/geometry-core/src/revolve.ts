/**
 * Canonical full-turn revolution of one evaluated meridian into a closed form mesh.
 *
 * The meridian is a closed keyed profile in `(r, h)` confined to one side of
 * its local axis (`r >= 0`), with at most one contiguous boundary run on the
 * axis (`r === 0`). On-axis rings collapse to single pole vertices, degenerate
 * axis segments are omitted, the `0 / 2π` geometric seam is welded, and each
 * non-degenerate meridian segment emits region `2 + segmentIndex` for source
 * correspondence.
 *
 * Angular sampling uses a pinned 64-step unit-circle table with exact cardinal
 * directions and deterministic range-reduced Taylor rotation for non-zero seams
 * so results are bit-identical across JS engines.
 */
import { GeometryCoreError } from './errors';
import type { FormBounds, FormMesh, FormMeshLoop } from './extrude';
import { PROFILE_LIMITS, type EvaluatedProfile } from './profile';

export type RevolveAxis = 'x' | 'y' | 'z';

export type RevolveFormInput = {
	readonly profile: EvaluatedProfile;
	readonly axis: RevolveAxis;
	readonly seam: number;
	readonly scale: readonly [number, number, number];
};

export const REVOLVE_ANGULAR_STEPS = 64;
export const REVOLVE_MAX_TRIANGLES = 100_000;
const RADIUS_EPSILON = 1e-9;

const FIRST_QUADRANT: readonly (readonly [number, number])[] = [
	[1, 0],
	[0.9951847266721969, 0.0980171403295606],
	[0.9807852804032304, 0.19509032201612825],
	[0.9569403357322088, 0.29028467725446233],
	[0.9238795325112867, 0.3826834323650898],
	[0.881921264348355, 0.47139673682599764],
	[0.8314696123025452, 0.5555702330196022],
	[0.773010453362737, 0.6343932841636455],
	[Math.SQRT1_2, 0.7071067811865475],
	[0.6343932841636455, 0.7730104533627369],
	[0.5555702330196023, 0.8314696123025452],
	[0.4713967368259978, 0.8819212643483549],
	[0.38268343236508984, 0.9238795325112867],
	[0.29028467725446233, 0.9569403357322089],
	[0.19509032201612833, 0.9807852804032304],
	[0.09801714032956077, 0.9951847266721968],
];

function normZero(v: number): number {
	return Object.is(v, -0) ? 0 : v;
}

/** Pinned 64-entry `(cos, sin)` unit-circle table, frozen for determinism. */
export const REVOLVE_UNIT_CIRCLE_TABLE: readonly (readonly [number, number])[] = Object.freeze([
	...FIRST_QUADRANT,
	...FIRST_QUADRANT.map(([c, s]): readonly [number, number] => [normZero(-s), c]),
	...FIRST_QUADRANT.map(([c, s]): readonly [number, number] => [normZero(-c), normZero(-s)]),
	...FIRST_QUADRANT.map(([c, s]): readonly [number, number] => [s, normZero(-c)]),
]);

type ValidatedMeridian = {
	readonly count: number;
	readonly radii: Float64Array;
	readonly heights: Float64Array;
	readonly onAxis: Uint8Array;
	readonly maxR: number;
	readonly minH: number;
	readonly maxH: number;
	readonly arclength: Float64Array;
	readonly perimeter: number;
};

function validateMeridian(input: RevolveFormInput): ValidatedMeridian {
	const { profile, axis, seam, scale } = input;
	if (axis !== 'x' && axis !== 'y' && axis !== 'z') {
		throw new GeometryCoreError(`Unknown revolve axis "${String(axis)}".`);
	}
	if (!Number.isFinite(seam) || seam < -Math.PI * 2 || seam > Math.PI * 2) {
		throw new GeometryCoreError('Revolve seam must be a finite angle within [-2π, 2π].');
	}
	for (const factor of scale) {
		if (
			!Number.isFinite(factor) ||
			factor < PROFILE_LIMITS.minScale ||
			factor > PROFILE_LIMITS.maxScale
		) {
			throw new GeometryCoreError(
				`A form scale factor must be within [${PROFILE_LIMITS.minScale}, ${PROFILE_LIMITS.maxScale}].`,
			);
		}
	}
	if (profile.holes.length > 0) {
		throw new GeometryCoreError('A revolved form does not admit profile holes.', [
			{ code: 'revolve-unsupported-topology', anchorKeys: profile.holes.map((h) => h.key) },
		]);
	}
	const count = profile.points.length / 2;
	if (count < PROFILE_LIMITS.minAnchors || count > PROFILE_LIMITS.maxEvaluatedPoints) {
		throw new GeometryCoreError('An evaluated meridian is outside the admitted point count.');
	}

	const radii = new Float64Array(count);
	const heights = new Float64Array(count);
	const onAxis = new Uint8Array(count);
	let maxR = 0;
	let minH = Infinity;
	let maxH = -Infinity;

	for (let i = 0; i < count; i += 1) {
		const rawR = profile.points[i * 2]!;
		const h = profile.points[i * 2 + 1]!;
		if (rawR < -RADIUS_EPSILON) {
			throw new GeometryCoreError('A revolve meridian must stay on or to one side of its axis.', [
				{ code: 'revolve-negative-radius', anchorKeys: [profile.pointEdgeKeys[i]!] },
			]);
		}
		const r = Math.abs(rawR) <= RADIUS_EPSILON ? 0 : rawR;
		radii[i] = r;
		heights[i] = h;
		onAxis[i] = r === 0 ? 1 : 0;
		if (r > maxR) maxR = r;
		if (h < minH) minH = h;
		if (h > maxH) maxH = h;
	}
	if (maxR <= RADIUS_EPSILON) {
		throw new GeometryCoreError('A revolve meridian needs positive radius.', [
			{ code: 'revolve-unsupported-topology', anchorKeys: Array.from(profile.pointEdgeKeys) },
		]);
	}

	let axisRunStarts = 0;
	const extraAxisKeys: number[] = [];
	for (let i = 0; i < count; i += 1) {
		const prev = (i + count - 1) % count;
		if (onAxis[i] === 1 && onAxis[prev] === 0) {
			axisRunStarts += 1;
			if (axisRunStarts > 1) extraAxisKeys.push(profile.pointEdgeKeys[i]!);
		}
	}
	if (axisRunStarts !== 1) {
		throw new GeometryCoreError(
			'A solid revolved socle requires one contiguous boundary run on its turning axis.',
			[{ code: 'revolve-unsupported-topology', anchorKeys: extraAxisKeys }],
		);
	}

	const [scaleX, scaleY, scaleZ] = scale;
	const [radialScaleA, radialScaleB, axialScale] =
		axis === 'y'
			? [scaleX, scaleZ, scaleY]
			: axis === 'x'
				? [scaleY, scaleZ, scaleX]
				: [scaleX, scaleY, scaleZ];
	const avgRadialScale = (radialScaleA + radialScaleB) * 0.5;
	assertScaledDimension(2 * maxR * radialScaleA, 'radial width');
	assertScaledDimension(2 * maxR * radialScaleB, 'radial depth');
	assertScaledDimension((maxH - minH) * axialScale, 'axial length');

	let plannedTriangles = 0;
	for (let seg = 0; seg < count; seg += 1) {
		const next = (seg + 1) % count;
		if (onAxis[seg] === 1 && onAxis[next] === 1) continue;
		plannedTriangles +=
			onAxis[seg] === 1 || onAxis[next] === 1 ? REVOLVE_ANGULAR_STEPS : REVOLVE_ANGULAR_STEPS * 2;
	}
	if (plannedTriangles === 0 || plannedTriangles > REVOLVE_MAX_TRIANGLES) {
		throw new GeometryCoreError(
			`Revolved body triangle count (${plannedTriangles}) exceeds limit (${REVOLVE_MAX_TRIANGLES}).`,
			[{ code: 'revolve-geometry-limit', anchorKeys: [] }],
		);
	}

	const arclength = new Float64Array(count);
	for (let i = 1; i < count; i += 1) {
		const dr = (radii[i]! - radii[i - 1]!) * avgRadialScale;
		const dh = (heights[i]! - heights[i - 1]!) * axialScale;
		arclength[i] = arclength[i - 1]! + Math.sqrt(dr * dr + dh * dh);
	}
	const closingDr = (radii[0]! - radii[count - 1]!) * avgRadialScale;
	const closingDh = (heights[0]! - heights[count - 1]!) * axialScale;
	const perimeter =
		arclength[count - 1]! + Math.sqrt(closingDr * closingDr + closingDh * closingDh);

	return { count, radii, heights, onAxis, maxR, minH, maxH, arclength, perimeter };
}

/** Revolve one valid meridian a full turn around `axis`. Invalid inputs refuse. */
export function revolveProfile(input: RevolveFormInput): FormMesh {
	const meridian = validateMeridian(input);
	const { profile, axis, seam, scale } = input;
	const { count, radii, heights, maxR, minH, maxH, arclength, perimeter } = meridian;
	const [scaleX, scaleY, scaleZ] = scale;
	const table = seam === 0 ? REVOLVE_UNIT_CIRCLE_TABLE : rotatedTable(seam);

	const positions: number[] = [];
	const indices: number[] = [];
	const regions: number[] = [];
	const vertexLoop: number[] = [];
	const vertexArclength: number[] = [];
	const vertexStep: number[] = [];
	const vertexRadius: number[] = [];

	const pushVertex = (
		r: number,
		h: number,
		c: number,
		s: number,
		step: number,
		arc: number,
	): number => {
		const idx = positions.length / 3;
		let x: number;
		let y: number;
		let z: number;
		let evalRadius: number;
		if (axis === 'y') {
			x = r * c * scaleX;
			y = h * scaleY;
			z = -r * s * scaleZ;
			evalRadius = Math.sqrt(x * x + z * z);
		} else if (axis === 'x') {
			x = h * scaleX;
			y = r * c * scaleY;
			z = r * s * scaleZ;
			evalRadius = Math.sqrt(y * y + z * z);
		} else {
			x = r * c * scaleX;
			y = r * s * scaleY;
			z = h * scaleZ;
			evalRadius = Math.sqrt(x * x + y * y);
		}
		positions.push(Object.is(x, -0) ? 0 : x, Object.is(y, -0) ? 0 : y, Object.is(z, -0) ? 0 : z);
		vertexLoop.push(step < 0 ? -1 : 0);
		vertexArclength.push(arc);
		vertexStep.push(step);
		vertexRadius.push(evalRadius);
		return idx;
	};

	const startRing: (Uint32Array | number)[] = new Array(count);
	const endRing: (Uint32Array | number)[] = new Array(count);
	for (let i = 0; i < count; i += 1) {
		const r = radii[i]!;
		const h = heights[i]!;
		const arc = arclength[i]!;
		if (r === 0) {
			const poleIdx = pushVertex(0, h, 0, 0, -1, arc);
			startRing[i] = poleIdx;
			endRing[i] = poleIdx;
			continue;
		}
		const crease = profile.pointCreases[i] === 1;
		const sRing = new Uint32Array(REVOLVE_ANGULAR_STEPS);
		const eRing = crease ? new Uint32Array(REVOLVE_ANGULAR_STEPS) : sRing;
		for (let step = 0; step < REVOLVE_ANGULAR_STEPS; step += 1) {
			const [c, s] = table[step]!;
			sRing[step] = pushVertex(r, h, c, s, step, arc);
		}
		if (crease) {
			const endArc = i === 0 ? perimeter : arc;
			for (let step = 0; step < REVOLVE_ANGULAR_STEPS; step += 1) {
				const [c, s] = table[step]!;
				eRing[step] = pushVertex(r, h, c, s, step, endArc);
			}
		}
		startRing[i] = sRing;
		endRing[i] = eRing;
	}

	emitRevolveTriangles(count, radii, startRing, endRing, indices, regions);
	assertClosedManifold(positions, indices);
	if (signedVolume(positions, indices) <= 0) {
		throw new GeometryCoreError('The revolved body is not positively oriented.');
	}

	const bounds = boundsOf(positions);
	return {
		positions: new Float64Array(positions),
		indices: new Uint32Array(indices),
		regions: new Uint32Array(regions),
		segmentKeys: new Float64Array(profile.pointEdgeKeys),
		profilePointCount: count,
		capVertexCount: 0,
		loops: [
			{
				kind: 'outer',
				key: 0,
				pointStart: 0,
				pointCount: count,
				triangleStart: 0,
				triangleCount: indices.length / 3,
			} satisfies FormMeshLoop,
		],
		vertexLoop: new Int32Array(vertexLoop),
		vertexArclength: new Float64Array(vertexArclength),
		bounds,
		footprint: revolveFootprint(axis, maxR, minH, maxH, scale, table),
		footprintHoles: [],
		contactMinY: bounds.min[1],
		revolve: {
			axis,
			seam,
			angularSteps: REVOLVE_ANGULAR_STEPS,
			meridianPointCount: count,
			vertexStep: new Int32Array(vertexStep),
			vertexRadius: new Float64Array(vertexRadius),
		},
	};
}

function emitRevolveTriangles(
	count: number,
	radii: Float64Array,
	startRing: readonly (Uint32Array | number)[],
	endRing: readonly (Uint32Array | number)[],
	indices: number[],
	regions: number[],
): void {
	for (let seg = 0; seg < count; seg += 1) {
		const next = (seg + 1) % count;
		const r0 = radii[seg]!;
		const r1 = radii[next]!;
		if (r0 === 0 && r1 === 0) continue;
		const region = 2 + seg;

		if (r0 === 0) {
			const pole = startRing[seg] as number;
			const nextRing = endRing[next] as Uint32Array;
			for (let step = 0; step < REVOLVE_ANGULAR_STEPS; step += 1) {
				const nextStep = (step + 1) % REVOLVE_ANGULAR_STEPS;
				indices.push(pole, nextRing[nextStep]!, nextRing[step]!);
				regions.push(region);
			}
			continue;
		}
		if (r1 === 0) {
			const currRing = startRing[seg] as Uint32Array;
			const pole = endRing[next] as number;
			for (let step = 0; step < REVOLVE_ANGULAR_STEPS; step += 1) {
				const nextStep = (step + 1) % REVOLVE_ANGULAR_STEPS;
				indices.push(currRing[step]!, currRing[nextStep]!, pole);
				regions.push(region);
			}
			continue;
		}

		const currRing = startRing[seg] as Uint32Array;
		const nextRing = endRing[next] as Uint32Array;
		for (let step = 0; step < REVOLVE_ANGULAR_STEPS; step += 1) {
			const nextStep = (step + 1) % REVOLVE_ANGULAR_STEPS;
			const a = currRing[step]!;
			const b = nextRing[step]!;
			const c = nextRing[nextStep]!;
			const d = currRing[nextStep]!;
			indices.push(a, d, c);
			regions.push(region);
			indices.push(a, c, b);
			regions.push(region);
		}
	}
}

/** Deterministic `(cos, sin)` via quadrant reduction and Taylor series (`+ - * /` only). */
function cosSinDeterministic(radians: number): readonly [number, number] {
	const halfPi = Math.PI * 0.5;
	const q = Math.round(radians / halfPi);
	const x = radians - q * halfPi;
	const x2 = x * x;
	const cosX =
		1 -
		x2 *
			(0.5 -
				x2 * (1 / 24 - x2 * (1 / 720 - x2 * (1 / 40320 - x2 * (1 / 3628800 - x2 / 479001600)))));
	const sinX =
		x *
		(1 -
			x2 *
				(1 / 6 -
					x2 *
						(1 / 120 -
							x2 * (1 / 5040 - x2 * (1 / 362880 - x2 * (1 / 39916800 - x2 / 6227020800))))));
	const quad = ((q % 4) + 4) % 4;
	if (quad === 0) return [cosX, sinX];
	if (quad === 1) return [normZero(-sinX), cosX];
	if (quad === 2) return [normZero(-cosX), normZero(-sinX)];
	return [sinX, normZero(-cosX)];
}

function rotatedTable(seam: number): readonly (readonly [number, number])[] {
	const [cosSeam, sinSeam] = cosSinDeterministic(seam);
	return REVOLVE_UNIT_CIRCLE_TABLE.map(([c, s]): readonly [number, number] => [
		c * cosSeam - s * sinSeam,
		s * cosSeam + c * sinSeam,
	]);
}

function revolveFootprint(
	axis: RevolveAxis,
	maxR: number,
	minH: number,
	maxH: number,
	scale: readonly [number, number, number],
	table: readonly (readonly [number, number])[],
): readonly (readonly [number, number])[] {
	const [scaleX, , scaleZ] = scale;
	if (axis === 'y') {
		const ring: (readonly [number, number])[] = [];
		for (let step = table.length - 1; step >= 0; step -= 1) {
			const [c, s] = table[step]!;
			ring.push([maxR * c * scaleX, -maxR * s * scaleZ]);
		}
		return ring;
	}
	if (axis === 'x') {
		const minX = minH * scaleX;
		const maxX = maxH * scaleX;
		const halfZ = maxR * scaleZ;
		return [
			[minX, -halfZ],
			[maxX, -halfZ],
			[maxX, halfZ],
			[minX, halfZ],
		];
	}
	const halfX = maxR * scaleX;
	const minZ = minH * scaleZ;
	const maxZ = maxH * scaleZ;
	return [
		[-halfX, minZ],
		[halfX, minZ],
		[halfX, maxZ],
		[-halfX, maxZ],
	];
}

function assertScaledDimension(value: number, label: string): void {
	if (
		!Number.isFinite(value) ||
		value < PROFILE_LIMITS.minScaledDimensionMeters ||
		value > PROFILE_LIMITS.maxScaledDimensionMeters
	) {
		throw new GeometryCoreError(
			`Scaled ${label} must be within [${PROFILE_LIMITS.minScaledDimensionMeters}, ${PROFILE_LIMITS.maxScaledDimensionMeters}] m.`,
		);
	}
}

function boundsOf(positions: readonly number[]): FormBounds {
	let minX = Infinity;
	let minY = Infinity;
	let minZ = Infinity;
	let maxX = -Infinity;
	let maxY = -Infinity;
	let maxZ = -Infinity;
	for (let index = 0; index < positions.length; index += 3) {
		const x = positions[index]!;
		const y = positions[index + 1]!;
		const z = positions[index + 2]!;
		if (x < minX) minX = x;
		if (x > maxX) maxX = x;
		if (y < minY) minY = y;
		if (y > maxY) maxY = y;
		if (z < minZ) minZ = z;
		if (z > maxZ) maxZ = z;
	}
	return { min: [minX, minY, minZ], max: [maxX, maxY, maxZ] };
}

function signedVolume(positions: readonly number[], indices: readonly number[]): number {
	let total = 0;
	for (let index = 0; index < indices.length; index += 3) {
		const a = indices[index]! * 3;
		const b = indices[index + 1]! * 3;
		const c = indices[index + 2]! * 3;
		const ax = positions[a]!;
		const ay = positions[a + 1]!;
		const az = positions[a + 2]!;
		const bx = positions[b]!;
		const by = positions[b + 1]!;
		const bz = positions[b + 2]!;
		const cx = positions[c]!;
		const cy = positions[c + 1]!;
		const cz = positions[c + 2]!;
		total += (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6;
	}
	return total;
}

function assertClosedManifold(positions: readonly number[], indices: readonly number[]): void {
	const vertexCount = positions.length / 3;
	const posKey = (idx: number): string =>
		`${positions[idx * 3]}:${positions[idx * 3 + 1]}:${positions[idx * 3 + 2]}`;
	const halfEdges = new Map<string, number>();
	for (let i = 0; i < indices.length; i += 3) {
		const tri = [indices[i]!, indices[i + 1]!, indices[i + 2]!] as const;
		for (let edge = 0; edge < 3; edge += 1) {
			const u = tri[edge]!;
			const v = tri[(edge + 1) % 3]!;
			if (u < 0 || u >= vertexCount || v < 0 || v >= vertexCount || u === v) {
				throw new GeometryCoreError('Invalid triangle vertex index in revolved mesh.');
			}
			const forward = `${posKey(u)}->${posKey(v)}`;
			halfEdges.set(forward, (halfEdges.get(forward) ?? 0) + 1);
		}
	}
	for (const [edge, count] of halfEdges) {
		const [a, b] = edge.split('->');
		if (count !== 1 || halfEdges.get(`${b}->${a}`) !== 1) {
			throw new GeometryCoreError(`Revolved mesh is not a closed 2-manifold at edge ${edge}.`);
		}
	}
}
