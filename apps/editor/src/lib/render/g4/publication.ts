/**
 * G4 Stage 3c · physical publication.
 *
 * A publication binds one Stage 3a world readback, its reconstructed field and
 * receiver mesh, the Stage 3b Q provider inputs, an optional registered U
 * receiver store, and the camera/view and scene-dependency identity into one
 * immutable version. It is fail-closed: a removed lens, edited roughness, size
 * or spectrum, stale snapshot/partition/field identity, released resident or
 * withheld D1 refuses publication before any pixel can show caustic light.
 *
 * Memory follows the one shared optical ledger: admission reserves the
 * publication estimate in `optics/capacity.ts`; the caller reports the overlay
 * texture's measured bytes on the same lease. Releasing the binding clears the
 * consumer first (no ghost frame) and returns the ledger to `{ cpu: 0, gpu: 0 }`
 * when this is the only lease. There is no second solver, operator, worker,
 * scheduler or capacity allowance.
 */
import { portableField, restoreField, type PortableField } from './packed-field';
import {
	createDaylightMeans,
	createDaylightSampler,
	type DaylightReader,
} from './received-daylight';
import type { OpticalScene } from '../optics/scene';
import type { DiffuseCausticIdentity } from '../diffuse/engine-types';
import type { Rgb } from '../diffuse/types';
import type { OpticalCapacity } from '../optics/capacity';
import type { Epoch } from '../optics/types';
import type { EyeDispersiveReplayInput } from './eye-transport';
import type { CausticWorldLabReadback, CausticReadbackProvenance } from './caustic-readback';
import {
	projectDisplayNonNegative,
	type NonNegativeDisplayProjection,
} from './spectral-projection';
import {
	createCausticQProvider,
	createV1UReceiverHitResolver,
	type CausticQProvider,
	type UReceiverHitResolver,
} from './q-receiver';
import type { ReceiverMesh } from './receiver-coverage';
import type { ReconstructedReceiverField } from './receiver-reconstruction';
import type { V1PatchChartBinding } from './receiver-v1-geometry';
import type { UReceiverStore, UReceiverStoreIdentity } from './u-receiver-types';
import {
	createUReceiverStore,
	isRegisteredUReceiverStore,
	validateUReceiverStore,
} from './u-receiver-validation';

export const CAUSTIC_PUBLICATION_CONTRACT = 'g4-caustic-publication/v1' as const;
export const CAUSTIC_TRACE_CONTRACT = 'g4-caustic-trace/v1' as const;
export const CAUSTIC_TRACE_REFERENCE_CONTRACT = 'g4-caustic-trace-reference/v1' as const;
export const CAUSTIC_GENERATION_CONTRACT = 'g4-caustic-generation/v1' as const;
export const CAUSTIC_PUBLICATION_OWNER = 'g4-caustic-publication' as const;

export type CausticSurface = 'stage' | 'preview' | 'public';

export type CausticSceneDependencies = {
	/** A caustic caster (a lens, or Stage 6a's opaque specular reflector) is present. */
	readonly lensPresent: boolean;
	readonly roughness: number;
	readonly sizeM: number;
	readonly spectrumKey: string;
	/** Stage 6a · the production caster set; a changed set invalidates the layer. */
	readonly casterKey?: string;
};

export type CausticViewIdentity = {
	readonly key: string;
	readonly width: number;
	readonly height: number;
};

/**
 * Presentation display/grading is deliberately absent from the physical
 * identity: the publication version never changes with grading, X1 marks or
 * the display shoulder.
 */
export type CausticPresentationIdentity = {
	readonly surface: CausticSurface;
	readonly viewKey: string;
	readonly width: number;
	readonly height: number;
	readonly sceneRevision: string;
	readonly dependencies: CausticSceneDependencies;
	readonly expected: DiffuseCausticIdentity;
	readonly reflectance: ReadonlyMap<
		string,
		{ readonly rho: Rgb; readonly labels?: readonly string[] }
	>;
	readonly responseByCell?: Readonly<Record<string, readonly number[]>>;
	readonly uExpectedIdentity?: UReceiverStoreIdentity | null;
	readonly diagnosticOptIn?: boolean;
	readonly spectralFirst?: boolean;
};

export type CausticPublicationCandidate = {
	readonly readback: CausticWorldLabReadback;
	readonly field: ReconstructedReceiverField;
	readonly mesh: ReceiverMesh;
	readonly bindings: readonly V1PatchChartBinding[];
	readonly uStore?: UReceiverStore | null;
	readonly uExpectedIdentity?: UReceiverStoreIdentity | null;
	/** Required resident liveness; absent means no resident lease to check. */
	readonly isLive?: () => { readonly live: boolean; readonly reason?: string };
	/** Stage 4c: keep signed linear spectral-projected channels and label them. */
	readonly spectralFirst?: boolean;
	/** WS8/WS1 hook: accepted dispersive suffix replay data when admitted transport provides it. */
	readonly dispersiveReplay?: EyeDispersiveReplayInput;
};

/** Small summary kept on the main side; the full payload stays in the worker. */
export type CausticGenerationReadbackSummary = {
	readonly domain: CausticWorldLabReadback['domain'];
	readonly qualified: boolean;
	readonly causticStatus: CausticWorldLabReadback['causticStatus'];
	readonly withholdReason: string | null;
	readonly provenance: CausticReadbackProvenance;
	readonly fieldStatus: ReconstructedReceiverField['status'];
	readonly fieldBasisKey: string;
	readonly patchReturnAvailable: boolean;
};

