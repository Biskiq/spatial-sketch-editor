/**
 * G4 Stage 5a · Defensive directional mixtures and exact projected-area
 * proposal components (A5, A6, D4, D5).
 *
 * Target-area components use `p_ω = p_A d² / |n_t · (−d)|`. Overlapping
 * components are additive mixture terms, never independent sources. Zero-area,
 * backing and singular targets are rejected or handled as separate discrete
 * masses. The defensive floor is never below 1/4 in qualified use.
 */
import type { Vec3 } from '../atmosphere/types';
import {
	emitterArea,
	emitterNormal,
	emitterPoint,
	intersectEmitter,
	tangentFrame,
	type DiscEmitter,
	type RectEmitter,
} from '../emitters/sampling';
import {
	cross3,
	dot3,
	freezeContract,
	isFiniteNumber,
	isNonEmptyString,
	isNonNegativeFinite,
	isPositiveFinite,
	issue,
	type ValidationIssue,
	type ValidationResult,
} from './contract';

const PI = Math.PI;
const TWO_PI = 2 * PI;
export const MIN_DEFENSIVE_BASE_SHARE = 0.25;

function normalizeVec(direction: Vec3): Vec3 {
	const length = Math.hypot(direction[0], direction[1], direction[2]);
	if (!(length > 0) || !Number.isFinite(length))
		throw new Error('Direction must be finite and nonzero.');
	return [direction[0] / length, direction[1] / length, direction[2] / length];
}

function validateUnitInterval(value: number, name: string): number {
	if (!isFiniteNumber(value) || value < 0 || value > 1)
		throw new Error(`${name} must lie in [0, 1].`);
	return value;
}

export type DirectionSample = {
	readonly direction: Vec3;
	/** Conditional density on the unit sphere, integrating to one over support. */
	readonly pdf: number;
};

export type DirectionComponentKind =
	| 'uniform-sphere'
	| 'cosine-hemisphere'
	| 'planar-area-target'
	| 'learned-table';

export type DirectionProposalComponent = {
	readonly id: string;
	readonly kind: DirectionComponentKind;
	readonly measure: 'direction-density';
	readonly storageBytes: number;
	pdf(direction: Vec3): number;
	sample(u1: number, u2: number, u3: number): DirectionSample;
};

export function createUniformSphereComponent(id = 'uniform-sphere'): DirectionProposalComponent {
	if (!isNonEmptyString(id)) throw new Error('Component id must be nonempty.');
	return Object.freeze({
		id,
		kind: 'uniform-sphere' as const,
		measure: 'direction-density' as const,
		storageBytes: 0,
		pdf(direction: Vec3): number {
			const length = Math.hypot(direction[0], direction[1], direction[2]);
			if (!(length > 0) || !Number.isFinite(length)) return 0;
			return 1 / (4 * PI);
		},
		sample(u1: number, u2: number, _u3: number): DirectionSample {
			const v = validateUnitInterval(u1, 'u1');
			const w = validateUnitInterval(u2, 'u2');
			const z = 1 - 2 * v;
			const r = Math.sqrt(Math.max(0, 1 - z * z));
			const phi = TWO_PI * w;
			return {
				direction: [r * Math.cos(phi), r * Math.sin(phi), z],
				pdf: 1 / (4 * PI),
			};
		},
	});
}

export function createCosineHemisphereComponent(
	axis: Vec3,
	id = 'cosine-hemisphere',
): DirectionProposalComponent {
	if (!isNonEmptyString(id)) throw new Error('Component id must be nonempty.');
	const n = normalizeVec(axis);
	const [t, b] = tangentFrame(n);
	return Object.freeze({
		id,
		kind: 'cosine-hemisphere' as const,
		measure: 'direction-density' as const,
		storageBytes: 0,
		pdf(direction: Vec3): number {
			const cos = dot3(direction, n);
			return cos > 0 ? cos / PI : 0;
		},
		sample(u1: number, u2: number, _u3: number): DirectionSample {
			const v = validateUnitInterval(u1, 'u1');
			const w = validateUnitInterval(u2, 'u2');
			const r = Math.sqrt(v);
			const phi = TWO_PI * w;
			const x = r * Math.cos(phi);
			const y = r * Math.sin(phi);
			const z = Math.sqrt(Math.max(0, 1 - v));
			return {
				direction: [
					x * t[0] + y * b[0] + z * n[0],
					x * t[1] + y * b[1] + z * n[1],
					x * t[2] + y * b[2] + z * n[2],
				],
				pdf: z / PI,
			};
		},
	});
}

