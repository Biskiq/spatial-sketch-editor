/**
 * G1's shared finite-disc and emitter sampler: one unit that E3 (partial-disc
 * certification) and G4 (emitted-disc sampling) consume rather than reimplement.
 *
 * It is pure: no V1, no Three, no Scene. A caller supplies its own uniform
 * numbers, so stratification and seeds stay with the estimator.
 *
 * **Emitters.**
 * - `rect`: a one-sided planar rectangle. `center` and two orthogonal half-axes
 *  `u`, `v` (world metres). The emitting face is `normalize(u × v)`, stated once
 *  here: reversing the winding (swapping `u` and `v`) flips the face.
 *  `rectFromFrame` builds it from a light's local frame (emitting toward −Z).
 * - `disc`: a one-sided planar disc, `center`, unit emitting `normal`, `radius`.
 * - `cone`: a distant body (Sun/Moon) seen as a uniform-radiance cap of angular
 *  radius `angularRadius` about the unit `direction` toward it. Its samples are
 *  directions with an infinite distance.
 * - `point`: the analytic zero-radius limit at `position`; a `cone` with zero
 *  radius is the distant zero-radius limit. Both are delta: their sample carries
 *  `delta: true` and discrete mass, never a density.
 *
 * **Densities.** A finite emitter is sampled uniformly by area, pA = 1/area,
 * and the solid-angle density at the receiver is pω = pA d² / |n_L · −ω|, with
 * ω the receiver-to-source unit direction. The cone is sampled uniformly in
 * solid angle, pω = 1/Ω with Ω = 2π(1 − cos α). `emitterPdf` is the reverse
 * light-hit density for the same pair: a direction that reaches the emitter
 * from the receiver has exactly the density `sampleEmitter` would have given
 * the point it hits, so the two can never disagree in MIS.
 *
 * **Selection.** When several emitters compete, the discrete choice probability
 * multiplies into both MIS densities (`selectEmitter`, `selectionProbability`).
 * A delta emitter has discrete mass and takes full next-event weight.
 */

export type Vec3 = readonly [number, number, number];

/** The G1 emitter-end pull-back, metres: a flush panel must not block itself. */
export const EMITTER_OFFSET = 1e-5;

export type RectEmitter = {
	readonly kind: 'rect';
	readonly center: Vec3;
	/** Half-width axis, metres; orthogonal to `v`. */
	readonly u: Vec3;
	/** Half-height axis, metres. The emitting face is normalize(u × v). */
	readonly v: Vec3;
};
export type DiscEmitter = {
	readonly kind: 'disc';
	readonly center: Vec3;
	/** Unit emitting normal. */
	readonly normal: Vec3;
	readonly radius: number;
};
export type ConeEmitter = {
	readonly kind: 'cone';
	/** Unit direction toward the body's centre. */
	readonly direction: Vec3;
	/** Angular radius, radians, in [0, π/2). Zero is the distant zero-radius limit. */
	readonly angularRadius: number;
};
export type PointEmitter = { readonly kind: 'point'; readonly position: Vec3 };
export type Emitter = RectEmitter | DiscEmitter | ConeEmitter | PointEmitter;

export type EmitterSample = {
	/** The sampled emitter point (for a cone, the receiver plus `direction`). */
	readonly point: Vec3;
	/** Unit receiver-to-source direction ω. */
	readonly direction: Vec3;
	/** Receiver-to-point distance, metres; Infinity for a cone. */
	readonly distance: number;
	/** |n_L · −ω| for a planar emitter; 1 for point and cone. */
	readonly cosLight: number;
	/** Area density (1/area) for a finite planar emitter; 0 otherwise. */
	readonly pdfArea: number;
	/** Solid-angle density at the receiver; 0 for a delta sample. */
	readonly pdfSolidAngle: number;
	/** True for the zero-radius limits: discrete mass, full next-event weight. */
	readonly delta: boolean;
};

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec3, b: Vec3): Vec3 => [
	a[1] * b[2] - a[2] * b[1],
	a[2] * b[0] - a[0] * b[2],
	a[0] * b[1] - a[1] * b[0],
];
const length = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];