/** Structured-cloneable reference to one worker-resident caustic generation. */
export type CausticGenerationDescriptor = {
	readonly contract: typeof CAUSTIC_GENERATION_CONTRACT;
	readonly generationId: string;
	readonly epochKey: string;
	readonly patchKeysDigest: string;
	readonly residentBytes: number;
	readonly readback: CausticGenerationReadbackSummary;
	readonly reflectance: readonly (readonly [
		string,
		{ readonly rho: Rgb; readonly labels?: readonly string[] },
	])[];
	readonly providerAvailable: boolean;
	/** WS8: generation carries signed linear spectral-first lanes. */
	readonly spectralFirst?: boolean;
	/** WS8: resident explicit-U store identity (store payload stays worker-resident). */
	readonly uExpectedIdentity?: UReceiverStoreIdentity | null;
};

/** Per-tile trace input by reference: no field, mesh or binding bytes cross. */
export type CausticTraceReference = {
	readonly contract: typeof CAUSTIC_TRACE_REFERENCE_CONTRACT;
	readonly generationId: string;
	readonly epochKey: string;
	readonly publicationVersion: string;
	readonly qualified: boolean;
	readonly diagnostic: boolean;
	readonly labels: readonly string[];
	readonly expected: DiffuseCausticIdentity;
	readonly reflectance: readonly (readonly [
		string,
		{ readonly rho: Rgb; readonly labels?: readonly string[] },
	])[];
	readonly responseByCell: Readonly<Record<string, readonly number[]>> | null;
	readonly allowProvisional: boolean;
	readonly uStore: UReceiverStore | null;
	readonly uExpectedIdentity: UReceiverStoreIdentity | null;
	readonly spectralFirst?: boolean;
	/** WS8/WS1 hook: optional dispersive replay payload for eye suffix execution. */
	readonly dispersiveReplay?: EyeDispersiveReplayInput;
};

export type CausticTraceServerInput = CausticTraceInput | CausticTraceReference;

export type CausticResidentPublicationCandidate = {
	readonly generation: CausticGenerationDescriptor;
	readonly uStore?: UReceiverStore | null;
	readonly isLive?: () => { readonly live: boolean; readonly reason?: string };
	readonly spectralFirst?: boolean;
	readonly dispersiveReplay?: EyeDispersiveReplayInput;
};

export type CausticPublicationCandidateInput =
	| CausticPublicationCandidate
	| CausticResidentPublicationCandidate;

export type CausticPublicationCoverage = {
	readonly noD1: boolean;
	readonly closureMiss: boolean;
	readonly g3OnlyFallback: boolean;
	readonly noG4: boolean;
	readonly refusedPath: boolean;
	readonly provisionalQDiagnostic: boolean;
	readonly dispersiveRgbBoundary: boolean;
	readonly qualified: boolean;
	readonly labels: readonly string[];
};

/** Plain, structured-cloneable payload carried inside `TraceJob`. */
export type CausticTraceInput = {
	readonly contract: typeof CAUSTIC_TRACE_CONTRACT;
	readonly publicationVersion: string;
	readonly qualified: boolean;
	readonly diagnostic: boolean;
	readonly labels: readonly string[];
	readonly readback: CausticWorldLabReadback;
	readonly field: PortableField;
	readonly mesh: ReceiverMesh;
	readonly bindings: readonly V1PatchChartBinding[];
	readonly reflectance: readonly (readonly [
		string,
		{ readonly rho: Rgb; readonly labels?: readonly string[] },
	])[];
	readonly responseByCell: Readonly<Record<string, readonly number[]>> | null;
	readonly expected: DiffuseCausticIdentity;
	readonly allowProvisional: boolean;
	readonly uStore: UReceiverStore | null;
	readonly uExpectedIdentity: UReceiverStoreIdentity | null;
	readonly spectralFirst?: boolean;
	readonly dispersiveReplay?: EyeDispersiveReplayInput;
};

type CausticPublicationBase = {
	readonly contract: typeof CAUSTIC_PUBLICATION_CONTRACT;
	readonly version: string;
	readonly surface: CausticSurface;
	readonly view: CausticViewIdentity;
	readonly sceneRevision: string;
	readonly dependencies: CausticSceneDependencies;
	readonly expected: DiffuseCausticIdentity;
	readonly qualified: boolean;
	readonly diagnostic: boolean;
	readonly labels: readonly string[];
	readonly spectralFirst?: boolean;
	readonly coverage: CausticPublicationCoverage;
	readonly attribution: {
		readonly terms: readonly ['ordinary', 'retainedQ', 'explicitU', 'combined'];
		readonly additiveTolerance: 1e-12;
		readonly gradingIndependent: true;
	};
	readonly estimatedBytes: number;
};

export type CausticPublication = CausticPublicationBase & {
	readonly trace: CausticTraceInput;
};

export type CausticResidentPublication = CausticPublicationBase & {
	readonly trace: CausticTraceReference;
};

export type CausticAnyPublication = CausticPublication | CausticResidentPublication;

export type CausticPublicationFailureStatus = 'absent' | 'withheld' | 'invalid';

export type CausticPublicationOutcome<
	TPublication extends CausticAnyPublication = CausticAnyPublication,
> =
	| { readonly ok: true; readonly publication: TPublication }
	| {
			readonly ok: false;
			readonly status: CausticPublicationFailureStatus;
			readonly reason: string;
			readonly labels: readonly string[];
	  };

function fail<TPublication extends CausticAnyPublication = CausticAnyPublication>(
	status: CausticPublicationFailureStatus,
	reason: string,
	labels: readonly string[] = [],
): CausticPublicationOutcome<TPublication> {
	return { ok: false, status, reason, labels: [...new Set([reason, ...labels])].sort() };
}