export type PlanarTargetShape =
	| {
			readonly kind: 'rect';
			readonly center: Vec3;
			readonly u: Vec3;
			readonly v: Vec3;
	  }
	| {
			readonly kind: 'disc';
			readonly center: Vec3;
			readonly normal: Vec3;
			readonly radius: number;
	  }
	| {
			readonly kind: 'annulus';
			readonly center: Vec3;
			readonly normal: Vec3;
			readonly innerRadius: number;
			readonly outerRadius: number;
	  };

export type PlanarTargetSupport =
	| { readonly kind: 'positive'; readonly area: number; readonly normal: Vec3 }
	| {
			readonly kind: 'zero-area' | 'zero-support-backface' | 'singular';
			readonly area: number;
			readonly normal: Vec3 | null;
	  };

function rectShape(center: Vec3, u: Vec3, v: Vec3): Extract<PlanarTargetShape, { kind: 'rect' }> {
	return { kind: 'rect', center, u, v };
}

function discShape(
	center: Vec3,
	normal: Vec3,
	radius: number,
): Extract<PlanarTargetShape, { kind: 'disc' }> {
	return { kind: 'disc', center, normal, radius };
}

function annulusShape(
	center: Vec3,
	normal: Vec3,
	innerRadius: number,
	outerRadius: number,
): Extract<PlanarTargetShape, { kind: 'annulus' }> {
	return { kind: 'annulus', center, normal, innerRadius, outerRadius };
}

function planarSupportFromOffset(
	area: number,
	normal: Vec3,
	center: Vec3,
	origin: Vec3,
): PlanarTargetSupport {
	const offset = dot3(normal, [
		origin[0] - center[0],
		origin[1] - center[1],
		origin[2] - center[2],
	]);
	if (Math.abs(offset) <= 1e-9) return { kind: 'singular', area, normal };
	if (offset < 0) return { kind: 'zero-support-backface', area, normal };
	return { kind: 'positive', area, normal };
}

export function planarTargetSupport(shape: PlanarTargetShape, origin: Vec3): PlanarTargetSupport {
	if (shape.kind === 'rect') {
		const normal = emitterNormal({ kind: 'rect', center: shape.center, u: shape.u, v: shape.v });
		const area = emitterArea({ kind: 'rect', center: shape.center, u: shape.u, v: shape.v });
		if (!(area > 0) || !Number.isFinite(area)) return { kind: 'zero-area', area: 0, normal };
		return planarSupportFromOffset(area, normal, shape.center, origin);
	}
	if (shape.kind === 'disc') {
		const normal = normalizeVec(shape.normal);
		const area = PI * shape.radius * shape.radius;
		if (!(shape.radius > 0) || !Number.isFinite(area) || !(area > 0))
			return { kind: 'zero-area', area: Math.max(0, area || 0), normal };
		return planarSupportFromOffset(area, normal, shape.center, origin);
	}
	const normal = normalizeVec(shape.normal);
	const inner = shape.innerRadius;
	const outer = shape.outerRadius;
	if (!isNonNegativeFinite(inner) || !isPositiveFinite(outer) || outer <= inner)
		return { kind: 'zero-area', area: 0, normal };
	const area = PI * (outer * outer - inner * inner);
	return planarSupportFromOffset(area, normal, shape.center, origin);
}

