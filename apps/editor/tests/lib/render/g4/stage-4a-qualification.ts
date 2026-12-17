/**
 * G4 Stage 4a · reproducible measured diffuse-response qualification.
 *
 * This module is a deterministic research comparison, not production code and
 * not a second qualification framework. It compares exact event integration
 * against separable moments, independent direct formulas, directional bins and
 * joint low-rank representations on held-out views, and returns a compact
 * report printed by `tests/e2e/g4-stage-4a/run.ts`. No Stage 3 transport or
 * Stage 2c worker state is integrated.
 */
import {
	CRAFT_COAT_IOR,
	charlieSheen,
	evaluateCraftBsdfSplit,
	ggxLobeAlbedo,
	sheenAlbedo,
	wetBsdf,
	type CraftBsdf,
} from '@portfolio/project-model/materials';
import type { SurfaceShading } from '$lib/render/optics/types';
import { G4_IDENTITY_VERSION, G4_RECIPE_VERSION } from '$lib/render/g4/contract';
import {
	RESPONSE_SPAN_MATRIX,
	createResponseDescriptor,
	requiredMomentsForQuery,
	requiredMomentsSatisfied,
	responseSpanRow,
	termHasClass,
	type AngularBasis,
	type DiffuseResponseFamily,
	type ResponseDescriptor,
	type ResponseSpanQuery,
} from '$lib/render/g4/response';
import {
	accumulateSeparableMoments,
	evaluateExactKernelRgb,
	evaluateExactResponse,
	evaluateRgbKernel,
	evaluateSeparableResponse,
	relightRgbLambertMoments,
	relightSpectralLambertMoments,
	resolveDiffuseKernel,
	supportsSeparableMoments,
	type Dir,
	type ResponseIncidentEvent,
	type Rgb,
} from '$lib/render/g4/response-eval';
import {
	computeCompressionMetrics,
	createDirectionalBinRepresentation,
	createLowRankRepresentation,
	evaluateBoundedRepresentation,
	estimateRepresentationBytes,
	representationKernelCallsPerQuery,
	type BoundedResponseRepresentation,
} from '$lib/render/g4/response-compression';
import { projection, upsample } from '$lib/render/transport/spectrum';

const PI = Math.PI;
const FRAME = {
	frameGeneration: 'stage-4a-frame',
	normalModel: 'matched-shading-geometric' as const,
	parity: 1 as const,
};
const RGB_MODEL = {
	kind: 'rgb' as const,
	space: 'linear-rec709' as const,
	modelVersion: 1 as const,
};
const SPECTRAL_MODEL = {
	kind: 'coupled-spectral' as const,
	observer: 'cie-1931-2deg' as const,
	basisVersion: 1 as const,
	minNm: 380 as const,
	maxNm: 780 as const,
	quadrature: 'shared-nodes' as const,
	modelVersion: 1 as const,
};
const GATES = {
	kernelMatchRelativeErrorMax: 1e-10,
	separableRelativeErrorMax: 1e-10,
	spectralRelightRelativeErrorMax: 1e-10,
	spectralQuadratureRelativeMax: 1e-6,
	compressionNormalizedRmsMax: 0.05,
	compressionP95RelativeMax: 0.1,
	compressionSentinelRelativeMax: 0.1,
	compressionMaxRelativeErrorMax: 0.1,
	compressionMinResponseMin: 0,
	jointSupportRelativeGapMin: 0.01,
	marginalFailureRelativeMin: 0.01,
	azimuthGapRelativeMin: 0.01,
	maxAttenuationNonSeparableRelativeMin: 0.01,
	coatAttenuationRelativeMin: 0.01,
	anisotropicRotationRelativeMin: 0.01,
} as const;

const NO_COMPRESSION = { allowed: false, maxRelativeError: 0 } as const;
const COMPRESSION = {
	allowed: true,
	maxRelativeError: GATES.compressionMaxRelativeErrorMax,
} as const;

const LAMBERT_SHADING: SurfaceShading = {
	rho: [0.62, 0.48, 0.36],
	f0: [0, 0, 0],
	roughness: 0.8,
	metalness: 0,
	emission: [0, 0, 0],
	labels: ['stage-4a', 'lambert'],
};
const COUPLED_SHADING: SurfaceShading = {
	rho: [0.55, 0.42, 0.3],
	f0: [0.04, 0.04, 0.04],
	roughness: 0.35,
	metalness: 0,
	clearcoat: 0.65,
	clearcoatRoughness: 0.15,
	anisotropy: 0.3,
	emission: [0, 0, 0],
	labels: ['stage-4a', 'coupled'],
};
const COUPLED_GRAZING_SHADING: SurfaceShading = {
	rho: [0.6, 0.6, 0.6],
	f0: [0.04, 0.04, 0.04],
	roughness: 0.25,
	metalness: 0,
	emission: [0, 0, 0],
	labels: ['stage-4a', 'grazing'],
};
const COUPLED_CAP_SHADING: SurfaceShading = {
	rho: [1.25, 0.75, 0.35],
	f0: [0.04, 0.04, 0.04],
	roughness: 0.35,
	metalness: 0,
	emission: [0, 0, 0],
	labels: ['stage-4a', 'cap'],
};
const COUPLED_DRY_SHADING: SurfaceShading = {
	rho: [0.55, 0.42, 0.3],
	f0: [0.04, 0.04, 0.04],
	roughness: 0.35,
	metalness: 0,
	emission: [0, 0, 0],
	labels: ['stage-4a', 'dry'],
};
const COUPLED_COAT_SHADING: SurfaceShading = {
	...COUPLED_DRY_SHADING,
	clearcoat: 0.65,
	clearcoatRoughness: 0.15,
	labels: ['stage-4a', 'coat'],
};
const COUPLED_ANISO_SHADING: SurfaceShading = {
	rho: [0.55, 0.42, 0.3],
	f0: [0.04, 0.04, 0.04],
	roughness: 0.3,
	metalness: 0,
	anisotropy: 0.6,
	emission: [0, 0, 0],
	labels: ['stage-4a', 'aniso'],
};
const CHARLIE_SHADING: SurfaceShading = {
	rho: [0.35, 0.3, 0.25],
	f0: [0.04, 0.04, 0.04],
	roughness: 0.45,
	metalness: 0,
	clearcoat: 0.4,
	clearcoatRoughness: 0.2,
	anisotropy: 0.2,
	sheen: [0.8, 0.55, 0.35],
	sheenRoughness: 0.35,
	emission: [0, 0, 0],
	labels: ['stage-4a', 'charlie'],
};
const CHARLIE_LAMBERT_SHADING: SurfaceShading = {
	rho: [0.5, 0.4, 0.3],
	f0: [0, 0, 0],
	roughness: 0.6,
	metalness: 0,
	sheen: [0.7, 0.6, 0.5],
	sheenRoughness: 0.4,
	emission: [0, 0, 0],
	labels: ['stage-4a', 'charlie-lambert'],
};
const CHARLIE_DRY_SHADING: SurfaceShading = {
	rho: [0.35, 0.3, 0.25],
	f0: [0.04, 0.04, 0.04],
	roughness: 0.45,
	metalness: 0,
	sheen: [0.8, 0.55, 0.35],
	sheenRoughness: 0.35,
	emission: [0, 0, 0],
	labels: ['stage-4a', 'charlie-dry'],
};
const CHARLIE_COAT_SHADING: SurfaceShading = {
	...CHARLIE_DRY_SHADING,
	clearcoat: 0.5,
	clearcoatRoughness: 0.18,
	labels: ['stage-4a', 'charlie-coat'],
};

function dir(mu: number, phi: number): Dir {
	const sinTheta = Math.sqrt(Math.max(0, 1 - mu * mu));
	return [sinTheta * Math.cos(phi), sinTheta * Math.sin(phi), mu];
}

function rotateAzimuth(direction: Dir, delta: number): Dir {
	const radius = Math.hypot(direction[0], direction[1]);
	const phi = Math.atan2(direction[1], direction[0]) + delta;
	return [radius * Math.cos(phi), radius * Math.sin(phi), direction[2]];
}

function normalizeDirection(direction: Dir): Dir {
	const length = Math.hypot(direction[0], direction[1], direction[2]);
	return [direction[0] / length, direction[1] / length, direction[2] / length];
}

const HELD_OUT_VIEWS: readonly Dir[] = [
	dir(0.95, 0),
	dir(0.95, Math.PI),
	dir(0.75, 0.3),
	dir(0.75, 0.3 + Math.PI),
	dir(0.5, 1.1),
	dir(0.5, 1.1 + Math.PI),
	dir(0.25, 2),
	dir(0.25, 2 + Math.PI),
	dir(0.08, 0.7),
	dir(0.08, 0.7 + Math.PI),
	dir(0.35, 0),
	dir(0.35, Math.PI / 2),
	dir(0.35, Math.PI),
	dir(0.35, (3 * Math.PI) / 2),
	dir(0.6, 0.9),
	dir(0.6, 2.4),
	dir(0.02, 0.2),
	dir(0.02, 0.2 + Math.PI),
	dir(0.14, 1.7),
	dir(0.14, 1.7 + Math.PI),
];
const SENTINEL_INDEX = 8;

const BALANCED_EVENTS: readonly ResponseIncidentEvent[] = Array.from({ length: 64 }, (_, index) => {
	const mu = 0.04 + 0.92 * ((index + 0.5) / 64);
	const phi = index * Math.PI * (3 - Math.sqrt(5));
	return {
		kind: 'rgb' as const,
		direction: dir(mu, phi),
		linearRgb: [
			0.7 + 0.3 * Math.sin(index * 0.7),
			0.5 + 0.3 * Math.cos(index * 0.5),
			0.35 + 0.2 * Math.sin(index * 1.1),
		] as const,
		power: 0.5 + 0.5 * Math.abs(Math.sin(index * 0.37)),
		eventId: `balanced-${index}`,
	};
});
const GRAZING_EVENTS: readonly ResponseIncidentEvent[] = Array.from({ length: 96 }, (_, index) => {
	const mu = 0.02 + 0.35 * ((index + 0.5) / 96);
	const phi = index * Math.PI * (3 - Math.sqrt(5));
	return {
		kind: 'rgb' as const,
		direction: dir(mu, phi),
		linearRgb: [
			0.8 + 0.15 * Math.sin(index * 0.9),
			0.6 + 0.15 * Math.cos(index * 0.6),
			0.4 + 0.1 * Math.sin(index * 1.3),
		] as const,
		power: 1,
		eventId: `grazing-${index}`,
	};
});
const SPECTRAL_LINES = [430, 490, 540, 580, 630] as const;
const SPECTRAL_TEST_EVENTS: readonly ResponseIncidentEvent[] = Array.from({ length: 30 }, (_, index) => {
	const direction = dir(0.06 + 0.86 * ((index + 0.5) / 30), index * 1.7);
	const wavelengthNm = SPECTRAL_LINES[index % SPECTRAL_LINES.length]!;
	const measure = 0.4 + 0.6 * Math.abs(Math.sin(index * 0.43));
	return {
		kind: 'spectral' as const,
		direction,
		wavelengthNm,
		measure,
		power: measure,
		eventId: `spectral-${index}`,
	};
});

function eventsBasis(id: string): AngularBasis {
	return { kind: 'directional-events', frameGeneration: FRAME.frameGeneration, eventKey: `stage-4a-${id}` };
}