function identityMismatchProvenance(
	p: CausticReadbackProvenance,
	expected: DiffuseCausticIdentity,
): string | null {
	if (p.snapshotKey !== expected.snapshotKey) return 'snapshot-key-mismatch';
	if (p.partitionGeneration !== expected.partitionGeneration)
		return 'partition-generation-mismatch';
	if (p.coverageRevision !== expected.coverageRevision) return 'coverage-revision-mismatch';
	if (p.contactRevision !== expected.contactRevision) return 'contact-revision-mismatch';
	if (p.basisKey !== expected.basisKey) return 'basis-key-mismatch';
	return null;
}

function identityMismatch(
	readback: CausticWorldLabReadback,
	expected: DiffuseCausticIdentity,
): string | null {
	return identityMismatchProvenance(readback.provenance, expected);
}

function isFiniteRgb(rgb: readonly number[]): boolean {
	return rgb.length === 3 && rgb.every((value) => Number.isFinite(value) && value >= 0);
}

function nonEmpty(value: unknown): value is string {
	return typeof value === 'string' && value.trim().length > 0;
}

function validExpected(expected: DiffuseCausticIdentity): boolean {
	return (
		nonEmpty(expected.snapshotKey) &&
		nonEmpty(expected.partitionGeneration) &&
		nonEmpty(expected.coverageRevision) &&
		nonEmpty(expected.contactRevision) &&
		nonEmpty(expected.basisKey)
	);
}

function validDependencies(dependencies: CausticSceneDependencies): string | null {
	if (!dependencies.lensPresent) return 'lens-removed';
	if (!Number.isFinite(dependencies.roughness) || dependencies.roughness < 0)
		return 'invalid-roughness';
	if (!Number.isFinite(dependencies.sizeM) || dependencies.sizeM <= 0) return 'invalid-size';
	if (!nonEmpty(dependencies.spectrumKey)) return 'invalid-spectrum';
	return null;
}

function hashString(value: string): string {
	let a = 0x811c9dc5;
	let b = 0x9e3779b9;
	for (let i = 0; i < value.length; i++) {
		const code = value.charCodeAt(i);
		a = Math.imul(a ^ code, 0x01000193);
		b = Math.imul(b ^ code, 0x85ebca6b);
	}
	return `${(a >>> 0).toString(16).padStart(8, '0')}${(b >>> 0).toString(16).padStart(8, '0')}`;
}

/** Deterministic estimate used only for the shared capacity ledger, not GPU measures. */
export function estimateCausticPublicationBytes(value: unknown): number {
	const seen = new Set<object>();
	let bytes = 256;
	const visit = (entry: unknown, depth: number): void => {
		if (entry === null || entry === undefined) return;
		if (typeof entry === 'number' || typeof entry === 'boolean') {
			bytes += 8;
			return;
		}
		if (typeof entry === 'string') {
			bytes += entry.length * 2;
			return;
		}
		if (typeof entry !== 'object') return;
		if (seen.has(entry)) return;
		seen.add(entry);
		if (ArrayBuffer.isView(entry)) {
			bytes += entry.byteLength;
			return;
		}
		if (Array.isArray(entry)) {
			// One 8-byte slot per element. Primitive numbers/booleans already sit in
			// that slot; visiting them again would double-count every array value.
			bytes += entry.length * 8;
			if (depth > 32) return;
			for (const item of entry) {
				if (
					typeof item === 'number' ||
					typeof item === 'boolean' ||
					item === null ||
					item === undefined
				)
					continue;
				visit(item, depth + 1);
			}
			return;
		}
		if (entry instanceof Map) {
			for (const [key, item] of entry) {
				visit(key, depth + 1);
				visit(item, depth + 1);
			}
			return;
		}
		if (entry instanceof Set) {
			for (const item of entry) visit(item, depth + 1);
			return;
		}
		const record = entry as Record<string, unknown>;
		// A receiver mesh carries its own accounted V8 object-graph footprint
		// (`mesh.estimatedBytes`, shared strings counted once). Re-traversing its
		// cells and links here would charge the same strings and slots twice.
		if (
			record.contract === 'g4-receiver-mesh/v1' &&
			typeof record.estimatedBytes === 'number' &&
			Number.isFinite(record.estimatedBytes) &&
			record.estimatedBytes >= 0
		) {
			bytes += record.estimatedBytes;
			return;
		}
		for (const key of Object.keys(record)) {
			bytes += key.length * 2 + 8;
			visit(record[key], depth + 1);
		}
	};
	visit(value, 0);
	return bytes;
}

const U_STORE_IDENTITY_FIELDS = [
	'snapshotKey',
	'partitionGeneration',
	'fieldGeneration',
	'responseGeneration',
	'materialGeneration',
	'frameGeneration',
] as const;

function sameUStoreIdentity(
	a: UReceiverStoreIdentity | null,
	b: UReceiverStoreIdentity | null,
): boolean {
	if (a === null || b === null) return a === b;
	return U_STORE_IDENTITY_FIELDS.every((field) => a[field] === b[field]);
}

type PublicationUStoreBinding =
	| {
			readonly ok: true;
			readonly uStore: UReceiverStore | null;
			readonly expectedU: UReceiverStoreIdentity | null;
	  }
	| {
			readonly ok: false;
			readonly status: CausticPublicationFailureStatus;
			readonly reason: string;
			readonly labels: readonly string[];
	  };

/**
 * One publication U-store rule for inline and resident paths: resolve the
 * authoritative expected identity, reject conflicting declarations, validate
 * the optional store payload, and require the identity/store pairing.
 */
