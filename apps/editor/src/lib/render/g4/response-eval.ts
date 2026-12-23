/**
 * G4 · Stage 4a diffuse response evaluation.
 *
 * The exact RGB reference delegates to the actual G3/C2 material evaluator
 * (`lobes` + `evaluateSurfaceSplit`). The spectral reference evaluates the
 * same material factors at one wavelength with the pinned G3 basis and dual
 * weights. The decomposition below exposes the incident/exit factorization
 * used by separable moments and the joint terms used by bounded angular
 * compression. No Stage 3 transport or Stage 2c worker state is touched.
 */
import {
	CRAFT_COAT_IOR,
	charlieSheen,
	evaluateCraftBsdfSplit,
	ggxLobeAlbedo,
	sheenAlbedo,
	wetBsdf,
	wetDiffuse,
	type CraftBsdf,
} from '@portfolio/project-model/materials';
import type { SurfaceShading } from '../optics/types';
import { LAMBDA_MAX_NM, LAMBDA_MIN_NM, basis, projection, upsample } from '../transport/spectrum';
import { evaluateSurfaceSplit, lobes } from '../transport/surface';
import {
	G4ContractError,
	encodeCanonicalTuple,
	freezeContract,
	isFiniteNumber,
	isNonNegativeFinite,
	isPlainObject,
	issue,
	type ValidationIssue,
} from './contract';
import {
	C2_WET_FILM_MODEL_VALUES,
	type DiffuseResponseFamily,
	type ResponseDescriptor,
	type ResponseSpanQuery,
} from './response-types';

export type Dir = readonly [number, number, number];
export type Rgb = readonly [number, number, number];

export type ResponseIncidentEvent =
	| {
			readonly kind: 'rgb';
			readonly direction: Dir;
			readonly linearRgb: Rgb;
			readonly power: number;
			readonly eventId?: string;
	  }
	| {
			readonly kind: 'spectral';
			readonly direction: Dir;
			readonly wavelengthNm: number;
			readonly measure: number;
			readonly power: number;
			readonly eventId?: string;
	  };

export type ResponseResult = {
	readonly rgb: Rgb;
	readonly incidentPower: number;
};

export type DiffuseKernelTermId = 'lambert' | 'coupled' | 'sheen' | 'base';

export type DiffuseKernelTerm = {
	readonly id: DiffuseKernelTermId;
	readonly angular: (wi: Dir, wo: Dir) => number;
	readonly rgbFactor: Rgb;
	readonly spectralFactor: (lambdaNm: number) => number;
};

export type ResolvedDiffuseMaterial = {
	readonly family: DiffuseResponseFamily;
	readonly craft: boolean;
	readonly wetState: 'dry' | 'porous' | 'nonporous';
	readonly eta: number | null;
	readonly baseKind: 'lambert' | 'dielectric';
	readonly anisotropy: number;
	readonly denom: number;
	readonly cappedRgb: Rgb;
	/** Diffuse share left after the accepted energy cap, for one reflectance value. */
	readonly cappedRho: (rho: number) => number;
	readonly coatWeight: number;
	readonly coatRoughness: number;
	readonly coatEta: number;
	readonly sheenColor: Rgb;
	readonly sheenRoughness: number;
	readonly sheenScale: number;
	readonly incidentFactor: (w: Dir) => number;
	readonly exitFactor: (w: Dir) => number;
};

export type DiffuseKernel = {
	readonly descriptor: ResponseDescriptor;
	readonly material: ResolvedDiffuseMaterial;
	readonly terms: readonly DiffuseKernelTerm[];
	readonly exactSpectralScalar: (wi: Dir, wo: Dir, lambdaNm: number) => number;
};

const PI = Math.PI;

function hasCoat(shading: SurfaceShading): boolean {
	return (shading.clearcoat ?? 0) > 0;
}

function hasSheen(shading: SurfaceShading): boolean {
	return shading.sheen !== undefined && shading.sheen.some((value) => value > 0);
}

function hasAnisotropy(shading: SurfaceShading): boolean {
	return (shading.anisotropy ?? 0) > 1e-4;
}

function effectiveEta(shading: SurfaceShading): number | null {
	if (shading.ior !== undefined && shading.ior > 1) return shading.ior;
	const f0 = Math.max(shading.f0[0], shading.f0[1], shading.f0[2]);
	if (!(f0 > 0)) return null;
	const s = Math.sqrt(Math.min(0.999, f0));
	return (1 + s) / (1 - s);
}

/**
 * Family/material compatibility with the actual G3/C2 evaluator. A descriptor
 * whose family does not match the resolved material path fails closed instead
 * of silently evaluating a different lobe.
 */
