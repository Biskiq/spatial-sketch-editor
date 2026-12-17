/**
 * G4 Stage 4b · self-contained wet-film coverage response contract bridging C2
 * `wetBsdf`/`wetDiffuse` and Stage 4a diffuse response descriptors.
 *
 * Boundary: G3 `SurfaceShading` has no film coverage field, and inert
 * `optics/types.ts` changes alone cannot admit wet coverage into the material
 * pipeline. This contract therefore stays inside `g4/` and hands material
 * admission (producer plumbing, optional `SurfaceShading.wetFilm`, descriptor
 * validation and real-fixture integration) to Stage 4c. No Stage 4a exported
 * type, signature, key or dry-descriptor validation is modified.
 */
import {
	evaluateCraftBsdfSplit,
	wetBsdf,
	wetDiffuse,
	type CraftBsdf,
	type Wettable,
} from '@portfolio/project-model/materials';
import type { SurfaceShading } from '../optics/types';
import {
	G4ContractError,
	freezeContract,
	isFiniteNumber,
	isNonNegativeFinite,
	isPlainObject,
	issue,
	type ValidationIssue,
} from './contract';
import { validateResponseDirection } from './response-eval';
import type { SpectralRgb } from './spectral-moments';

export const C2_WET_FILM_MODEL = freezeContract({
	internalDiffuse: 0.5,
	externalDiffuse: 0,
	filmEta: 1.333,
	filmRoughness: 0.12,
} as const);

export const WET_FILM_MATERIAL_ADMISSION_HANDOFF = freezeContract({
	owner: 'stage-4c',
	blockedBy: [
		'G3 SurfaceShading does not carry wet coverage or porous/nonporous film state.',
		'Stage 4a dry descriptors cannot represent the C2 porous internal diffuse transform, partial coverage film blending or 1.333 coat IOR.',
		'Material producer/admission plumbing lives outside Stage 4b file ownership.',
	],
	requiredForAdmission: [
		'Add strictly optional wetFilm metadata to SurfaceShading and producer binding at material resolution.',
		'Extend Stage 4a response descriptor/moment resolution with the wet diffuse transform and film/coat parameters.',
		'Requalify coupled dielectric diffuse moments and bounded representations on wet fixtures in Stage 4c.',
	],
} as const);

export type WetFilmCoverage = {
	readonly coverage: number;
	readonly porous: boolean;
	readonly internalDiffuse: number;
	readonly externalDiffuse: number;
	readonly filmEta: number;
	readonly filmRoughness: number;
};

export type WetFilmResponseBinding = {
	readonly kind: 'wet-film-response-binding';
	readonly coverage: number;
	readonly porous: boolean;
	readonly dryAlbedo: SpectralRgb;
	readonly porousWetAlbedo: SpectralRgb;
	readonly porousWetCoveredAlbedo: SpectralRgb;
	readonly dryDescriptorCanRepresent: false;
	readonly materialAdmission: 'stage-4c';
	readonly c2Model: typeof C2_WET_FILM_MODEL;
};

export type WetFilmDiffuseBridge = {
	readonly kind: 'wet-film-diffuse-bridge';
	readonly coverage: number;
	readonly porous: boolean;
	readonly dryDiffuse: SpectralRgb;
	readonly wetDiffuse: SpectralRgb;
	readonly fullCoverageDiffuse: SpectralRgb;
	readonly porousDiffuse: SpectralRgb;
	readonly nonporousFilmDiffuse: SpectralRgb;
	readonly relativeGapDryWet: number;
	readonly relativeGapPorousVsNonporous: number;
	readonly coverageBlendResidual: number;
	readonly exactC2: true;
	readonly dryDescriptorRepresentable: false;
	readonly materialAdmission: 'stage-4c';
};

function add(issues: ValidationIssue[], path: string, code: string, message: string): void {
	issues.push(issue(path, code, message));
}

/** Create the exact C2 wetBsdf film constants for a coverage value. */
export function createWetFilmCoverage(args: {
	readonly coverage: number;
	readonly porous: boolean;
}): WetFilmCoverage {
	const issues = validateWetFilmCoverage({
		...args,
		...C2_WET_FILM_MODEL,
	});
	if (issues.length) throw new G4ContractError('WetFilmCoverage', issues);
	return freezeContract<WetFilmCoverage>({
		coverage: args.coverage,
		porous: args.porous,
		...C2_WET_FILM_MODEL,
	});
}