function termsFor(family: DiffuseResponseFamily, cls: 'Q' | 'U') {
	if (family === 'lambert-uncoupled') {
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
	}
	if (family === 'coupled-dielectric-diffuse') {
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
	}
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

function makeDescriptor(args: {
	readonly id: string;
	readonly family: DiffuseResponseFamily;
	readonly cls: 'Q' | 'U';
	readonly spectral: typeof RGB_MODEL | typeof SPECTRAL_MODEL;
	readonly shading: SurfaceShading;
	readonly query: ResponseSpanQuery;
	readonly requiredMoments: ResponseDescriptor['requiredMoments'];
	readonly angularBasis: AngularBasis;
	readonly compression: ResponseDescriptor['compression'];
}): ResponseDescriptor {
	return createResponseDescriptor({
		recipeVersion: G4_RECIPE_VERSION,
		identityVersion: G4_IDENTITY_VERSION,
		materialGeneration: `stage-4a-${args.id}`,
		side: 'front',
		frame: FRAME,
		spectral: args.spectral,
		shading: args.shading,
		query: args.query,
		family: args.family,
		class: args.cls,
		terms: termsFor(args.family, args.cls),
		incidentEligible: true,
		requiredMoments: args.requiredMoments,
		angularBasis: args.angularBasis,
		compression: args.compression,
		replayManifestKey: `stage-4a-replay-${args.id}`,
	});
}

const LAMBERT_RGB = makeDescriptor({
	id: 'lambert-rgb',
	family: 'lambert-uncoupled',
	cls: 'Q',
	spectral: RGB_MODEL,
	shading: LAMBERT_SHADING,
	query: 'incident-rgb',
	requiredMoments: ['incident-rgb', 'incident-power'],
	angularBasis: { kind: 'scalar-lambert' },
	compression: NO_COMPRESSION,
});
const LAMBERT_RGB_U = makeDescriptor({
	id: 'lambert-rgb-explicit-u',
	family: 'lambert-uncoupled',
	cls: 'U',
	spectral: RGB_MODEL,
	shading: LAMBERT_SHADING,
	query: 'incident-rgb',
	requiredMoments: ['incident-rgb', 'incident-power'],
	angularBasis: eventsBasis('lambert-rgb-u'),
	compression: NO_COMPRESSION,
});
const LAMBERT_LOWRANK = makeDescriptor({
	id: 'lambert-lowrank-1',
	family: 'lambert-uncoupled',
	cls: 'Q',
	spectral: RGB_MODEL,
	shading: LAMBERT_SHADING,
	query: 'incident-rgb',
	requiredMoments: ['incident-rgb', 'incident-power', 'directional-samples'],
	angularBasis: { kind: 'low-rank-joint', rank: 1, key: 'stage-4a-lambert-lr1' },
	compression: COMPRESSION,
});
const LAMBERT_SPECTRAL = makeDescriptor({
	id: 'lambert-spectral',
	family: 'lambert-uncoupled',
	cls: 'Q',
	spectral: SPECTRAL_MODEL,
	shading: LAMBERT_SHADING,
	query: 'spectral-lambert',
	requiredMoments: ['spectral-incident-basis', 'spectral-material-response', 'incident-power'],
	angularBasis: eventsBasis('lambert-spectral'),
	compression: NO_COMPRESSION,
});
const COUPLED_RGB = makeDescriptor({
	id: 'coupled-rgb',
	family: 'coupled-dielectric-diffuse',
	cls: 'U',
	spectral: RGB_MODEL,
	shading: COUPLED_SHADING,
	query: 'coupled-dielectric-diffuse',
	requiredMoments: [
		'coupled-dielectric-incident-factor',
		'spectral-material-response',
		'incident-power',
	],
	angularBasis: eventsBasis('coupled-rgb'),
	compression: NO_COMPRESSION,
});
const COUPLED_LOWRANK = makeDescriptor({
	id: 'coupled-lowrank-1',
	family: 'coupled-dielectric-diffuse',
	cls: 'U',
	spectral: RGB_MODEL,
	shading: COUPLED_SHADING,
	query: 'coupled-dielectric-diffuse',
	requiredMoments: [
		'coupled-dielectric-incident-factor',
		'spectral-material-response',
		'incident-power',
		'directional-samples',
	],
	angularBasis: { kind: 'low-rank-joint', rank: 1, key: 'stage-4a-coupled-lr1' },
	compression: COMPRESSION,
});
const COUPLED_SPECTRAL = makeDescriptor({
	id: 'coupled-spectral',
	family: 'coupled-dielectric-diffuse',
	cls: 'U',
	spectral: SPECTRAL_MODEL,
	shading: COUPLED_SHADING,
	query: 'coupled-dielectric-diffuse',
	requiredMoments: [
		'coupled-dielectric-incident-factor',
		'spectral-material-response',
		'incident-power',
	],
	angularBasis: eventsBasis('coupled-spectral'),
	compression: NO_COMPRESSION,
});
const COUPLED_GRAZING = makeDescriptor({
	id: 'coupled-grazing',
	family: 'coupled-dielectric-diffuse',
	cls: 'U',
	spectral: RGB_MODEL,
	shading: COUPLED_GRAZING_SHADING,
	query: 'coupled-dielectric-diffuse',
	requiredMoments: [
		'coupled-dielectric-incident-factor',
		'spectral-material-response',
		'incident-power',
	],
	angularBasis: eventsBasis('coupled-grazing'),
	compression: NO_COMPRESSION,
});
const COUPLED_CAP = makeDescriptor({
	id: 'coupled-cap',
	family: 'coupled-dielectric-diffuse',
	cls: 'U',
	spectral: RGB_MODEL,
	shading: COUPLED_CAP_SHADING,
	query: 'coupled-dielectric-diffuse',
	requiredMoments: [
		'coupled-dielectric-incident-factor',
		'spectral-material-response',
		'incident-power',
	],
	angularBasis: eventsBasis('coupled-cap'),
	compression: NO_COMPRESSION,
});
const COUPLED_DRY = makeDescriptor({
	id: 'coupled-dry',
	family: 'coupled-dielectric-diffuse',
	cls: 'U',
	spectral: RGB_MODEL,
	shading: COUPLED_DRY_SHADING,
	query: 'coupled-dielectric-diffuse',
	requiredMoments: [
		'coupled-dielectric-incident-factor',
		'spectral-material-response',
		'incident-power',
	],
	angularBasis: eventsBasis('coupled-dry'),
	compression: NO_COMPRESSION,
});
const COUPLED_COAT = makeDescriptor({
	id: 'coupled-coat',
	family: 'coupled-dielectric-diffuse',
	cls: 'U',
	spectral: RGB_MODEL,
	shading: COUPLED_COAT_SHADING,
	query: 'coupled-dielectric-diffuse',
	requiredMoments: [
		'coupled-dielectric-incident-factor',
		'spectral-material-response',
		'incident-power',
	],
	angularBasis: eventsBasis('coupled-coat'),
	compression: NO_COMPRESSION,
});
const COUPLED_ANISO = makeDescriptor({
	id: 'coupled-aniso',
	family: 'coupled-dielectric-diffuse',
	cls: 'U',
	spectral: RGB_MODEL,
	shading: COUPLED_ANISO_SHADING,
	query: 'coupled-dielectric-diffuse',
	requiredMoments: [
		'coupled-dielectric-incident-factor',
		'spectral-material-response',
		'incident-power',
	],
	angularBasis: eventsBasis('coupled-aniso'),
	compression: NO_COMPRESSION,
});
const CHARLIE_RGB = makeDescriptor({
	id: 'charlie-rgb',
	family: 'charlie-sheen-layered',
	cls: 'U',
	spectral: RGB_MODEL,
	shading: CHARLIE_SHADING,
	query: 'charlie-sheen-layered',
	requiredMoments: ['charlie-joint-events', 'spectral-material-response', 'incident-power'],
	angularBasis: eventsBasis('charlie-rgb'),
	compression: NO_COMPRESSION,
});
const CHARLIE_SPECTRAL = makeDescriptor({
	id: 'charlie-spectral',
	family: 'charlie-sheen-layered',
	cls: 'U',
	spectral: SPECTRAL_MODEL,
	shading: CHARLIE_SHADING,
	query: 'charlie-sheen-layered',
	requiredMoments: ['charlie-joint-events', 'spectral-material-response', 'incident-power'],
	angularBasis: eventsBasis('charlie-spectral'),
	compression: NO_COMPRESSION,
});
const CHARLIE_LAMBERT_BASE = makeDescriptor({
	id: 'charlie-lambert-base',
	family: 'charlie-sheen-layered',
	cls: 'U',
	spectral: RGB_MODEL,
	shading: CHARLIE_LAMBERT_SHADING,
	query: 'charlie-sheen-layered',
	requiredMoments: ['charlie-joint-events', 'spectral-material-response', 'incident-power'],
	angularBasis: eventsBasis('charlie-lambert-base'),
	compression: NO_COMPRESSION,
});
const CHARLIE_DRY = makeDescriptor({
	id: 'charlie-dry',
	family: 'charlie-sheen-layered',
	cls: 'U',
	spectral: RGB_MODEL,
	shading: CHARLIE_DRY_SHADING,
	query: 'charlie-sheen-layered',
	requiredMoments: ['charlie-joint-events', 'spectral-material-response', 'incident-power'],
	angularBasis: eventsBasis('charlie-dry'),
	compression: NO_COMPRESSION,
});
const CHARLIE_COAT = makeDescriptor({
	id: 'charlie-coat',
	family: 'charlie-sheen-layered',
	cls: 'U',
	spectral: RGB_MODEL,
	shading: CHARLIE_COAT_SHADING,
	query: 'charlie-sheen-layered',
	requiredMoments: ['charlie-joint-events', 'spectral-material-response', 'incident-power'],
	angularBasis: eventsBasis('charlie-coat'),
	compression: NO_COMPRESSION,
});

function boundedDescriptor(
	base: ResponseDescriptor,
	suffix: string,
	angularBasis: AngularBasis,
	basisMoment: 'angular-bins' | 'directional-samples',
): ResponseDescriptor {
	return makeDescriptor({
		id: `${base.materialGeneration.replace(/^stage-4a-/, '')}-${suffix}`,
		family: base.family as DiffuseResponseFamily,
		cls: base.class as 'Q' | 'U',
		spectral: base.spectral as typeof RGB_MODEL | typeof SPECTRAL_MODEL,
		shading: base.shading,
		query: base.query,
		requiredMoments: [
			...base.requiredMoments.filter(
				(moment) => moment !== 'angular-bins' && moment !== 'directional-samples',
			),
			basisMoment,
		],
		angularBasis,
		compression: COMPRESSION,
	});
}

const COUPLED_BINS_8X4 = boundedDescriptor(
	COUPLED_RGB,
	'bins-8x4',
	{
		kind: 'directional-bins',
		frameGeneration: FRAME.frameGeneration,
		azimuthBins: 8,
		polarBins: 4,
		key: 'stage-4a-coupled-bins-8x4',
	},
	'angular-bins',
);
const COUPLED_BINS_16X8 = boundedDescriptor(
	COUPLED_RGB,
	'bins-16x8',
	{
		kind: 'directional-bins',
		frameGeneration: FRAME.frameGeneration,
		azimuthBins: 16,
		polarBins: 8,
		key: 'stage-4a-coupled-bins-16x8',
	},
	'angular-bins',
);

const DESCRIPTORS: readonly ResponseDescriptor[] = [
	LAMBERT_RGB,
	LAMBERT_RGB_U,
	LAMBERT_LOWRANK,
	LAMBERT_SPECTRAL,
	COUPLED_RGB,
	COUPLED_LOWRANK,
	COUPLED_BINS_8X4,
	COUPLED_BINS_16X8,
	COUPLED_SPECTRAL,
	COUPLED_GRAZING,
	COUPLED_CAP,
	COUPLED_DRY,
	COUPLED_COAT,
	COUPLED_ANISO,
	CHARLIE_RGB,
	CHARLIE_SPECTRAL,
	CHARLIE_LAMBERT_BASE,
	CHARLIE_DRY,
	CHARLIE_COAT,
];

function hasCoat(shading: SurfaceShading): boolean {
	return (shading.clearcoat ?? 0) > 0;
}
function hasSheen(shading: SurfaceShading): boolean {
	return shading.sheen !== undefined && shading.sheen.some((value) => value > 0);
}
function hasAniso(shading: SurfaceShading): boolean {
	return (shading.anisotropy ?? 0) > 1e-4;
}
function effectiveEtaRef(shading: SurfaceShading): number | null {
	if (shading.ior !== undefined && shading.ior > 1) return shading.ior;
	const f0 = Math.max(shading.f0[0], shading.f0[1], shading.f0[2]);
	if (!(f0 > 0)) return null;
	const s = Math.sqrt(Math.min(0.999, f0));
	return (1 + s) / (1 - s);
}
function throughRef(shading: SurfaceShading, w: Dir): number {
	const coat = shading.clearcoat ?? 0;
	if (coat <= 0) return 1;
	return 1 - coat * ggxLobeAlbedo(shading.clearcoatRoughness ?? 0, 0, CRAFT_COAT_IOR, w).e;
}

function referenceKernelRgb(descriptor: ResponseDescriptor, wi: Dir, wo: Dir): Rgb {
	if (wi[2] <= 0 || wo[2] <= 0) return [0, 0, 0];
	const { shading, family } = descriptor;
	if (family === 'lambert-uncoupled') {
		return [shading.rho[0] / PI, shading.rho[1] / PI, shading.rho[2] / PI];
	}
	const craft = hasCoat(shading) || hasSheen(shading) || hasAniso(shading);
	const eta = effectiveEtaRef(shading);
	const baseKind = eta === null ? 'lambert' : 'dielectric';
	const aniso = craft ? (shading.anisotropy ?? 0) : 0;
	const avg =
		baseKind === 'dielectric'
			? ggxLobeAlbedo(shading.roughness, aniso, eta, [0, 0, 1]).average
			: 0;
	const denom = baseKind === 'dielectric' ? Math.max(1e-6, 1 - avg) : 1;
	const through = throughRef(shading, wi) * throughRef(shading, wo);
	let base: [number, number, number];
	if (baseKind === 'dielectric') {
		const ei = ggxLobeAlbedo(shading.roughness, aniso, eta, wi).e;
		const eo = ggxLobeAlbedo(shading.roughness, aniso, eta, wo).e;
		const coupling = ((1 - ei) * (1 - eo)) / (PI * denom);
		base = [
			Math.min(1, shading.rho[0] / denom) * coupling * through,
			Math.min(1, shading.rho[1] / denom) * coupling * through,
			Math.min(1, shading.rho[2] / denom) * coupling * through,
		];
	} else {
		base = [
			Math.min(1, shading.rho[0]) * through / PI,
			Math.min(1, shading.rho[1]) * through / PI,
			Math.min(1, shading.rho[2]) * through / PI,
		];
	}
	if (family === 'coupled-dielectric-diffuse') return base;
	const color = shading.sheen ?? [0, 0, 0];
	const s = Math.max(color[0], color[1], color[2]);
	const rs = shading.sheenRoughness ?? 1;
	const keep = Math.max(
		0,
		1 - s * Math.max(sheenAlbedo(rs, wi), sheenAlbedo(rs, wo)),
	);
	const h = normalizeDirection([wi[0] + wo[0], wi[1] + wo[1], wi[2] + wo[2]]);
	const hLen = Math.hypot(wi[0] + wo[0], wi[1] + wo[1], wi[2] + wo[2]);
	const lobe = hLen <= 1e-12 ? 0 : charlieSheen(wi[2], wo[2], h[2], rs);
	return [
		color[0] * lobe + keep * base[0],
		color[1] * lobe + keep * base[1],
		color[2] * lobe + keep * base[2],
	];
}

function referenceSpectralScalar(
	descriptor: ResponseDescriptor,
	wi: Dir,
	wo: Dir,
	lambdaNm: number,
): number {
	if (wi[2] <= 0 || wo[2] <= 0) return 0;
	const { shading, family } = descriptor;
	if (family === 'lambert-uncoupled') return upsample(shading.rho, lambdaNm) / PI;
	const craft = hasCoat(shading) || hasSheen(shading) || hasAniso(shading);
	const eta = effectiveEtaRef(shading);
	const baseKind = eta === null ? 'lambert' : 'dielectric';
	const aniso = craft ? (shading.anisotropy ?? 0) : 0;
	const avg =
		baseKind === 'dielectric'
			? ggxLobeAlbedo(shading.roughness, aniso, eta, [0, 0, 1]).average
			: 0;
	const denom = baseKind === 'dielectric' ? Math.max(1e-6, 1 - avg) : 1;
	const through = throughRef(shading, wi) * throughRef(shading, wo);
	const rhoLambda = upsample(shading.rho, lambdaNm);
	let baseScalar: number;
	if (baseKind === 'dielectric') {
		const ei = ggxLobeAlbedo(shading.roughness, aniso, eta, wi).e;
		const eo = ggxLobeAlbedo(shading.roughness, aniso, eta, wo).e;
		baseScalar =
			(Math.min(1, rhoLambda / denom) / denom) *
			((1 - ei) * (1 - eo)) /
			PI *
			through;
	} else {
		baseScalar = (Math.min(1, rhoLambda) * through) / PI;
	}
	if (family === 'coupled-dielectric-diffuse') return baseScalar;
	const color = shading.sheen ?? [0, 0, 0];
	const s = Math.max(color[0], color[1], color[2]);
	const rs = shading.sheenRoughness ?? 1;
	const keep = Math.max(
		0,
		1 - s * Math.max(sheenAlbedo(rs, wi), sheenAlbedo(rs, wo)),
	);
	const hLen = Math.hypot(wi[0] + wo[0], wi[1] + wo[1], wi[2] + wo[2]);
	const h = normalizeDirection([wi[0] + wo[0], wi[1] + wo[1], wi[2] + wo[2]]);
	const lobe = hLen <= 1e-12 ? 0 : charlieSheen(wi[2], wo[2], h[2], rs);
	return upsample(color, lambdaNm) * lobe + keep * baseScalar;
}

function referenceSpectralResponse(
	descriptor: ResponseDescriptor,
	events: readonly ResponseIncidentEvent[],
	wo: Dir,
): Rgb {
	const rgb: [number, number, number] = [0, 0, 0];
	for (const event of events) {
		if (event.kind !== 'spectral') continue;
		const scalar = referenceSpectralScalar(
			descriptor,
			event.direction,
			wo,
			event.wavelengthNm,
		);
		const dual = projection(event.wavelengthNm);
		rgb[0] += scalar * dual[0] * event.measure;
		rgb[1] += scalar * dual[1] * event.measure;
		rgb[2] += scalar * dual[2] * event.measure;
	}
	return [rgb[0], rgb[1], rgb[2]];
}

function maxAbsDiff(a: Rgb, b: Rgb): number {
	return Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
}
function maxAbs(a: Rgb): number {
	return Math.max(Math.abs(a[0]), Math.abs(a[1]), Math.abs(a[2]));
}
function relativeGap(a: Rgb, b: Rgb): number {
	return maxAbsDiff(a, b) / Math.max(maxAbs(a), maxAbs(b), 1e-12);
}
function relativeError(actual: Rgb, reference: Rgb): number {
	return maxAbsDiff(actual, reference) / Math.max(maxAbs(reference), 1e-12);
}

type ErrorSummary = { readonly maxAbs: number; readonly maxRel: number; readonly points: number };
function summarizeErrors(
	pairs: readonly { readonly actual: Rgb; readonly reference: Rgb }[],
): ErrorSummary {
	let maxAbsError = 0;
	let maxReference = 0;
	for (const pair of pairs) {
		maxAbsError = Math.max(maxAbsError, maxAbsDiff(pair.actual, pair.reference));
		maxReference = Math.max(maxReference, maxAbs(pair.reference));
	}
	return {
		maxAbs: maxAbsError,
		maxRel: maxAbsError / Math.max(maxReference, 1e-12),
		points: pairs.length,
	};
}
function summarizeScalarErrors(
	pairs: readonly { readonly actual: number; readonly reference: number }[],
): ErrorSummary {
	let maxAbsError = 0;
	let maxReference = 0;
	for (const pair of pairs) {
		maxAbsError = Math.max(maxAbsError, Math.abs(pair.actual - pair.reference));
		maxReference = Math.max(maxReference, Math.abs(pair.reference));
	}
	return {
		maxAbs: maxAbsError,
		maxRel: maxAbsError / Math.max(maxReference, 1e-12),
		points: pairs.length,
	};
}

function kernelReferenceComparison(descriptor: ResponseDescriptor): {
	readonly exactVsReference: ErrorSummary;
	readonly decompositionVsReference: ErrorSummary;
} {
	const kernel = resolveDiffuseKernel(descriptor);
	const pairsExact: { actual: Rgb; reference: Rgb }[] = [];
	const pairsDecomp: { actual: Rgb; reference: Rgb }[] = [];
	const sampleEvents = BALANCED_EVENTS.slice(0, 24);
	for (const view of HELD_OUT_VIEWS) {
		for (const event of sampleEvents) {
			const reference = referenceKernelRgb(descriptor, event.direction, view);
			const exact = evaluateExactKernelRgb(descriptor, event.direction, view);
			const decomposition = evaluateRgbKernel(kernel, event.direction, view);
			pairsExact.push({ actual: exact, reference });
			pairsDecomp.push({ actual: decomposition, reference });
		}
	}
	return {
		exactVsReference: summarizeErrors(pairsExact),
		decompositionVsReference: summarizeErrors(pairsDecomp),
	};
}

function spectralTargetComparison(descriptor: ResponseDescriptor): {
	readonly scalarVsReference: ErrorSummary;
	readonly responseVsReference: ErrorSummary;
} {
	const kernel = resolveDiffuseKernel(descriptor);
	const scalarPairs: { actual: number; reference: number }[] = [];
	for (const view of HELD_OUT_VIEWS.slice(0, 8)) {
		for (const event of SPECTRAL_TEST_EVENTS.slice(0, 15)) {
			if (event.kind !== 'spectral') continue;
			scalarPairs.push({
				actual: kernel.exactSpectralScalar(
					event.direction,
					view,
					event.wavelengthNm,
				),
				reference: referenceSpectralScalar(
					descriptor,
					event.direction,
					view,
					event.wavelengthNm,
				),
			});
		}
	}
	const responsePairs: { actual: Rgb; reference: Rgb }[] = [];
	for (const view of HELD_OUT_VIEWS) {
		const actual = evaluateExactResponse(descriptor, SPECTRAL_TEST_EVENTS, view).rgb;
		const reference = referenceSpectralResponse(descriptor, SPECTRAL_TEST_EVENTS, view);
		responsePairs.push({ actual, reference });
	}
	return {
		scalarVsReference: summarizeScalarErrors(scalarPairs),
		responseVsReference: summarizeErrors(responsePairs),
	};
}

function flatSpectralIntegration(
	descriptor: ResponseDescriptor,
	wi: Dir,
	wo: Dir,
	stepNm: number,
): Rgb {
	const out: [number, number, number] = [0, 0, 0];
	for (let lambdaNm = 380 + stepNm / 2; lambdaNm < 780; lambdaNm += stepNm) {
		const scalar = referenceSpectralScalar(descriptor, wi, wo, lambdaNm);
		const dual = projection(lambdaNm);
		out[0] += scalar * dual[0] * stepNm;
		out[1] += scalar * dual[1] * stepNm;
		out[2] += scalar * dual[2] * stepNm;
	}
	return [out[0], out[1], out[2]];
}

function spectralQuadratureComparison(
	spectralDescriptor: ResponseDescriptor,
	rgbDescriptor: ResponseDescriptor,
): {
	readonly stepNm: number;
	readonly relativeError: number;
	readonly finerStepNm: number;
	readonly finerRelativeError: number;
	readonly referenceRgb: Rgb;
} {
	const wi = dir(0.6, 0.3);
	const wo = dir(0.4, 1);
	const reference = evaluateExactKernelRgb(rgbDescriptor, wi, wo);
	const coarse = flatSpectralIntegration(spectralDescriptor, wi, wo, 0.5);
	const fine = flatSpectralIntegration(spectralDescriptor, wi, wo, 0.25);
	return {
		stepNm: 0.5,
		relativeError: relativeError(coarse, reference),
		finerStepNm: 0.25,
		finerRelativeError: relativeError(fine, reference),
		referenceRgb: reference,
	};
}

function aggregateResponse(
	descriptor: ResponseDescriptor,
	events: readonly ResponseIncidentEvent[],
	views: readonly Dir[],
): Rgb[] {
	return views.map((view) => evaluateExactResponse(descriptor, events, view).rgb);
}

function responseComparison(
	actual: readonly Rgb[],
	reference: readonly Rgb[],
): { readonly maxAbs: number; readonly maxRel: number; readonly views: number } {
	const pairs = actual.map((value, index) => ({ actual: value, reference: reference[index]! }));
	const summary = summarizeErrors(pairs);
	return { maxAbs: summary.maxAbs, maxRel: summary.maxRel, views: viewsLength(actual) };
}
function viewsLength(values: readonly Rgb[]): number {
	return values.length;
}

function makeSpectralEventsFromWeights(
	weights: readonly number[],
	lines: readonly number[],
	startDirection: Dir,
): ResponseIncidentEvent[] {
	return weights.map((weight, index) => ({
		kind: 'spectral' as const,
		direction: startDirection,
		wavelengthNm: lines[index]!,
		measure: weight,
		power: weight,
		eventId: `line-${lines[index]}`,
	}));
}

function fourMomentsFromWeights(
	weights: readonly number[],
	lines: readonly number[],
): { readonly power: number; readonly dual: Rgb } {
	let power = 0;
	const dual = [0, 0, 0];
	for (let index = 0; index < weights.length; index++) {
		power += weights[index]!;
		const w = projection(lines[index]!);
		dual[0] += weights[index]! * w[0];
		dual[1] += weights[index]! * w[1];
		dual[2] += weights[index]! * w[2];
	}
	return { power, dual: [dual[0], dual[1], dual[2]] };
}

function solveLinear(matrix: readonly (readonly number[])[], rhs: readonly number[]): number[] {
	const n = rhs.length;
	const rows = matrix.map((row, index) => [...row, rhs[index]!]);
	for (let column = 0; column < n; column++) {
		let pivot = column;
		for (let row = column + 1; row < n; row++) {
			if (Math.abs(rows[row]![column]!) > Math.abs(rows[pivot]![column]!)) pivot = row;
		}
		const temp = rows[column]!;
		rows[column] = rows[pivot]!;
		rows[pivot] = temp;
		const diagonal = rows[column]![column]!;
		if (Math.abs(diagonal) <= 1e-14) throw new Error('Singular linear system.');
		rows[column] = rows[column]!.map((value) => value / diagonal);
		for (let row = 0; row < n; row++) {
			if (row === column) continue;
			const factor = rows[row]![column]!;
			rows[row] = rows[row]!.map((value, index) => value - factor * rows[column]![index]!);
		}
	}
	return rows.map((row) => row[n]!);
}

function marginalControlResponse(
	descriptor: ResponseDescriptor,
	events: readonly ResponseIncidentEvent[],
	wo: Dir,
): Rgb {
	const kernel = resolveDiffuseKernel(descriptor);
	const directions = new Map<string, { direction: Dir; weight: number }>();
	const spectral = new Map<number, number>();
	let totalMeasure = 0;
	for (const event of events) {
		const weight = event.kind === 'rgb' ? Math.max(event.linearRgb[0], event.linearRgb[1], event.linearRgb[2]) : event.measure;
		totalMeasure += weight;
		if (event.kind === 'rgb') {
			const key = event.direction.map((value) => value.toFixed(9)).join(',');
			const existing = directions.get(key);
			if (existing) existing.weight += weight;
			else directions.set(key, { direction: event.direction, weight });
		} else {
			directions.set(
				`${event.direction.map((value) => value.toFixed(9)).join(',')}-${event.eventId ?? 'e'}`,
				{ direction: event.direction, weight },
			);
			spectral.set(event.wavelengthNm, (spectral.get(event.wavelengthNm) ?? 0) + event.measure);
		}
	}
	const rgb: [number, number, number] = [0, 0, 0];
	if (totalMeasure <= 0) return [0, 0, 0];
	for (const term of kernel.terms) {
		let directionSum = 0;
		for (const entry of directions.values()) {
			directionSum += entry.weight * term.angular(entry.direction, wo);
		}
		for (const [lambdaNm, weight] of spectral) {
			const dual = projection(lambdaNm);
			const factor = term.spectralFactor(lambdaNm) * weight;
			rgb[0] += (directionSum * factor * dual[0]) / totalMeasure;
			rgb[1] += (directionSum * factor * dual[1]) / totalMeasure;
			rgb[2] += (directionSum * factor * dual[2]) / totalMeasure;
		}
	}
	return [rgb[0], rgb[1], rgb[2]];
}

function swapWitness(
	descriptor: ResponseDescriptor,
	view: Dir,
): {
	readonly exactA: Rgb;
	readonly exactB: Rgb;
	readonly swappedExactGap: number;
	readonly marginalControl: Rgb;
	readonly marginalErrorA: number;
	readonly marginalErrorB: number;
	readonly sufficientMomentGap: number;
	readonly separableErrorA: number | null;
	readonly separableErrorB: number | null;
} {
	const normalDirection = dir(0.95, 0.1);
	const grazingDirection = dir(0.12, 0.1);
	const fieldA: ResponseIncidentEvent[] = [
		{
			kind: 'spectral',
			direction: normalDirection,
			wavelengthNm: 450,
			measure: 1,
			power: 1,
			eventId: 'normal-blue',
		},
		{
			kind: 'spectral',
			direction: grazingDirection,
			wavelengthNm: 650,
			measure: 1,
			power: 1,
			eventId: 'grazing-red',
		},
	];
	const fieldB: ResponseIncidentEvent[] = [
		{
			kind: 'spectral',
			direction: normalDirection,
			wavelengthNm: 650,
			measure: 1,
			power: 1,
			eventId: 'normal-red',
		},
		{
			kind: 'spectral',
			direction: grazingDirection,
			wavelengthNm: 450,
			measure: 1,
			power: 1,
			eventId: 'grazing-blue',
		},
	];
	const exactA = evaluateExactResponse(descriptor, fieldA, view).rgb;
	const exactB = evaluateExactResponse(descriptor, fieldB, view).rgb;
	const marginalControl = marginalControlResponse(descriptor, fieldA, view);
	let separableErrorA: number | null = null;
	let separableErrorB: number | null = null;
	let sufficientMomentGap = 0;
	if (supportsSeparableMoments(descriptor)) {
		const momentsA = accumulateSeparableMoments(descriptor, fieldA);
		const momentsB = accumulateSeparableMoments(descriptor, fieldB);
		const sepA = evaluateSeparableResponse(descriptor, momentsA, view).rgb;
		const sepB = evaluateSeparableResponse(descriptor, momentsB, view).rgb;
		separableErrorA = relativeError(sepA, exactA);
		separableErrorB = relativeError(sepB, exactB);
		if (
			momentsA.family === 'coupled-dielectric-diffuse' &&
			momentsA.spectralKind === 'spectral' &&
			momentsB.family === 'coupled-dielectric-diffuse' &&
			momentsB.spectralKind === 'spectral'
		) {
			sufficientMomentGap = maxAbsDiff(
				momentsA.spectralCoupledIncident,
				momentsB.spectralCoupledIncident,
			);
		}
	}
	return {
		exactA,
		exactB,
		swappedExactGap: relativeGap(exactA, exactB),
		marginalControl,
		marginalErrorA: relativeError(marginalControl, exactA),
		marginalErrorB: relativeError(marginalControl, exactB),
		sufficientMomentGap,
		separableErrorA,
		separableErrorB,
	};
}

function maxAttenuationWitness(): {
	readonly exactKeep: number;
	readonly separableKeep: number;
	readonly maxRelativeError: number;
	readonly meanRelativeError: number;
	readonly worstPair: { readonly wi: Dir; readonly wo: Dir };
} {
	const shading = CHARLIE_SHADING;
	const s = Math.max(...shading.sheen!);
	const rs = shading.sheenRoughness ?? 1;
	let maxRelative = 0;
	let sumRelative = 0;
	let count = 0;
	let worstPair = { wi: dir(0.3, 0), wo: dir(0.3, Math.PI) };
	let worstExact = 0;
	let worstSeparable = 0;
	for (const view of HELD_OUT_VIEWS) {
		for (const event of BALANCED_EVENTS.slice(0, 24)) {
			const ei = sheenAlbedo(rs, event.direction);
			const eo = sheenAlbedo(rs, view);
			const exact = Math.max(0, 1 - s * Math.max(ei, eo));
			const separable = (1 - s * ei) * (1 - s * eo);
			const rel = Math.abs(exact - separable) / Math.max(exact, 1e-12);
			sumRelative += rel;
			count++;
			if (rel > maxRelative) {
				maxRelative = rel;
				worstPair = { wi: event.direction, wo: view };
				worstExact = exact;
				worstSeparable = separable;
			}
		}
	}
	return {
		exactKeep: worstExact,
		separableKeep: worstSeparable,
		maxRelativeError: maxRelative,
		meanRelativeError: sumRelative / count,
		worstPair,
	};
}

function wetDryFilmWitness(): {
	readonly parameters: {
		readonly diffuse: readonly [number, number, number];
		readonly eta: number;
		readonly roughness: number;
		readonly coverage: number;
		readonly porousInternal: number;
		readonly wi: Dir;
		readonly wo: Dir;
	};
	readonly dryDiffuse: Rgb;
	readonly porousWetDiffuse: Rgb;
	readonly nonporousFilmDiffuse: Rgb;
	readonly porousRelativeGap: number;
	readonly nonporousFilmRelativeGap: number;
	readonly note: string;
} {
	const diffuse: readonly [number, number, number] = [0.55, 0.42, 0.3];
	const dry: CraftBsdf = {
		base: [
			{
				kind: 'dielectric',
				weight: 1,
				diffuse,
				eta: 1.5,
				lobe: { roughness: 0.35, anisotropy: 0, swap: false },
			},
		],
	};
	const porousWet = wetBsdf(dry, { uptake: 1, porous: true }, 1);
	const nonporousFilm = wetBsdf(dry, { uptake: 1, porous: false }, 1);
	const wi = dir(0.55, 0.2);
	const wo = dir(0.35, 0.9);
	const dryDiffuse = evaluateCraftBsdfSplit(dry, wi, wo).diffuse;
	const porousWetDiffuse = evaluateCraftBsdfSplit(porousWet, wi, wo).diffuse;
	const nonporousFilmDiffuse = evaluateCraftBsdfSplit(nonporousFilm, wi, wo).diffuse;
	return {
		parameters: { diffuse, eta: 1.5, roughness: 0.35, coverage: 1, porousInternal: 0.5, wi, wo },
		dryDiffuse,
		porousWetDiffuse,
		nonporousFilmDiffuse,
		porousRelativeGap: relativeGap(dryDiffuse, porousWetDiffuse),
		nonporousFilmRelativeGap: relativeGap(dryDiffuse, nonporousFilmDiffuse),
		note:
			'C2 wetBsdf/evaluateCraftBsdfSplit witness at declared parameters; G3 SurfaceShading does not carry film coverage, so wet descriptors and moments remain downstream.',
	};
}

function compressionCase(args: {
	readonly id: string;
	readonly family: string;
	readonly field: string;
	readonly descriptor: ResponseDescriptor;
	readonly events: readonly ResponseIncidentEvent[];
	readonly representation: BoundedResponseRepresentation;
}): {
	readonly id: string;
	readonly family: string;
	readonly field: string;
	readonly kind: 'directional-bins' | 'low-rank-joint';
	readonly parameters: { readonly azimuthBins?: number; readonly polarBins?: number; readonly rank?: number };
	readonly normalizedRms: number;
	readonly p95Relative: number;
	readonly sentinelRelative: number;
	readonly maxRelativeError: number;
	readonly maxAbsoluteError: number;
	readonly maxAbsoluteErrorBound: number;
	readonly maxNormalizedErrorBound: number;
	readonly boundHolds: boolean;
	readonly minResponse: number;
	readonly storageBytes: { readonly payloadBytes: number; readonly metadataBytes: number; readonly totalBytes: number };
	readonly kernelCallsPerQuery: number;
	readonly gatesPass: boolean;
} {
	const metrics = computeCompressionMetrics(
		args.descriptor,
		args.representation,
		args.events,
		HELD_OUT_VIEWS,
		{ sentinelIndex: SENTINEL_INDEX },
	);
	const bytes = estimateRepresentationBytes(args.representation);
	const gatesPass =
		metrics.normalizedRms <= GATES.compressionNormalizedRmsMax &&
		metrics.p95Relative <= GATES.compressionP95RelativeMax &&
		metrics.sentinelRelative <= GATES.compressionSentinelRelativeMax &&
		metrics.maxRelativeError <= GATES.compressionMaxRelativeErrorMax &&
		(args.descriptor.spectral.kind !== 'rgb' ||
			metrics.minResponse >= GATES.compressionMinResponseMin) &&
		metrics.boundHolds;
	return {
		id: args.id,
		family: args.family,
		field: args.field,
		kind: args.representation.kind,
		parameters:
			args.representation.kind === 'directional-bins'
				? {
						azimuthBins: args.representation.azimuthBins,
						polarBins: args.representation.polarBins,
					}
				: { rank: args.representation.rank },
		normalizedRms: metrics.normalizedRms,
		p95Relative: metrics.p95Relative,
		sentinelRelative: metrics.sentinelRelative,
		maxRelativeError: metrics.maxRelativeError,
		maxAbsoluteError: metrics.maxAbsoluteError,
		maxAbsoluteErrorBound: metrics.maxAbsoluteErrorBound,
		maxNormalizedErrorBound: metrics.maxNormalizedErrorBound,
		boundHolds: metrics.boundHolds,
		minResponse: metrics.minResponse,
		storageBytes: bytes,
		kernelCallsPerQuery: representationKernelCallsPerQuery(args.representation),
		gatesPass,
	};
}

export function runStage4aQualification() {
	const lambertReference = kernelReferenceComparison(LAMBERT_RGB);
	const lambertUSameKernel = (() => {
		let max = 0;
		for (const view of HELD_OUT_VIEWS.slice(0, 6)) {
			for (const event of BALANCED_EVENTS.slice(0, 12)) {
				max = Math.max(
					max,
					maxAbsDiff(
						evaluateExactKernelRgb(LAMBERT_RGB, event.direction, view),
						evaluateExactKernelRgb(LAMBERT_RGB_U, event.direction, view),
					),
				);
			}
		}
		return max;
	})();
	const coupledReference = kernelReferenceComparison(COUPLED_RGB);
	const coupledCapReference = kernelReferenceComparison(COUPLED_CAP);
	const coupledSpectral = spectralTargetComparison(COUPLED_SPECTRAL);
	const coupledSpectralQuadrature = spectralQuadratureComparison(COUPLED_SPECTRAL, COUPLED_RGB);
	const charlieReference = kernelReferenceComparison(CHARLIE_RGB);
	const charlieLambertReference = kernelReferenceComparison(CHARLIE_LAMBERT_BASE);
	const charlieSpectral = spectralTargetComparison(CHARLIE_SPECTRAL);
	const charlieSpectralQuadrature = spectralQuadratureComparison(CHARLIE_SPECTRAL, CHARLIE_RGB);
	const lambertSpectral = spectralTargetComparison(LAMBERT_SPECTRAL);
	const lambertSpectralQuadrature = spectralQuadratureComparison(LAMBERT_SPECTRAL, LAMBERT_RGB);

	const lambertViews = aggregateResponse(LAMBERT_RGB, BALANCED_EVENTS, HELD_OUT_VIEWS);
	const lambertMoments = accumulateSeparableMoments(LAMBERT_RGB, BALANCED_EVENTS);
	const lambertSeparable = HELD_OUT_VIEWS.map(
		(view) => evaluateSeparableResponse(LAMBERT_RGB, lambertMoments, view).rgb,
	);
	const lambertSeparableComparison = responseComparison(lambertSeparable, lambertViews);
	const lambertRelightAlbedo: Rgb = [0.2, 0.7, 0.45];
	const lambertRelight = HELD_OUT_VIEWS.map(
		(view) => relightRgbLambertMoments(lambertMoments, lambertRelightAlbedo).rgb,
	);
	const lambertRelightReference = HELD_OUT_VIEWS.map(() => {
		let rgb: [number, number, number] = [0, 0, 0];
		for (const item of BALANCED_EVENTS) {
			if (item.kind !== 'rgb') continue;
			rgb = [
				rgb[0] + (item.linearRgb[0] * lambertRelightAlbedo[0]) / PI,
				rgb[1] + (item.linearRgb[1] * lambertRelightAlbedo[1]) / PI,
				rgb[2] + (item.linearRgb[2] * lambertRelightAlbedo[2]) / PI,
			];
		}
		return rgb;
	});
	const lambertRelightComparison = responseComparison(lambertRelight, lambertRelightReference);

	const coupledViews = aggregateResponse(COUPLED_RGB, BALANCED_EVENTS, HELD_OUT_VIEWS);
	const coupledMoments = accumulateSeparableMoments(COUPLED_RGB, BALANCED_EVENTS);
	const coupledSeparable = HELD_OUT_VIEWS.map(
		(view) => evaluateSeparableResponse(COUPLED_RGB, coupledMoments, view).rgb,
	);
	const coupledSeparableComparison = responseComparison(coupledSeparable, coupledViews);

	const charlieViews = aggregateResponse(CHARLIE_RGB, BALANCED_EVENTS, HELD_OUT_VIEWS);
	const charlieSeparableSupported = supportsSeparableMoments(CHARLIE_RGB);
	let charlieSeparableErrorCode: string | null = null;
	try {
		accumulateSeparableMoments(CHARLIE_RGB, BALANCED_EVENTS);
	} catch (error) {
		charlieSeparableErrorCode =
			error instanceof Error && 'issues' in error
				? String((error as { issues?: { code?: string }[] }).issues?.[0]?.code ?? error.message)
				: error instanceof Error
					? error.message
					: String(error);
	}

	const spectralLambertViews = aggregateResponse(
		LAMBERT_SPECTRAL,
		SPECTRAL_TEST_EVENTS,
		HELD_OUT_VIEWS,
	);
	const spectralLambertMoments = accumulateSeparableMoments(
		LAMBERT_SPECTRAL,
		SPECTRAL_TEST_EVENTS,
	);
	const spectralLambertSeparable = HELD_OUT_VIEWS.map(
		(view) => evaluateSeparableResponse(LAMBERT_SPECTRAL, spectralLambertMoments, view).rgb,
	);
	const spectralLambertComparison = responseComparison(
		spectralLambertSeparable,
		spectralLambertViews,
	);
	const spectralLambertRelightAlbedo: Rgb = [0.18, 0.76, 0.42];
	const spectralLambertRelight = HELD_OUT_VIEWS.map(
		(view) =>
			relightSpectralLambertMoments(spectralLambertMoments, spectralLambertRelightAlbedo).rgb,
	);
	const spectralLambertRelightReference = HELD_OUT_VIEWS.map((view) =>
		referenceSpectralResponse(
			{
				...LAMBERT_SPECTRAL,
				shading: {
					...LAMBERT_SHADING,
					rho: [
						spectralLambertRelightAlbedo[0],
						spectralLambertRelightAlbedo[1],
						spectralLambertRelightAlbedo[2],
					],
				},
			},
			SPECTRAL_TEST_EVENTS,
			view,
		),
	);
	const spectralLambertRelightComparison = responseComparison(
		spectralLambertRelight,
		spectralLambertRelightReference,
	);

	const spectralCoupledViews = aggregateResponse(
		COUPLED_SPECTRAL,
		SPECTRAL_TEST_EVENTS,
		HELD_OUT_VIEWS,
	);
	const spectralCoupledMoments = accumulateSeparableMoments(
		COUPLED_SPECTRAL,
		SPECTRAL_TEST_EVENTS,
	);
	const spectralCoupledSeparable = HELD_OUT_VIEWS.map(
		(view) => evaluateSeparableResponse(COUPLED_SPECTRAL, spectralCoupledMoments, view).rgb,
	);
	const spectralCoupledComparison = responseComparison(
		spectralCoupledSeparable,
		spectralCoupledViews,
	);

	const e13Lines = SPECTRAL_LINES;
	const e13Features = e13Lines.map((lambdaNm) => {
		const dual = projection(lambdaNm);
		return [1, dual[0], dual[1], dual[2]] as const;
	});
	const e13H = [
		...solveLinear(
			[0, 1, 2, 3].map((feature) =>
				[0, 1, 2, 3].map((line) => e13Features[line]![feature]!),
			),
			[0, 1, 2, 3].map((feature) => -e13Features[4]![feature]!),
		),
		1,
	];
	const e13A = e13H.map((value) => Math.max(0, value));
	const e13B = e13H.map((value) => Math.max(0, -value));
	const e13MomentsA = fourMomentsFromWeights(e13A, e13Lines);
	const e13MomentsB = fourMomentsFromWeights(e13B, e13Lines);
	const e13ReflectedA = e13A.map(
		(weight, index) => weight * upsample(LAMBERT_SHADING.rho, e13Lines[index]!),
	);
	const e13ReflectedB = e13B.map(
		(weight, index) => weight * upsample(LAMBERT_SHADING.rho, e13Lines[index]!),
	);
	const e13Directions = dir(0.6, 0.25);
	const e13EventsA = makeSpectralEventsFromWeights(e13A, e13Lines, e13Directions);
	const e13EventsB = makeSpectralEventsFromWeights(e13B, e13Lines, e13Directions);
	const e13View = dir(0.4, 0.8);
	const e13ResponseA = evaluateExactResponse(LAMBERT_SPECTRAL, e13EventsA, e13View).rgb;
	const e13ResponseB = evaluateExactResponse(LAMBERT_SPECTRAL, e13EventsB, e13View).rgb;
	const e13MomentsEventA = accumulateSeparableMoments(LAMBERT_SPECTRAL, e13EventsA);
	const e13MomentsEventB = accumulateSeparableMoments(LAMBERT_SPECTRAL, e13EventsB);
	const e13RelitA = relightSpectralLambertMoments(
		e13MomentsEventA,
		spectralLambertRelightAlbedo,
	).rgb;
	const e13RelitB = relightSpectralLambertMoments(
		e13MomentsEventB,
		spectralLambertRelightAlbedo,
	).rgb;
	const e13RelitReferenceA = referenceSpectralResponse(
		{
			...LAMBERT_SPECTRAL,
			shading: {
				...LAMBERT_SHADING,
				rho: [
					spectralLambertRelightAlbedo[0],
					spectralLambertRelightAlbedo[1],
					spectralLambertRelightAlbedo[2],
				],
			},
		},
		e13EventsA,
		e13View,
	);
	const e13RelitReferenceB = referenceSpectralResponse(
		{
			...LAMBERT_SPECTRAL,
			shading: {
				...LAMBERT_SHADING,
				rho: [
					spectralLambertRelightAlbedo[0],
					spectralLambertRelightAlbedo[1],
					spectralLambertRelightAlbedo[2],
				],
			},
		},
		e13EventsB,
		e13View,
	);
	const sufficientMomentGap =
		e13MomentsEventA.family === 'lambert-uncoupled' &&
		e13MomentsEventA.spectralKind === 'spectral' &&
		e13MomentsEventB.family === 'lambert-uncoupled' &&
		e13MomentsEventB.spectralKind === 'spectral'
			? (() => {
					let max = 0;
					for (let j = 0; j < 3; j++) {
						for (let k = 0; k < 3; k++) {
							max = Math.max(
								max,
								Math.abs(
									e13MomentsEventA.spectralBasisDual[j]![k]! -
										e13MomentsEventB.spectralBasisDual[j]![k]!,
								),
							);
						}
					}
					return max;
				})()
			: 0;

	const coupledSwap = swapWitness(COUPLED_SPECTRAL, dir(0.5, 0.4));
	const charlieSwap = swapWitness(CHARLIE_SPECTRAL, dir(0.5, 0.4));

	const azimuthWi = dir(0.45, 0);
	const azimuthWoA = dir(0.35, 0);
	const azimuthWoB = dir(0.35, Math.PI);
	const charlieAzimuthA = evaluateExactKernelRgb(CHARLIE_RGB, azimuthWi, azimuthWoA);
	const charlieAzimuthB = evaluateExactKernelRgb(CHARLIE_RGB, azimuthWi, azimuthWoB);
	const charlieAzimuthGap = relativeGap(charlieAzimuthA, charlieAzimuthB);
	const charlieCoatAzimuthA = evaluateExactKernelRgb(CHARLIE_COAT, azimuthWi, azimuthWoA);
	const charlieCoatAzimuthB = evaluateExactKernelRgb(CHARLIE_COAT, azimuthWi, azimuthWoB);
	const charlieCoatAzimuthGap = relativeGap(charlieCoatAzimuthA, charlieCoatAzimuthB);

	const maxAttenuation = maxAttenuationWitness();

	const dryWi = dir(0.55, 0.2);
	const dryWo = dir(0.35, 0.9);
	const coupledDryResponse = evaluateExactKernelRgb(COUPLED_DRY, dryWi, dryWo);
	const coupledCoatResponse = evaluateExactKernelRgb(COUPLED_COAT, dryWi, dryWo);
	const coupledCoatGap = relativeGap(coupledDryResponse, coupledCoatResponse);
	const charlieDryResponse = evaluateExactKernelRgb(CHARLIE_DRY, dryWi, dryWo);
	const charlieCoatResponse = evaluateExactKernelRgb(CHARLIE_COAT, dryWi, dryWo);
	const charlieCoatGap = relativeGap(charlieDryResponse, charlieCoatResponse);

	const anisoWi = dir(0.5, 0.2);
	const anisoWo = dir(0.35, 0.9);
	const anisoBase = evaluateExactKernelRgb(COUPLED_ANISO, anisoWi, anisoWo);
	const anisoRotated = evaluateExactKernelRgb(
		COUPLED_ANISO,
		rotateAzimuth(anisoWi, Math.PI / 2),
		rotateAzimuth(anisoWo, Math.PI / 2),
	);
	const anisotropicRotationGap = relativeGap(anisoBase, anisoRotated);

	const normalWi: Dir = [0, 0, 1];
	const normalWo: Dir = [0, 0, 1];
	const grazingWi = dir(0.05, 0);
	const equalFluxNormal = evaluateExactKernelRgb(COUPLED_GRAZING, normalWi, normalWo);
	const equalFluxGrazing = evaluateExactKernelRgb(COUPLED_GRAZING, grazingWi, normalWo);
	const equalFluxRatio = equalFluxNormal[0] / Math.max(equalFluxGrazing[0], 1e-12);
	const wetDryFilm = wetDryFilmWitness();

	const capKernel = resolveDiffuseKernel(COUPLED_CAP);
	const capAvg = ggxLobeAlbedo(
		COUPLED_CAP_SHADING.roughness,
		0,
		effectiveEtaRef(COUPLED_CAP_SHADING),
		[0, 0, 1],
	).average;
	const capDenom = Math.max(1e-6, 1 - capAvg);
	const capValues = COUPLED_CAP_SHADING.rho.map((value) => Math.min(1, value / capDenom));
	const capActive = COUPLED_CAP_SHADING.rho.some((value, index) => value / capDenom > 1);

	const compressionCases: ReturnType<typeof compressionCase>[] = [];
	const compressionDescriptors: ResponseDescriptor[] = [];
	const addBins = (
		id: string,
		family: string,
		field: string,
		descriptor: ResponseDescriptor,
		events: readonly ResponseIncidentEvent[],
		azimuthBins: number,
		polarBins: number,
	) => {
		const representation = createDirectionalBinRepresentation(descriptor, events, {
			azimuthBins,
			polarBins,
		});
		compressionCases.push(
			compressionCase({ id, family, field, descriptor, events, representation }),
		);
	};
	const addLowRank = (
		id: string,
		family: string,
		field: string,
		descriptor: ResponseDescriptor,
		events: readonly ResponseIncidentEvent[],
		rank: number,
	) => {
		const representation = createLowRankRepresentation(descriptor, events, { rank });
		compressionCases.push(
			compressionCase({ id, family, field, descriptor, events, representation }),
		);
	};
	const lambertBins = boundedDescriptor(
		LAMBERT_RGB,
		'bins-8x4',
		{
			kind: 'directional-bins',
			frameGeneration: FRAME.frameGeneration,
			azimuthBins: 8,
			polarBins: 4,
			key: 'stage-4a-lambert-bins-8x4',
		},
		'angular-bins',
	);
	compressionDescriptors.push(lambertBins);
	addBins('lambert-balanced-bins-8x4', 'lambert', 'balanced', lambertBins, BALANCED_EVENTS, 8, 4);
	addLowRank('lambert-balanced-lowrank-1', 'lambert', 'balanced', LAMBERT_LOWRANK, BALANCED_EVENTS, 1);
	addBins('coupled-balanced-bins-8x4', 'coupled', 'balanced', COUPLED_BINS_8X4, BALANCED_EVENTS, 8, 4);
	addBins('coupled-balanced-bins-16x8', 'coupled', 'balanced', COUPLED_BINS_16X8, BALANCED_EVENTS, 16, 8);
	addLowRank('coupled-balanced-lowrank-1', 'coupled', 'balanced', COUPLED_LOWRANK, BALANCED_EVENTS, 1);
	for (const [az, pol] of [
		[8, 4],
		[16, 8],
		[32, 16],
		[40, 20],
		[48, 24],
		[64, 32],
	] as const) {
		const descriptor = boundedDescriptor(
			CHARLIE_RGB,
			`bins-${az}x${pol}`,
			{
				kind: 'directional-bins',
				frameGeneration: FRAME.frameGeneration,
				azimuthBins: az,
				polarBins: pol,
				key: `stage-4a-charlie-bins-${az}x${pol}`,
			},
			'angular-bins',
		);
		compressionDescriptors.push(descriptor);
		addBins(
			`charlie-balanced-bins-${az}x${pol}`,
			'charlie',
			'balanced',
			descriptor,
			BALANCED_EVENTS,
			az,
			pol,
		);
		addBins(
			`charlie-grazing-bins-${az}x${pol}`,
			'charlie',
			'grazing-heavy',
			descriptor,
			GRAZING_EVENTS,
			az,
			pol,
		);
	}
	for (const rank of [4, 8, 12, 16, 20, 24, 32, 40]) {
		const descriptor = boundedDescriptor(
			CHARLIE_RGB,
			`lowrank-${rank}`,
			{ kind: 'low-rank-joint', rank, key: `stage-4a-charlie-lowrank-${rank}` },
			'directional-samples',
		);
		compressionDescriptors.push(descriptor);
		addLowRank(
			`charlie-balanced-lowrank-${rank}`,
			'charlie',
			'balanced',
			descriptor,
			BALANCED_EVENTS,
			rank,
		);
		addLowRank(
			`charlie-grazing-lowrank-${rank}`,
			'charlie',
			'grazing-heavy',
			descriptor,
			GRAZING_EVENTS,
			rank,
		);
	}

	const coupledSpectralBounded = boundedDescriptor(
		COUPLED_SPECTRAL,
		'spectral-lowrank-1',
		{
			kind: 'low-rank-joint',
			rank: 1,
			key: 'stage-4a-coupled-spectral-lowrank-1',
		},
		'directional-samples',
	);
	compressionDescriptors.push(coupledSpectralBounded);
	addLowRank(
		'coupled-spectral-lowrank-1',
		'coupled-spectral',
		'spectral-lines',
		coupledSpectralBounded,
		SPECTRAL_TEST_EVENTS,
		1,
	);
	const charlieSpectralLowrank = boundedDescriptor(
		CHARLIE_SPECTRAL,
		'spectral-lowrank-24',
		{ kind: 'low-rank-joint', rank: 24, key: 'stage-4a-charlie-spectral-lowrank-24' },
		'directional-samples',
	);
	compressionDescriptors.push(charlieSpectralLowrank);
	addLowRank(
		'charlie-spectral-lowrank-24',
		'charlie-spectral',
		'spectral-lines',
		charlieSpectralLowrank,
		SPECTRAL_TEST_EVENTS,
		24,
	);
	const charlieSpectralBins = boundedDescriptor(
		CHARLIE_SPECTRAL,
		'spectral-bins-40x20',
		{
			kind: 'directional-bins',
			frameGeneration: FRAME.frameGeneration,
			azimuthBins: 40,
			polarBins: 20,
			key: 'stage-4a-charlie-spectral-bins-40x20',
		},
		'angular-bins',
	);
	compressionDescriptors.push(charlieSpectralBins);
	addBins(
		'charlie-spectral-bins-40x20',
		'charlie-spectral',
		'spectral-lines',
		charlieSpectralBins,
		SPECTRAL_TEST_EVENTS,
		40,
		20,
	);

	const selected = (() => {
		const lambert = compressionCases.find((entry) => entry.id === 'lambert-balanced-lowrank-1')!;
		const coupled = compressionCases.find((entry) => entry.id === 'coupled-balanced-lowrank-1')!;
		const charlieCandidates = compressionCases.filter((entry) => entry.family === 'charlie');
		const ids = [...new Set(charlieCandidates.map((entry) => entry.id.replace(/^charlie-(balanced|grazing)-/, '')))];
		const paired = ids
			.map((suffix) => {
				const balanced = charlieCandidates.find(
					(entry) => entry.id === `charlie-balanced-${suffix}`,
				);
				const grazing = charlieCandidates.find(
					(entry) => entry.id === `charlie-grazing-${suffix}`,
				);
				return balanced && grazing ? { suffix, balanced, grazing } : null;
			})
			.filter((entry): entry is NonNullable<typeof entry> => entry !== null);
		const passingPaired = paired
			.filter((entry) => entry.balanced.gatesPass && entry.grazing.gatesPass)
			.sort((a, b) => a.balanced.storageBytes.totalBytes - b.balanced.storageBytes.totalBytes);
		const selectedPair = passingPaired[0]!;
		const comparator =
			passingPaired.find((entry) => entry.balanced.kind !== selectedPair.balanced.kind) ?? null;
		const kindLabel = (entry: { readonly kind: 'directional-bins' | 'low-rank-joint' }) =>
			entry.kind === 'directional-bins'
				? 'positive directional bins'
				: 'joint low-rank Nyström basis';
		return {
			lambert: { id: lambert.id, rationale: 'Rank-1 joint low rank is exact for the constant Lambert angular kernel and has the smallest qualified storage.' },
			coupled: { id: coupled.id, rationale: 'Rank-1 joint low rank preserves the exact incident/exit factorization, including coat attenuation, and has the smallest qualified storage.' },
			charlie: {
				id: selectedPair.balanced.id,
				idGrazing: selectedPair.grazing.id,
				suffix: selectedPair.suffix,
				rationale:
					'Selected the smallest qualified representation by estimated storage over both balanced and grazing-heavy fields (' +
					kindLabel(selectedPair.balanced) +
					'); every normalized RMS, p95, sentinel, max relative error and error-bound gate passes on both fields.',
			},
			charlieComparator: comparator
				? {
						id: comparator.balanced.id,
						idGrazing: comparator.grazing.id,
						suffix: comparator.suffix,
						rationale:
							'Retained the smallest qualified ' +
							kindLabel(comparator.balanced) +
							' comparator of the other kind: it also passes every gate on both fields at higher storage; low-rank matrices use declared truncated pseudo-inverse tolerance 1e-3.',
					}
				: null,
			passingPaired: passingPaired.map((entry) => entry.suffix),
		};
	})();

	const guards = (() => {
		const guard = (name: string, fn: () => void) => {
			try {
				fn();
				return { name, rejected: false, code: null as string | null };
			} catch (error) {
				const code =
					error && typeof error === 'object' && 'issues' in error
						? String(
								(error as { issues?: { code?: string }[]; message?: string }).issues?.[0]
									?.code ??
									(error as { message?: string }).message ??
									String(error),
							)
						: error instanceof Error
							? error.message
							: String(error);
				return { name, rejected: true, code };
			}
		};
		const rgbEvent: ResponseIncidentEvent = {
			kind: 'rgb',
			direction: [0, 0, 1],
			linearRgb: [1, 1, 1],
			power: 1,
		};
		const spectralEvent: ResponseIncidentEvent = {
			kind: 'spectral',
			direction: [0, 0, 1],
			wavelengthNm: 550,
			measure: 1,
			power: 1,
		};
		const coupledRep = createDirectionalBinRepresentation(COUPLED_BINS_8X4, BALANCED_EVENTS, {
			azimuthBins: 8,
			polarBins: 4,
		});
		const coupledMoments = accumulateSeparableMoments(COUPLED_RGB, BALANCED_EVENTS);
		const charlieLowrankDesc = createResponseDescriptor({
			...CHARLIE_RGB,
			requiredMoments: [...CHARLIE_RGB.requiredMoments, 'directional-samples'],
			angularBasis: {
				kind: 'low-rank-joint',
				rank: 24,
				key: 'stage-4a-charlie-lowrank-24-guard',
			},
			compression: COMPRESSION,
		});
		const charlieBinsDesc = createResponseDescriptor({
			...CHARLIE_RGB,
			requiredMoments: [...CHARLIE_RGB.requiredMoments, 'angular-bins'],
			angularBasis: {
				kind: 'directional-bins',
				frameGeneration: FRAME.frameGeneration,
				azimuthBins: 40,
				polarBins: 20,
				key: 'stage-4a-charlie-bins-40x20-guard',
			},
			compression: COMPRESSION,
		});
		const charlieLowrankRep = createLowRankRepresentation(charlieLowrankDesc, BALANCED_EVENTS, {
			rank: 24,
		});
		return [
			guard('missing-span-moments', () => {
				createResponseDescriptor({
					...LAMBERT_RGB,
					requiredMoments: ['incident-rgb'],
				});
			}),
			guard('family-material-mismatch', () => {
				createResponseDescriptor({
					...COUPLED_RGB,
					shading: LAMBERT_SHADING,
				});
			}),
			guard('compression-without-bounded-basis', () => {
				createResponseDescriptor({
					...LAMBERT_RGB,
					compression: COMPRESSION,
				});
			}),
			guard('rgb-event-for-spectral-descriptor', () => {
				evaluateExactResponse(LAMBERT_SPECTRAL, [rgbEvent], [0, 0, 1]);
			}),
			guard('spectral-event-for-rgb-descriptor', () => {
				evaluateExactResponse(LAMBERT_RGB, [spectralEvent], [0, 0, 1]);
			}),
			guard('below-horizon-event', () => {
				evaluateExactResponse(
					LAMBERT_RGB,
					[{ ...rgbEvent, direction: [1, 0, 0] }],
					[0, 0, 1],
				);
			}),
			guard('non-unit-event', () => {
				evaluateExactResponse(
					LAMBERT_RGB,
					[{ ...rgbEvent, direction: [1, 1, 0] }],
					[0, 0, 1],
				);
			}),
			guard('wavelength-out-of-range', () => {
				evaluateExactResponse(
					LAMBERT_SPECTRAL,
					[{ ...spectralEvent, wavelengthNm: 800 }],
					[0, 0, 1],
				);
			}),
			guard('non-separable-charlie-moments', () => {
				accumulateSeparableMoments(CHARLIE_RGB, BALANCED_EVENTS);
			}),
			guard('representation-descriptor-mismatch', () => {
				evaluateBoundedRepresentation(LAMBERT_RGB, coupledRep, [0, 0, 1]);
			}),
			guard('representation-basis-mismatch', () => {
				evaluateBoundedRepresentation(charlieBinsDesc, charlieLowrankRep, [0, 0, 1]);
			}),
			guard('descriptor-without-bounded-basis', () => {
				createDirectionalBinRepresentation(COUPLED_RGB, BALANCED_EVENTS, {
					azimuthBins: 8,
					polarBins: 4,
				});
			}),
			guard('bin-spec-descriptor-mismatch', () => {
				createDirectionalBinRepresentation(COUPLED_BINS_8X4, BALANCED_EVENTS, {
					azimuthBins: 16,
					polarBins: 8,
				});
			}),
			guard('moment-descriptor-mismatch', () => {
				evaluateSeparableResponse(COUPLED_DRY, coupledMoments, [0, 0, 1]);
			}),
		];
	})();

	const spanEvidence = {
		matrix: RESPONSE_SPAN_MATRIX.map((row) => ({
			query: row.query,
			requiredMoments: row.requiredMoments,
			alternativeRequiredMoments: row.alternativeRequiredMoments ?? [],
			approval: row.approval,
			canChange: row.canChange,
			invalidates: row.invalidates,
		})),
		queries: {
			incidentRgb: {
				required: requiredMomentsForQuery('incident-rgb'),
				satisfied: requiredMomentsSatisfied(
					'incident-rgb',
					new Set(['incident-rgb', 'incident-power']),
				),
				missingPowerRejected: !requiredMomentsSatisfied(
					'incident-rgb',
					new Set(['incident-rgb']),
				),
			},
			spectralLambert: {
				required: requiredMomentsForQuery('spectral-lambert'),
				satisfied: requiredMomentsSatisfied(
					'spectral-lambert',
					new Set(['spectral-incident-basis', 'spectral-material-response', 'incident-power']),
				),
			},
			coupled: {
				required: requiredMomentsForQuery('coupled-dielectric-diffuse'),
				satisfied: requiredMomentsSatisfied(
					'coupled-dielectric-diffuse',
					new Set([
						'coupled-dielectric-incident-factor',
						'spectral-material-response',
						'incident-power',
					]),
				),
			},
			charlie: {
				required: requiredMomentsForQuery('charlie-sheen-layered'),
				rowApproval: responseSpanRow('charlie-sheen-layered').approval,
			},
			dispersive: {
				required: requiredMomentsForQuery('dispersive-eye-suffix'),
				alternatives: responseSpanRow('dispersive-eye-suffix').alternativeRequiredMoments ?? [],
			},
		},
		termClasses: {
			lambertQ: termHasClass(LAMBERT_RGB.terms, 'Q'),
			lambertExplicitU: termHasClass(LAMBERT_RGB_U.terms, 'U'),
			coupledU: termHasClass(COUPLED_RGB.terms, 'U'),
			charlieU: termHasClass(CHARLIE_RGB.terms, 'U'),
			lambertQAndUSameKernelMaxAbs: lambertUSameKernel,
		},
	};

	const report = {
		contract: 'g4-stage-4a-qualification/v1' as const,
		gates: GATES,
		descriptors: [...DESCRIPTORS, ...compressionDescriptors].map((descriptor) => ({
			materialGeneration: descriptor.materialGeneration,
			family: descriptor.family,
			class: descriptor.class,
			spectralKind: descriptor.spectral.kind,
			query: descriptor.query,
			separable: descriptor.family !== 'charlie-sheen-layered',
			terms: descriptor.terms.map((term) => ({
				id: term.id,
				class: term.class,
				separable: term.separable,
				propagation: term.propagation,
			})),
			requiredMoments: descriptor.requiredMoments,
			angularBasisKind: descriptor.angularBasis.kind,
			compression: descriptor.compression,
		})),
		spanEvidence,
		independentTargets: {
			lambert: {
				rgbReference: lambertReference,
				spectralScalarAndResponse: lambertSpectral,
				spectralQuadrature: lambertSpectralQuadrature,
				relightRelativeError: lambertRelightComparison,
			},
			coupled: {
				coatedAnisotropicReference: coupledReference,
				substrateCap: {
					capActive,
					denom: capDenom,
					cappedValues: capValues,
					reference: coupledCapReference,
				},
				spectralScalarAndResponse: coupledSpectral,
				spectralQuadrature: coupledSpectralQuadrature,
				dryVsCoatedRelativeGap: coupledCoatGap,
				anisotropicRotationRelativeGap: anisotropicRotationGap,
			},
			charlie: {
				dielectricBaseReference: charlieReference,
				lambertBaseReference: charlieLambertReference,
				spectralScalarAndResponse: charlieSpectral,
				spectralQuadrature: charlieSpectralQuadrature,
				oppositeAzimuthRelativeGap: charlieAzimuthGap,
				coatedOppositeAzimuthRelativeGap: charlieCoatAzimuthGap,
				dryVsCoatedRelativeGap: charlieCoatGap,
				maxAttenuationReference: maxAttenuation,
			},
		},
		separableMoments: {
			lambertRgb: {
				exactVsSeparable: lambertSeparableComparison,
				relightVsReference: lambertRelightComparison,
			},
			coupledRgb: {
				exactVsSeparable: coupledSeparableComparison,
				coatOmittedRelativeGap: (() => {
					const view = HELD_OUT_VIEWS[SENTINEL_INDEX]!;
					const coated = evaluateExactResponse(COUPLED_COAT, BALANCED_EVENTS, view).rgb;
					const noCoat = evaluateExactResponse(COUPLED_DRY, BALANCED_EVENTS, view).rgb;
					return relativeGap(noCoat, coated);
				})(),
			},
			charlieRgb: {
				separableSupported: charlieSeparableSupported,
				rejectionCode: charlieSeparableErrorCode,
				maxAttenuationNonSeparable: maxAttenuation,
			},
			spectralLambert: {
				exactVsSeparable: spectralLambertComparison,
				relightVsReference: spectralLambertRelightComparison,
				e13: {
					lines: e13Lines,
					weightsA: e13A,
					weightsB: e13B,
					fourMomentsA: e13MomentsA,
					fourMomentsB: e13MomentsB,
					fourMomentPowerDiff: Math.abs(e13MomentsA.power - e13MomentsB.power),
					fourMomentDualDiff: maxAbsDiff(e13MomentsA.dual, e13MomentsB.dual),
					reflectedSpectraA: e13ReflectedA,
					reflectedSpectraB: e13ReflectedB,
					reflectedSpectrumMaxAbsGap: Math.max(
						...e13ReflectedA.map((value, index) =>
							Math.abs(value - e13ReflectedB[index]!),
						),
					),
					reflectedSpectrumRelativeGap:
						Math.max(
							...e13ReflectedA.map((value, index) =>
								Math.abs(value - e13ReflectedB[index]!),
							),
						) /
						Math.max(
							...e13ReflectedA.map(Math.abs),
							...e13ReflectedB.map(Math.abs),
							1e-12,
						),
					sufficientMomentMaxAbsGap: sufficientMomentGap,
					originalResponseA: e13ResponseA,
					originalResponseB: e13ResponseB,
					originalResponseGap: relativeGap(e13ResponseA, e13ResponseB),
					relitResponseA: e13RelitA,
					relitResponseB: e13RelitB,
					relitResponseGap: relativeGap(e13RelitA, e13RelitB),
					relightRelativeErrorA: relativeError(e13RelitA, e13RelitReferenceA),
					relightRelativeErrorB: relativeError(e13RelitB, e13RelitReferenceB),
				},
			},
			spectralCoupled: {
				exactVsSeparable: spectralCoupledComparison,
			},
		},
		jointSupport: {
			coupledSwappedWavelengthDirection: coupledSwap,
			charlieSwappedWavelengthDirection: charlieSwap,
			charlieOppositeAzimuth: {
				wi: azimuthWi,
				woA: azimuthWoA,
				woB: azimuthWoB,
				responseA: charlieAzimuthA,
				responseB: charlieAzimuthB,
				relativeGap: charlieAzimuthGap,
				coatedRelativeGap: charlieCoatAzimuthGap,
			},
			maxAttenuation: maxAttenuation,
			coatDryVsCoated: {
				coupledRelativeGap: coupledCoatGap,
				charlieRelativeGap: charlieCoatGap,
			},
			anisotropicRotation: {
				wi: anisoWi,
				wo: anisoWo,
				response: anisoBase,
				rotatedResponse: anisoRotated,
				relativeGap: anisotropicRotationGap,
			},
		},
		compression: {
			cases: compressionCases,
			selected,
		},
		w4Witnesses: {
			equalFluxNormalGrazingCoupledDielectric: {
				parameters: {
					rho: COUPLED_GRAZING_SHADING.rho,
					f0: COUPLED_GRAZING_SHADING.f0,
					roughness: COUPLED_GRAZING_SHADING.roughness,
					metalness: COUPLED_GRAZING_SHADING.metalness,
					outgoingView: normalWo,
					normalIncident: normalWi,
					grazingIncident: grazingWi,
				},
				normalResponse: equalFluxNormal,
				grazingResponse: equalFluxGrazing,
				ratio: equalFluxRatio,
				note:
					'The original reported 4.8× parameters are not recorded in the repository, so this is the measured ratio for the declared equal-flux parameters, not a claimed exact reconstruction.',
			},
			oppositeAzimuthCharlieAndCoat: {
				charlieRelativeGap: charlieAzimuthGap,
				charlieCoatRelativeGap: charlieCoatAzimuthGap,
			},
			coatOnOff: {
				coupledDryVsCoatedRelativeGap: coupledCoatGap,
				charlieDryVsCoatedRelativeGap: charlieCoatGap,
			},
			anisotropicRotation: {
				relativeGap: anisotropicRotationGap,
			},
			wetDryFilm,
		},
		guards,
		obligations: {
			E13: 'Equal four moments with unequal reflected spectra: four-moment difference ' +
				maxAbsDiff(e13MomentsA.dual, e13MomentsB.dual).toExponential(2) +
				'; sufficient spectral moment gap ' +
				sufficientMomentGap.toExponential(2) +
				'; relight relative error ' +
				Math.max(
					relativeError(e13RelitA, e13RelitReferenceA),
					relativeError(e13RelitB, e13RelitReferenceB),
				).toExponential(2) +
				'; 0.5/0.25 nm integration errors ' +
				lambertSpectralQuadrature.relativeError.toExponential(2) +
				'/' +
				lambertSpectralQuadrature.finerRelativeError.toExponential(2) +
				'.',
			F2: 'Lambert and coupled separable moments match exact events to ' +
				Math.max(lambertSeparableComparison.maxRel, coupledSeparableComparison.maxRel).toExponential(2) +
				'; coupled includes coat attenuation; Charlie separable accumulation fails closed and max-attenuation separable error is ' +
				maxAttenuation.maxRelativeError.toFixed(4) +
				'.',
			F3: 'Each diffuse target is checked against an independent direct formula: Lambert exact/reference ' +
				lambertReference.exactVsReference.maxRel.toExponential(2) +
				', coupled ' +
				coupledReference.exactVsReference.maxRel.toExponential(2) +
				', Charlie ' +
				charlieReference.exactVsReference.maxRel.toExponential(2) +
				'; substrate cap, coat, anisotropy and spectral crosses are measured separately.',
			F8: 'Directional bins and joint low rank are compared against exact held-out views with error bounds; selected Lambert ' +
				selected.lambert.id +
				', coupled ' +
				selected.coupled.id +
				', Charlie ' +
				selected.charlie.id +
				(selected.charlieComparator
					? ' with ' + selected.charlieComparator.id + ' as qualified opposite-kind comparator'
					: '') +
				'; spectral-line held-out checks: coupled lowrank-1 ' +
				compressionCases.find((entry) => entry.id === 'coupled-spectral-lowrank-1')!.maxRelativeError.toExponential(2) +
				', Charlie lowrank-24 ' +
				compressionCases.find((entry) => entry.id === 'charlie-spectral-lowrank-24')!.normalizedRms.toFixed(4) +
				' RMS / ' +
				compressionCases.find((entry) => entry.id === 'charlie-spectral-lowrank-24')!.maxRelativeError.toFixed(4) +
				' max, bins-40x20 ' +
				compressionCases.find((entry) => entry.id === 'charlie-spectral-bins-40x20')!.normalizedRms.toFixed(4) +
				' RMS / ' +
				compressionCases.find((entry) => entry.id === 'charlie-spectral-bins-40x20')!.maxRelativeError.toFixed(4) +
				' max, all bounds hold; Charlie lowrank-24 exceeds the 5% RMS and 10% max spectral-line gates while bins-40x20 passes, so RGB selection remains field-specific.',
			F13: 'Swapped wavelength/direction gaps: coupled ' +
				coupledSwap.swappedExactGap.toFixed(4) +
				', Charlie ' +
				charlieSwap.swappedExactGap.toFixed(4) +
				'; marginal controls fail (' +
				coupledSwap.marginalErrorA.toFixed(4) +
				'/' +
				charlieSwap.marginalErrorA.toFixed(4) +
				'); opposite-azimuth Charlie gap ' +
				charlieAzimuthGap.toFixed(4) +
				', max attenuation non-separable error ' +
				maxAttenuation.maxRelativeError.toFixed(4) +
				'.',
		},
		limitations: [
			'Qualification is deterministic synthetic evidence, not the separately held independent acceptance package.',
			'Stage 3 transport, Stage 4b spectral-first projection and dispersive suffix, Stage 2c worker lifecycle and UX are not integrated; joint moments and bounded representations are pure response-side contracts for downstream consumers.',
			'Wet film coverage is not present in G3 SurfaceShading, so wet/dry descriptors and moments remain downstream with material admission; a C2 wetBsdf/evaluateCraftBsdfSplit witness measures dry versus porous-wet and coated-film diffuse gaps here, and dry versus coated response gaps are measured separately.',
			'The pinned spectral dual matrix is defined by 0.5 nm quadrature; 0.5 nm flat integration matches it to round-off and 0.25 nm differs by below 4e-8 on these kernels.',
			'The nonnegative response gate applies only to RGB descriptors: signed Rec.709 dual weights can make narrowband spectral channels negative even for the exact reference, so spectral compression cases do not require minResponse >= 0.',
			'Charlie selected joint low rank rank 24 (11,032 estimated bytes); positive directional bins 40x20 (38,488 bytes) are the smallest qualified opposite-kind comparator. The qualified boundary is sensitive: bins 16x8 and 32x16 fail the 5% balanced RMS gate while 40x20 passes both fields; low-rank rank 20 fails the 10% grazing max-relative gate (0.1005). Selection is qualified on the declared RGB balanced/grazing fields and material only, so Stage 4c must re-verify on real material fixtures; spectral-line checks keep error bounds for both kinds but Charlie lowrank-24 fails the 5% RMS and 10% max gates there while bins-40x20 passes, so the RGB selection is not a spectral-field guarantee. Low-rank matrices use a declared 1e-3 seed-mode truncation tolerance.',
			'The equal-flux normal/grazing coupled dielectric witness reports a measured ratio for declared parameters because the original reported 4.8× parameters are not recorded in the repository.',
			'Coupled and Charlie moments are fixed-material: changes to roughness, η, coat/wet mix, frame or coupling invalidate them. Only Lambert supports same-basis relighting; wet film coverage mix and dispersive eye suffix remain downstream.',
			'Storage bytes are analytical payload/metadata estimates and kernel-call counts are operation counts; no runtime timing, GPU residency or worker high-water measurement is claimed.',
			'Spectral checks use the fixed non-dispersive material model at coupled-spectral nodes; the dispersive-eye-suffix span row remains replay-required.',
		],
		downstreamHandoff: [
			'Stage 3a/3b: consume these descriptors and fail-closed moments/representations on retained incident measure; preserve Q/U term classes and absolute-dual error bounds.',
			'Stage 4b: use spectral Lambert b_j w_k/b_j moments for relighting, evaluate U terms independently, keep signed dual weights unclamped and carry dispersive wavelengths on a common spectral domain or replay.',
			'Stage 4c: present U4 measured limits and alternatives; verify wet film coverage mix, frame/anisotropic rotations and the selected Charlie representation with its bins comparator on real material fixtures before production adoption.',
			'Stage 2c: no shared contract or worker/page/progressive module was changed; coordinate any later integration of moments/representations with progressive publication.',
		],
	};
	return report;
}

export type Stage4aQualificationReport = ReturnType<typeof runStage4aQualification>;
