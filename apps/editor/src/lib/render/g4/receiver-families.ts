/**
 * G4 Stage 6b WS8 · production adapter for the accepted Stage 4c receiver
 * families.
 *
 * Production shading is classified into exactly the three Stage 4a/4c accepted
 * diffuse response families:
 *
 * - `lambert-uncoupled` (Q): plain diffuse Lambert receiver, `spectral-lambert`
 *   query, `spectral-incident-basis` + `spectral-material-response` moments.
 * - `coupled-dielectric-diffuse` (U): coated, wet-film, anisotropic or
 *   dielectric-coupled receiver, `coupled-dielectric-diffuse` query.
 * - `charlie-sheen-layered` (U): sheen/layered cloth receiver,
 *   `charlie-sheen-layered` query.
 *
 * Every descriptor goes through the existing `createResponseDescriptor`
 * validator; an unsupported or non-conforming production shading fails closed
 * with an explicit `receiver-family-withheld` label instead of inventing a new
 * family or schema.
 */
import { G4_IDENTITY_VERSION, G4_RECIPE_VERSION } from './contract';
import type { SurfaceShading } from '../optics/types';
import {
	createResponseDescriptor,
	type DiffuseResponseFamily,
	type ResponseDescriptor,
	type ResponseSpanQuery,
} from './response';
import { DEFAULT_SPECTRAL_BASIS } from './spectral-contract';

export const PRODUCTION_RECEIVER_FAMILIES = [
	'lambert-uncoupled',
	'coupled-dielectric-diffuse',
	'charlie-sheen-layered',
] as const satisfies readonly DiffuseResponseFamily[];

export type ProductionReceiverFamily = (typeof PRODUCTION_RECEIVER_FAMILIES)[number];

export type ProductionReceiverFamilyClassification = {
	readonly family: ProductionReceiverFamily;
	readonly class: 'Q' | 'U';
	readonly query: ResponseSpanQuery;
	readonly requiredMoments: readonly ResponseDescriptor['requiredMoments'][number][];
};

export type ProductionReceiverFamilyReport = {
	readonly materialId: string;
	readonly family: ProductionReceiverFamily;
	readonly class: 'Q' | 'U';
	readonly query: ResponseSpanQuery;
	/** True only when the Stage 4a/4c descriptor validates AND production applies that response. */
	readonly qualified: boolean;
	readonly descriptorValid: boolean;
	/** Production response actually applied: Lambert Q albedo, or exact U events. */
	readonly transport: 'lambert-q-rho' | 'exact-u-events' | 'not-wired';
	readonly reason: string | null;
	readonly labels: readonly string[];
};

const SPECTRAL_MODEL = DEFAULT_SPECTRAL_BASIS.units.spectral;
const RGB_MODEL = { kind: 'rgb', space: 'linear-rec709', modelVersion: 1 } as const;

function hasSheen(shading: SurfaceShading): boolean {
	return shading.sheen !== undefined && shading.sheen.some((value) => value !== 0);
}

function hasCoupledLobe(shading: SurfaceShading): boolean {
	// Plain production materials get the default dielectric f0 = 0.04 from
	// surfaceShading(); that default is a Lambert diffuse receiver, not an
	// authored coupled-dielectric lobe. A non-default f0, or any explicit
	// coupled dielectric feature, selects the Stage 4c coupled U family.
	const authoredF0 = shading.f0.some((value) => value > 0 && Math.abs(value - 0.04) > 1e-6);
	return (
		authoredF0 ||
		(shading.ior !== undefined && shading.ior > 1) ||
		(shading.clearcoat !== undefined && shading.clearcoat !== 0) ||
		shading.wetFilm !== undefined ||
		(shading.anisotropy !== undefined && shading.anisotropy !== 0)
	);
}

/**
 * Explicit eligibility for production response transport. Accepted U
 * descriptors are still withheld when the production transport does not
 * implement that material configuration (metallic shadings are handled by the
 * ordinary specular caster path, not a diffuse U receiver response).
 */
export function productionReceiverTransportEligibility(
	shading: SurfaceShading,
	classified: ProductionReceiverFamilyClassification,
): string | null {
	if (classified.class === 'U' && shading.metalness > 0)
		return 'metallic-u-receiver-response-unsupported';
	return null;
}

/** Classify one production shading into an accepted Stage 4c receiver family. */
export function classifyProductionReceiverFamily(
	shading: SurfaceShading,
): ProductionReceiverFamilyClassification {
	if (hasSheen(shading))
		return {
			family: 'charlie-sheen-layered',
			class: 'U',
			query: 'charlie-sheen-layered',
			requiredMoments: ['charlie-joint-events', 'spectral-material-response', 'incident-power'],
		};
	if (hasCoupledLobe(shading))
		return {
			family: 'coupled-dielectric-diffuse',
			class: 'U',
			query: 'coupled-dielectric-diffuse',
			requiredMoments: [
				'coupled-dielectric-incident-factor',
				'spectral-material-response',
				'incident-power',
			],
		};
	return {
		family: 'lambert-uncoupled',
		class: 'Q',
		query: 'spectral-lambert',
		requiredMoments: ['spectral-incident-basis', 'spectral-material-response', 'incident-power'],
	};
}