export function responseFamilyCompatibilityIssues(
	family: DiffuseResponseFamily,
	shading: SurfaceShading,
	path = '$.shading',
): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	const craft = hasCoat(shading) || hasSheen(shading) || hasAnisotropy(shading);
	const eta = effectiveEta(shading);
	const f0Max = Math.max(shading.f0[0], shading.f0[1], shading.f0[2]);
	if (
		!(shading.metalness >= 0 && shading.metalness <= 1) ||
		(shading.metalness === 1 && shading.rho.some((value) => value > 0))
	) {
		issues.push(
			issue(
				`${path}.metalness`,
				'unsupported-metalness',
				'Metalness must lie in [0, 1], and a pure metal has no diffuse response.',
			),
		);
	}
	if (family === 'lambert-uncoupled') {
		if (f0Max > 0 || (shading.ior ?? 0) > 1 || eta !== null) {
			issues.push(
				issue(
					`${path}.f0`,
					'lambert-has-specular-coupling',
					'Uncoupled Lambert requires zero f0 and no dielectric IOR.',
				),
			);
		}
		if (craft) {
			issues.push(
				issue(
					path,
					'lambert-has-layers',
					'Uncoupled Lambert cannot carry coat, sheen or anisotropy.',
				),
			);
		}
	}
	if (family === 'coupled-dielectric-diffuse') {
		if (hasSheen(shading)) {
			issues.push(issue(path, 'coupled-has-sheen', 'Coupled dielectric diffuse excludes sheen.'));
		}
		if (eta === null) {
			issues.push(
				issue(
					`${path}.f0`,
					'coupled-missing-dielectric',
					'Coupled dielectric diffuse requires f0 > 0 or ior > 1.',
				),
			);
		}
		if (!craft && !(f0Max > 0)) {
			issues.push(
				issue(
					`${path}.f0`,
					'coupled-normal-view-uncoupled',
					'Plain-path coupled dielectric needs f0 > 0 so coupling is active at normal view.',
				),
			);
		}
	}
	if (family === 'charlie-sheen-layered') {
		if (!hasSheen(shading)) {
			issues.push(
				issue(`${path}.sheen`, 'charlie-missing-sheen', 'Charlie layered requires positive sheen.'),
			);
		}
	}
	const wet = shading.wetFilm;
	if (wet !== undefined) {
		if (family !== 'coupled-dielectric-diffuse') {
			issues.push(
				issue(
					`${path}.wetFilm`,
					'wet-film-requires-coupled-family',
					'Stage 4c wet film admission applies only to the coupled dielectric diffuse family.',
				),
			);
		}
		if (hasCoat(shading) || hasSheen(shading) || (wet.porous && hasAnisotropy(shading))) {
			issues.push(
				issue(
					`${path}.wetFilm`,
					'wet-film-dry-layers-unsupported',
					'Wet film replaces dry coat, sheen and (for porous film) anisotropy; those combinations fail closed.',
				),
			);
		}
		if (shading.metalness !== 0) {
			issues.push(
				issue(
					`${path}.metalness`,
					'wet-film-metalness-unsupported',
					'Stage 4c wet descriptors have no metallic share.',
				),
			);
		}
		if (!Number.isFinite(wet.coverage) || wet.coverage <= 0 || wet.coverage > 1) {
			issues.push(
				issue(
					`${path}.wetFilm.coverage`,
					'invalid-wet-coverage',
					'Wet film coverage must be finite in (0, 1].',
				),
			);
		} else if (wet.coverage !== 1) {
			issues.push(
				issue(
					`${path}.wetFilm.coverage`,
					'partial-wet-coverage-requires-bridge',
					'Stage 4c wet descriptors admit full coverage only; partial coverage stays on the exact C2 bridge.',
				),
			);
		}
		if (typeof wet.porous !== 'boolean') {
			issues.push(
				issue(
					`${path}.wetFilm.porous`,
					'invalid-porous-flag',
					'Wet film porous flag must be boolean.',
				),
			);
		}
		if (
			wet.internalDiffuse !== C2_WET_FILM_MODEL_VALUES.internalDiffuse ||
			wet.externalDiffuse !== C2_WET_FILM_MODEL_VALUES.externalDiffuse ||
			wet.filmEta !== C2_WET_FILM_MODEL_VALUES.filmEta ||
			wet.filmRoughness !== C2_WET_FILM_MODEL_VALUES.filmRoughness
		) {
			issues.push(
				issue(
					`${path}.wetFilm`,
					'unsupported-wet-film-model',
					'Wet film metadata must use the exact C2 wetBsdf constants.',
				),
			);
		}
	}
	return issues;
}

/**
 * The diffuse family a surface answers with, or null when it has no diffuse share or no accepted
 * family. Transport, storage, publication and the eye all ask this one function, so a receiver is
 * never collected under one family and read under another.
 */
export function diffuseResponseFamily(shading: SurfaceShading): DiffuseResponseFamily | null {
	if (!shading.rho.some((value) => value > 0)) return null;
	for (const family of [
		'lambert-uncoupled',
		'coupled-dielectric-diffuse',
		'charlie-sheen-layered',
	] as const)
		if (responseFamilyCompatibilityIssues(family, shading).length === 0) return family;
	return null;
}

/** True when a descriptor carries a valid C2 wet-film state (dry never qualifies). */
export function supportsWetFilmDescriptor(descriptor: ResponseDescriptor): boolean {
	const wet = descriptor.shading.wetFilm;
	if (wet === undefined) return false;
	return (
		responseFamilyCompatibilityIssues(descriptor.family, descriptor.shading).length === 0 &&
		wet.coverage === 1
	);
}

/**
 * Build the exact C2 craft BSDF for a shading carrying wet-film metadata. The
 * dry input mirrors `transport/surface.ts` so the C2 `wetBsdf` transition is
 * identical to the package model; dry shading returns null and stays on the
 * existing G3 path.
 */
