/**
 * G4 Stage 6b WS8 · production adapter for the accepted Stage 4c receiver
 * families.
 *
 * Production shading is classified by `diffuseResponseFamily`, the same function
 * the eye uses, into the three Stage 4a/4c accepted diffuse response families.
 * Every ordinary dielectric (`f0 > 0`, so the default 0.04 too) is U: its answer
 * depends on the incoming direction, which the retained Q field does not keep.

 *
 * - `lambert-uncoupled` (Q): plain diffuse Lambert receiver, `spectral-lambert`
 *   query, `spectral-incident-basis` + `spectral-material-response` moments.
 * - `coupled-dielectric-diffuse` (U): any dielectric interface, coat, wet film or
 *   partly metallic receiver, `coupled-dielectric-diffuse` query.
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
import { diffuseResponseFamily, supportsSeparableMoments } from './response-eval';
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
	/** Null when the surface has no diffuse share, or none that an accepted family covers. */
	readonly family: ProductionReceiverFamily | null;
	readonly class: 'Q' | 'U' | null;
	readonly query: ResponseSpanQuery | null;
	/** True only when the Stage 4a/4c descriptor validates AND production applies that response. */
	readonly qualified: boolean;
	readonly descriptorValid: boolean;
	/**
	 * Production response actually applied: Lambert Q albedo, exact U moments where the response
	 * factors by direction, exact U events where it does not, or none on a pure metal.
	 */
	readonly transport:
		| 'lambert-q-rho'
		| 'exact-u-moments'
		| 'exact-u-events'
		| 'no-diffuse'
		| 'not-wired';
	/** One where a surface without diffuse light is a pure metal; nothing else has a reason for it. */
	readonly metalness: number;
	readonly reason: string | null;
	readonly labels: readonly string[];
};

const SPECTRAL_MODEL = DEFAULT_SPECTRAL_BASIS.units.spectral;
const RGB_MODEL = {
	kind: 'rgb',
	space: 'linear-rec709',
	modelVersion: 1,
} as const;

/** Classify one production shading; null when it has no diffuse share or no accepted family. */
export function classifyProductionReceiverFamily(
	shading: SurfaceShading,
): ProductionReceiverFamilyClassification | null {
	const family = diffuseResponseFamily(shading);
	if (family === 'charlie-sheen-layered')
		return {
			family,
			class: 'U',
			query: 'charlie-sheen-layered',
			requiredMoments: ['charlie-joint-events', 'spectral-material-response', 'incident-power'],
		};
	if (family === 'coupled-dielectric-diffuse')
		return {
			family,
			class: 'U',
			query: 'coupled-dielectric-diffuse',
			requiredMoments: [
				'coupled-dielectric-incident-factor',
				'spectral-material-response',
				'incident-power',
			],
		};
	if (family === 'lambert-uncoupled')
		return {
			family,
			class: 'Q',
			query: 'spectral-lambert',
			requiredMoments: ['spectral-incident-basis', 'spectral-material-response', 'incident-power'],
		};
	return null;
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
	/** Answer a Q receiver explicitly, for an eye path the retained field cannot serve. */
	readonly explicit?: boolean;
}): ResponseDescriptor {
	const classified = classifyProductionReceiverFamily(input.shading);
	if (!classified)
		throw new Error(`receiver-family-unsupported: metalness ${input.shading.metalness}`);
	const responseClass = input.explicit ? 'U' : classified.class;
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
		class: responseClass,
		terms: termsFor(classified.family, responseClass),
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
	return shading.map(([materialId, surface]): ProductionReceiverFamilyReport => {
		const classified = classifyProductionReceiverFamily(surface);
		const { metalness } = surface;
		if (!classified) {
			const dark = surface.rho.every((value) => value === 0);
			return {
				materialId,
				metalness,
				family: null,
				class: null,
				query: null,
				qualified: false,
				descriptorValid: false,
				transport: dark ? 'no-diffuse' : 'not-wired',
				reason: dark
					? 'no-diffuse-response'
					: `unsupported-response-family: metalness ${metalness}`,
				labels: dark ? ['receiver-family:none'] : ['receiver-family-withheld'],
			};
		}
		const { family, query } = classified;
		try {
			const descriptor = productionReceiverDescriptor({
				id: materialId,
				shading: surface,
				spectral,
			});
			const transport =
				classified.class === 'Q'
					? 'lambert-q-rho'
					: supportsSeparableMoments(descriptor)
						? 'exact-u-moments'
						: 'exact-u-events';
			return {
				materialId,
				metalness,
				family,
				class: classified.class,
				query,
				qualified: true,
				descriptorValid: true,
				transport,
				reason: null,
				labels: [
					`receiver-family:${family}`,
					`receiver-family-query:${query}`,
					...(classified.class === 'U' ? ['receiver-family-descriptor-valid'] : []),
					`receiver-family-transport:${transport}`,
				],
			};
		} catch (error) {
			return {
				materialId,
				metalness,
				family,
				class: classified.class,
				query,
				qualified: false,
				descriptorValid: false,
				transport: 'not-wired',
				reason: error instanceof Error ? error.message : 'invalid-receiver-family',
				labels: [`receiver-family:${family}`, 'receiver-family-withheld'],
			};
		}
	});
}