function targetSamplePoint(
	shape: PlanarTargetShape,
	u1: number,
	u2: number,
): { readonly point: Vec3; readonly normal: Vec3; readonly area: number } {
	if (shape.kind === 'rect') {
		const emitter: RectEmitter = {
			kind: 'rect',
			center: shape.center,
			u: shape.u,
			v: shape.v,
		};
		const area = emitterArea(emitter);
		if (!(area > 0) || !Number.isFinite(area))
			throw new Error('Invalid planar rect target (zero area).');
		return {
			point: emitterPoint(emitter, u1, u2),
			normal: emitterNormal(emitter),
			area,
		};
	}
	if (shape.kind === 'disc') {
		const emitter: DiscEmitter = {
			kind: 'disc',
			center: shape.center,
			normal: normalizeVec(shape.normal),
			radius: shape.radius,
		};
		return {
			point: emitterPoint(emitter, u1, u2),
			normal: normalizeVec(shape.normal),
			area: PI * shape.radius * shape.radius,
		};
	}
	const normal = normalizeVec(shape.normal);
	const [t, b] = tangentFrame(normal);
	const r2 =
		shape.innerRadius * shape.innerRadius +
		u1 * (shape.outerRadius * shape.outerRadius - shape.innerRadius * shape.innerRadius);
	const radius = Math.sqrt(Math.max(0, r2));
	const phi = TWO_PI * u2;
	const point: Vec3 = [
		shape.center[0] + radius * (Math.cos(phi) * t[0] + Math.sin(phi) * b[0]),
		shape.center[1] + radius * (Math.cos(phi) * t[1] + Math.sin(phi) * b[1]),
		shape.center[2] + radius * (Math.cos(phi) * t[2] + Math.sin(phi) * b[2]),
	];
	return {
		point,
		normal,
		area: PI * (shape.outerRadius * shape.outerRadius - shape.innerRadius * shape.innerRadius),
	};
}

function targetIntersection(
	shape: PlanarTargetShape,
	origin: Vec3,
	direction: Vec3,
): { readonly distance: number; readonly cosLight: number; readonly area: number } | null {
	if (shape.kind === 'rect') {
		const emitter: RectEmitter = {
			kind: 'rect',
			center: shape.center,
			u: shape.u,
			v: shape.v,
		};
		const hit = intersectEmitter(emitter, origin, direction);
		if (!hit) return null;
		return {
			distance: hit.distance,
			cosLight: hit.cosLight,
			area: emitterArea(emitter),
		};
	}
	const normal = normalizeVec(shape.normal);
	const cosLight = -dot3(normal, direction);
	if (!(cosLight > 0)) return null;
	const numerator = dot3(normal, [
		origin[0] - shape.center[0],
		origin[1] - shape.center[1],
		origin[2] - shape.center[2],
	]);
	const distance = numerator / cosLight;
	if (!(distance > 0) || !Number.isFinite(distance)) return null;
	const hit: Vec3 = [
		origin[0] + distance * direction[0] - shape.center[0],
		origin[1] + distance * direction[1] - shape.center[1],
		origin[2] + distance * direction[2] - shape.center[2],
	];
	if (shape.kind === 'disc') {
		if (dot3(hit, hit) > shape.radius * shape.radius) return null;
		return { distance, cosLight, area: PI * shape.radius * shape.radius };
	}
	const r2 = dot3(hit, hit);
	if (r2 < shape.innerRadius * shape.innerRadius || r2 > shape.outerRadius * shape.outerRadius)
		return null;
	return {
		distance,
		cosLight,
		area: PI * (shape.outerRadius * shape.outerRadius - shape.innerRadius * shape.innerRadius),
	};
}

export type PlanarAreaTargetOptions = {
	readonly id: string;
	readonly origin: Vec3;
	readonly shape: PlanarTargetShape;
};