export function validateWetFilmCoverage(value: unknown, path = '$'): ValidationIssue[] {
	const issues: ValidationIssue[] = [];
	if (!isPlainObject(value)) {
		add(issues, path, 'invalid-wet-film-coverage', 'Wet film coverage must be an object.');
		return issues;
	}
	if (!isFiniteNumber(value.coverage) || value.coverage < 0 || value.coverage > 1) {
		add(issues, `${path}.coverage`, 'invalid-film-coverage', 'Coverage must be in [0, 1].');
	}
	if (typeof value.porous !== 'boolean') {
		add(issues, `${path}.porous`, 'invalid-porous-flag', 'Porous flag must be boolean.');
	}
	if (value.internalDiffuse !== C2_WET_FILM_MODEL.internalDiffuse) {
		add(
			issues,
			`${path}.internalDiffuse`,
			'unsupported-wet-film-model',
			`C2 wetBsdf uses internal diffuse ${C2_WET_FILM_MODEL.internalDiffuse}.`,
		);
	}
	if (value.externalDiffuse !== C2_WET_FILM_MODEL.externalDiffuse) {
		add(
			issues,
			`${path}.externalDiffuse`,
			'unsupported-wet-film-model',
			`C2 wetBsdf uses external diffuse ${C2_WET_FILM_MODEL.externalDiffuse}.`,
		);
	}
	if (value.filmEta !== C2_WET_FILM_MODEL.filmEta) {
		add(
			issues,
			`${path}.filmEta`,
			'unsupported-wet-film-model',
			`C2 wetBsdf uses film eta ${C2_WET_FILM_MODEL.filmEta}.`,
		);
	}
	if (value.filmRoughness !== C2_WET_FILM_MODEL.filmRoughness) {
		add(
			issues,
			`${path}.filmRoughness`,
			'unsupported-wet-film-model',
			`C2 wetBsdf uses film roughness ${C2_WET_FILM_MODEL.filmRoughness}.`,
		);
	}
	return issues;
}

function validateShading(shading: SurfaceShading): void {
	const issues: ValidationIssue[] = [];
	if (
		!Array.isArray(shading.rho) ||
		shading.rho.length !== 3 ||
		!shading.rho.every((value) => isNonNegativeFinite(value))
	) {
		add(
			issues,
			'$.shading.rho',
			'invalid-shading-albedo',
			'Diffuse albedo must be three finite nonnegative numbers.',
		);
	}
	if (!isFiniteNumber(shading.roughness) || shading.roughness < 0 || shading.roughness > 1) {
		add(issues, '$.shading.roughness', 'invalid-shading-roughness', 'Roughness must be in [0, 1].');
	}
	if (!isFiniteNumber(shading.metalness) || shading.metalness !== 0) {
		add(
			issues,
			'$.shading.metalness',
			'unsupported-wet-metalness',
			'Wet film diffuse response bridge requires metalness 0.',
		);
	}
	if (issues.length) throw new G4ContractError('WetFilmResponse', issues);
}

function effectiveEta(shading: SurfaceShading): number | null {
	if (shading.ior !== undefined && shading.ior > 1) return shading.ior;
	const f0 = Math.max(shading.f0[0], shading.f0[1], shading.f0[2]);
	if (!(f0 > 0)) return null;
	const s = Math.sqrt(Math.min(0.999, f0));
	return (1 + s) / (1 - s);
}

function dryCraftBsdf(shading: SurfaceShading): CraftBsdf {
	const eta = effectiveEta(shading);
	const baseComponent =
		eta !== null
			? {
					kind: 'dielectric' as const,
					weight: 1,
					diffuse: [shading.rho[0], shading.rho[1], shading.rho[2]] as const,
					eta,
					lobe: {
						roughness: shading.roughness,
						anisotropy: shading.anisotropy ?? 0,
						swap: false,
					},
				}
			: {
					kind: 'lambert' as const,
					weight: 1,
					diffuse: [shading.rho[0], shading.rho[1], shading.rho[2]] as const,
				};
	const bsdf: {
		base: readonly (typeof baseComponent)[];
		coat?: { weight: number; roughness: number };
		sheen?: { color: readonly [number, number, number]; roughness: number };
	} = { base: [baseComponent] };
	if ((shading.clearcoat ?? 0) > 0) {
		bsdf.coat = {
			weight: shading.clearcoat!,
			roughness: shading.clearcoatRoughness ?? 0,
		};
	}
	if (shading.sheen && shading.sheen.some((value) => value > 0)) {
		bsdf.sheen = {
			color: [shading.sheen[0], shading.sheen[1], shading.sheen[2]],
			roughness: shading.sheenRoughness ?? 1,
		};
	}
	return bsdf as CraftBsdf;
}

function wettable(porous: boolean): Wettable {
	return { uptake: 1, porous };
}

function maxAbsDiff(a: SpectralRgb, b: SpectralRgb): number {
	return Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
}

function maxAbs(value: SpectralRgb): number {
	return Math.max(Math.abs(value[0]), Math.abs(value[1]), Math.abs(value[2]));
}