function resolvePublicationUStore(input: {
	readonly store: unknown;
	readonly authoritative: UReceiverStoreIdentity | null;
	readonly declared?: UReceiverStoreIdentity | null;
	readonly requireStore: boolean;
	readonly readbackQualified: boolean;
}): PublicationUStoreBinding {
	if (input.declared !== undefined && !sameUStoreIdentity(input.declared, input.authoritative))
		return {
			ok: false,
			status: 'withheld',
			reason: 'u-store-identity-mismatch',
			labels: ['stale-u-identity'],
		};
	let uStore: UReceiverStore | null = null;
	if (input.store) {
		const issues = isRegisteredUReceiverStore(input.store)
			? []
			: validateUReceiverStore(input.store);
		if (issues.length > 0)
			return {
				ok: false,
				status: 'invalid',
				reason: 'invalid-u-store',
				labels: ['u-store-invalid'],
			};
		uStore = input.store as UReceiverStore;
		if (!isRegisteredUReceiverStore(uStore)) {
			try {
				uStore = createUReceiverStore(uStore);
			} catch {
				return {
					ok: false,
					status: 'invalid',
					reason: 'invalid-u-store',
					labels: ['u-store-invalid'],
				};
			}
		}
	}
	if (uStore) {
		if (!input.authoritative)
			return {
				ok: false,
				status: 'withheld',
				reason: 'u-store-identity-absent',
				labels: ['u-identity-absent'],
			};
		if (!sameUStoreIdentity(uStore.identity, input.authoritative))
			return {
				ok: false,
				status: 'withheld',
				reason: 'u-store-identity-mismatch',
				labels: ['stale-u-identity'],
			};
	}
	if (input.authoritative && !uStore) {
		if (input.requireStore)
			return {
				ok: false,
				status: 'withheld',
				reason: 'u-store-missing',
				labels: ['u-store-required'],
			};
		if (!input.readbackQualified)
			return {
				ok: false,
				status: 'withheld',
				reason: 'u-store-released',
				labels: ['resident-released'],
			};
	}
	return { ok: true, uStore, expectedU: input.authoritative };
}