export function wetFilmCraftBsdf(shading: SurfaceShading): CraftBsdf | null {
	const wet = shading.wetFilm;
	if (wet === undefined) return null;
	const eta = effectiveEta(shading);
	const lobe = {
		roughness: shading.roughness,
		anisotropy: shading.anisotropy ?? 0,
		swap: false,
	};
	const dry: CraftBsdf = {
		base:
			eta === null
				? [
						{
							kind: 'lambert' as const,
							weight: 1,
							diffuse: [shading.rho[0], shading.rho[1], shading.rho[2]] as const,
						},
					]
				: [
						{
							kind: 'dielectric' as const,
							weight: 1,
							diffuse: [shading.rho[0], shading.rho[1], shading.rho[2]] as const,
							eta,
							lobe,
						},
					],
		...(hasCoat(shading)
			? {
					coat: {
						weight: shading.clearcoat!,
						roughness: shading.clearcoatRoughness ?? 0,
					},
				}
			: {}),
		...(hasSheen(shading)
			? {
					sheen: {
						color: [shading.sheen![0], shading.sheen![1], shading.sheen![2]] as const,
						roughness: shading.sheenRoughness ?? 1,
					},
				}
			: {}),
	};
	return wetBsdf(dry, { uptake: 1, porous: wet.porous }, wet.coverage);
}

function makeResolvedMaterial(descriptor: ResponseDescriptor): ResolvedDiffuseMaterial {
	const { shading, family } = descriptor;
	const wet = shading.wetFilm;
	const dryCraft = hasCoat(shading) || hasSheen(shading) || hasAnisotropy(shading);
	const craft = dryCraft || wet !== undefined;
	const dryEta = effectiveEta(shading);
	const porous = wet?.porous === true;
	const wetState: ResolvedDiffuseMaterial['wetState'] =
		wet === undefined ? 'dry' : porous ? 'porous' : 'nonporous';
	const eta = wet === undefined ? dryEta : porous ? C2_WET_FILM_MODEL_VALUES.filmEta : dryEta;
	const baseKind: 'lambert' | 'dielectric' =
		wet !== undefined && porous ? 'dielectric' : eta === null ? 'lambert' : 'dielectric';
	const roughness =
		wet !== undefined && porous ? C2_WET_FILM_MODEL_VALUES.filmRoughness : shading.roughness;
	const anisotropy = wet !== undefined && porous ? 0 : dryCraft ? (shading.anisotropy ?? 0) : 0;
	const avg =
		baseKind === 'dielectric' ? ggxLobeAlbedo(roughness, anisotropy, eta, [0, 0, 1]).average : 0;
	const denom = baseKind === 'dielectric' ? Math.max(1e-6, 1 - avg) : 1;
	const capLambert = family === 'charlie-sheen-layered';
	// `rho` already holds the dielectric share `1 − metalness`. A layered surface weights its
	// dielectric component by that share, so the share divides out before the cap and returns after
	// it. A plain partial metal has no cap and no incident-side coupling in the accepted evaluator.
	const plainMetal = !craft && shading.metalness > 0;
	const share = craft && wet === undefined ? 1 - shading.metalness : 1;
	const capped = (rho: number): number =>
		plainMetal ? rho : share * Math.min(1, rho / Math.max(1e-6, share * denom));
	const cappedRgb: Rgb =
		wet !== undefined && porous
			? ([
					wetDiffuse(
						shading.rho[0],
						C2_WET_FILM_MODEL_VALUES.externalDiffuse,
						C2_WET_FILM_MODEL_VALUES.internalDiffuse,
					),
					wetDiffuse(
						shading.rho[1],
						C2_WET_FILM_MODEL_VALUES.externalDiffuse,
						C2_WET_FILM_MODEL_VALUES.internalDiffuse,
					),
					wetDiffuse(
						shading.rho[2],
						C2_WET_FILM_MODEL_VALUES.externalDiffuse,
						C2_WET_FILM_MODEL_VALUES.internalDiffuse,
					),
				] as const)
			: wet !== undefined
				? ([shading.rho[0], shading.rho[1], shading.rho[2]] as const)
				: baseKind === 'dielectric'
					? ([capped(shading.rho[0]), capped(shading.rho[1]), capped(shading.rho[2])] as const)
					: capLambert
						? ([capped(shading.rho[0]), capped(shading.rho[1]), capped(shading.rho[2])] as const)
						: ([shading.rho[0], shading.rho[1], shading.rho[2]] as const);
	const coatWeight =
		wet === undefined ? (hasCoat(shading) ? shading.clearcoat! : 0) : porous ? 0 : 1;
	const coatRoughness =
		wet === undefined
			? (shading.clearcoatRoughness ?? 0)
			: porous
				? 0
				: C2_WET_FILM_MODEL_VALUES.filmRoughness;
	const coatEta =
		wet === undefined ? CRAFT_COAT_IOR : porous ? CRAFT_COAT_IOR : C2_WET_FILM_MODEL_VALUES.filmEta;
	const sheenColor: Rgb =
		wet === undefined && hasSheen(shading)
			? ([shading.sheen![0], shading.sheen![1], shading.sheen![2]] as const)
			: ([0, 0, 0] as const);
	const sheenRoughness = shading.sheenRoughness ?? 1;
	const sheenScale = Math.max(sheenColor[0], sheenColor[1], sheenColor[2]);
	const through = (w: Dir): number => {
		if (coatWeight <= 0) return 1;
		const c = coatWeight * ggxLobeAlbedo(coatRoughness, 0, coatEta, w).e;
		return 1 - c;
	};
	const exitFactor = (w: Dir): number => {
		if (family === 'lambert-uncoupled') return 1;
		if (baseKind === 'lambert') return through(w);
		const e = ggxLobeAlbedo(roughness, anisotropy, eta, w).e;
		return through(w) * (1 - e);
	};
	return {
		family,
		craft,
		wetState,
		eta,
		baseKind,
		anisotropy,
		denom,
		cappedRgb,
		coatWeight,
		coatRoughness,
		coatEta,
		sheenColor,
		sheenRoughness,
		sheenScale,
		cappedRho: capped,
		incidentFactor: plainMetal ? () => 1 : exitFactor,
		exitFactor,
	};
}

