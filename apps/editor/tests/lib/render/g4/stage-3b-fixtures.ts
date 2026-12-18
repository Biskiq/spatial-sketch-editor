/** Shared deterministic fixtures for G4 Stage 3b U-receiver, eye-walk and Q witnesses. */
import type { Vec3 } from '$lib/render/atmosphere/types';
import { G4_IDENTITY_VERSION, G4_RECIPE_VERSION } from '$lib/render/g4/contract';
import type { CausticWorldLabReadback } from '$lib/render/g4/caustic-readback';
import type { OpticalHit } from '$lib/render/optics/types';
import {
	createResponseDescriptor,
	type DiffuseResponseFamily,
	type ResponseDescriptor,
	type ResponseSpanQuery,
} from '$lib/render/g4/response';
import { responseDescriptorKey } from '$lib/render/g4/response-eval';
import {
	createUReceiverStore,
	type UReceiverIncidentEvent,
	type UReceiverStore,
	type UReceiverStoreEntry,
	type UReceiverStoreIdentity,
	type UReceiverSupport,
} from '$lib/render/g4/u-receiver';
import {
	IDENTITY,
	makeRgbField,
	makeSyntheticCausticFixture,
} from './stage-3a-fixtures';

export { IDENTITY } from './stage-3a-fixtures';

export const RGB_MODEL = {
	kind: 'rgb' as const,
	space: 'linear-rec709' as const,
	modelVersion: 1 as const,
};
export const SPECTRAL_MODEL = {
	kind: 'coupled-spectral' as const,
	observer: 'cie-1931-2deg' as const,
	basisVersion: 1 as const,
	minNm: 380 as const,
	maxNm: 780 as const,
	quadrature: 'shared-nodes' as const,
	modelVersion: 1 as const,
};

export const U_IDENTITY: UReceiverStoreIdentity = {
	snapshotKey: 'snap-u',
	partitionGeneration: 'part-u',
	fieldGeneration: 'field-u',
	responseGeneration: 'resp-u',
	materialGeneration: 'mat-u',
	frameGeneration: 'frame-u',
};

export const LAMBERT_SHADING = {
	rho: [0.6, 0.45, 0.3] as const,
	f0: [0, 0, 0] as const,
	roughness: 0.8,
	metalness: 0,
	emission: [0, 0, 0] as const,
	labels: ['test', 'lambert'],
};
export const COUPLED_SHADING = {
	rho: [0.55, 0.42, 0.3] as const,
	f0: [0.04, 0.04, 0.04] as const,
	roughness: 0.35,
	metalness: 0,
	clearcoat: 0.5,
	clearcoatRoughness: 0.15,
	anisotropy: 0.3,
	emission: [0, 0, 0] as const,
	labels: ['test', 'coupled'],
};
export const CHARLIE_SHADING = {
	rho: [0.35, 0.3, 0.25] as const,
	f0: [0.04, 0.04, 0.04] as const,
	roughness: 0.45,
	metalness: 0,
	sheen: [0.7, 0.5, 0.35] as const,
	sheenRoughness: 0.35,
	emission: [0, 0, 0] as const,
	labels: ['test', 'charlie'],
};
export const BLACK_SHADING = {
	rho: [0, 0, 0] as const,
	f0: [0, 0, 0] as const,
	roughness: 0.8,
	metalness: 0,
	emission: [0, 0, 0] as const,
	labels: ['test', 'black'],
};

const NO_COMPRESSION = { allowed: false, maxRelativeError: 0 } as const;

