import type { AcceptedSnapshot, SurfaceAddress, SurfaceMeasure } from '$lib/render/g4/address';
import {
	createCoverageMask,
	pathMask,
	type CoverageMask,
} from '$lib/render/g4/coverage';
import {
	createResponseDescriptor,
	type ResponseDescriptor,
} from '$lib/render/g4/response';
import type { FieldUnits, SourceUnits, SpectralModel } from '$lib/render/g4/units';

export const rgbSpectral: SpectralModel = {
	kind: 'rgb',
	space: 'linear-rec709',
	modelVersion: 1,
};

export const coupledSpectral: SpectralModel = {
	kind: 'coupled-spectral',
	observer: 'cie-1931-2deg',
	basisVersion: 1,
	minNm: 380,
	maxNm: 780,
	quadrature: 'shared-nodes',
	modelVersion: 1,
};

export const radiometricUnits: SourceUnits = {
	kind: 'radiometric',
	powerUnit: 'W',
	spectrumScale: 1,
	powerConversion: 1,
	spectral: rgbSpectral,
};

export const radianceUnits: FieldUnits = {
	unitsVersion: 1,
	measure: 'radiance',
	unit: 'W/(m2*sr)',
	source: radiometricUnits,
};

export function fullCoverage(): CoverageMask {
	return createCoverageMask({
		'incident-field': { status: 'covered', pathMask: pathMask(['Q', 'U']) },
		'local-q': { status: 'covered', pathMask: pathMask(['Q']) },
		'local-u': { status: 'covered', pathMask: pathMask(['U']) },
		'propagated-q': { status: 'covered', pathMask: pathMask(['Q']) },
		'caustic-primary': { status: 'covered', pathMask: pathMask(['S', 'Q', 'U']) },
	});
}

export function surfaceAddress(overrides: Partial<SurfaceAddress> = {}): SurfaceAddress {
	return {
		identityVersion: 1,
		occurrencePath: 'world/wall-1',
		meshRevision: 'mesh-1',
		activeRange: 0,
		group: 0,
		triangle: 3,
		side: 'front',
		component: 'c1',
		chart: { kind: 's1-chart', chartId: 'wall-chart', u: 0.25, v: 0.75 },
		position: [0, 0, 0],
		geometricNormal: [0, 0, 1],
		shadingNormal: [0, 0, 1],
		frame: { normal: [0, 0, 1], tangent: [1, 0, 0], bitangent: [0, 1, 0] },
		parity: 1,
		coverageRevision: 'cov-1',
		...overrides,
	};
}

export function surfaceMeasure(overrides: Partial<SurfaceMeasure> = {}): SurfaceMeasure {
	const address = surfaceAddress();
	return {
		identityVersion: 1,
		address,
		geometricAreaM2: 1,
		coveredAreaM2: 0.75,
		contactRevision: 'contact-1',
		coverageRevision: 'cov-1',
		supportErrorM2: 0.05,
		coverage: 'supported',
		leaf: { kind: 'eligible', leafId: 'leaf-a' },
		exchangeOverlaps: [{ key: 'ex-a', areaM2: 0.2 }],
		displayOverlaps: [{ key: 'disp-a', areaM2: 0.1 }],
		...overrides,
	};
}

export function acceptedSnapshot(): AcceptedSnapshot {
	return {
		identityVersion: 1,
		epoch: { project: 'p1', source: 2, assets: 3, acceptance: 4 },
		acceptedRevision: { projectId: 'p1', revisionId: 'rev-1' },
		session: { id: 'session-1', epoch: 7 },
		pins: [{ key: 'geometry', expectedDigest: 'a', actualDigest: 'a' }],
		contentDigests: [{ key: 'geometry', digest: 'a' }],
		units: radianceUnits,
		participants: [
			{
				path: 'world/wall-1',
				meshRevision: 'mesh-1',
				matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
				parity: 1,
				coverageDigest: 'cov-1',
				descriptorKey: 'desc-1',
			},
		],
		coverage: { revision: 'cov-1', complete: true, errors: [] },
	};
}

export function lambertDescriptor(overrides: Partial<ResponseDescriptor> = {}): ResponseDescriptor {
	return createResponseDescriptor({
		recipeVersion: 1,
		identityVersion: 1,
		materialGeneration: 'm1',
		side: 'front',
		frame: { frameGeneration: 'f1', normalModel: 'matched-shading-geometric', parity: 1 },
		spectral: rgbSpectral,
		terms: [
			{
				id: 'lambert-q',
				family: 'lambert-uncoupled',
				class: 'Q',
				weighting: 'nonnegative-additive',
				separable: true,
				propagation: 'q-exchange',
				incidentEligible: true,
			},
			{
				id: 'lambert-u',
				family: 'lambert-uncoupled',
				class: 'U',
				weighting: 'nonnegative-additive',
				separable: true,
				propagation: 'explicit-caustic',
				incidentEligible: true,
			},
		],
		incidentEligible: true,
		requiredMoments: ['incident-rgb', 'incident-power'],
		angularBasis: { kind: 'scalar-lambert' },
		compression: { allowed: false, maxRelativeError: 0 },
		replayManifestKey: 'replay-1',
		...overrides,
	});
}