function charlieLobe(wi: Dir, wo: Dir, sheenRoughness: number, sheenScale: number): number {
	if (sheenScale <= 0 || wi[2] <= 0 || wo[2] <= 0) return 0;
	const hx = wi[0] + wo[0];
	const hy = wi[1] + wo[1];
	const hz = wi[2] + wo[2];
	const len = Math.hypot(hx, hy, hz);
	if (len <= 1e-12) return 0;
	return charlieSheen(wi[2], wo[2], hz / len, sheenRoughness);
}

function keepAttenuation(wi: Dir, wo: Dir, sheenRoughness: number, sheenScale: number): number {
	if (sheenScale <= 0) return 1;
	return Math.max(
		0,
		1 - sheenScale * Math.max(sheenAlbedo(sheenRoughness, wi), sheenAlbedo(sheenRoughness, wo)),
	);
}

/** Resolve the material decomposition and exact spectral scalar evaluator. */
export function resolveDiffuseKernel(descriptor: ResponseDescriptor): DiffuseKernel {
	const issues = responseFamilyCompatibilityIssues(descriptor.family, descriptor.shading);
	if (issues.length) throw new G4ContractError('ResponseDescriptor', issues);
	const material = makeResolvedMaterial(descriptor);
	const { shading, family } = descriptor;
	const terms: DiffuseKernelTerm[] = [];
	if (family === 'lambert-uncoupled') {
		const rgbFactor: Rgb = [shading.rho[0] / PI, shading.rho[1] / PI, shading.rho[2] / PI];
		terms.push({
			id: 'lambert',
			angular: () => 1,
			rgbFactor,
			spectralFactor: (lambdaNm) => upsample(shading.rho, lambdaNm) / PI,
		});
	} else if (family === 'coupled-dielectric-diffuse') {
		const baseDenom = material.baseKind === 'dielectric' ? material.denom : 1;
		const rgbFactor: Rgb = [
			material.cappedRgb[0] / baseDenom,
			material.cappedRgb[1] / baseDenom,
			material.cappedRgb[2] / baseDenom,
		];
		terms.push({
			id: 'coupled',
			angular: (wi, wo) =>
				(wi[2] > 0 && wo[2] > 0 ? material.incidentFactor(wi) * material.exitFactor(wo) : 0) / PI,
			rgbFactor,
			spectralFactor: (lambdaNm) => {
				if (material.wetState === 'porous') {
					return (
						wetDiffuse(
							upsample(shading.rho, lambdaNm),
							C2_WET_FILM_MODEL_VALUES.externalDiffuse,
							C2_WET_FILM_MODEL_VALUES.internalDiffuse,
						) / baseDenom
					);
				}
				if (material.wetState === 'nonporous') {
					return upsample(shading.rho, lambdaNm) / baseDenom;
				}
				return material.cappedRho(upsample(shading.rho, lambdaNm)) / material.denom;
			},
		});
	} else {
		const sheenFactor: Rgb = material.sheenColor;
		terms.push({
			id: 'sheen',
			angular: (wi, wo) => charlieLobe(wi, wo, material.sheenRoughness, material.sheenScale),
			rgbFactor: sheenFactor,
			spectralFactor: (lambdaNm) => upsample(material.sheenColor, lambdaNm),
		});
		const baseRgbFactor: Rgb =
			material.baseKind === 'dielectric'
				? ([
						material.cappedRgb[0] / material.denom,
						material.cappedRgb[1] / material.denom,
						material.cappedRgb[2] / material.denom,
					] as const)
				: material.cappedRgb;
		terms.push({
			id: 'base',
			angular: (wi, wo) => {
				if (wi[2] <= 0 || wo[2] <= 0) return 0;
				const keep = keepAttenuation(wi, wo, material.sheenRoughness, material.sheenScale);
				return (keep * material.incidentFactor(wi) * material.exitFactor(wo)) / PI;
			},
			rgbFactor: baseRgbFactor,
			spectralFactor: (lambdaNm) =>
				material.cappedRho(upsample(shading.rho, lambdaNm)) / material.denom,
		});
	}
	const exactSpectralScalar = (wi: Dir, wo: Dir, lambdaNm: number): number => {
		if (wi[2] <= 0 || wo[2] <= 0) return 0;
		let sum = 0;
		for (const term of terms) sum += term.spectralFactor(lambdaNm) * term.angular(wi, wo);
		return sum;
	};
	return { descriptor, material, terms, exactSpectralScalar };
}