function buildResidentPublication(
	candidate: CausticResidentPublicationCandidate,
	identity: CausticPresentationIdentity,
): CausticPublicationOutcome<CausticResidentPublication> {
	const { generation } = candidate;
	if (
		!generation ||
		generation.contract !== CAUSTIC_GENERATION_CONTRACT ||
		!nonEmpty(generation.generationId) ||
		!nonEmpty(generation.epochKey) ||
		!nonEmpty(generation.patchKeysDigest) ||
		!Number.isFinite(generation.residentBytes) ||
		generation.residentBytes < 0
	)
		return fail('invalid', 'invalid-generation-descriptor', ['stale-identity']);
	const readback = generation.readback;
	if (!readback || readback.domain !== 'world')
		return fail('withheld', 'q-readback-domain-mismatch', ['lab-domain-refused']);
	const mismatch = identityMismatchProvenance(readback.provenance, identity.expected);
	if (mismatch)
		return fail('withheld', mismatch, [
			'stale-identity',
			...(mismatch === 'snapshot-key-mismatch' ||
			mismatch === 'partition-generation-mismatch' ||
			mismatch === 'coverage-revision-mismatch' ||
			mismatch === 'contact-revision-mismatch'
				? ['snapshot-key-mismatch']
				: []),
		]);
	if (readback.causticStatus === 'off')
		return fail('absent', 'no-g4', ['g3-only-fallback', 'no-g4']);
	if (readback.causticStatus === 'withheld') {
		const reason = nonEmpty(readback.withholdReason) ? readback.withholdReason : 'd1-withheld';
		return fail('withheld', reason, ['d1-withheld', 'closure-miss']);
	}
	const provisional =
		readback.causticStatus === 'provisional' || readback.fieldStatus === 'provisional';
	const allowProvisional = identity.diagnosticOptIn === true;
	if (provisional && !allowProvisional)
		return fail('withheld', 'provisional-field-not-permitted', [
			'caustic-provisional-diagnostic',
			'provisional-q-diagnostic',
		]);
	if (!readback.qualified && readback.causticStatus !== 'provisional')
		return fail('withheld', 'q-readback-unqualified', ['qualified-false']);
	if (readback.fieldStatus === 'provisional' && !allowProvisional)
		return fail('withheld', 'provisional-field-not-permitted', [
			'caustic-provisional-diagnostic',
			'provisional-q-diagnostic',
		]);
	if (readback.fieldBasisKey !== identity.expected.basisKey)
		return fail('withheld', 'basis-key-mismatch', ['stale-identity']);
	if (!readback.patchReturnAvailable)
		return fail('withheld', 'q-patch-return-unavailable', ['no-caustic-patch-return']);

	for (const [id, entry] of identity.reflectance) {
		if (!nonEmpty(id) || !isFiniteRgb(entry.rho))
			return fail('invalid', 'invalid-reflectance-table', [`invalid-reflectance:${id}`]);
	}
	if (generation.reflectance.length !== identity.reflectance.size)
		return fail('withheld', 'reflectance-mismatch', ['stale-identity']);
	for (const [id, entry] of generation.reflectance) {
		if (!nonEmpty(id) || !isFiniteRgb(entry.rho))
			return fail('invalid', 'invalid-reflectance-table', [`invalid-reflectance:${id}`]);
		const expected = identity.reflectance.get(id);
		if (
			!expected ||
			expected.rho[0] !== entry.rho[0] ||
			expected.rho[1] !== entry.rho[1] ||
			expected.rho[2] !== entry.rho[2]
		)
			return fail('withheld', 'reflectance-mismatch', ['stale-identity']);
	}
	const uBinding = resolvePublicationUStore({
		store: candidate.uStore,
		authoritative: generation.uExpectedIdentity ?? null,
		declared: identity.uExpectedIdentity,
		requireStore: false,
		readbackQualified: readback.causticStatus === 'qualified',
	});
	if (!uBinding.ok) return fail(uBinding.status, uBinding.reason, uBinding.labels);
	const { uStore, expectedU } = uBinding;

	const spectralFirst = candidate.spectralFirst === true || identity.spectralFirst === true;
	if (
		!spectralFirst &&
		identity.responseByCell &&
		Object.values(identity.responseByCell).some((values) => values.some((value) => value < 0))
	)
		return fail('withheld', 'invalid-cell-response', ['qualified-false']);
	if (!generation.providerAvailable)
		return fail('withheld', 'q-provider-unavailable', ['qualified-false']);

	const labels = new Set<string>(['g4-caustic-publication', ...readback.provenance.labels]);
	if (provisional) {
		labels.add('caustic-provisional-diagnostic');
		labels.add('provisional-q-diagnostic');
	}
	if (readback.causticStatus === 'qualified') labels.add('qualified');
	else if (readback.causticStatus === 'provisional') labels.add('qualified-false');
	if (uStore || expectedU) labels.add('u-store-bound');
	if (spectralFirst) {
		labels.add('linear-spectral-first');
		const signedResponse = identity.responseByCell
			? Object.values(identity.responseByCell).some((values) => values.some((value) => value < 0))
			: false;
		if (signedResponse) labels.add('signed-negative-lobe-preserved');
	}
	const sortedLabels = [...labels].sort();
	const diagnostic = provisional;
	const qualified = !diagnostic && readback.qualified;
	const coverage: CausticPublicationCoverage = {
		noD1: false,
		closureMiss: false,
		g3OnlyFallback: false,
		noG4: false,
		refusedPath: false,
		provisionalQDiagnostic: diagnostic,
		dispersiveRgbBoundary: false,
		qualified,
		labels: sortedLabels,
	};
	const reflectanceEntries = [...identity.reflectance.entries()].map(
		([id, entry]) =>
			[
				id,
				entry.labels
					? {
							rho: [entry.rho[0], entry.rho[1], entry.rho[2]] as Rgb,
							labels: [...entry.labels],
						}
					: { rho: [entry.rho[0], entry.rho[1], entry.rho[2]] as Rgb },
			] as const,
	);
	const responseByCell = identity.responseByCell
		? Object.fromEntries(
				Object.entries(identity.responseByCell).map(([id, values]) => [id, [...values]]),
			)
		: null;
	const dependencies: CausticSceneDependencies = {
		lensPresent: identity.dependencies.lensPresent,
		roughness: identity.dependencies.roughness,
		sizeM: identity.dependencies.sizeM,
		spectrumKey: identity.dependencies.spectrumKey,
		...(identity.dependencies.casterKey !== undefined
			? { casterKey: identity.dependencies.casterKey }
			: {}),
	};
	const view: CausticViewIdentity = {
		key: identity.viewKey,
		width: identity.width,
		height: identity.height,
	};
	const keyInput = JSON.stringify({
		contract: CAUSTIC_PUBLICATION_CONTRACT,
		surface: identity.surface,
		view,
		sceneRevision: identity.sceneRevision,
		dependencies,
		expected: identity.expected,
		uExpectedIdentity: expectedU,
		uStoreIdentity: uStore?.identity ?? null,
		generation: {
			generationId: generation.generationId,
			epochKey: generation.epochKey,
			patchKeysDigest: generation.patchKeysDigest,
			residentBytes: generation.residentBytes,
			readback: {
				domain: readback.domain,
				qualified: readback.qualified,
				causticStatus: readback.causticStatus,
				withholdReason: readback.withholdReason,
				provenance: readback.provenance,
			},
			field: { status: readback.fieldStatus, basisKey: readback.fieldBasisKey },
		},
		reflectance: reflectanceEntries,
		responseByCell,
		diagnosticOptIn: allowProvisional,
		...(spectralFirst ? { spectralFirst: true } : {}),
		...(candidate.dispersiveReplay ? { dispersiveReplay: candidate.dispersiveReplay } : {}),
	});
	const version = hashString(keyInput);
	const trace: CausticTraceReference = {
		contract: CAUSTIC_TRACE_REFERENCE_CONTRACT,
		generationId: generation.generationId,
		epochKey: generation.epochKey,
		publicationVersion: version,
		qualified,
		diagnostic,
		labels: sortedLabels,
		expected: identity.expected,
		reflectance: reflectanceEntries,
		responseByCell,
		allowProvisional,
		uStore,
		uExpectedIdentity: expectedU,
		...(spectralFirst ? { spectralFirst: true } : {}),
		...(candidate.dispersiveReplay ? { dispersiveReplay: candidate.dispersiveReplay } : {}),
	};
	// The generation stays in the worker, and its commit is already mirrored in this ledger
	// (`g4-caustic-committed`). Charging `residentBytes` here would hold the same buffers twice.
	const estimatedBytes = estimateCausticPublicationBytes(trace);
	const publication: CausticResidentPublication = {
		contract: CAUSTIC_PUBLICATION_CONTRACT,
		version,
		surface: identity.surface,
		view,
		sceneRevision: identity.sceneRevision,
		dependencies,
		expected: identity.expected,
		qualified,
		diagnostic,
		labels: sortedLabels,
		...(spectralFirst ? { spectralFirst: true } : {}),
		coverage,
		attribution: {
			terms: ['ordinary', 'retainedQ', 'explicitU', 'combined'],
			additiveTolerance: 1e-12,
			gradingIndependent: true,
		},
		trace,
		estimatedBytes,
	};
	return { ok: true, publication };
}

/**
 * Validate and version one publication. Failure is fail-closed with an
 * explicit reason and labels; no provider is returned on failure.
 */