/** An orthonormal tangent pair (t, b) with t × b = n, for a unit n. */
export function tangentFrame(n: Vec3): readonly [Vec3, Vec3] {
	// Not at zero, where the rounding of an upright wall's normal would turn the frame. The GPU's
	// `frameOf` turns at the same place, so that the same draws give the same directions.
	const sign = n[2] >= -1e-6 ? 1 : -1;
	const a = -1 / (sign + n[2]);
	const b = n[0] * n[1] * a;
	return [
		[1 + sign * n[0] * n[0] * a, sign * b, -sign * n[0]],
		[b, sign + n[1] * n[1] * a, -n[1]],
	];
}

/** The emitting unit normal of a planar emitter. */
export function emitterNormal(emitter: RectEmitter | DiscEmitter): Vec3 {
	if (emitter.kind === 'disc') return emitter.normal;
	const n = cross(emitter.u, emitter.v);
	return scale(n, 1 / length(n));
}

/** Emitting area, m² (0 for the zero-radius limits and the cone). */
export function emitterArea(emitter: Emitter): number {
	if (emitter.kind === 'rect') return 4 * length(emitter.u) * length(emitter.v);
	if (emitter.kind === 'disc') return Math.PI * emitter.radius * emitter.radius;
	return 0;
}

/** Ω = 2π(1 − cos α), written with 2 sin²(α/2) so a tiny disc keeps its digits. */
export function coneSolidAngle(angularRadius: number): number {
	const s = Math.sin(angularRadius / 2);
	return 4 * Math.PI * s * s;
}

/** Structural admission: finite axes, orthogonal rectangle, unit normals, bounded cone. */
export function emitterIssue(emitter: Emitter): string | null {
	const finite = (v: Vec3) => v.every(Number.isFinite);
	switch (emitter.kind) {
		case 'rect': {
			const lu = length(emitter.u);
			const lv = length(emitter.v);
			if (!finite(emitter.center) || !finite(emitter.u) || !finite(emitter.v)) return 'non-finite';
			if (!(lu > 0 && lv > 0)) return 'degenerate-rectangle';
			if (Math.abs(dot(emitter.u, emitter.v)) > 1e-9 * lu * lv) return 'non-orthogonal-rectangle';
			return null;
		}
		case 'disc':
			if (!finite(emitter.center) || !finite(emitter.normal)) return 'non-finite';
			if (Math.abs(length(emitter.normal) - 1) > 1e-9) return 'non-unit-normal';
			return emitter.radius > 0 && Number.isFinite(emitter.radius) ? null : 'degenerate-disc';
		case 'cone':
			if (!finite(emitter.direction)) return 'non-finite';
			if (Math.abs(length(emitter.direction) - 1) > 1e-9) return 'non-unit-direction';
			return emitter.angularRadius >= 0 && emitter.angularRadius < Math.PI / 2
				? null
				: 'cone-out-of-range';
		case 'point':
			return finite(emitter.position) ? null : 'non-finite';
	}
}

/** Shirley–Chiu concentric map of the unit square to the unit disc. */
export function concentricDisc(u1: number, u2: number): readonly [number, number] {
	const a = 2 * u1 - 1;
	const b = 2 * u2 - 1;
	if (a === 0 && b === 0) return [0, 0];
	if (Math.abs(a) > Math.abs(b)) {
		const phi = (Math.PI / 4) * (b / a);
		return [a * Math.cos(phi), a * Math.sin(phi)];
	}
	const phi = Math.PI / 2 - (Math.PI / 4) * (a / b);
	return [b * Math.cos(phi), b * Math.sin(phi)];
}