function termsFor(family: ProductionReceiverFamily, cls: 'Q' | 'U') {
	if (family === 'lambert-uncoupled')
		return [
			{
				id: 'lambert',
				family,
				class: cls,
				weighting: 'nonnegative-additive' as const,
				separable: true,
				propagation: cls === 'Q' ? ('q-exchange' as const) : ('explicit-caustic' as const),
				incidentEligible: true,
			},
		];
	if (family === 'coupled-dielectric-diffuse')
		return [
			{
				id: 'coupled',
				family,
				class: cls,
				weighting: 'nonnegative-additive' as const,
				separable: true,
				propagation: 'explicit-caustic' as const,
				incidentEligible: true,
			},
		];
	return [
		{
			id: 'sheen',
			family,
			class: cls,
			weighting: 'nonnegative-additive' as const,
			separable: false,
			propagation: 'explicit-caustic' as const,
			incidentEligible: true,
		},
		{
			id: 'base',
			family,
			class: cls,
			weighting: 'nonnegative-additive' as const,
			separable: false,
			propagation: 'explicit-caustic' as const,
			incidentEligible: true,
		},
	];
}

/** Build one validated Stage 4c response descriptor for a production receiver. */
export function productionReceiverDescriptor(input: {
	readonly id: string;
	readonly shading: SurfaceShading;
	readonly spectral?: 'spectral-first' | 'rgb-control';
	readonly materialGeneration?: string;
	readonly frameGeneration?: string;
	readonly side?: 'front' | 'back';
	readonly angularBasis?: ResponseDescriptor['angularBasis'];
}): ResponseDescriptor {
	const classified = classifyProductionReceiverFamily(input.shading);
	const frameGeneration = input.frameGeneration ?? 'production-frame-v1';
	const spectral = input.spectral === 'rgb-control' ? RGB_MODEL : SPECTRAL_MODEL;
	const requiredMoments = [...classified.requiredMoments];
	const angularBasis = input.angularBasis ?? {
		kind: 'directional-events' as const,
		frameGeneration,
		eventKey: `production-${input.id}`,
	};
	if (angularBasis.kind === 'low-rank-joint' && !requiredMoments.includes('directional-samples'))
		requiredMoments.push('directional-samples');
	if (angularBasis.kind === 'directional-bins' && !requiredMoments.includes('angular-bins'))
		requiredMoments.push('angular-bins');
	return createResponseDescriptor({
		recipeVersion: G4_RECIPE_VERSION,
		identityVersion: G4_IDENTITY_VERSION,
		materialGeneration: input.materialGeneration ?? `production-${input.id}`,
		side: input.side ?? 'front',
		frame: {
			frameGeneration,
			normalModel: 'matched-shading-geometric',
			parity: 1,
		},
		spectral,
		shading: input.shading,
		query: classified.query,
		family: classified.family,
		class: classified.class,
		terms: termsFor(classified.family, classified.class),
		incidentEligible: true,
		requiredMoments,
		angularBasis,
		compression: { allowed: false, maxRelativeError: 0 },
		replayManifestKey: `production-replay-${input.id}`,
	});
}

/**
 * Validate and report every production receiver family. Unsupported or
 * non-conforming shading stays explicit and unqualified.
 */
export function reportProductionReceiverFamilies(
	shading: readonly (readonly [string, SurfaceShading])[],
	spectral: 'spectral-first' | 'rgb-control' = 'spectral-first',
): readonly ProductionReceiverFamilyReport[] {
	return shading.map(([materialId, surface]) => {
		const classified = classifyProductionReceiverFamily(surface);
		try {
			productionReceiverDescriptor({ id: materialId, shading: surface, spectral });
			if (classified.family === 'lambert-uncoupled')
				return {
					materialId,
					family: classified.family,
					class: classified.class,
					query: classified.query,
					qualified: true,
					descriptorValid: true,
					transport: 'lambert-q-rho',
					reason: null,
					labels: [
						`receiver-family:${classified.family}`,
						`receiver-family-query:${classified.query}`,
						'receiver-family-transport:lambert-q-rho',
					],
				};
			const eligibility = productionReceiverTransportEligibility(surface, classified);
			if (eligibility)
				return {
					materialId,
					family: classified.family,
					class: classified.class,
					query: classified.query,
					qualified: false,
					descriptorValid: true,
					transport: 'not-wired',
					reason: eligibility,
					labels: [
						`receiver-family:${classified.family}`,
						`receiver-family-query:${classified.query}`,
						'receiver-family-descriptor-valid',
						'receiver-family-withheld',
					],
				};
			// Accepted Stage 4c U families are transported through the explicit-U
			// event store; eye transport resolves the retained exact response and
			// applies it once via the single terminal display projection.
			return {
				materialId,
				family: classified.family,
				class: classified.class,
				query: classified.query,
				qualified: true,
				descriptorValid: true,
				transport: 'exact-u-events',
				reason: null,
				labels: [
					`receiver-family:${classified.family}`,
					`receiver-family-query:${classified.query}`,
					'receiver-family-descriptor-valid',
					'receiver-family-transport:exact-u-events',
				],
			};
		} catch (error) {
			return {
				materialId,
				family: classified.family,
				class: classified.class,
				query: classified.query,
				qualified: false,
				descriptorValid: false,
				transport: 'not-wired',
				reason: error instanceof Error ? error.message : 'invalid-receiver-family',
				labels: [`receiver-family:${classified.family}`, 'receiver-family-withheld'],
			};
		}
	});
}