/** Build the self-contained dry/porous-wet response binding for a shading. */
export function createWetFilmResponseBinding(
	shading: SurfaceShading,
	wet: WetFilmCoverage,
): WetFilmResponseBinding {
	validateShading(shading);
	const issues = validateWetFilmCoverage(wet);
	if (issues.length) throw new G4ContractError('WetFilmResponse', issues);
	const dryAlbedo: SpectralRgb = [shading.rho[0], shading.rho[1], shading.rho[2]];
	const porousAlbedo: SpectralRgb = [
		wetDiffuse(shading.rho[0], 0, 0.5),
		wetDiffuse(shading.rho[1], 0, 0.5),
		wetDiffuse(shading.rho[2], 0, 0.5),
	];
	const covered: SpectralRgb = [
		dryAlbedo[0] * (1 - wet.coverage) + porousAlbedo[0] * wet.coverage,
		dryAlbedo[1] * (1 - wet.coverage) + porousAlbedo[1] * wet.coverage,
		dryAlbedo[2] * (1 - wet.coverage) + porousAlbedo[2] * wet.coverage,
	];
	return freezeContract<WetFilmResponseBinding>({
		kind: 'wet-film-response-binding',
		coverage: wet.coverage,
		porous: wet.porous,
		dryAlbedo,
		porousWetAlbedo: porousAlbedo,
		porousWetCoveredAlbedo: covered,
		dryDescriptorCanRepresent: false,
		materialAdmission: 'stage-4c',
		c2Model: C2_WET_FILM_MODEL,
	});
}

/** Evaluate the exact C2 diffuse bridge for dry/porous/nonporous film states. */
export function evaluateWetFilmDiffuseBridge(args: {
	readonly shading: SurfaceShading;
	readonly wet: WetFilmCoverage;
	readonly wi: unknown;
	readonly wo: unknown;
}): WetFilmDiffuseBridge {
	validateShading(args.shading);
	const issues = validateWetFilmCoverage(args.wet);
	issues.push(...validateResponseDirection(args.wi, '$.wi'));
	issues.push(...validateResponseDirection(args.wo, '$.wo'));
	if (issues.length) throw new G4ContractError('WetFilmResponse', issues);
	const wi = args.wi as readonly [number, number, number];
	const wo = args.wo as readonly [number, number, number];
	const dryBsdf = dryCraftBsdf(args.shading);
	const dry = evaluateCraftBsdfSplit(dryBsdf, wi, wo).diffuse;
	const wetBsdfAtCoverage = wetBsdf(dryBsdf, wettable(args.wet.porous), args.wet.coverage);
	const blended = evaluateCraftBsdfSplit(wetBsdfAtCoverage, wi, wo).diffuse;
	const porous = evaluateCraftBsdfSplit(wetBsdf(dryBsdf, wettable(true), 1), wi, wo).diffuse;
	const nonporous = evaluateCraftBsdfSplit(wetBsdf(dryBsdf, wettable(false), 1), wi, wo).diffuse;
	const fullCoverage = args.wet.porous ? porous : nonporous;
	const dryRgb: SpectralRgb = [dry[0], dry[1], dry[2]];
	const wetRgb: SpectralRgb = [blended[0], blended[1], blended[2]];
	const fullRgb: SpectralRgb = [fullCoverage[0], fullCoverage[1], fullCoverage[2]];
	const porousRgb: SpectralRgb = [porous[0], porous[1], porous[2]];
	const nonporousRgb: SpectralRgb = [nonporous[0], nonporous[1], nonporous[2]];
	const expectedBlend: SpectralRgb = [
		dryRgb[0] * (1 - args.wet.coverage) + fullRgb[0] * args.wet.coverage,
		dryRgb[1] * (1 - args.wet.coverage) + fullRgb[1] * args.wet.coverage,
		dryRgb[2] * (1 - args.wet.coverage) + fullRgb[2] * args.wet.coverage,
	];
	return freezeContract<WetFilmDiffuseBridge>({
		kind: 'wet-film-diffuse-bridge',
		coverage: args.wet.coverage,
		porous: args.wet.porous,
		dryDiffuse: dryRgb,
		wetDiffuse: wetRgb,
		fullCoverageDiffuse: fullRgb,
		porousDiffuse: porousRgb,
		nonporousFilmDiffuse: nonporousRgb,
		relativeGapDryWet: maxAbsDiff(dryRgb, wetRgb) / Math.max(maxAbs(dryRgb), 1e-12),
		relativeGapPorousVsNonporous:
			maxAbsDiff(porousRgb, nonporousRgb) /
			Math.max(maxAbs(porousRgb), maxAbs(nonporousRgb), 1e-12),
		coverageBlendResidual: maxAbsDiff(wetRgb, expectedBlend),
		exactC2: true,
		dryDescriptorRepresentable: false,
		materialAdmission: 'stage-4c',
	});
}
