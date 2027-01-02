/**
 * G4 Stage 6b WS3 · worker-resident caustic generation ownership.
 *
 * A generation owns the complete producer payload (readback, reconstructed
 * field, receiver mesh and patch bindings) inside the optical worker. Main
 * holds only a small `CausticGenerationDescriptor` and references it by ID
 * per tile (`CausticTraceReference`). The store releases the payload and
 * every built trace runtime on supersession, snapshot installation, explicit
 * controller release or worker disposal; released generations fail every
 * later resolve closed.
 */
import { lateOf } from './packed-views';
import { lateField } from './packed-field';
import { holdAllShared } from '../optics/shared-charge';
import { receiverChargeParts } from './receiver-geometry-cache';
import type { Epoch } from '../optics/types';
import type { CapacityRefusal, OpticalCapacity } from '../optics/capacity';
import type { DiffuseCausticIdentity } from '../diffuse/engine-types';
import type { Rgb } from '../diffuse/types';
import type { CausticOutcome } from './caustic-producer';
import { productionUStoreAccountedBytes } from './production-u-store';
import { plainDataAccountedBytes } from './receiver-coverage';
import {
	CAUSTIC_GENERATION_CONTRACT,
	CAUSTIC_TRACE_CONTRACT,
	CAUSTIC_TRACE_REFERENCE_CONTRACT,
	buildCausticTraceRuntime,
	type CausticGenerationDescriptor,
	type CausticGenerationReadbackSummary,
	type CausticTraceReference,
	type CausticTraceResolution,
	type CausticTraceRuntime,
} from './publication';

type PublishedInline = Extract<CausticOutcome, { status: 'published' }>;

export type CausticResidentPublished = Omit<PublishedInline, 'candidate' | 'reflectance'> & {
	readonly generation: CausticGenerationDescriptor;
};

export type CausticResidentOutcome =
	| CausticResidentPublished
	| Exclude<CausticOutcome, { status: 'published' }>;

/** Worker acknowledgement of one explicit generation release request. */
export type CausticReleaseAck =
	| { readonly acknowledged: true; readonly released: boolean }
	| { readonly acknowledged: false; readonly reason: string };

export type CausticGenerationEventKind = 'installed' | 'released' | 'rejected';

export type CausticGenerationStats = {
	readonly resident: number;
	readonly generationId: string | null;
	readonly epochKey: string | null;
	readonly residentBytes: number;
	readonly installed: number;
	readonly released: number;
	readonly resolverCalls: number;
	readonly resolverHits: number;
	readonly resolverRejections: number;
	readonly runtimeBuilds: number;
	readonly runtimeReuses: number;
};

export type CausticGenerationInspection = {
	readonly descriptor: CausticGenerationDescriptor;
	readonly payload: PublishedInline['candidate'];
	readonly identity: DiffuseCausticIdentity;
};

export type CausticGenerationEvent = {
	readonly at: number;
	readonly event: CausticGenerationEventKind;
	readonly generationId: string;
	readonly epochKey: string;
	readonly reason: string | null;
	readonly residentBytes: number;
	readonly stats: CausticGenerationStats;
};

export type CausticGenerationObserver = (event: CausticGenerationEvent) => void;

/** WS2 · resolved navigation payload; qualification is gated before any field access. */
export type CausticNavigationResolution =
	| {
			readonly ok: true;
			readonly payload: PublishedInline['candidate'];
			readonly descriptor: CausticGenerationDescriptor;
			readonly isLive: () => boolean;
	  }
	| { readonly ok: false; readonly reason: string };

type Entry = {
	readonly generationId: string;
	readonly epochKey: string;
	readonly identity: DiffuseCausticIdentity;
	readonly reflectance: readonly (readonly [
		string,
		{ readonly rho: Rgb; readonly labels?: readonly string[] },
	])[];
	readonly readback: CausticGenerationReadbackSummary;
	readonly provisional: boolean;
	live: boolean;
	payload: PublishedInline['candidate'] | null;
	descriptor: CausticGenerationDescriptor;
	readonly runtimes: Map<string, CausticTraceRuntime>;
	lease: { release(): void } | null;
};

