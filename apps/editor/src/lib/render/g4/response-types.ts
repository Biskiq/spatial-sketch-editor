/**
 * G4 · response descriptor vocabulary for the Stage 4a diffuse response span.
 *
 * The vocabulary is restricted to the three receiver families qualified in
 * Stage 4a and the span queries they consume. Specular and dispersive terms
 * remain outside this contract until their qualified consumers land.
 */
import type { SurfaceShading } from '../optics/types';
import { freezeContract } from './contract';
import type { G4IdentityVersion, G4RecipeVersion } from './contract';
import type { SpectralModel } from './units';

/** Exact C2 `wetBsdf` constants admitted by Stage 4c wet response descriptors. */
export const C2_WET_FILM_MODEL_VALUES = freezeContract({
	internalDiffuse: 0.5,
	externalDiffuse: 0,
	filmEta: 1.333,
	filmRoughness: 0.12,
} as const);

export type G4Class = 'S' | 'Q' | 'U';

export type DiffuseResponseFamily =
	| 'lambert-uncoupled'
	| 'coupled-dielectric-diffuse'
	| 'charlie-sheen-layered';

export type ResponseFamily = DiffuseResponseFamily;

export type TermPropagation = 'q-exchange' | 'explicit-caustic' | 'withheld';

export type MomentRequirement =
	| 'incident-power'
	| 'incident-rgb'
	| 'incident-signed-dual'
	| 'spectral-incident-basis'
	| 'spectral-material-response'
	| 'coupled-dielectric-incident-factor'
	| 'coupled-dielectric-exit-factor'
	| 'wet-film-diffuse-response'
	| 'charlie-joint-events'
	| 'directional-samples'
	| 'angular-bins'
	| 'dispersive-wavelength-samples'
	| 'replay';

export const MOMENT_REQUIREMENTS: readonly MomentRequirement[] = [
	'incident-power',
	'incident-rgb',
	'incident-signed-dual',
	'spectral-incident-basis',
	'spectral-material-response',
	'coupled-dielectric-incident-factor',
	'coupled-dielectric-exit-factor',
	'wet-film-diffuse-response',
	'charlie-joint-events',
	'directional-samples',
	'angular-bins',
	'dispersive-wavelength-samples',
	'replay',
];

export type ResponseFrame = {
	readonly frameGeneration: string;
	readonly normalModel: 'matched-shading-geometric' | 'shading-camera-adjoint' | 'delta';
	readonly parity: 1 | -1;
};

export type ResponseTerm = {
	readonly id: string;
	readonly family: ResponseFamily;
	readonly class: 'Q' | 'U';
	readonly weighting: 'nonnegative-additive';
	readonly separable: boolean;
	readonly propagation: TermPropagation;
	readonly incidentEligible: boolean;
};

export type AngularBasis =
	| { readonly kind: 'none'; readonly reason: 'delta-or-scalar' }
	| { readonly kind: 'scalar-lambert' }
	| {
			readonly kind: 'directional-events';
			readonly frameGeneration: string;
			readonly eventKey: string;
	  }
	| {
			readonly kind: 'directional-bins';
			readonly frameGeneration: string;
			readonly azimuthBins: number;
			readonly polarBins: number;
			readonly key: string;
	  }
	| {
			readonly kind: 'low-rank-joint';
			readonly rank: number;
			readonly key: string;
	  }
	| { readonly kind: 'replay'; readonly replayManifestKey: string };

export type ResponseSpanQuery =
	| 'incident-power'
	| 'incident-rgb'
	| 'spectral-lambert'
	| 'coupled-dielectric-diffuse'
	| 'charlie-sheen-layered'
	| 'dispersive-eye-suffix';

export type ReuseInput =
	| 'gain'
	| 'fixed-support-bandwidth-replay'
	| 'compatible-rgb-albedo'
	| 'same-basis-coefficients'
	| 'view-direction-for-exit-factor'
	| 'qualified-direction-in-span';

export type InvalidationCause =
	| 'geometry'
	| 'coverage'
	| 'material-generation'
	| 'roughness'
	| 'ior'
	| 'wet-mix'
	| 'frame'
	| 'coupling'
	| 'spectral-model'
	| 'proposal-epoch'
	| 'dispersive-quadrature';

export type ResponseSpanRow = {
	readonly query: ResponseSpanQuery;
	readonly requiredMoments: readonly MomentRequirement[];
	/** Sufficient alternative moment sets (for example replay instead of samples). */
	readonly alternativeRequiredMoments?: readonly (readonly MomentRequirement[])[];
	readonly canChange: readonly ReuseInput[];
	readonly invalidates: readonly InvalidationCause[];
	readonly limit: string;
	readonly approval: 'baseline' | 'exact-events' | 'qualified-representation' | 'replay-required';
};

export type ResponseDescriptor = {
	readonly recipeVersion: G4RecipeVersion;
	readonly identityVersion: G4IdentityVersion;
	readonly materialGeneration: string;
	readonly side: 'front' | 'back';
	readonly frame: ResponseFrame;
	readonly spectral: SpectralModel;
	readonly shading: SurfaceShading;
	readonly query: ResponseSpanQuery;
	readonly family: ResponseFamily;
	readonly class: 'Q' | 'U';
	readonly terms: readonly ResponseTerm[];
	readonly incidentEligible: boolean;
	readonly incidentWithheldReason?: string;
	readonly requiredMoments: readonly MomentRequirement[];
	readonly angularBasis: AngularBasis;
	readonly compression: {
		readonly allowed: boolean;
		readonly maxRelativeError: number;
		readonly absoluteErrorBound?: number;
	};
	readonly replayManifestKey: string;
};