/** A finite emitter point at (u1, u2) ∈ [0,1)², uniform by area. */
export function emitterPoint(emitter: RectEmitter | DiscEmitter, u1: number, u2: number): Vec3 {
	if (emitter.kind === 'rect') {
		const a = 2 * u1 - 1;
		const b = 2 * u2 - 1;
		return [
			emitter.center[0] + a * emitter.u[0] + b * emitter.v[0],
			emitter.center[1] + a * emitter.u[1] + b * emitter.v[1],
			emitter.center[2] + a * emitter.u[2] + b * emitter.v[2],
		];
	}
	const [x, y] = concentricDisc(u1, u2);
	const [t, b] = tangentFrame(emitter.normal);
	const r = emitter.radius;
	return [
		emitter.center[0] + r * (x * t[0] + y * b[0]),
		emitter.center[1] + r * (x * t[1] + y * b[1]),
		emitter.center[2] + r * (x * t[2] + y * b[2]),
	];
}

/** A direction in the cone at (u1, u2), uniform in solid angle. */
export function coneDirection(emitter: ConeEmitter, u1: number, u2: number): Vec3 {
	const omega = coneSolidAngle(emitter.angularRadius);
	// cos θ = 1 − u1 (1 − cos α); 1 − cos α = Ω / 2π.
	const oneMinusCos = (u1 * omega) / (2 * Math.PI);
	const cosT = 1 - oneMinusCos;
	const sinT = Math.sqrt(Math.max(0, oneMinusCos * (2 - oneMinusCos)));
	const phi = 2 * Math.PI * u2;
	const [t, b] = tangentFrame(emitter.direction);
	const x = sinT * Math.cos(phi);
	const y = sinT * Math.sin(phi);
	return [
		x * t[0] + y * b[0] + cosT * emitter.direction[0],
		x * t[1] + y * b[1] + cosT * emitter.direction[1],
		x * t[2] + y * b[2] + cosT * emitter.direction[2],
	];
}

/**
 * Sample `emitter` as seen from `receiver`. Returns null when the sample cannot
 * illuminate the receiver: the receiver is on or behind a planar emitter's face,
 * or coincides with the sampled point.
 */
export function sampleEmitter(
	emitter: Emitter,
	receiver: Vec3,
	u1: number,
	u2: number,
): EmitterSample | null {
	if (emitter.kind === 'cone') {
		if (emitter.angularRadius === 0) {
			return {
				point: [
					receiver[0] + emitter.direction[0],
					receiver[1] + emitter.direction[1],
					receiver[2] + emitter.direction[2],
				],
				direction: emitter.direction,
				distance: Infinity,
				cosLight: 1,
				pdfArea: 0,
				pdfSolidAngle: 0,
				delta: true,
			};
		}
		const direction = coneDirection(emitter, u1, u2);
		return {
			point: [receiver[0] + direction[0], receiver[1] + direction[1], receiver[2] + direction[2]],
			direction,
			distance: Infinity,
			cosLight: 1,
			pdfArea: 0,
			pdfSolidAngle: 1 / coneSolidAngle(emitter.angularRadius),
			delta: false,
		};
	}
	if (emitter.kind === 'point') {
		const d = sub(emitter.position, receiver);
		const distance = length(d);
		if (!(distance > 0)) return null;
		return {
			point: emitter.position,
			direction: scale(d, 1 / distance),
			distance,
			cosLight: 1,
			pdfArea: 0,
			pdfSolidAngle: 0,
			delta: true,
		};
	}
	const point = emitterPoint(emitter, u1, u2);
	const d = sub(point, receiver);
	const distance = length(d);
	if (!(distance > 0)) return null;
	const direction = scale(d, 1 / distance);
	// The face emits toward n; the receiver must be on that side: n · (−ω) > 0.
	const cosLight = -dot(emitterNormal(emitter), direction);
	if (!(cosLight > 0)) return null;
	const pdfArea = 1 / emitterArea(emitter);
	return {
		point,
		direction,
		distance,
		cosLight,
		pdfArea,
		pdfSolidAngle: (pdfArea * distance * distance) / cosLight,
		delta: false,
	};
}

/**
 * Where the ray receiver + t·direction (unit) meets the emitter's emitting face;
 * null when it misses, meets the back face, or the emitter is delta.
 */