export function createPlanarAreaTargetComponent(
	options: PlanarAreaTargetOptions,
): DirectionProposalComponent {
	if (!isNonEmptyString(options.id)) throw new Error('Component id must be nonempty.');
	const normalizedShape: PlanarTargetShape =
		options.shape.kind === 'rect'
			? {
					kind: 'rect',
					center: [...options.shape.center] as Vec3,
					u: [...options.shape.u] as Vec3,
					v: [...options.shape.v] as Vec3,
				}
			: options.shape.kind === 'disc'
				? {
						kind: 'disc',
						center: [...options.shape.center] as Vec3,
						normal: [...options.shape.normal] as Vec3,
						radius: options.shape.radius,
					}
				: {
						kind: 'annulus',
						center: [...options.shape.center] as Vec3,
						normal: [...options.shape.normal] as Vec3,
						innerRadius: options.shape.innerRadius,
						outerRadius: options.shape.outerRadius,
					};
	const support = planarTargetSupport(normalizedShape, options.origin);
	if (support.kind !== 'positive') {
		throw new Error(
			`Planar target "${options.id}" has no positive front-facing support (${support.kind}).`,
		);
	}
	const origin: Vec3 = [options.origin[0], options.origin[1], options.origin[2]];
	return Object.freeze({
		id: options.id,
		kind: 'planar-area-target' as const,
		measure: 'direction-density' as const,
		storageBytes: 128,
		pdf(direction: Vec3): number {
			const hit = targetIntersection(normalizedShape, origin, direction);
			if (!hit) return 0;
			return (hit.distance * hit.distance) / (hit.area * hit.cosLight);
		},
		sample(u1: number, u2: number, _u3: number): DirectionSample {
			const v = validateUnitInterval(u1, 'u1');
			const w = validateUnitInterval(u2, 'u2');
			const sampled = targetSamplePoint(normalizedShape, v, w);
			const delta: Vec3 = [
				sampled.point[0] - origin[0],
				sampled.point[1] - origin[1],
				sampled.point[2] - origin[2],
			];
			const distance = Math.hypot(delta[0], delta[1], delta[2]);
			if (!(distance > 0) || !Number.isFinite(distance))
				throw new Error(`Target "${options.id}" sample coincides with origin.`);
			const direction: Vec3 = [delta[0] / distance, delta[1] / distance, delta[2] / distance];
			const cosLight = -dot3(sampled.normal, direction);
			if (!(cosLight > 0)) throw new Error(`Target "${options.id}" sampled a back-facing point.`);
			const pA = 1 / sampled.area;
			return {
				direction,
				pdf: (pA * distance * distance) / cosLight,
			};
		},
	});
}

export function createRectTargetComponent(
	id: string,
	origin: Vec3,
	emitter: RectEmitter,
): DirectionProposalComponent {
	return createPlanarAreaTargetComponent({
		id,
		origin,
		shape: rectShape(emitter.center, emitter.u, emitter.v),
	});
}

export function createDiscTargetComponent(
	id: string,
	origin: Vec3,
	emitter: DiscEmitter | { readonly center: Vec3; readonly normal: Vec3; readonly radius: number },
): DirectionProposalComponent {
	return createPlanarAreaTargetComponent({
		id,
		origin,
		shape: discShape(emitter.center, emitter.normal, emitter.radius),
	});
}

export function createAnnulusTargetComponent(
	id: string,
	origin: Vec3,
	shape: {
		readonly center: Vec3;
		readonly normal: Vec3;
		readonly innerRadius: number;
		readonly outerRadius: number;
	},
): DirectionProposalComponent {
	return createPlanarAreaTargetComponent({
		id,
		origin,
		shape: annulusShape(shape.center, shape.normal, shape.innerRadius, shape.outerRadius),
	});
}

export type BoundsTargets = {
	readonly min: Vec3;
	readonly max: Vec3;
};

/**
 * Geometry-guided emission toward projected reflector/box bounds: build one
 * front-facing rectangular component for each face visible from `origin`.
 */