export function buildCausticPublication(
	candidate: CausticPublicationCandidate,
	identity: CausticPresentationIdentity,
): CausticPublicationOutcome<CausticPublication>;
export function buildCausticPublication(
	candidate: CausticPublicationCandidateInput,
	identity: CausticPresentationIdentity,
): CausticPublicationOutcome<CausticAnyPublication>;
export function buildCausticPublication(
	candidate: CausticPublicationCandidateInput,
	identity: CausticPresentationIdentity,
): CausticPublicationOutcome<CausticAnyPublication> {
	if (!nonEmpty(identity.viewKey))
		return fail('invalid', 'stale-view-identity', ['stale-identity']);
	if (
		!(
			Number.isInteger(identity.width) &&
			identity.width > 0 &&
			Number.isInteger(identity.height) &&
			identity.height > 0
		)
	)
		return fail('invalid', 'stale-view-identity', ['stale-identity']);
	if (!nonEmpty(identity.sceneRevision))
		return fail('invalid', 'stale-scene-revision', ['stale-identity']);
	const dependencyIssue = validDependencies(identity.dependencies);
	if (dependencyIssue) return fail('invalid', dependencyIssue, ['path-invalidated']);
	if (!validExpected(identity.expected))
		return fail('invalid', 'stale-identity', ['stale-identity']);
	if (candidate.isLive) {
		const live = candidate.isLive();
		if (!live.live) {
			const reason = nonEmpty(live.reason) ? live.reason : 'resident-released';
			return fail('withheld', reason, ['resident-released']);
		}
	}
	if ('generation' in candidate) return buildResidentPublication(candidate, identity);
	const { readback, field, mesh, bindings } = candidate;
	if (readback.domain !== 'world')
		return fail('withheld', 'q-readback-domain-mismatch', ['lab-domain-refused']);
	const mismatch = identityMismatch(readback, identity.expected);
	if (mismatch)
		return fail('withheld', mismatch, [
			'stale-identity',
			...(mismatch === 'snapshot-key-mismatch' ||
			mismatch === 'partition-generation-mismatch' ||
			mismatch === 'coverage-revision-mismatch' ||
			mismatch === 'contact-revision-mismatch'
				? ['snapshot-key-mismatch']
				: []),
		]);
	if (readback.causticStatus === 'off')
		return fail('absent', 'no-g4', ['g3-only-fallback', 'no-g4']);
	if (readback.causticStatus === 'withheld') {
		const reason = nonEmpty(readback.withholdReason) ? readback.withholdReason : 'd1-withheld';
		return fail('withheld', reason, ['d1-withheld', 'closure-miss']);
	}
	const provisional = readback.causticStatus === 'provisional' || field.status === 'provisional';
	const allowProvisional = identity.diagnosticOptIn === true;
	if (provisional && !allowProvisional)
		return fail('withheld', 'provisional-field-not-permitted', [
			'caustic-provisional-diagnostic',
			'provisional-q-diagnostic',
		]);
	if (!readback.qualified && readback.causticStatus !== 'provisional')
		return fail('withheld', 'q-readback-unqualified', ['qualified-false']);
	if (field.status === 'provisional' && !allowProvisional)
		return fail('withheld', 'provisional-field-not-permitted', [
			'caustic-provisional-diagnostic',
			'provisional-q-diagnostic',
		]);
	if (field.basisKey !== identity.expected.basisKey)
		return fail('withheld', 'basis-key-mismatch', ['stale-identity']);
	if (!readback.caustic.patches || !readback.caustic.patches.bounce)
		return fail('withheld', 'q-patch-return-unavailable', ['no-caustic-patch-return']);

	for (const [id, entry] of identity.reflectance) {
		if (!nonEmpty(id) || !isFiniteRgb(entry.rho))
			return fail('invalid', 'invalid-reflectance-table', [`invalid-reflectance:${id}`]);
	}
	const uBinding = resolvePublicationUStore({
		store: candidate.uStore,
		authoritative: identity.uExpectedIdentity ?? candidate.uExpectedIdentity ?? null,
		...(identity.uExpectedIdentity && candidate.uExpectedIdentity
			? { declared: candidate.uExpectedIdentity }
			: {}),
		requireStore: true,
		readbackQualified: readback.causticStatus === 'qualified',
	});
	if (!uBinding.ok) return fail(uBinding.status, uBinding.reason, uBinding.labels);
	const { uStore, expectedU } = uBinding;

	const spectralFirst = candidate.spectralFirst === true || identity.spectralFirst === true;
	if (
		!spectralFirst &&
		identity.responseByCell &&
		Object.values(identity.responseByCell).some((values) => values.some((value) => value < 0))
	) {
		return fail('withheld', 'invalid-cell-response', ['qualified-false']);
	}
	const provider = createCausticQProvider({
		readback,
		field,
		mesh,
		bindings,
		reflectance: identity.reflectance,
		...(identity.responseByCell ? { responseByCell: identity.responseByCell } : {}),
		expected: identity.expected,
		allowProvisional,
		...(candidate.isLive ? { isLive: candidate.isLive } : {}),
	});
	if (!provider.isAvailable())
		return fail('withheld', 'q-provider-unavailable', ['qualified-false']);
	const labels = new Set<string>(['g4-caustic-publication', ...readback.provenance.labels]);
	if (provisional) {
		labels.add('caustic-provisional-diagnostic');
		labels.add('provisional-q-diagnostic');
	}
	if (readback.causticStatus === 'qualified') labels.add('qualified');
	else if (readback.causticStatus === 'provisional') labels.add('qualified-false');
	if (uStore || expectedU) labels.add('u-store-bound');
	if (spectralFirst) {
		labels.add('linear-spectral-first');
		const signedResponse = identity.responseByCell
			? Object.values(identity.responseByCell).some((values) => values.some((value) => value < 0))
			: false;
		if (signedResponse) labels.add('signed-negative-lobe-preserved');
	}
	const sortedLabels = [...labels].sort();
	const diagnostic = provisional;
	const qualified = !diagnostic && readback.qualified;
	const coverage: CausticPublicationCoverage = {
		noD1: false,
		closureMiss: false,
		g3OnlyFallback: false,
		noG4: false,
		refusedPath: false,
		provisionalQDiagnostic: diagnostic,
		dispersiveRgbBoundary: false,
		qualified,
		labels: sortedLabels,
	};
	const reflectanceEntries = [...identity.reflectance.entries()].map(
		([id, entry]) =>
			[
				id,
				entry.labels
					? {
							rho: [entry.rho[0], entry.rho[1], entry.rho[2]] as Rgb,
							labels: [...entry.labels],
						}
					: { rho: [entry.rho[0], entry.rho[1], entry.rho[2]] as Rgb },
			] as const,
	);
	const responseByCell = identity.responseByCell
		? Object.fromEntries(
				Object.entries(identity.responseByCell).map(([id, values]) => [id, [...values]]),
			)
		: null;
	const dependencies: CausticSceneDependencies = {
		lensPresent: identity.dependencies.lensPresent,
		roughness: identity.dependencies.roughness,
		sizeM: identity.dependencies.sizeM,
		spectrumKey: identity.dependencies.spectrumKey,
		...(identity.dependencies.casterKey !== undefined
			? { casterKey: identity.dependencies.casterKey }
			: {}),
	};
	const view: CausticViewIdentity = {
		key: identity.viewKey,
		width: identity.width,
		height: identity.height,
	};
	const keyInput = JSON.stringify({
		contract: CAUSTIC_PUBLICATION_CONTRACT,
		surface: identity.surface,
		view,
		sceneRevision: identity.sceneRevision,
		dependencies,
		expected: identity.expected,
		uExpectedIdentity: expectedU,
		uStoreIdentity: uStore?.identity ?? null,
		readback: {
			domain: readback.domain,
			qualified: readback.qualified,
			causticStatus: readback.causticStatus,
			withholdReason: readback.withholdReason,
			provenance: readback.provenance,
		},
		field: { status: field.status, basisKey: field.basisKey },
		bindings: bindings.map((binding) => binding.patchKey),
		reflectance: reflectanceEntries,
		responseByCell,
		diagnosticOptIn: allowProvisional,
		...(spectralFirst ? { spectralFirst: true } : {}),
		...(candidate.dispersiveReplay ? { dispersiveReplay: candidate.dispersiveReplay } : {}),
	});
	const version = hashString(keyInput);
	const traceField = portableField(field);
	const trace: CausticTraceInput = {
		contract: CAUSTIC_TRACE_CONTRACT,
		publicationVersion: version,
		qualified,
		diagnostic,
		labels: sortedLabels,
		readback,
		field: traceField,
		mesh,
		bindings,
		reflectance: reflectanceEntries,
		responseByCell,
		expected: identity.expected,
		allowProvisional,
		uStore,
		uExpectedIdentity: expectedU,
		...(spectralFirst ? { spectralFirst: true } : {}),
		...(candidate.dispersiveReplay ? { dispersiveReplay: candidate.dispersiveReplay } : {}),
	};
	const estimatedBytes = estimateCausticPublicationBytes({
		readback,
		field: traceField,
		mesh,
		bindings,
		reflectance: reflectanceEntries,
		responseByCell,
		uStore,
	});
	const publication: CausticPublication = {
		contract: CAUSTIC_PUBLICATION_CONTRACT,
		version,
		surface: identity.surface,
		view,
		sceneRevision: identity.sceneRevision,
		dependencies,
		expected: identity.expected,
		qualified,
		diagnostic,
		labels: sortedLabels,
		...(spectralFirst ? { spectralFirst: true } : {}),
		coverage,
		attribution: {
			terms: ['ordinary', 'retainedQ', 'explicitU', 'combined'],
			additiveTolerance: 1e-12,
			gradingIndependent: true,
		},
		trace,
		estimatedBytes,
	};
	return { ok: true, publication };
}