export function intersectEmitter(
	emitter: Emitter,
	receiver: Vec3,
	direction: Vec3,
): { readonly distance: number; readonly cosLight: number } | null {
	if (emitter.kind === 'point') return null;
	if (emitter.kind === 'cone') {
		if (emitter.angularRadius === 0) return null;
		const cos = dot(direction, emitter.direction);
		// Inside the cap: angle ≤ α, compared as 1 − cos ≤ 1 − cos α.
		return 1 - cos <= coneSolidAngle(emitter.angularRadius) / (2 * Math.PI)
			? { distance: Infinity, cosLight: 1 }
			: null;
	}
	const n = emitterNormal(emitter);
	const cosLight = -dot(n, direction);
	if (!(cosLight > 0)) return null;
	const distance = dot(n, sub(emitter.center, receiver)) / -cosLight;
	if (!(distance > 0) || !Number.isFinite(distance)) return null;
	const hit: Vec3 = [
		receiver[0] + distance * direction[0] - emitter.center[0],
		receiver[1] + distance * direction[1] - emitter.center[1],
		receiver[2] + distance * direction[2] - emitter.center[2],
	];
	if (emitter.kind === 'disc') {
		return dot(hit, hit) <= emitter.radius * emitter.radius ? { distance, cosLight } : null;
	}
	const lu = length(emitter.u);
	const lv = length(emitter.v);
	return Math.abs(dot(hit, emitter.u)) <= lu * lu && Math.abs(dot(hit, emitter.v)) <= lv * lv
		? { distance, cosLight }
		: null;
}

/**
 * The reverse light-hit density: the solid-angle density `sampleEmitter` assigns
 * to `direction` from `receiver`; 0 where the emitter is not hit or is delta.
 */
export function emitterPdf(emitter: Emitter, receiver: Vec3, direction: Vec3): number {
	const hit = intersectEmitter(emitter, receiver, direction);
	if (!hit) return 0;
	if (emitter.kind === 'cone') return 1 / coneSolidAngle(emitter.angularRadius);
	return (hit.distance * hit.distance) / (emitterArea(emitter) * hit.cosLight);
}

/** Discrete emitter choice proportional to non-negative weights (uniform when all equal). */
export function selectEmitter(
	weights: readonly number[],
	u: number,
): { readonly index: number; readonly probability: number } | null {
	let total = 0;
	for (const w of weights) if (w > 0 && Number.isFinite(w)) total += w;
	if (!(total > 0)) return null;
	let target = u * total;
	let last = -1;
	for (let i = 0; i < weights.length; i++) {
		const w = weights[i]!;
		if (!(w > 0 && Number.isFinite(w))) continue;
		last = i;
		if (target < w) return { index: i, probability: w / total };
		target -= w;
	}
	return { index: last, probability: weights[last]! / total };
}

/** The discrete probability `selectEmitter` assigns to `index`. */
export function selectionProbability(weights: readonly number[], index: number): number {
	let total = 0;
	for (const w of weights) if (w > 0 && Number.isFinite(w)) total += w;
	const w = weights[index] ?? 0;
	return total > 0 && w > 0 && Number.isFinite(w) ? w / total : 0;
}

/**
 * Power-heuristic (β = 2) MIS weight for a strategy with density `pdf` against
 * `other`; both already include their discrete selection probabilities. A delta
 * strategy (`pdf` = Infinity) takes full weight.
 */
export function powerHeuristic(pdf: number, other: number): number {
	if (pdf === Infinity) return 1;
	if (!(pdf > 0)) return 0;
	const a = pdf * pdf;
	const b = other * other;
	return a / (a + b);
}

/**
 * Express a rectangle in a light's local frame: the luminous face lies in the
 * local XY plane, half-width along local +X and half-height along local +Y, and
 * emits toward local −Z (Three's RectAreaLight and the Spot aim). Given the
 * world images of local +X and +Y (unit) it returns the world `rect` whose
 * u × v points along local −Z.
 */
export function rectFromFrame(
	center: Vec3,
	localX: Vec3,
	localY: Vec3,
	width: number,
	height: number,
): RectEmitter {
	// u = −X·w/2 and v = +Y·h/2 give u × v = −(X × Y)·wh/4 = −Z·wh/4.
	return {
		kind: 'rect',
		center,
		u: scale(localX, -width / 2),
		v: scale(localY, height / 2),
	};
}