/** Decomposed RGB kernel (the exact RGB reference is `evaluateExactKernelRgb`). */
export function evaluateRgbKernel(kernel: DiffuseKernel, wi: Dir, wo: Dir): Rgb {
	if (wi[2] <= 0 || wo[2] <= 0) return [0, 0, 0];
	const out: [number, number, number] = [0, 0, 0];
	for (const term of kernel.terms) {
		const angular = term.angular(wi, wo);
		out[0] += term.rgbFactor[0] * angular;
		out[1] += term.rgbFactor[1] * angular;
		out[2] += term.rgbFactor[2] * angular;
	}
	return [out[0], out[1], out[2]];
}

/** Actual G3/C2 diffuse evaluator, used as the exact RGB reference. */
export function evaluateExactKernelRgb(descriptor: ResponseDescriptor, wi: Dir, wo: Dir): Rgb {
	if (descriptor.spectral.kind !== 'rgb') {
		throw new G4ContractError('ResponseDescriptor', [
			issue(
				'$.spectral.kind',
				'rgb-kernel-requires-rgb-descriptor',
				'Exact RGB kernel requires an RGB spectral descriptor.',
			),
		]);
	}
	const familyIssues = responseFamilyCompatibilityIssues(descriptor.family, descriptor.shading);
	if (familyIssues.length) throw new G4ContractError('ResponseDescriptor', familyIssues);
	if (wi[2] <= 0 || wo[2] <= 0) return [0, 0, 0];
	const wet = wetFilmCraftBsdf(descriptor.shading);
	if (wet !== null) {
		const { diffuse } = evaluateCraftBsdfSplit(wet, wi, wo);
		return [diffuse[0], diffuse[1], diffuse[2]];
	}
	const lobe = lobes(descriptor.shading, wo, false);
	const { diffuse } = evaluateSurfaceSplit(lobe, wo, wi);
	return [diffuse[0], diffuse[1], diffuse[2]];
}

export function responseDescriptorKey(descriptor: ResponseDescriptor): string {
	return encodeCanonicalTuple([
		descriptor.recipeVersion,
		descriptor.identityVersion,
		descriptor.materialGeneration,
		descriptor.class,
		descriptor.side,
		descriptor.frame,
		descriptor.family,
		descriptor.spectral,
		descriptor.shading,
		descriptor.query,
	]);
}

function directionIssues(direction: unknown, path: string): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (!Array.isArray(direction) || direction.length !== 3) {
		issues.push(issue(path, 'invalid-direction', 'Direction must be a three-vector.'));
		return issues;
	}
	const [x, y, z] = direction as unknown[];
	if (!isFiniteNumber(x) || !isFiniteNumber(y) || !isFiniteNumber(z)) {
		issues.push(issue(path, 'non-finite-direction', 'Direction components must be finite.'));
		return issues;
	}
	const length = Math.hypot(x, y, z);
	if (Math.abs(length - 1) > 1e-6) {
		issues.push(issue(path, 'non-unit-direction', 'Direction must be unit length.'));
	}
	if (z <= 0) {
		issues.push(
			issue(path, 'below-horizon-direction', 'Direction must be above the local horizon.'),
		);
	}
	return issues;
}

export function validateResponseDirection(
	direction: unknown,
	path = '$.direction',
): ValidationIssue[] {
	return directionIssues(direction, path);
}

export function validateResponseEvents(
	descriptor: ResponseDescriptor,
	events: unknown,
	path = '$.events',
): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (!Array.isArray(events)) {
		issues.push(issue(path, 'invalid-events', 'Events must be an array.'));
		return issues;
	}
	const spectralKind = descriptor.spectral.kind;
	for (let index = 0; index < events.length; index++) {
		const eventPath = `${path}[${index}]`;
		const event = events[index];
		if (!isPlainObject(event)) {
			issues.push(issue(eventPath, 'invalid-event', 'Event must be a plain object.'));
			continue;
		}
		if (
			event.eventId !== undefined &&
			(typeof event.eventId !== 'string' || event.eventId.length === 0)
		) {
			issues.push(issue(`${eventPath}.eventId`, 'invalid-event-id', 'Event id must be nonempty.'));
		}
		issues.push(...directionIssues(event.direction, `${eventPath}.direction`));
		if (!isNonNegativeFinite(event.power)) {
			issues.push(
				issue(`${eventPath}.power`, 'invalid-power', 'Power must be finite and nonnegative.'),
			);
		}
		if (event.kind === 'rgb') {
			if (spectralKind !== 'rgb') {
				issues.push(
					issue(
						`${eventPath}.kind`,
						'rgb-event-for-spectral-descriptor',
						'RGB events require an RGB spectral descriptor.',
					),
				);
			}
			const rgb = event.linearRgb;
			if (
				!Array.isArray(rgb) ||
				rgb.length !== 3 ||
				!rgb.every((value) => isNonNegativeFinite(value))
			) {
				issues.push(
					issue(
						`${eventPath}.linearRgb`,
						'invalid-linear-rgb',
						'Linear RGB must be three finite nonnegative numbers.',
					),
				);
			}
		} else if (event.kind === 'spectral') {
			if (spectralKind === 'rgb') {
				issues.push(
					issue(
						`${eventPath}.kind`,
						'spectral-event-for-rgb-descriptor',
						'Spectral events require a spectral descriptor.',
					),
				);
			}
			if (
				!isFiniteNumber(event.wavelengthNm) ||
				event.wavelengthNm < LAMBDA_MIN_NM ||
				event.wavelengthNm > LAMBDA_MAX_NM
			) {
				issues.push(
					issue(
						`${eventPath}.wavelengthNm`,
						'wavelength-out-of-range',
						'Wavelength must lie in the pinned 380–780 nm domain.',
					),
				);
			} else if (
				descriptor.spectral.kind === 'monochromatic' &&
				Math.abs(event.wavelengthNm - descriptor.spectral.wavelengthNm) > 1e-9
			) {
				issues.push(
					issue(
						`${eventPath}.wavelengthNm`,
						'monochromatic-wavelength-mismatch',
						'Event wavelength must match the monochromatic descriptor.',
					),
				);
			}
			if (!isNonNegativeFinite(event.measure)) {
				issues.push(
					issue(
						`${eventPath}.measure`,
						'invalid-measure',
						'Measure must be finite and nonnegative.',
					),
				);
			}
		} else {
			issues.push(
				issue(`${eventPath}.kind`, 'unknown-event-kind', 'Event kind must be rgb or spectral.'),
			);
		}
	}
	return issues;
}