/**
 * Labeled E2 display projection for owner-visible publication output. It is the
 * only place signed linear spectral-first channels become nonnegative display
 * RGB; linear publication channels are never clamped.
 */
export type CausticPublicationDisplayProjection = {
	readonly kind: 'display-projection-e2';
	readonly projection: NonNegativeDisplayProjection;
	readonly displayRgb: Rgb | null;
	readonly labels: readonly string[];
};

export function projectPublicationDisplayLinear(
	linearCombined: Rgb,
): CausticPublicationDisplayProjection {
	const projection = projectDisplayNonNegative({ dual: linearCombined }, 'rec709-display');
	const signed = linearCombined.some((value) => value < 0);
	const labels = ['display-projection-e2'];
	if (signed) labels.push('signed-negative-lobe-preserved');
	if (projection.status !== 'feasible') labels.push('display-projection-withheld');
	return {
		kind: 'display-projection-e2',
		projection,
		displayRgb:
			projection.status === 'feasible'
				? [projection.projectedRgb[0], projection.projectedRgb[1], projection.projectedRgb[2]]
				: null,
		labels,
	};
}

export type CausticTraceDaylight = {
	/** Gathered daylight at any point of the scene. */
	readonly sampler: (scene: OpticalScene) => DaylightReader;
	/** Its mean over the cell of a point. */
	readonly means: DaylightReader;
};

/**
 * Rebuild the Stage 3b provider and U resolver from a plain trace payload
 * inside the optical worker. No second solver or operator is constructed.
 */
