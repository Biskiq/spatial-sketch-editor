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
import type { FormMesh, FormMeshLoop } from './extrude';
import { PROFILE_LIMITS, type EvaluatedProfile } from './profile';
import {
	assertClosedManifold,
	boundsOf,
	computeStepMeridianArclengths,
	computeUnitCircumference,
	cosSinDeterministic,
	normZero,
	revolveFootprint,
	signedVolume,
	type RevolveAxis,
} from './revolve-geometry';

export type { RevolveAxis };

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
	/** Evaluated arclength at the average radial scale, one entry per meridian point. */
	readonly arclength: Float64Array;
	/** Authored arclength in source units, `count + 1` entries; the last closes the loop. */
	readonly authoredArclength: Float64Array;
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
	let axisVertexCount = 0;
	const axisKeys: number[] = [];
	const extraAxisKeys: number[] = [];
	for (let i = 0; i < count; i += 1) {
		if (onAxis[i] === 1) {
			axisVertexCount += 1;
			axisKeys.push(profile.pointEdgeKeys[i]!);
		}
		const prev = (i + count - 1) % count;
		if (onAxis[i] === 1 && onAxis[prev] === 0) {
			axisRunStarts += 1;
			if (axisRunStarts > 1) extraAxisKeys.push(profile.pointEdgeKeys[i]!);
		}
	}
	if (axisRunStarts !== 1 || axisVertexCount < 2) {
		throw new GeometryCoreError(
			'A solid revolved socle requires one contiguous boundary segment on its turning axis.',
			[
				{
					code: 'revolve-unsupported-topology',
					anchorKeys: extraAxisKeys.length > 0 ? extraAxisKeys : axisKeys,
				},
			],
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
	const authoredArclength = new Float64Array(count + 1);
	for (let i = 1; i < count; i += 1) {
		const dr = radii[i]! - radii[i - 1]!;
		const dh = heights[i]! - heights[i - 1]!;
		authoredArclength[i] = authoredArclength[i - 1]! + Math.sqrt(dr * dr + dh * dh);
		const sdr = dr * avgRadialScale;
		const sdh = dh * axialScale;
		arclength[i] = arclength[i - 1]! + Math.sqrt(sdr * sdr + sdh * sdh);
	}
	const closingDr = radii[0]! - radii[count - 1]!;
	const closingDh = heights[0]! - heights[count - 1]!;
	authoredArclength[count] =
		authoredArclength[count - 1]! + Math.sqrt(closingDr * closingDr + closingDh * closingDh);
	const scaledClosingDr = closingDr * avgRadialScale;
	const scaledClosingDh = closingDh * axialScale;
	const perimeter =
		arclength[count - 1]! +
		Math.sqrt(scaledClosingDr * scaledClosingDr + scaledClosingDh * scaledClosingDh);

	return {
		count,
		radii,
		heights,
		onAxis,
		maxR,
		minH,
		maxH,
		arclength,
		authoredArclength,
		perimeter,
	};
}

/** Revolve one valid meridian a full turn around `axis`. Invalid inputs refuse. */
export function revolveProfile(input: RevolveFormInput): FormMesh {
	const meridian = validateMeridian(input);
	const { profile, axis, seam, scale } = input;
	const { count, radii, heights, maxR, arclength, authoredArclength } = meridian;
	const [scaleX, scaleY, scaleZ] = scale;
	const [radialScaleA, radialScaleB, axialScale] =
		axis === 'y'
			? [scaleX, scaleZ, scaleY]
			: axis === 'x'
				? [scaleY, scaleZ, scaleX]
				: [scaleX, scaleY, scaleZ];
	const table = seam === 0 ? REVOLVE_UNIT_CIRCLE_TABLE : rotatedTable(seam);
	const unitCircumference = computeUnitCircumference(table, radialScaleA, radialScaleB);
	const unitRingPerimeter = unitCircumference[REVOLVE_ANGULAR_STEPS]!;
	const stepMeridianArc = computeStepMeridianArclengths(
		radii,
		heights,
		count,
		table,
		radialScaleA,
		radialScaleB,
		axialScale,
	);

	const positions: number[] = [];
	const indices: number[] = [];
	const regions: number[] = [];
	const vertexLoop: number[] = [];
	const vertexArclength: number[] = [];
	const vertexStep: number[] = [];
	const vertexMeridian: number[] = [];
	const vertexRadius: number[] = [];
	const vertexCircumferentialArclength: number[] = [];
	const vertexRingPerimeter: number[] = [];

	const pushVertex = (
		r: number,
		h: number,
		c: number,
		s: number,
		step: number,
		arc: number,
		meridianIndex: number,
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
		vertexMeridian.push(meridianIndex);
		vertexRadius.push(evalRadius);
		vertexCircumferentialArclength.push(step < 0 ? 0 : r * unitCircumference[step]!);
		vertexRingPerimeter.push(step < 0 ? 0 : r * unitRingPerimeter);
		return idx;
	};

	const startRing: (Uint32Array | number)[] = new Array(count);
	const endRing: (Uint32Array | number)[] = new Array(count);
	for (let i = 0; i < count; i += 1) {
		const r = radii[i]!;
		const h = heights[i]!;
		if (r === 0) {
			const poleIdx = pushVertex(0, h, 0, 0, -1, arclength[i]!, i);
			startRing[i] = poleIdx;
			endRing[i] = poleIdx;
			continue;
		}
		const crease = profile.pointCreases[i] === 1;
		const sRing = new Uint32Array(REVOLVE_ANGULAR_STEPS);
		const eRing = crease ? new Uint32Array(REVOLVE_ANGULAR_STEPS) : sRing;
		for (let step = 0; step < REVOLVE_ANGULAR_STEPS; step += 1) {
			const [c, s] = table[step]!;
			sRing[step] = pushVertex(r, h, c, s, step, stepMeridianArc[step]![i]!, i);
		}
		if (crease) {
			for (let step = 0; step < REVOLVE_ANGULAR_STEPS; step += 1) {
				const [c, s] = table[step]!;
				const endArc = i === 0 ? stepMeridianArc[step]![count]! : stepMeridianArc[step]![i]!;
				eRing[step] = pushVertex(r, h, c, s, step, endArc, i);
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
		segmentParams: new Float64Array(profile.pointEdgeParams ?? []),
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
		footprint: revolveFootprint(axis, radii, heights, count, maxR, scale, table),
		footprintHoles: [],
		contactMinY: bounds.min[1],
		revolve: {
			axis,
			seam,
			angularSteps: REVOLVE_ANGULAR_STEPS,
			meridianPointCount: count,
			vertexStep: new Int32Array(vertexStep),
			vertexMeridian: new Int32Array(vertexMeridian),
			meridianRadius: new Float64Array(radii),
			meridianHeight: new Float64Array(heights),
			meridianArclength: new Float64Array(authoredArclength),
			vertexRadius: new Float64Array(vertexRadius),
			vertexCircumferentialArclength: new Float64Array(vertexCircumferentialArclength),
			vertexRingPerimeter: new Float64Array(vertexRingPerimeter),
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

function rotatedTable(seam: number): readonly (readonly [number, number])[] {
	const [cosSeam, sinSeam] = cosSinDeterministic(seam);
	return REVOLVE_UNIT_CIRCLE_TABLE.map(([c, s]): readonly [number, number] => [
		c * cosSeam - s * sinSeam,
		s * cosSeam + c * sinSeam,
	]);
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