function assertEventsAndView(
	descriptor: ResponseDescriptor,
	events: unknown,
	wo: unknown,
): readonly ResponseIncidentEvent[] {
	const issues = validateResponseEvents(descriptor, events);
	issues.push(...directionIssues(wo, '$.wo'));
	if (issues.length) throw new G4ContractError('ResponseIncidentEvents', issues);
	return events as readonly ResponseIncidentEvent[];
}

/** Exact event integration for the declared descriptor and output view. */
export function evaluateExactResponse(
	descriptor: ResponseDescriptor,
	events: readonly ResponseIncidentEvent[],
	wo: Dir,
): ResponseResult {
	const validEvents = assertEventsAndView(descriptor, events, wo);
	const kernel = resolveDiffuseKernel(descriptor);
	const wet = descriptor.spectral.kind === 'rgb' ? wetFilmCraftBsdf(descriptor.shading) : null;
	const lobe =
		descriptor.spectral.kind === 'rgb' && wet === null
			? lobes(descriptor.shading, wo, false)
			: null;
	const rgb: [number, number, number] = [0, 0, 0];
	let incidentPower = 0;
	for (const event of validEvents) {
		incidentPower += event.power;
		if (event.kind === 'rgb') {
			const diffuse =
				wet !== null
					? evaluateCraftBsdfSplit(wet, event.direction, wo).diffuse
					: evaluateSurfaceSplit(lobe!, wo, event.direction).diffuse;
			rgb[0] += diffuse[0] * event.linearRgb[0];
			rgb[1] += diffuse[1] * event.linearRgb[1];
			rgb[2] += diffuse[2] * event.linearRgb[2];
		} else {
			const scalar = kernel.exactSpectralScalar(event.direction, wo, event.wavelengthNm);
			const dual = projection(event.wavelengthNm);
			rgb[0] += scalar * dual[0] * event.measure;
			rgb[1] += scalar * dual[1] * event.measure;
			rgb[2] += scalar * dual[2] * event.measure;
		}
	}
	return { rgb: [rgb[0], rgb[1], rgb[2]], incidentPower };
}

export type SeparableResponseMoments =
	| {
			readonly kind: 'separable-moments';
			readonly descriptorKey: string;
			readonly query: ResponseSpanQuery;
			readonly family: 'lambert-uncoupled';
			readonly spectralKind: 'rgb';
			readonly incidentPower: number;
			readonly incidentRgb: Rgb;
	  }
	| {
			readonly kind: 'separable-moments';
			readonly descriptorKey: string;
			readonly query: ResponseSpanQuery;
			readonly family: 'lambert-uncoupled';
			readonly spectralKind: 'spectral';
			readonly incidentPower: number;
			readonly spectralBasisDual: readonly [Rgb, Rgb, Rgb];
			readonly spectralBasis: Rgb;
	  }
	| {
			readonly kind: 'separable-moments';
			readonly descriptorKey: string;
			readonly query: ResponseSpanQuery;
			readonly family: 'coupled-dielectric-diffuse';
			readonly spectralKind: 'rgb';
			readonly incidentPower: number;
			readonly incidentCoupledRgb: Rgb;
	  }
	| {
			readonly kind: 'separable-moments';
			readonly descriptorKey: string;
			readonly query: ResponseSpanQuery;
			readonly family: 'coupled-dielectric-diffuse';
			readonly spectralKind: 'spectral';
			readonly incidentPower: number;
			readonly spectralCoupledIncident: Rgb;
	  };

export function supportsSeparableMoments(descriptor: ResponseDescriptor): boolean {
	return descriptor.family !== 'charlie-sheen-layered';
}