export function buildCausticTraceRuntime(
	trace: CausticTraceInput,
	options?: { readonly isLive?: () => { readonly live: boolean; readonly reason?: string } },
): {
	readonly provider: CausticQProvider;
	readonly field: ReconstructedReceiverField;
	readonly uStore: UReceiverStore | null;
	readonly uPointResolver: UReceiverHitResolver | null;
	/** Present when receivers gathered daylight; eye paths then need it to see all light. */
	readonly daylight?: CausticTraceDaylight;
	readonly dispersiveReplay?: EyeDispersiveReplayInput;
	/** What it was built from, for workers that need one of their own. */
	readonly trace: CausticTraceInput;
} {
	const reflectance = new Map<string, { rho: Rgb; labels?: readonly string[] }>();
	for (const [id, entry] of trace.reflectance) {
		reflectance.set(id, {
			rho: [entry.rho[0], entry.rho[1], entry.rho[2]] as Rgb,
			...(entry.labels ? { labels: [...entry.labels] } : {}),
		});
	}
	const field = restoreField(trace.field);
	const provider = createCausticQProvider({
		readback: trace.readback,
		field,
		mesh: trace.mesh,
		bindings: trace.bindings,
		reflectance,
		...(trace.responseByCell ? { responseByCell: trace.responseByCell } : {}),
		allowSignedResponse: trace.spectralFirst === true,
		expected: trace.expected,
		allowProvisional: trace.allowProvisional,
		...(options?.isLive ? { isLive: options.isLive } : {}),
	});
	const uStore = trace.uStore ? createUReceiverStore(trace.uStore) : null;
	const resolver =
		uStore || field.daylight
			? createV1UReceiverHitResolver({ mesh: trace.mesh, bindings: trace.bindings })
			: null;
	return {
		provider,
		field,
		uStore,
		uPointResolver: uStore ? resolver : null,
		...(field.daylight && resolver
			? {
					daylight: {
						sampler: (scene: OpticalScene) => createDaylightSampler(field, scene)!,
						means: createDaylightMeans(field, (hit) => resolver.resolve(hit)?.leafId ?? null)!,
					},
				}
			: {}),
		...(trace.dispersiveReplay ? { dispersiveReplay: trace.dispersiveReplay } : {}),
		trace,
	};
}

export type CausticTraceRuntime = ReturnType<typeof buildCausticTraceRuntime>;

/** What eye paths over a scene read of it. */
export function eyeSourceOf(
	runtime: CausticTraceRuntime,
	scene: OpticalScene,
	uExpectedIdentity: UReceiverStoreIdentity | null = runtime.trace.uExpectedIdentity,
) {
	return {
		qProvider: runtime.provider,
		...(runtime.uStore ? { uStore: runtime.uStore } : {}),
		...(runtime.uPointResolver ? { uPointResolver: runtime.uPointResolver.resolve } : {}),
		...(uExpectedIdentity ? { uExpectedIdentity } : {}),
		...(runtime.daylight ? { daylight: runtime.daylight.sampler(scene) } : {}),
		...(runtime.dispersiveReplay ? { dispersiveReplay: runtime.dispersiveReplay } : {}),
	};
}

export type CausticTraceResolution =
	| {
			readonly ok: true;
			readonly runtime: CausticTraceRuntime;
			/** Resident generation liveness re-checked by the trace across passes. */
			readonly isLive?: () => boolean;
	  }
	| { readonly ok: false; readonly reason: string };

export type CausticTraceReferenceResolver = (
	reference: CausticTraceReference,
	epoch: Epoch,
) => CausticTraceResolution;

export type CausticResidency = {
	readonly owner: string;
	readonly released: boolean;
	readonly bytes: { readonly cpu: number; readonly gpu: number };
	setOverlayBytes(bytes: number): boolean;
	release(): void;
	stats(): {
		readonly released: boolean;
		readonly bytes: { readonly cpu: number; readonly gpu: number };
		readonly overlayBytes: number;
	};
};

export type CausticResidencyOutcome =
	| { readonly ok: true; readonly residency: CausticResidency }
	| {
			readonly ok: false;
			readonly reason: 'allocation-refused';
			readonly required: { readonly cpu: number; readonly gpu: number };
	  };

/**
 * Admit one publication into the shared optical capacity ledger. The first
 * reservation covers the publication estimate; overlay texture bytes are
 * resized on the same lease as they become known.
 */
export function admitCausticPublicationResidency(input: {
	readonly capacity: OpticalCapacity;
	readonly publication: CausticAnyPublication;
	readonly owner?: string;
	readonly overlayBytes?: number;
}): CausticResidencyOutcome {
	const owner = input.owner ?? `${CAUSTIC_PUBLICATION_OWNER}:${input.publication.version}`;
	const overlay = Math.max(0, Math.floor(input.overlayBytes ?? 0));
	const required = { cpu: input.publication.estimatedBytes, gpu: overlay };
	const lease = input.capacity.reserve(owner, required);
	if (!lease) return { ok: false, reason: 'allocation-refused', required };
	let overlayBytes = overlay;
	let released = false;
	return {
		ok: true,
		residency: {
			owner,
			get released() {
				return released || lease.released();
			},
			get bytes() {
				return lease.bytes();
			},
			setOverlayBytes(bytes: number): boolean {
				if (released || lease.released()) return false;
				const next = Math.floor(bytes);
				if (!Number.isFinite(next) || next < 0) return false;
				if (next === overlayBytes) return true;
				if (!lease.resize({ cpu: input.publication.estimatedBytes, gpu: next })) return false;
				overlayBytes = next;
				return true;
			},
			release() {
				if (released) return;
				released = true;
				overlayBytes = 0;
				lease.release();
			},
			stats() {
				return { released: released || lease.released(), bytes: lease.bytes(), overlayBytes };
			},
		},
	};
}