const epochKeyOf = (epoch: Epoch) =>
	`${epoch.project}:${epoch.source}:${epoch.assets}:${epoch.acceptance}`;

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

function sameIdentity(a: DiffuseCausticIdentity, b: DiffuseCausticIdentity): boolean {
	return (
		a.snapshotKey === b.snapshotKey &&
		a.partitionGeneration === b.partitionGeneration &&
		a.coverageRevision === b.coverageRevision &&
		a.contactRevision === b.contactRevision &&
		a.basisKey === b.basisKey
	);
}

/** Stable across structured clones: key by store content, not object identity. */
function uStoreDigest(store: CausticTraceReference['uStore']): string {
	if (!store) return '';
	const { table, ...plain } = store;
	// The field generation names the traced roots, so size and gains settle which table this is.
	return hashString(
		JSON.stringify([
			plain,
			table
				? [
						table.gains,
						table.leafIds.length,
						// The same before and after its light has been brought here.
						lateOf(table) ? 'late' : table.momentKeys.length,
						table.events,
					]
				: null,
		]),
	);
}

type RuntimeOptions = {
	readonly allowProvisional: boolean;
	readonly spectralFirst: boolean;
	readonly dispersiveReplay?: import('./eye-transport').EyeDispersiveReplayInput;
	readonly responseByCell: Readonly<Record<string, readonly number[]>> | null;
	readonly uStore: CausticTraceReference['uStore'];
	readonly uExpectedIdentity: CausticTraceReference['uExpectedIdentity'];
};

function runtimeOptionsKey(options: RuntimeOptions): string {
	return [
		options.allowProvisional ? 1 : 0,
		options.spectralFirst ? 1 : 0,
		options.dispersiveReplay ? hashString(JSON.stringify(options.dispersiveReplay)) : '',
		uStoreDigest(options.uStore),
		options.responseByCell ? hashString(JSON.stringify(options.responseByCell)) : '',
		options.uExpectedIdentity ? hashString(JSON.stringify(options.uExpectedIdentity)) : '',
	].join('|');
}

/**
 * Unique per store/realm attempt. A crashed and restarted worker has a new
 * attempt token, so a stale reference from the old worker cannot match the
 * fresh generation 1 for the same epoch and identity (ABA).
 */
function storeAttemptToken(): string {
	const crypto = globalThis.crypto;
	if (crypto && typeof crypto.randomUUID === 'function') return crypto.randomUUID().slice(0, 8);
	return Math.floor(Math.random() * 0xffffffff)
		.toString(16)
		.padStart(8, '0');
}

export type CausticGenerationStore = ReturnType<typeof createCausticGenerationStore>;