export function createBoundsFaceTargets(
	origin: Vec3,
	bounds: BoundsTargets,
	options: { readonly idPrefix?: string; readonly minFacing?: number } = {},
): readonly DirectionProposalComponent[] {
	const { min, max } = bounds;
	for (let axis = 0; axis < 3; axis += 1) {
		if (!Number.isFinite(min[axis]!) || !Number.isFinite(max[axis]!))
			throw new Error('Bounds must be finite.');
		if (max[axis]! <= min[axis]!) throw new Error('Bounds max must exceed min on every axis.');
	}
	const cx = 0.5 * (min[0] + max[0]);
	const cy = 0.5 * (min[1] + max[1]);
	const cz = 0.5 * (min[2] + max[2]);
	const hx = 0.5 * (max[0] - min[0]);
	const hy = 0.5 * (max[1] - min[1]);
	const hz = 0.5 * (max[2] - min[2]);
	const prefix = options.idPrefix ?? 'bounds-face';
	const minFacing = options.minFacing ?? 1e-9;
	const candidates: {
		readonly name: string;
		readonly center: Vec3;
		readonly u: Vec3;
		readonly v: Vec3;
		readonly normal: Vec3;
	}[] = [
		{
			name: 'px',
			center: [max[0], cy, cz],
			u: [0, hy, 0],
			v: [0, 0, hz],
			normal: [1, 0, 0],
		},
		{
			name: 'nx',
			center: [min[0], cy, cz],
			u: [0, 0, hz],
			v: [0, hy, 0],
			normal: [-1, 0, 0],
		},
		{
			name: 'py',
			center: [cx, max[1], cz],
			u: [0, 0, hz],
			v: [hx, 0, 0],
			normal: [0, 1, 0],
		},
		{
			name: 'ny',
			center: [cx, min[1], cz],
			u: [hx, 0, 0],
			v: [0, 0, hz],
			normal: [0, -1, 0],
		},
		{
			name: 'pz',
			center: [cx, cy, max[2]],
			u: [hx, 0, 0],
			v: [0, hy, 0],
			normal: [0, 0, 1],
		},
		{
			name: 'nz',
			center: [cx, cy, min[2]],
			u: [0, hy, 0],
			v: [hx, 0, 0],
			normal: [0, 0, -1],
		},
	];
	const targets: DirectionProposalComponent[] = [];
	for (const face of candidates) {
		const cross = cross3(face.u, face.v);
		const crossNorm = Math.hypot(cross[0], cross[1], cross[2]);
		if (!(crossNorm > 0)) continue;
		const normal: Vec3 = [cross[0] / crossNorm, cross[1] / crossNorm, cross[2] / crossNorm];
		const facing = dot3(normal, [
			origin[0] - face.center[0],
			origin[1] - face.center[1],
			origin[2] - face.center[2],
		]);
		if (facing <= minFacing) continue;
		targets.push(
			createRectTargetComponent(`${prefix}-${face.name}`, origin, {
				kind: 'rect',
				center: face.center,
				u: face.u,
				v: face.v,
			}),
		);
	}
	return targets;
}

export type DiscreteDirectionMass = {
	readonly id: string;
	readonly direction: Vec3;
	readonly probability: number;
};

export function validateDiscreteDirectionMass(
	mass: DiscreteDirectionMass,
	path = '$',
): ValidationResult<DiscreteDirectionMass> {
	const issues: ValidationIssue[] = [];
	if (!isNonEmptyString(mass.id))
		issues.push(issue(`${path}.id`, 'invalid-mass-id', 'Mass id is required.'));
	if (!isPositiveFinite(mass.probability) || mass.probability > 1)
		issues.push(
			issue(`${path}.probability`, 'invalid-mass-probability', 'Probability must lie in (0, 1].'),
		);
	const length = Math.hypot(mass.direction[0], mass.direction[1], mass.direction[2]);
	if (!(length > 0) || !Number.isFinite(length))
		issues.push(
			issue(`${path}.direction`, 'invalid-direction', 'Direction must be finite and nonzero.'),
		);
	return issues.length
		? { ok: false, issues }
		: {
				ok: true,
				value: freezeContract({
					id: mass.id,
					direction: [
						mass.direction[0] / length,
						mass.direction[1] / length,
						mass.direction[2] / length,
					] as Vec3,
					probability: mass.probability,
				}),
			};
}

export type DefensiveMixtureTarget = {
	readonly component: DirectionProposalComponent;
	readonly weight: number;
};

export type DefensiveMixtureTargetRecord = {
	readonly id: string;
	readonly kind: DirectionComponentKind;
	readonly weight: number;
	readonly alpha: number;
};