/**
 * Accumulate separable moments. Lambert spectral moments retain the nine
 * `b_j w_k` products and three `b_j` products, so a new albedo in the same
 * three-function basis can be evaluated without replay. Coupled moments are
 * fixed-material; changing roughness, η, wet mix, frame or coupling invalidates
 * them. Charlie fails closed because its base attenuation is not separable.
 */
export function accumulateSeparableMoments(
	descriptor: ResponseDescriptor,
	events: readonly ResponseIncidentEvent[],
): SeparableResponseMoments {
	if (!supportsSeparableMoments(descriptor)) {
		throw new G4ContractError('SeparableResponseMoments', [
			issue(
				'$.family',
				'non-separable-response',
				'Charlie sheen layered response is not separable; use joint events or a bounded joint representation.',
			),
		]);
	}
	const validEvents = assertEventsAndView(descriptor, events, [0, 0, 1]);
	const kernel = resolveDiffuseKernel(descriptor);
	const descriptorKey = responseDescriptorKey(descriptor);
	const spectralKind = descriptor.spectral.kind === 'rgb' ? 'rgb' : 'spectral';
	let incidentPower = 0;
	if (descriptor.family === 'lambert-uncoupled' && spectralKind === 'rgb') {
		const incidentRgb: [number, number, number] = [0, 0, 0];
		for (const event of validEvents) {
			if (event.kind !== 'rgb') continue;
			incidentPower += event.power;
			incidentRgb[0] += event.linearRgb[0];
			incidentRgb[1] += event.linearRgb[1];
			incidentRgb[2] += event.linearRgb[2];
		}
		return freezeContract<SeparableResponseMoments>({
			kind: 'separable-moments',
			descriptorKey,
			query: descriptor.query,
			family: 'lambert-uncoupled',
			spectralKind: 'rgb',
			incidentPower,
			incidentRgb: [incidentRgb[0], incidentRgb[1], incidentRgb[2]],
		});
	}
	if (descriptor.family === 'lambert-uncoupled') {
		const spectralBasisDual: [number[], number[], number[]] = [
			[0, 0, 0],
			[0, 0, 0],
			[0, 0, 0],
		];
		const spectralBasis = [0, 0, 0];
		for (const event of validEvents) {
			if (event.kind !== 'spectral') continue;
			incidentPower += event.power;
			const b = basis(event.wavelengthNm);
			const w = projection(event.wavelengthNm);
			for (let j = 0; j < 3; j++) {
				spectralBasis[j]! += event.measure * b[j]!;
				for (let k = 0; k < 3; k++) {
					spectralBasisDual[j]![k]! += event.measure * b[j]! * w[k]!;
				}
			}
		}
		return freezeContract<SeparableResponseMoments>({
			kind: 'separable-moments',
			descriptorKey,
			query: descriptor.query,
			family: 'lambert-uncoupled',
			spectralKind: 'spectral',
			incidentPower,
			spectralBasisDual: [
				[spectralBasisDual[0][0]!, spectralBasisDual[0][1]!, spectralBasisDual[0][2]!],
				[spectralBasisDual[1][0]!, spectralBasisDual[1][1]!, spectralBasisDual[1][2]!],
				[spectralBasisDual[2][0]!, spectralBasisDual[2][1]!, spectralBasisDual[2][2]!],
			],
			spectralBasis: [spectralBasis[0]!, spectralBasis[1]!, spectralBasis[2]!],
		});
	}
	if (spectralKind === 'rgb') {
		const incidentCoupledRgb: [number, number, number] = [0, 0, 0];
		for (const event of validEvents) {
			if (event.kind !== 'rgb') continue;
			incidentPower += event.power;
			const factor = kernel.material.incidentFactor(event.direction);
			incidentCoupledRgb[0] += event.linearRgb[0] * factor;
			incidentCoupledRgb[1] += event.linearRgb[1] * factor;
			incidentCoupledRgb[2] += event.linearRgb[2] * factor;
		}
		return freezeContract<SeparableResponseMoments>({
			kind: 'separable-moments',
			descriptorKey,
			query: descriptor.query,
			family: 'coupled-dielectric-diffuse',
			spectralKind: 'rgb',
			incidentPower,
			incidentCoupledRgb: [incidentCoupledRgb[0], incidentCoupledRgb[1], incidentCoupledRgb[2]],
		});
	}
	const spectralCoupledIncident: [number, number, number] = [0, 0, 0];
	const spectralFactor = kernel.terms[0]!.spectralFactor;
	for (const event of validEvents) {
		if (event.kind !== 'spectral') continue;
		incidentPower += event.power;
		const factor = kernel.material.incidentFactor(event.direction);
		const material = spectralFactor(event.wavelengthNm);
		const w = projection(event.wavelengthNm);
		for (let k = 0; k < 3; k++) {
			spectralCoupledIncident[k]! += (event.measure * w[k]! * material * factor) / PI;
		}
	}
	return freezeContract<SeparableResponseMoments>({
		kind: 'separable-moments',
		descriptorKey,
		query: descriptor.query,
		family: 'coupled-dielectric-diffuse',
		spectralKind: 'spectral',
		incidentPower,
		spectralCoupledIncident: [
			spectralCoupledIncident[0]!,
			spectralCoupledIncident[1]!,
			spectralCoupledIncident[2]!,
		],
	});
}