export function createCausticGenerationStore(observer?: (event: CausticGenerationEvent) => void) {
	const entries = new Map<string, Entry>();
	const attempt = storeAttemptToken();
	let serial = 0;
	let installed = 0;
	let released = 0;
	let resolverCalls = 0;
	let resolverHits = 0;
	let resolverRejections = 0;
	let runtimeBuilds = 0;
	let runtimeReuses = 0;
	let residentBytes = 0;

	function stats(): CausticGenerationStats {
		const current = entries.values().next().value as Entry | undefined;
		return {
			resident: entries.size,
			generationId: current?.generationId ?? null,
			epochKey: current?.epochKey ?? null,
			residentBytes,
			installed,
			released,
			resolverCalls,
			resolverHits,
			resolverRejections,
			runtimeBuilds,
			runtimeReuses,
		};
	}

	function emit(
		event: CausticGenerationEventKind,
		entry: { readonly generationId: string; readonly epochKey: string },
		reason: string | null,
		bytes: number,
	): void {
		if (!observer) return;
		const record: CausticGenerationEvent = {
			at: typeof performance !== 'undefined' ? performance.now() : Date.now(),
			event,
			generationId: entry.generationId,
			epochKey: entry.epochKey,
			reason,
			residentBytes: bytes,
			stats: stats(),
		};
		try {
			observer(record);
		} catch {
			// Observation must never alter generation ownership.
		}
	}

	function buildRuntime(entry: Entry, options: RuntimeOptions): CausticTraceRuntime | null {
		const payload = entry.payload;
		if (!payload) return null;
		const trace = {
			contract: CAUSTIC_TRACE_CONTRACT,
			publicationVersion: '',
			qualified: entry.readback.qualified,
			diagnostic: entry.provisional,
			labels: [],
			readback: payload.readback,
			field: payload.field,
			mesh: payload.mesh,
			bindings: payload.bindings,
			reflectance: entry.reflectance,
			responseByCell: options.responseByCell,
			expected: entry.identity,
			allowProvisional: options.allowProvisional,
			uStore: options.uStore,
			uExpectedIdentity: options.uExpectedIdentity,
			...(options.spectralFirst ? { spectralFirst: true } : {}),
			...(options.dispersiveReplay ? { dispersiveReplay: options.dispersiveReplay } : {}),
		} as Parameters<typeof buildCausticTraceRuntime>[0];
		try {
			return buildCausticTraceRuntime(trace, {
				isLive: () =>
					entry.live && entries.get(entry.generationId) === entry
						? { live: true }
						: { live: false, reason: 'resident-released' },
			});
		} catch {
			return null;
		}
	}

	function releaseEntry(entry: Entry, reason: string): boolean {
		if (!entry.live && entries.get(entry.generationId) !== entry) return false;
		entry.live = false;
		entries.delete(entry.generationId);
		lateField(entry.payload?.field)?.letGo();
		entry.payload = null;
		entry.runtimes.clear();
		entry.lease?.release();
		entry.lease = null;
		residentBytes = Math.max(0, residentBytes - entry.descriptor.residentBytes);
		released++;
		emit('released', entry, reason, entry.descriptor.residentBytes);
		return true;
	}

	function computeOutcomeBytes(outcome: PublishedInline): {
		readonly bytes: number;
		/** The receiver part of `bytes`, which the session's shared charge covers when there is one. */
		readonly receiverBytes: number;
		readonly reflectance: readonly (readonly [
			string,
			{ readonly rho: Rgb; readonly labels?: readonly string[] },
		])[];
	} {
		const payload = outcome.candidate;
		const reflectance = outcome.reflectance.map(
			([id, value]) =>
				[
					id,
					{
						rho: [value.rho[0], value.rho[1], value.rho[2]] as Rgb,
					},
				] as const,
		);
		const readbackBytes = plainDataAccountedBytes(payload.readback);
		const fieldBytes = plainDataAccountedBytes(payload.field);
		// WS4b: per-source base arrays shared with a pinned relight entry are
		// charged by that entry's capacity lease, so the generation charge excludes
		// them (clamped to the field footprint, and only when retained).
		const sharedRetainedBytes = payload.retentionId
			? Math.min(fieldBytes, Math.max(0, Math.floor(payload.retainedFieldBytes ?? 0)))
			: 0;
		const reflectanceBytes = plainDataAccountedBytes(reflectance);
		const receiverBytes = payload.mesh.estimatedBytes;
		const wrapperBytes = plainDataAccountedBytes(payload.bindings);
		const uStoreBytes = Math.max(
			0,
			productionUStoreAccountedBytes(payload.uStore ?? null) -
				(payload.retentionId ? (payload.retainedUStoreBytes ?? 0) : 0),
		);
		return {
			bytes:
				receiverBytes +
				wrapperBytes +
				Math.max(0, fieldBytes - sharedRetainedBytes) +
				readbackBytes +
				reflectanceBytes +
				uStoreBytes,
			receiverBytes: receiverBytes + wrapperBytes,
			reflectance,
		};
	}

	function buildEntry(
		outcome: PublishedInline,
		epoch: Epoch,
		bytes: number,
		reflectance: readonly (readonly [
			string,
			{ readonly rho: Rgb; readonly labels?: readonly string[] },
		])[],
		lease: { release(): void } | null,
	): { readonly entry: Entry; readonly descriptor: CausticGenerationDescriptor } {
		const payload = outcome.candidate;
		const identity: DiffuseCausticIdentity = { ...outcome.identity };
		const patches = payload.readback.caustic.patches;
		const readback: CausticGenerationReadbackSummary = {
			domain: payload.readback.domain,
			qualified: payload.readback.qualified,
			causticStatus: payload.readback.causticStatus,
			withholdReason: payload.readback.withholdReason,
			provenance: structuredClone(payload.readback.provenance),
			fieldStatus: payload.field.status,
			fieldBasisKey: payload.field.basisKey,
			patchReturnAvailable: !!(patches && patches.bounce),
		};
		const patchKeysDigest = hashString(
			payload.bindings.map((binding) => binding.patchKey).join('\n'),
		);
		const generationId = `g4g/${attempt}/${epochKeyOf(epoch)}/${++serial}`;
		const epochKey = epochKeyOf(epoch);
		const provisional =
			readback.causticStatus === 'provisional' || readback.fieldStatus === 'provisional';
		const spectralFirst = outcome.spectralFirst === true;
		const uExpectedIdentity = payload.uExpectedIdentity ?? payload.uStore?.identity ?? null;
		const descriptorBase: CausticGenerationDescriptor = {
			contract: CAUSTIC_GENERATION_CONTRACT,
			generationId,
			epochKey,
			patchKeysDigest,
			residentBytes: bytes,
			readback,
			reflectance,
			providerAvailable: false,
			...(spectralFirst ? { spectralFirst: true } : {}),
			...(uExpectedIdentity ? { uExpectedIdentity } : {}),
		};
		const entry: Entry = {
			generationId,
			epochKey,
			identity,
			reflectance,
			readback,
			provisional,
			live: true,
			payload,
			descriptor: descriptorBase,
			runtimes: new Map(),
			lease,
		};
		lateField(payload.field)?.hold();
		residentBytes += bytes;
		entries.set(generationId, entry);
		const initialOptions: RuntimeOptions = {
			allowProvisional: provisional,
			spectralFirst,
			responseByCell: null,
			uStore: payload.uStore ?? null,
			uExpectedIdentity,
		};
		const initial = buildRuntime(entry, initialOptions);
		if (initial) runtimeBuilds++;
		const providerAvailable = initial?.provider.isAvailable() ?? false;
		const descriptor: CausticGenerationDescriptor = { ...descriptorBase, providerAvailable };
		entry.descriptor = descriptor;
		if (initial && providerAvailable)
			entry.runtimes.set(runtimeOptionsKey(initialOptions), initial);
		installed++;
		emit('installed', entry, null, bytes);
		return { entry, descriptor };
	}

	function install(outcome: PublishedInline, epoch: Epoch): CausticGenerationDescriptor {
		// Defensive: one generation is resident at a time; a new install supersedes.
		for (const existing of [...entries.values()]) releaseEntry(existing, 'superseded');
		const { bytes, reflectance } = computeOutcomeBytes(outcome);
		return buildEntry(outcome, epoch, bytes, reflectance, null).descriptor;
	}

	/**
	 * WS5/C26 dual-slot atomic generation swap.
	 * - On same optical epoch: declares BOTH old and new generation bytes live in
	 *   `capacity` during the atomic swap, builds/commits the new slot, and then
	 *   releases the old slot immediately.
	 * - On optical epoch change: detaches and releases the old generation BEFORE
	 *   installing the new one (never holds two epochs simultaneously).
	 */
	function installAtomic(
		outcome: PublishedInline,
		epoch: Epoch,
		options?: { readonly capacity?: OpticalCapacity },
	):
		| {
				readonly ok: true;
				readonly descriptor: CausticGenerationDescriptor;
				readonly swapPeakBytes: number;
				readonly detachedOldBeforeSwap: boolean;
		  }
		| { readonly ok: false; readonly refusal: CapacityRefusal } {
		const nextEpochKey = epochKeyOf(epoch);
		const existing = [...entries.values()];
		let detachedOldBeforeSwap = false;
		for (const old of existing) {
			if (old.epochKey !== nextEpochKey) {
				releaseEntry(old, 'obsolete-epoch');
				detachedOldBeforeSwap = true;
			}
		}
		const { bytes, receiverBytes, reflectance } = computeOutcomeBytes(outcome);
		const sameEpochExisting = [...entries.values()];
		const oldBytes = sameEpochExisting.reduce((sum, e) => sum + e.descriptor.residentBytes, 0);
		const swapPeakBytes = oldBytes + bytes;
		let lease: { release(): void } | null = null;
		if (options?.capacity) {
			const { capacity } = options;
			// The mesh is the session's and the replaced picture's too: one charge for all.
			const parts = receiverChargeParts(outcome.candidate.mesh);
			const holds = parts
				? holdAllShared(capacity, parts, 'g4-receiver-geometry', 'committed-optical')
				: [];
			const own =
				holds &&
				capacity.reserve(
					'caustic-generation',
					{ gpu: 0, cpu: parts ? bytes - receiverBytes : bytes },
					'committed-optical',
				);
			if (!holds || !own) {
				for (const hold of holds ?? []) hold.release();
				const stats = options.capacity.stats();
				return {
					ok: false,
					refusal: stats.lastRefusal ?? {
						phase: 'atomic-swap',
						domain: 'cpu',
						entry: 'caustic-generation',
						deficitBytes: Math.max(0, stats.used.cpu + bytes - stats.limits.cpu),
						evictableBytes: 0,
						requiredBytes: bytes,
						usedBytes: stats.used.cpu,
						limitBytes: stats.limits.cpu,
					},
				};
			}
			lease = {
				release() {
					own.release();
					for (const hold of holds) hold.release();
				},
			};
		}
		let descriptor: CausticGenerationDescriptor;
		try {
			descriptor = buildEntry(outcome, epoch, bytes, reflectance, lease).descriptor;
		} catch (error) {
			// What came to be of it goes, with its memory: the one before it stays the only one.
			const failed = [...entries.values()].filter((entry) => !sameEpochExisting.includes(entry));
			if (failed.length === 0) lease?.release();
			for (const entry of failed) releaseEntry(entry, 'install-failed');
			throw error;
		}
		for (const old of sameEpochExisting) {
			releaseEntry(old, 'superseded');
		}
		return { ok: true, descriptor, swapPeakBytes, detachedOldBeforeSwap };
	}

	function release(generationId: string, reason: string): boolean {
		const entry = entries.get(generationId);
		if (!entry) return false;
		return releaseEntry(entry, reason);
	}

	function releaseAll(reason: string): number {
		let count = 0;
		for (const entry of [...entries.values()]) if (releaseEntry(entry, reason)) count++;
		return count;
	}

	function resolve(reference: CausticTraceReference, epoch: Epoch): CausticTraceResolution {
		resolverCalls++;
		const reject = (reason: string): CausticTraceResolution => {
			resolverRejections++;
			const missing = {
				generationId: reference.generationId,
				epochKey: reference.epochKey,
			};
			emit('rejected', missing, reason, 0);
			return { ok: false, reason };
		};
		const entry = entries.get(reference.generationId);
		if (!entry) return reject('generation-not-resident');
		if (!entry.live) return reject('generation-released');
		if (reference.contract !== CAUSTIC_TRACE_REFERENCE_CONTRACT) return reject('invalid-reference');
		if (reference.epochKey !== entry.epochKey) return reject('obsolete-generation-epoch');
		if (epochKeyOf(epoch) !== entry.epochKey) return reject('obsolete-generation-epoch');
		if (!sameIdentity(reference.expected, entry.identity))
			return reject('generation-identity-mismatch');
		if (reference.reflectance.length !== entry.reflectance.length)
			return reject('generation-reflectance-mismatch');
		for (const [id, expected] of entry.reflectance) {
			const actual = reference.reflectance.find(([candidate]) => candidate === id)?.[1];
			if (
				!actual ||
				actual.rho[0] !== expected.rho[0] ||
				actual.rho[1] !== expected.rho[1] ||
				actual.rho[2] !== expected.rho[2]
			)
				return reject('generation-reflectance-mismatch');
		}
		const residentUStore = entry.payload?.uStore ?? null;
		const residentExpectedU = entry.payload?.uExpectedIdentity ?? residentUStore?.identity ?? null;
		const options: RuntimeOptions = {
			allowProvisional: reference.allowProvisional === true,
			spectralFirst: reference.spectralFirst === true,
			...(reference.dispersiveReplay ? { dispersiveReplay: reference.dispersiveReplay } : {}),
			responseByCell: reference.responseByCell,
			uStore: reference.uStore ?? residentUStore,
			uExpectedIdentity: reference.uExpectedIdentity ?? residentExpectedU,
		};
		// Resident store payloads are keyed by the reference payload only: a null
		// reference store resolves the worker-held store without hashing it per tile.
		const key = runtimeOptionsKey({
			...options,
			uStore: reference.uStore,
			uExpectedIdentity: reference.uExpectedIdentity,
		});
		const isLive = () => entry.live && entries.get(entry.generationId) === entry;
		const cached = entry.runtimes.get(key);
		if (cached) {
			if (!cached.provider.isAvailable()) return reject('q-provider-unavailable');
			resolverHits++;
			runtimeReuses++;
			return { ok: true, runtime: cached, isLive };
		}
		const runtime = buildRuntime(entry, options);
		runtimeBuilds++;
		if (!runtime || !runtime.provider.isAvailable()) return reject('q-provider-unavailable');
		entry.runtimes.set(key, runtime);
		// Every successful resolve is one hit; runtime-variant cache misses build a
		// new variant but still preserve resolverCalls === resolverHits + rejections.
		resolverHits++;
		return { ok: true, runtime, isLive };
	}

	/**
	 * WS2 · resolve a resident generation for the raster navigation term. Only a
	 * live, epoch-matching, qualified generation without provisional labels is
	 * eligible; everything else fails closed before any field value is read.
	 */
	function resolveNavigation(
		generationId: string,
		epochKey: string,
		epoch: Epoch,
	): CausticNavigationResolution {
		if (typeof generationId !== 'string' || generationId.length === 0)
			return { ok: false, reason: 'generation-not-resident' };
		const entry = entries.get(generationId);
		if (!entry) return { ok: false, reason: 'generation-not-resident' };
		if (!entry.live || !entry.payload) return { ok: false, reason: 'generation-released' };
		if (epochKey !== entry.epochKey || epochKeyOf(epoch) !== entry.epochKey)
			return { ok: false, reason: 'obsolete-generation-epoch' };
		const readback = entry.readback;
		if (readback.domain !== 'world') return { ok: false, reason: 'q-readback-domain-mismatch' };
		if (readback.causticStatus === 'off') return { ok: false, reason: 'no-g4' };
		if (readback.causticStatus === 'withheld') return { ok: false, reason: 'd1-withheld' };
		if (
			readback.causticStatus !== 'qualified' ||
			!readback.qualified ||
			readback.fieldStatus !== 'measured' ||
			entry.provisional
		)
			return { ok: false, reason: 'q-readback-unqualified' };
		if (!readback.patchReturnAvailable) return { ok: false, reason: 'q-patch-return-unavailable' };
		const payload = entry.payload;
		return {
			ok: true,
			payload,
			descriptor: entry.descriptor,
			isLive: () => entry.live && entries.get(entry.generationId) === entry,
		};
	}

	return {
		install,
		installAtomic,
		release,
		releaseAll,
		resolve,
		resolveNavigation,
		stats,
		/** Test/evidence inspection: descriptors currently resident by ID. */
		generationIds(): string[] {
			return [...entries.keys()];
		},
		/** Test/evidence inspection only; runtime paths resolve through `resolve`. */
		inspect(generationId: string): CausticGenerationInspection | null {
			const entry = entries.get(generationId);
			if (!entry?.live || !entry.payload) return null;
			return { descriptor: entry.descriptor, payload: entry.payload, identity: entry.identity };
		},
		dispose(): void {
			releaseAll('worker-disposed');
		},
	};
}