export type DefensiveDirectionMixture = {
	readonly id: string;
	readonly baseShare: number;
	readonly base: DirectionProposalComponent;
	readonly targets: readonly DefensiveMixtureTargetRecord[];
	readonly storageBytes: number;
	pdf(direction: Vec3): number;
	sample(
		uChoice: number,
		u1: number,
		u2: number,
		u3: number,
	): {
		readonly direction: Vec3;
		readonly pdf: number;
		readonly componentId: string;
		readonly componentDensity: number;
	};
	baseOverMixture(direction: Vec3): number;
	mixtureOverBase(direction: Vec3): number;
};

export type DefensiveMixtureOptions = {
	readonly id: string;
	readonly base: DirectionProposalComponent;
	readonly targets: readonly DefensiveMixtureTarget[];
	/** Must be at least 1/4 for a qualified defensive mixture. */
	readonly baseShare: number;
};

export function createDefensiveDirectionMixture(
	options: DefensiveMixtureOptions,
): DefensiveDirectionMixture {
	if (!isNonEmptyString(options.id)) throw new Error('Mixture id must be nonempty.');
	if (!isNonEmptyString(options.base.id)) throw new Error('Base component id must be nonempty.');
	if (
		!isFiniteNumber(options.baseShare) ||
		options.baseShare < MIN_DEFENSIVE_BASE_SHARE ||
		options.baseShare > 1
	)
		throw new Error(
			`Defensive baseShare must lie in [${MIN_DEFENSIVE_BASE_SHARE}, 1] (got ${String(options.baseShare)}).`,
		);
	const seen = new Set<string>([options.base.id]);
	let weightSum = 0;
	for (const target of options.targets) {
		if (!isNonEmptyString(target.component.id))
			throw new Error('Target component id must be nonempty.');
		if (seen.has(target.component.id))
			throw new Error(`Duplicate mixture component id "${target.component.id}".`);
		seen.add(target.component.id);
		if (!isPositiveFinite(target.weight))
			throw new Error(`Target "${target.component.id}" weight must be positive and finite.`);
		weightSum += target.weight;
	}
	if (options.targets.length === 0 && options.baseShare !== 1)
		throw new Error('A target-free mixture must declare baseShare = 1.');
	if (options.targets.length > 0 && !(weightSum > 0))
		throw new Error('Mixture target weight sum must be positive.');
	if (options.targets.length > 0 && options.baseShare >= 1)
		throw new Error('A mixture with positive target weights must reserve positive target share.');
	const records: DefensiveMixtureTargetRecord[] = options.targets.map((target) =>
		Object.freeze({
			id: target.component.id,
			kind: target.component.kind,
			weight: target.weight,
			alpha: weightSum > 0 ? target.weight / weightSum : 0,
		}),
	);
	const targets = options.targets.map((target, index) => ({
		component: target.component,
		alpha: records[index]!.alpha,
	}));
	const baseShare = options.baseShare;
	const targetShare = 1 - baseShare;
	const storageBytes =
		options.base.storageBytes +
		options.targets.reduce((sum, target) => sum + target.component.storageBytes, 0) +
		records.length * 64 +
		128;

	const mixture: DefensiveDirectionMixture = {
		id: options.id,
		baseShare,
		base: options.base,
		targets: Object.freeze(records),
		storageBytes,
		pdf(direction: Vec3): number {
			let sum = baseShare * options.base.pdf(direction);
			for (let index = 0; index < targets.length; index += 1) {
				const target = targets[index]!;
				sum += targetShare * target.alpha * target.component.pdf(direction);
			}
			return sum;
		},
		sample(uChoice: number, u1: number, u2: number, u3: number) {
			const choice = validateUnitInterval(uChoice, 'uChoice');
			if (targets.length === 0 || choice < baseShare) {
				const sample = options.base.sample(u1, u2, u3);
				return {
					direction: sample.direction,
					pdf: mixture.pdf(sample.direction),
					componentId: options.base.id,
					componentDensity: sample.pdf,
				};
			}
			let remaining = (choice - baseShare) / targetShare;
			let chosen = targets[targets.length - 1]!;
			for (let index = 0; index < targets.length; index += 1) {
				const alpha = records[index]!.alpha;
				if (remaining < alpha) {
					chosen = targets[index]!;
					break;
				}
				remaining -= alpha;
			}
			const sample = chosen.component.sample(u1, u2, u3);
			if (!(sample.pdf > 0) || !Number.isFinite(sample.pdf))
				throw new Error(
					`Target component "${chosen.component.id}" returned a nonpositive density.`,
				);
			return {
				direction: sample.direction,
				pdf: mixture.pdf(sample.direction),
				componentId: chosen.component.id,
				componentDensity: sample.pdf,
			};
		},
		baseOverMixture(direction: Vec3): number {
			const baseDensity = options.base.pdf(direction);
			const total = mixture.pdf(direction);
			return total > 0 ? baseDensity / total : 0;
		},
		mixtureOverBase(direction: Vec3): number {
			const baseDensity = options.base.pdf(direction);
			return baseDensity > 0 ? mixture.pdf(direction) / baseDensity : 0;
		},
	};
	return Object.freeze(mixture);
}