function assertMomentsMatch(
	descriptor: ResponseDescriptor,
	moments: SeparableResponseMoments,
): void {
	const issues: ValidationIssue[] = [];
	if (moments.kind !== 'separable-moments') {
		issues.push(issue('$.kind', 'invalid-moments-kind', 'Expected separable moments.'));
	}
	if (moments.descriptorKey !== responseDescriptorKey(descriptor)) {
		issues.push(
			issue(
				'$.descriptorKey',
				'moment-descriptor-mismatch',
				'Moments belong to a different material, frame, spectral model or query.',
			),
		);
	}
	const spectralKind = descriptor.spectral.kind === 'rgb' ? 'rgb' : 'spectral';
	if (moments.family !== descriptor.family || moments.spectralKind !== spectralKind) {
		issues.push(
			issue(
				'$.family',
				'moment-family-mismatch',
				'Moments do not match the descriptor family or spectral kind.',
			),
		);
	}
	if (issues.length) throw new G4ContractError('SeparableResponseMoments', issues);
}

/** Evaluate separable moments at a new exit view without replaying events. */
export function evaluateSeparableResponse(
	descriptor: ResponseDescriptor,
	moments: SeparableResponseMoments,
	wo: Dir,
): ResponseResult {
	const issues = directionIssues(wo, '$.wo');
	if (issues.length) throw new G4ContractError('ResponseIncidentEvents', issues);
	assertMomentsMatch(descriptor, moments);
	const kernel = resolveDiffuseKernel(descriptor);
	const exit = kernel.material.exitFactor(wo);
	const rgb: [number, number, number] = [0, 0, 0];
	if (moments.family === 'lambert-uncoupled' && moments.spectralKind === 'rgb') {
		for (let c = 0; c < 3; c++) {
			rgb[c] = (descriptor.shading.rho[c]! / PI) * moments.incidentRgb[c]!;
		}
	} else if (moments.family === 'lambert-uncoupled') {
		for (let c = 0; c < 3; c++) {
			let sum = 0;
			for (let j = 0; j < 3; j++) {
				sum += descriptor.shading.rho[j]! * moments.spectralBasisDual[j]![c]!;
			}
			rgb[c] = sum / PI;
		}
	} else if (moments.spectralKind === 'rgb') {
		for (let c = 0; c < 3; c++) {
			const factor = kernel.terms[0]!.rgbFactor[c]!;
			rgb[c] = (exit * factor * moments.incidentCoupledRgb[c]!) / PI;
		}
	} else {
		for (let c = 0; c < 3; c++) {
			rgb[c] = exit * moments.spectralCoupledIncident[c]!;
		}
	}
	return {
		rgb: [rgb[0], rgb[1], rgb[2]],
		incidentPower: moments.incidentPower,
	};
}

/** Relight spectral Lambert moments with a new RGB albedo in the same basis. */
export function relightSpectralLambertMoments(
	moments: SeparableResponseMoments,
	newRgbAlbedo: Rgb,
): ResponseResult {
	if (moments.family !== 'lambert-uncoupled' || moments.spectralKind !== 'spectral') {
		throw new G4ContractError('SeparableResponseMoments', [
			issue(
				'$.family',
				'relight-requires-spectral-lambert',
				'Relighting requires spectral Lambert moments.',
			),
		]);
	}
	if (!newRgbAlbedo.every((value) => isNonNegativeFinite(value))) {
		throw new G4ContractError('SeparableResponseMoments', [
			issue(
				'$.newRgbAlbedo',
				'invalid-albedo',
				'New albedo must be three finite nonnegative numbers.',
			),
		]);
	}
	const rgb: [number, number, number] = [0, 0, 0];
	for (let c = 0; c < 3; c++) {
		let sum = 0;
		for (let j = 0; j < 3; j++) {
			sum += newRgbAlbedo[j]! * moments.spectralBasisDual[j]![c]!;
		}
		rgb[c] = sum / PI;
	}
	return {
		rgb: [rgb[0], rgb[1], rgb[2]],
		incidentPower: moments.incidentPower,
	};
}

/** Relight RGB Lambert moments with a compatible RGB albedo. */
export function relightRgbLambertMoments(
	moments: SeparableResponseMoments,
	newRgbAlbedo: Rgb,
): ResponseResult {
	if (moments.family !== 'lambert-uncoupled' || moments.spectralKind !== 'rgb') {
		throw new G4ContractError('SeparableResponseMoments', [
			issue(
				'$.family',
				'relight-requires-rgb-lambert',
				'RGB relighting requires RGB Lambert moments.',
			),
		]);
	}
	if (!newRgbAlbedo.every((value) => isNonNegativeFinite(value))) {
		throw new G4ContractError('SeparableResponseMoments', [
			issue(
				'$.newRgbAlbedo',
				'invalid-albedo',
				'New albedo must be three finite nonnegative numbers.',
			),
		]);
	}
	return {
		rgb: [
			(newRgbAlbedo[0] / PI) * moments.incidentRgb[0],
			(newRgbAlbedo[1] / PI) * moments.incidentRgb[1],
			(newRgbAlbedo[2] / PI) * moments.incidentRgb[2],
		],
		incidentPower: moments.incidentPower,
	};
}