export function termsFor(family: DiffuseResponseFamily, cls: 'Q' | 'U') {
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

export function makeDescriptor(args: {
	readonly family: DiffuseResponseFamily;
	readonly cls?: 'Q' | 'U';
	readonly spectral?: typeof RGB_MODEL | typeof SPECTRAL_MODEL;
	readonly shading?: ResponseDescriptor['shading'];
	readonly side?: 'front' | 'back';
	readonly materialGeneration?: string;
	readonly frameGeneration?: string;
	readonly query?: ResponseSpanQuery;
}): ResponseDescriptor {
	const cls = args.cls ?? 'U';
	const spectral = args.spectral ?? RGB_MODEL;
	const shading =
		args.shading ??
		(args.family === 'lambert-uncoupled'
			? LAMBERT_SHADING
			: args.family === 'coupled-dielectric-diffuse'
				? COUPLED_SHADING
				: CHARLIE_SHADING);
	const query =
		args.query ??
		(args.family === 'lambert-uncoupled'
			? spectral.kind === 'rgb'
				? 'incident-rgb'
				: 'spectral-lambert'
			: args.family === 'coupled-dielectric-diffuse'
				? 'coupled-dielectric-diffuse'
				: 'charlie-sheen-layered');
	const requiredMoments: ResponseDescriptor['requiredMoments'] =
		args.family === 'lambert-uncoupled'
			? spectral.kind === 'rgb'
				? ['incident-rgb', 'incident-power']
				: ['spectral-incident-basis', 'spectral-material-response', 'incident-power']
			: args.family === 'coupled-dielectric-diffuse'
				? ['coupled-dielectric-incident-factor', 'spectral-material-response', 'incident-power']
				: ['charlie-joint-events', 'spectral-material-response', 'incident-power'];
	const materialGeneration = args.materialGeneration ?? U_IDENTITY.materialGeneration;
	const frameGeneration = args.frameGeneration ?? U_IDENTITY.frameGeneration;
	return createResponseDescriptor({
		recipeVersion: G4_RECIPE_VERSION,
		identityVersion: G4_IDENTITY_VERSION,
		materialGeneration,
		side: args.side ?? 'front',
		frame: {
			frameGeneration,
			normalModel: 'matched-shading-geometric',
			parity: 1,
		},
		spectral,
		shading,
		query,
		family: args.family,
		class: cls,
		terms: termsFor(args.family, cls),
		incidentEligible: true,
		requiredMoments,
		angularBasis: {
			kind: 'directional-events',
			frameGeneration,
			eventKey: `${args.family}-${cls}`,
		},
		compression: NO_COMPRESSION,
		replayManifestKey: `replay-${args.family}-${cls}`,
	});
}

export const U_POINT = {
	kind: 's1-chart' as const,
	chartKey: 'chart-1',
	chartId: 'chart-id-1',
	point: [0.5, 0.5] as readonly [number, number],
	side: 'front' as const,
	leafId: 'leaf-1',
};

export const U_SUPPORT: UReceiverSupport = {
	kind: 's1-chart',
	chartKey: 'chart-1',
	chartId: 'chart-id-1',
	chartAreaScaleM2: 1,
	polygon: [
		[0.1, 0.1],
		[0.9, 0.1],
		[0.9, 0.9],
		[0.1, 0.9],
	],
};

export const U_OUTGOING: Vec3 = [0, 0, 1];

export const RGB_EVENTS: readonly UReceiverIncidentEvent[] = [
	{
		eventId: 'ev-a',
		sourceId: 'source-a',
		family: 'lambert-uncoupled',
		side: 'front',
		direction: [0.2, 0, Math.sqrt(1 - 0.2 * 0.2)],
		power: 1,
		kind: 'rgb',
		linearRgb: [0.4, 0.5, 0.6],
	},
	{
		eventId: 'ev-b',
		sourceId: 'source-b',
		family: 'lambert-uncoupled',
		side: 'front',
		direction: [0, 0.3, Math.sqrt(1 - 0.3 * 0.3)],
		power: 0.5,
		kind: 'rgb',
		linearRgb: [0.2, 0.1, 0.8],
	},
];

export const SPECTRAL_EVENTS: readonly UReceiverIncidentEvent[] = [
	{
		eventId: 'ev-spec',
		sourceId: 'source-spec',
		family: 'lambert-uncoupled',
		side: 'front',
		direction: [0.1, 0.2, Math.sqrt(1 - 0.05)],
		power: 0.7,
		kind: 'spectral',
		wavelengthNm: 450,
		measure: 0.7,
	},
];

export function makeUStoreEntry(overrides: Partial<UReceiverStoreEntry> = {}): UReceiverStoreEntry {
	return {
		leafId: 'leaf-1',
		side: 'front',
		support: U_SUPPORT,
		coverage: 'supported',
		response: makeDescriptor({ family: 'lambert-uncoupled' }),
		events: RGB_EVENTS,
		...overrides,
	};
}

export function makeUStore(
	overrides: {
		readonly identity?: UReceiverStoreIdentity;
		readonly entries?: readonly UReceiverStoreEntry[];
	} = {},
): UReceiverStore {
	return createUReceiverStore({
		contract: 'g4-u-receiver-store/v1',
		identity: overrides.identity ?? U_IDENTITY,
		entries: overrides.entries ?? [makeUStoreEntry()],
	});
}

export function makeHitsForU(selectedEventIds?: readonly string[]): readonly UReceiverIncidentEvent[] {
	return selectedEventIds
		? RGB_EVENTS.filter((event) => selectedEventIds.includes(event.eventId))
		: RGB_EVENTS;
}

export function uQuery(overrides: Record<string, unknown> = {}) {
	return {
		contract: 'g4-u-receiver-query/v1',
		point: U_POINT,
		expected: { ...U_IDENTITY, leafId: 'leaf-1' },
		family: 'lambert-uncoupled' as const,
		sourceIds: ['source-a', 'source-b'],
		outgoingDirection: U_OUTGOING,
		...overrides,
	};
}

export function lambertEventExactRgb(
	descriptor: ResponseDescriptor,
	events: readonly UReceiverIncidentEvent[],
	wo: Vec3,
): readonly [number, number, number] {
	let r = 0;
	let g = 0;
	let b = 0;
	for (const event of events) {
		if (event.kind === 'rgb') {
			r += (descriptor.shading.rho[0] / Math.PI) * event.linearRgb[0];
			g += (descriptor.shading.rho[1] / Math.PI) * event.linearRgb[1];
			b += (descriptor.shading.rho[2] / Math.PI) * event.linearRgb[2];
		}
	}
	void wo;
	return [r, g, b];
}

export function makeQProviderFixture(options: {
	readonly fieldValues?: Readonly<Record<string, readonly number[]>>;
	readonly bounce?: readonly [number, number, number];
	readonly responseByCell?: Readonly<Record<string, readonly number[]>>;
	readonly rho?: readonly [number, number, number];
	readonly causticStatus?: CausticWorldLabReadback['causticStatus'];
	readonly withholdReason?: string | null;
	readonly qualified?: boolean;
	readonly fieldStatus?: 'measured' | 'provisional';
	readonly allowProvisional?: boolean;
	readonly identity?: typeof IDENTITY;
	readonly expected?: typeof IDENTITY;
	readonly basisKey?: string;
} = {}) {
	const fixture = makeSyntheticCausticFixture();
	const fieldValues = options.fieldValues ?? {
		'cell-a': [1, 2, 3],
		'cell-b': [3, 6, 9],
	};
	const bounce = options.bounce ?? [0.2, 0.3, 0.4];
	const identity = options.identity ?? IDENTITY;
	const expected = options.expected ?? IDENTITY;
	const rho = options.rho ?? [0.5, 0.5, 0.5];
	const field = makeRgbField(fixture.mesh, fieldValues, {
		status: options.fieldStatus ?? 'measured',
		basisKey: options.basisKey ?? expected.basisKey,
	});
	const causticStatus = options.causticStatus ?? 'qualified';
	const withholdReason = options.withholdReason ?? null;
	const n = 1;
	const zeros = () => new Float64Array(3 * n);
	const readback: CausticWorldLabReadback = {
		domain: 'world',
		qualified: options.qualified ?? true,
		causticStatus,
		withholdReason,
		provenance: {
			snapshotKey: identity.snapshotKey,
			partitionGeneration: identity.partitionGeneration,
			coverageRevision: identity.coverageRevision,
			contactRevision: identity.contactRevision,
			basisKey: identity.basisKey,
			causticStatus,
			withholdReason,
			areaUncertaintyM2: 0,
			fieldStatus: field.status,
			labels: ['test'],
			diagnosticOptIn: options.allowProvisional === true,
			d1Certificate: {
				kind: 'd1-physical',
				residual: 0,
				bound: 0,
				contraction: 0,
				status: 'converged',
				quality: 'qualified',
			},
			domain: 'world',
		},
		ordinary: {
			patches: {
				keys: ['p-single'],
				area: Float64Array.from([4]),
				rho: Float64Array.from([rho[0], rho[1], rho[2]]),
				h0: zeros(),
				firstResponse: zeros(),
				bounce: zeros(),
				exitance: zeros(),
			},
			receivers: {
				direct: new Float64Array(0),
				sky: new Float64Array(0),
				bounceOne: new Float64Array(0),
				remaining: new Float64Array(0),
				total: new Float64Array(0),
			},
		},
		caustic: {
			patches:
				causticStatus === 'withheld' || causticStatus === 'off'
					? null
					: {
							incident: zeros(),
							firstResponse: zeros(),
							total: zeros(),
							bounce: Float64Array.from(bounce),
						},
			receivers: { firstResponse: null, total: null, bounce: null },
		},
		combined: {
			patches: { exitance: zeros(), bounce: zeros() },
			receivers: {
				direct: new Float64Array(0),
				sky: new Float64Array(0),
				bounceOne: new Float64Array(0),
				remaining: new Float64Array(0),
				total: new Float64Array(0),
			},
		},
	};
	const reflectance = new Map(fixture.reflectance);
	if (options.responseByCell) {
		for (const cellId of Object.keys(options.responseByCell)) {
			if (!fixture.mesh.cells.some((cell) => cell.cellId === cellId))
				throw new Error(`unknown cell ${cellId}`);
		}
	}
	return {
		fixture,
		field,
		readback,
		identity,
		expected,
		rho,
		bounce,
		reflectance,
	};
}

export function makeFabricatedHit(
	position: Vec3,
	instancePath: string,
	overrides: Partial<OpticalHit> = {},
): OpticalHit {
	return {
		distance: Math.abs(position[1]),
		position,
		positionError: 0,
		instancePath,
		identity: null,
		meshRevision: 'mesh-v1',
		sourceTriangle: 0,
		groupIndex: 0,
		materialIndex: 0,
		materialId: 'mat-1',
		localRole: null,
		vertices: [0, 0, 1],
		barycentric: [0.3, 0.3, 0.4],
		side: 'front',
		receives: true,
		normal: [0, 1, 0],
		windingParity: 1,
		shading: {
			normal: [0, 1, 0],
			basis: { kind: 'mesh-tangent', tangent: [1, 0, 0], parity: 1 },
		},
		uv: {},
		coverage: { opacity: 1, mip: 0 },
		mediumInterface: { kind: 'opaque' },
		...overrides,
	};
}

export function descriptorKeyOf(descriptor: ResponseDescriptor): string {
	return responseDescriptorKey(descriptor);
}

export function fixturePointForCell(
	cellId: string,
	point: readonly [number, number],
): {
	readonly kind: 's1-chart';
	readonly chartKey: string;
	readonly chartId: string;
	readonly point: readonly [number, number];
	readonly side: 'front';
	readonly leafId: string;
} {
	return {
		kind: 's1-chart',
		chartKey: 'chart-1',
		chartId: 'chart-1',
		point,
		side: 'front',
		leafId: cellId,
	};
}