export type DefensiveSupportDiagnostics = {
	readonly mixtureId: string;
	readonly baseShare: number;
	readonly componentCount: number;
	readonly boundBaseOverMixture: number;
	readonly probedDirections: number;
	readonly maxBaseOverMixture: number;
	readonly maxMixtureOverBase: number;
	readonly minMixtureDensity: number;
	readonly supportGuaranteed: boolean;
	readonly componentRatios: readonly { readonly id: string; readonly alpha: number }[];
};

export function evaluateDefensiveSupportDiagnostics(
	mixture: DefensiveDirectionMixture,
	directions: readonly Vec3[],
): DefensiveSupportDiagnostics {
	if (directions.length === 0)
		throw new Error('Defensive support diagnostics need at least one probe direction.');
	let maxBaseOver = 0;
	let maxMixtureOverBase = 0;
	let minMixture = Number.POSITIVE_INFINITY;
	let supportGuaranteed = true;
	for (const direction of directions) {
		const unit = normalizeVec(direction);
		const base = mixture.base.pdf(unit);
		const pdf = mixture.pdf(unit);
		if (!(base > 0) || !Number.isFinite(pdf) || pdf < 0) {
			supportGuaranteed = false;
			continue;
		}
		if (pdf < mixture.baseShare * base - 1e-12) supportGuaranteed = false;
		const ratio = base / pdf;
		if (ratio > maxBaseOver) maxBaseOver = ratio;
		const other = pdf / base;
		if (other > maxMixtureOverBase) maxMixtureOverBase = other;
		if (pdf < minMixture) minMixture = pdf;
	}
	return freezeContract({
		mixtureId: mixture.id,
		baseShare: mixture.baseShare,
		componentCount: mixture.targets.length + 1,
		boundBaseOverMixture: 1 / mixture.baseShare,
		probedDirections: directions.length,
		maxBaseOverMixture: maxBaseOver,
		maxMixtureOverBase,
		minMixtureDensity: Number.isFinite(minMixture) ? minMixture : 0,
		supportGuaranteed,
		componentRatios: mixture.targets.map((target) => ({
			id: target.id,
			alpha: target.alpha,
		})),
	});
}

export type ProbeDirectionSetOptions = {
	readonly count: number;
	readonly seed?: number;
};

/** Deterministic Fibonacci-sphere probe directions for support diagnostics. */
export function makeProbeDirections(options: ProbeDirectionSetOptions): readonly Vec3[] {
	if (!Number.isInteger(options.count) || options.count <= 0)
		throw new Error('Probe direction count must be a positive integer.');
	const out: Vec3[] = [];
	const goldenAngle = PI * (3 - Math.sqrt(5));
	let state = (options.seed ?? 0x5a17c9e3) >>> 0;
	const next = (): number => {
		state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
		return state / 4294967296;
	};
	for (let index = 0; index < options.count; index += 1) {
		const z = 1 - (2 * (index + 0.5)) / options.count;
		const r = Math.sqrt(Math.max(0, 1 - z * z));
		const phi = goldenAngle * index + next() * 1e-4;
		out.push([r * Math.cos(phi), r * Math.sin(phi), z]);
	}
	return Object.freeze(out);
}
