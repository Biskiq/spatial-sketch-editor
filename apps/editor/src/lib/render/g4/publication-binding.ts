/**
 * G4 Stage 3c · versioned presentation binding with strict valid→invalid.
 *
 * The binding is the single gate between physical publication and one
 * presentation consumer (a Stage or detached Preview canvas). A changed view,
 * surface, scene revision, scene dependency, identity, resident liveness or
 * withholding clears the installed caustic layer synchronously before the
 * next draw, so a stale tile can never show as a ghost frame. The binding
 * owns no solver, operator, worker or scheduler; its residency uses the one
 * shared `optics/capacity.ts` lease.
 */
import type { DiffuseCausticIdentity } from '../diffuse/engine-types';
import type { Rgb } from '../diffuse/types';
import type { OpticalCapacity } from '../optics/capacity';
import {
	admitCausticPublicationResidency,
	buildCausticPublication,
	type CausticAnyPublication,
	type CausticPublicationCandidateInput,
	type CausticPublicationCoverage,
	type CausticPublicationOutcome,
	type CausticResidency,
	type CausticSceneDependencies,
	type CausticSurface,
} from './publication';
import { COMPOSITION_FOG_POLICY } from './composition-policy';

export const CAUSTIC_BINDING_VERSION = 'g4-publication-binding/v1' as const;

export type CausticBindingIdentity = {
	readonly sceneRevision: string;
	readonly dependencies: CausticSceneDependencies;
	readonly expected: DiffuseCausticIdentity;
	readonly reflectance: ReadonlyMap<
		string,
		{ readonly rho: Rgb; readonly labels?: readonly string[] }
	>;
	readonly responseByCell?: Readonly<Record<string, readonly number[]>>;
	readonly uExpectedIdentity?: import('./u-receiver-types').UReceiverStoreIdentity | null;
	readonly diagnosticOptIn?: boolean;
	readonly spectralFirst?: boolean;
	/** Presentation-only grading/display identity; never changes the physical version. */
	readonly displayResponseKey?: string;
};

export type CausticStageRequest = {
	readonly candidate: CausticPublicationCandidateInput;
	readonly identity: CausticBindingIdentity;
};

/** Opt-in handle a World or Preview canvas may pass to its G3 stage. */
export type CausticStageSource = {
	readonly surface?: CausticSurface;
	readonly read: () => CausticStageRequest | null;
	/** True while an update runs, so any product `read` returns is about to be replaced. */
	readonly updating?: () => boolean;
	/** Told what became of a candidate that `read` gave: refused, or drawn in the view. */
	readonly onOutcome?: (outcome: CausticConsumerOutcome) => void;
};

/** Admission alone is no outcome: a candidate may be admitted and replaced before anything shows it. */
export type CausticConsumerOutcome = {
	/** The very object that `read` gave. */
	readonly candidate: CausticPublicationCandidateInput;
	readonly labels: readonly string[];
} & (
	| { readonly status: 'drawn'; readonly version: string }
	| { readonly status: 'refused'; readonly reason: string }
);

export type CausticPresentationConsumer = {
	/** Called synchronously with a valid, newly versioned publication. */
	install(publication: CausticAnyPublication): void;
	/** Called synchronously whenever the layer must be withheld (including release). */
	clear(reason: string, labels: readonly string[]): void;
	/** Measured overlay texture bytes, if the consumer owns one. */
	overlayBytes?(): number;
};

export type CausticBindingState = 'absent' | 'valid' | 'withheld' | 'invalid' | 'released';

export type CausticBindingStatus = {
	readonly state: CausticBindingState;
	readonly version: string | null;
	readonly reason: string | null;
	readonly labels: readonly string[];
	readonly surface: CausticSurface;
	readonly qualified: boolean;
	readonly diagnostic: boolean;
	readonly coverage: CausticPublicationCoverage | null;
	readonly residencyBytes: { readonly cpu: number; readonly gpu: number };
	readonly overlayBytes: number;
	readonly installs: number;
	readonly clears: number;
	readonly ghostFrames: number;
	readonly publicationBuilds: number;
	readonly publicationReuses: number;
	readonly fog: typeof COMPOSITION_FOG_POLICY;
};

export type CausticPublicationBinding = ReturnType<typeof createCausticPublicationBinding>;

function dependencyKey(dependencies: CausticSceneDependencies): string {
	return JSON.stringify([
		dependencies.lensPresent,
		dependencies.roughness,
		dependencies.sizeM,
		dependencies.spectrumKey,
		dependencies.casterKey ?? null,
	]);
}

function dependencyEditReason(previousKey: string, next: CausticSceneDependencies): string {
	const previous = JSON.parse(previousKey) as [boolean, number, number, string, string | null];
	if (!next.lensPresent) return 'lens-removed';
	if (!Number.isFinite(next.roughness) || next.roughness < 0) return 'invalid-roughness';
	if (!Number.isFinite(next.sizeM) || next.sizeM <= 0) return 'invalid-size';
	if (!next.spectrumKey.trim()) return 'invalid-spectrum';
	if (next.roughness !== previous[1]) return 'roughness-changed';
	if (next.sizeM !== previous[2]) return 'size-changed';
	if (next.spectrumKey !== previous[3]) return 'spectrum-changed';
	if ((next.casterKey ?? null) !== previous[4]) return 'caster-changed';
	return 'scene-dependencies-changed';
}

const keyNumberBits = new Float64Array(1);
const keyNumberWords = new Uint32Array(keyNumberBits.buffer);
type KeyDigest = { a: number; b: number };

function keyInt(digest: KeyDigest, value: number): void {
	digest.a = Math.imul(digest.a ^ (value | 0), 0x01000193);
	digest.b = Math.imul(digest.b ^ (value | 0), 0x85ebca6b);
}

function keyNumber(digest: KeyDigest, value: number): void {
	keyNumberBits[0] = value;
	keyInt(digest, keyNumberWords[0]!);
	keyInt(digest, keyNumberWords[1]!);
}

function keyString(digest: KeyDigest, value: string): void {
	keyInt(digest, value.length);
	for (let i = 0; i < value.length; i++) {
		const code = value.charCodeAt(i);
		digest.a = Math.imul(digest.a ^ code, 0x01000193);
		digest.b = Math.imul(digest.b ^ code, 0x85ebca6b);
	}
}

function keyTag(digest: KeyDigest, tag: number): void {
	keyInt(digest, tag);
}

function keyBoolean(digest: KeyDigest, value: boolean): void {
	keyInt(digest, value ? 1 : 0);
}

function keyOptionalString(digest: KeyDigest, value: string | null | undefined): void {
	if (value === undefined) {
		keyTag(digest, 0);
		return;
	}
	if (value === null) {
		keyTag(digest, 1);
		return;
	}
	keyTag(digest, 2);
	keyString(digest, value);
}

/** Walk small metadata records (readback provenance/summaries) without JSON.stringify. */
function keyUnknown(digest: KeyDigest, value: unknown, depth = 0): void {
	if (value === undefined) {
		keyTag(digest, 0);
		return;
	}
	if (value === null) {
		keyTag(digest, 1);
		return;
	}
	if (typeof value === 'number') {
		keyTag(digest, 2);
		keyNumber(digest, value);
		return;
	}
	if (typeof value === 'string') {
		keyTag(digest, 3);
		keyString(digest, value);
		return;
	}
	if (typeof value === 'boolean') {
		keyTag(digest, 4);
		keyBoolean(digest, value);
		return;
	}
	if (typeof value !== 'object') {
		keyTag(digest, 5);
		keyString(digest, String(value));
		return;
	}
	if (depth >= 12) {
		keyTag(digest, 6);
		return;
	}
	if (Array.isArray(value)) {
		keyTag(digest, 7);
		keyInt(digest, value.length);
		for (const item of value) keyUnknown(digest, item, depth + 1);
		return;
	}
	keyTag(digest, 8);
	const record = value as Record<string, unknown>;
	for (const key in record) {
		if (!Object.hasOwn(record, key)) continue;
		keyString(digest, key);
		keyUnknown(digest, record[key], depth + 1);
	}
}

/**
 * Create one surface-bound binding. `read()` returns the current camera/scene
 * request, or null when G4 is not requested/off. `publish()` must be called
 * before each presentation frame; invalid states clear synchronously.
 */
export function createCausticPublicationBinding(options: {
	readonly surface: CausticSurface;
	readonly capacity?: OpticalCapacity;
	readonly consumer: CausticPresentationConsumer;
	readonly owner?: string;
}) {
	let state: CausticBindingState = 'absent';
	let reason: string | null = null;
	let labels: readonly string[] = ['g3-only-fallback', 'no-g4'];
	let publication: CausticAnyPublication | null = null;
	let residency: CausticResidency | null = null;
	let resolutionKey = '';
	let installs = 0;
	let clears = 0;
	let ghostFrames = 0;
	let publicationBuilds = 0;
	let publicationReuses = 0;
	let memoKey: string | null = null;
	let memoOutcome: CausticPublicationOutcome | null = null;
	let installedLive: (() => { readonly live: boolean; readonly reason?: string }) | undefined;
	const inlineCandidateIds = new WeakMap<object, number>();
	let nextInlineCandidateId = 0;
	const inlineId = (value: object): number => {
		let id = inlineCandidateIds.get(value);
		if (id === undefined) {
			id = ++nextInlineCandidateId;
			inlineCandidateIds.set(value, id);
		}
		return id;
	};
	let overlayBytes = 0;
	let disposed = false;
	let reserved: { cpu: number; gpu: number } = { cpu: 0, gpu: 0 };
	let lastView: {
		readonly viewKey: string;
		readonly width: number;
		readonly height: number;
	} | null = null;
	let pinnedDependenciesKey: string | null = null;
	let pinnedSceneRevision: string | null = null;
	/** Refused GPU overlay generation key (`version@widthxheight`) to avoid retry loops. */
	let refusedOverlayKey: string | null = null;
	let refusedOverlayLabels: readonly string[] = ['allocation-refused'];

	function clear(reasonText: string, nextLabels: readonly string[]): void {
		const hadLayer = publication !== null || overlayBytes > 0 || state === 'valid';
		if (hadLayer) {
			// Clear the visible layer before releasing bytes: zero ghost frames.
			options.consumer.clear(reasonText, nextLabels);
			clears += 1;
		}
		publication = null;
		resolutionKey = '';
		installedLive = undefined;
		if (residency) {
			residency.release();
			residency = null;
		}
		overlayBytes = 0;
		reserved = { cpu: 0, gpu: 0 };
		labels = nextLabels;
		reason = reasonText;
	}

	function applyOverlayBytes(bytes: number): boolean {
		const next = Math.floor(bytes);
		if (!Number.isFinite(next) || next < 0) return false;
		if (residency) {
			if (!residency.setOverlayBytes(next)) return false;
			reserved = residency.bytes;
		}
		overlayBytes = next;
		return true;
	}

	function currentOverlayKey(version: string): string {
		return `${version}@${lastView?.width ?? 0}x${lastView?.height ?? 0}`;
	}

	function requestMemoKey(
		request: CausticStageRequest,
		fullIdentity: Parameters<typeof buildCausticPublication>[1],
	): string {
		// Non-stringifying digest over the presentation identity and the candidate
		// fields buildCausticPublication reads. It walks reflectance, responseByCell
		// and resident descriptor/readback metadata each frame so in-place mutations
		// still invalidate exactly, without JSON.stringify allocations on hits. Inline
		// witness payload arrays are keyed by object identity plus summary fields.
		const candidate = request.candidate;
		const identity = request.identity;
		const digest: KeyDigest = { a: 0x811c9dc5, b: 0x9e3779b9 };
		keyString(digest, options.surface);
		keyTag(digest, 'generation' in candidate ? 1 : 0);
		if ('generation' in candidate) {
			const generation = candidate.generation;
			keyString(digest, generation.contract);
			keyString(digest, generation.generationId);
			keyString(digest, generation.epochKey);
			keyString(digest, generation.patchKeysDigest);
			keyNumber(digest, generation.residentBytes);
			keyBoolean(digest, generation.providerAvailable);
			const readback = generation.readback;
			keyString(digest, readback.domain);
			keyBoolean(digest, readback.qualified);
			keyString(digest, readback.causticStatus);
			keyOptionalString(digest, readback.withholdReason);
			keyString(digest, readback.fieldStatus);
			keyString(digest, readback.fieldBasisKey);
			keyBoolean(digest, readback.patchReturnAvailable);
			keyUnknown(digest, readback.provenance);
			keyInt(digest, generation.reflectance.length);
			for (const [id, entry] of generation.reflectance) {
				keyString(digest, id);
				keyNumber(digest, entry.rho[0]);
				keyNumber(digest, entry.rho[1]);
				keyNumber(digest, entry.rho[2]);
				if (entry.labels) {
					keyTag(digest, 1);
					keyInt(digest, entry.labels.length);
					for (const label of entry.labels) keyString(digest, label);
				} else keyTag(digest, 0);
			}
			if (candidate.uStore) keyUnknown(digest, candidate.uStore.identity);
			keyInt(digest, candidate.uStore ? inlineId(candidate.uStore as object) : 0);
			keyBoolean(digest, candidate.spectralFirst === true);
		} else {
			keyInt(digest, inlineId(candidate as object));
			keyInt(digest, inlineId(candidate.readback as object));
			keyInt(digest, inlineId(candidate.field as object));
			keyInt(digest, inlineId(candidate.mesh as object));
			keyString(digest, candidate.readback.domain);
			keyBoolean(digest, candidate.readback.qualified);
			keyString(digest, candidate.readback.causticStatus);
			keyOptionalString(digest, candidate.readback.withholdReason);
			keyUnknown(digest, candidate.readback.provenance);
			keyString(digest, candidate.field.status);
			keyString(digest, candidate.field.basisKey);
			const patches = candidate.readback.caustic.patches;
			keyBoolean(digest, !!(patches && patches.bounce));
			keyInt(digest, candidate.bindings.length);
			for (const binding of candidate.bindings) keyString(digest, binding.patchKey);
			keyInt(digest, candidate.uStore ? inlineId(candidate.uStore as object) : 0);
			keyBoolean(digest, candidate.spectralFirst === true);
		}
		keyString(digest, fullIdentity.viewKey);
		keyInt(digest, fullIdentity.width);
		keyInt(digest, fullIdentity.height);
		keyString(digest, identity.sceneRevision);
		keyBoolean(digest, identity.dependencies.lensPresent);
		keyNumber(digest, identity.dependencies.roughness);
		keyNumber(digest, identity.dependencies.sizeM);
		keyString(digest, identity.dependencies.spectrumKey);
		keyOptionalString(digest, identity.dependencies.casterKey);
		keyString(digest, identity.expected.snapshotKey);
		keyString(digest, identity.expected.partitionGeneration);
		keyString(digest, identity.expected.coverageRevision);
		keyString(digest, identity.expected.contactRevision);
		keyString(digest, identity.expected.basisKey);
		keyInt(digest, identity.reflectance.size);
		for (const [id, entry] of identity.reflectance) {
			keyString(digest, id);
			keyNumber(digest, entry.rho[0]);
			keyNumber(digest, entry.rho[1]);
			keyNumber(digest, entry.rho[2]);
			if (entry.labels) {
				keyTag(digest, 1);
				keyInt(digest, entry.labels.length);
				for (const label of entry.labels) keyString(digest, label);
			} else keyTag(digest, 0);
		}
		const responseByCell = identity.responseByCell;
		if (!responseByCell) keyTag(digest, 0);
		else {
			keyTag(digest, 1);
			let cells = 0;
			for (const key in responseByCell) if (Object.hasOwn(responseByCell, key)) cells++;
			keyInt(digest, cells);
			for (const key in responseByCell) {
				if (!Object.hasOwn(responseByCell, key)) continue;
				keyString(digest, key);
				const values = responseByCell[key]!;
				keyInt(digest, values.length);
				for (let i = 0; i < values.length; i++) keyNumber(digest, values[i]!);
			}
		}
		const expectedU = identity.uExpectedIdentity;
		keyTag(digest, expectedU ? 1 : 0);
		if (expectedU) {
			keyString(digest, expectedU.snapshotKey);
			keyString(digest, expectedU.partitionGeneration);
			keyString(digest, expectedU.fieldGeneration);
			keyString(digest, expectedU.responseGeneration);
			keyString(digest, expectedU.materialGeneration);
			keyString(digest, expectedU.frameGeneration);
		}
		keyBoolean(digest, identity.diagnosticOptIn === true);
		// Presentation identity spectral-first is read by buildCausticPublication.
		keyBoolean(digest, identity.spectralFirst === true);
		return `${(digest.a >>> 0).toString(16).padStart(8, '0')}${(digest.b >>> 0).toString(16).padStart(8, '0')}`;
	}

	function failClosedAllocation(
		sourceLabels: readonly string[],
		failedVersion?: string,
	): readonly string[] {
		const failedLabels = [...new Set(['allocation-refused', ...sourceLabels])].sort();
		const keyVersion = failedVersion ?? publication?.version;
		if (keyVersion) {
			refusedOverlayKey = currentOverlayKey(keyVersion);
			refusedOverlayLabels = failedLabels;
		}
		publication = null;
		resolutionKey = '';
		installedLive = undefined;
		if (residency) {
			residency.release();
			residency = null;
		}
		overlayBytes = 0;
		reserved = { cpu: 0, gpu: 0 };
		state = 'withheld';
		reason = 'allocation-refused';
		labels = failedLabels;
		options.consumer.clear('allocation-refused', failedLabels);
		clears += 1;
		return failedLabels;
	}

	function syncResidency(): void {
		if (!residency) return;
		const bytes = options.consumer.overlayBytes?.();
		if (bytes !== undefined && !applyOverlayBytes(bytes))
			failClosedAllocation(publication?.labels ?? labels);
	}

	function publish(request: CausticStageRequest | null): CausticPublicationOutcome | null {
		if (disposed) return null;
		if (!request) {
			refusedOverlayKey = null;
			memoKey = null;
			memoOutcome = null;
			installedLive = undefined;
			state = 'absent';
			if (publication || overlayBytes > 0) clear('no-g4', ['g3-only-fallback', 'no-g4']);
			else {
				reason = 'no-g4';
				labels = ['g3-only-fallback', 'no-g4'];
			}
			return {
				ok: false,
				status: 'absent',
				reason: 'no-g4',
				labels: ['g3-only-fallback', 'no-g4'],
			};
		}
		const identity = request.identity;
		const depsKey = dependencyKey(identity.dependencies);
		if (
			pinnedDependenciesKey !== null &&
			depsKey !== pinnedDependenciesKey &&
			identity.sceneRevision === pinnedSceneRevision
		) {
			const editReason = dependencyEditReason(pinnedDependenciesKey, identity.dependencies);
			const editLabels = ['g3-only-fallback', 'no-g4', 'path-invalidated'].sort();
			refusedOverlayKey = null;
			memoKey = null;
			memoOutcome = null;
			clear(editReason, editLabels);
			state = 'invalid';
			return {
				ok: false,
				status: 'invalid',
				reason: editReason,
				labels: editLabels,
			};
		}
		const fullIdentity = {
			...identity,
			surface: options.surface,
			viewKey: lastView?.viewKey ?? '',
			width: lastView?.width ?? 0,
			height: lastView?.height ?? 0,
		};
		const live = request.candidate.isLive?.();
		const dead = live !== undefined && !live.live;
		const nextMemoKey = dead ? null : requestMemoKey(request, fullIdentity);
		let outcome: CausticPublicationOutcome;
		if (nextMemoKey !== null && nextMemoKey === memoKey && memoOutcome) {
			publicationReuses++;
			outcome = memoOutcome;
		} else {
			outcome = buildCausticPublication(request.candidate, fullIdentity);
			publicationBuilds++;
			if (nextMemoKey !== null) {
				memoKey = nextMemoKey;
				memoOutcome = outcome;
			} else {
				memoKey = null;
				memoOutcome = null;
			}
		}
		if (!outcome.ok) {
			refusedOverlayKey = null;
			state = outcome.status === 'absent' ? 'absent' : outcome.status;
			clear(outcome.reason, outcome.labels);
			if (outcome.status === 'absent') state = 'absent';
			else state = outcome.status;
			return outcome;
		}
		const next = outcome.publication;
		const overlayKey = currentOverlayKey(next.version);
		if (refusedOverlayKey !== null && refusedOverlayKey === overlayKey) {
			state = 'withheld';
			reason = 'allocation-refused';
			labels = refusedOverlayLabels;
			return {
				ok: false,
				status: 'withheld',
				reason: 'allocation-refused',
				labels: refusedOverlayLabels,
			};
		}
		if (refusedOverlayKey !== null && refusedOverlayKey !== overlayKey) {
			refusedOverlayKey = null;
		}
		if (publication && publication.version === next.version) {
			installedLive = request.candidate.isLive;
			syncResidency();
			return outcome;
		}
		// A new valid version replaces the old layer atomically in consumer.install;
		// release the old lease before admitting the replacement on the same ledger.
		residency?.release();
		residency = null;
		if (options.capacity) {
			const admitted = admitCausticPublicationResidency({
				capacity: options.capacity,
				publication: next,
				...(options.owner ? { owner: options.owner } : {}),
				overlayBytes: 0,
			});
			if (!admitted.ok) {
				const failedLabels = failClosedAllocation(next.labels, next.version);
				return {
					ok: false,
					status: 'withheld',
					reason: 'allocation-refused',
					labels: failedLabels,
				};
			}
			residency = admitted.residency;
		}
		publication = next;
		installedLive = request.candidate.isLive;
		pinnedDependenciesKey = depsKey;
		pinnedSceneRevision = identity.sceneRevision;
		resolutionKey = next.version;
		overlayBytes = 0;
		reserved = residency ? residency.bytes : { cpu: 0, gpu: 0 };
		state = 'valid';
		reason = null;
		labels = next.labels;
		installs += 1;
		options.consumer.install(next);
		const installedBytes = options.consumer.overlayBytes?.();
		if (installedBytes !== undefined && !applyOverlayBytes(installedBytes)) {
			const failedLabels = failClosedAllocation(next.labels);
			return {
				ok: false,
				status: 'withheld',
				reason: 'allocation-refused',
				labels: failedLabels,
			};
		}
		return outcome;
	}

	/** Must run before publish() so the physical view identity is current. */
	function setView(view: {
		readonly key: string;
		readonly width: number;
		readonly height: number;
	}): void {
		if (
			lastView &&
			(lastView.viewKey !== view.key ||
				lastView.width !== view.width ||
				lastView.height !== view.height)
		) {
			resolutionKey = '';
		}
		lastView = { viewKey: view.key, width: view.width, height: view.height };
	}

	/** Pre-admit overlay GPU bytes before upload; refuses and fails closed on refusal. */
	function admitOverlayBytes(bytes: number): boolean {
		if (disposed || state !== 'valid' || !publication) return false;
		if (applyOverlayBytes(bytes)) return true;
		failClosedAllocation(publication.labels);
		return false;
	}

	/** Report uploaded overlay bytes on the same lease; refuses and fails closed on refusal. */
	function reportOverlayBytes(bytes: number): boolean {
		if (disposed || state !== 'valid' || !publication) return false;
		if (applyOverlayBytes(bytes)) return true;
		failClosedAllocation(publication.labels);
		return false;
	}

	function clearLayer(
		reasonText: string,
		nextLabels: readonly string[] = ['g3-only-fallback', 'no-g4'],
	): void {
		refusedOverlayKey = null;
		memoKey = null;
		memoOutcome = null;
		clear(reasonText, nextLabels);
		state = 'invalid';
	}

	function release(): void {
		if (disposed) return;
		disposed = true;
		refusedOverlayKey = null;
		memoKey = null;
		memoOutcome = null;
		clear('released', ['resident-released']);
		pinnedDependenciesKey = null;
		pinnedSceneRevision = null;
		state = 'released';
	}

	return {
		surface: options.surface,
		publish,
		setView,
		admitOverlayBytes,
		reportOverlayBytes,
		clearLayer,
		release,
		/**
		 * Current valid publication, or null on any withheld/invalid/absent state.
		 * Re-checks the installed candidate's liveness so a released generation is
		 * never observable before the next binding reconciliation.
		 */
		current(): CausticAnyPublication | null {
			if (state !== 'valid' || publication === null) return null;
			if (installedLive) {
				try {
					if (!installedLive().live) return null;
				} catch {
					return null;
				}
			}
			return publication;
		},
		/** Marks a presentation frame observed; any layer left while invalid is a ghost. */
		observeFrame(): number {
			if (state !== 'valid' && overlayBytes > 0) ghostFrames += 1;
			return ghostFrames;
		},
		status(): CausticBindingStatus {
			syncResidency();
			return {
				state,
				version: state === 'valid' ? (publication?.version ?? null) : null,
				reason,
				labels: [...labels],
				surface: options.surface,
				qualified: state === 'valid' && publication ? publication.qualified : false,
				diagnostic: state === 'valid' && publication ? publication.diagnostic : false,
				coverage: state === 'valid' && publication ? publication.coverage : null,
				residencyBytes: residency ? residency.bytes : { cpu: 0, gpu: 0 },
				overlayBytes,
				installs,
				clears,
				ghostFrames,
				publicationBuilds,
				publicationReuses,
				fog: COMPOSITION_FOG_POLICY,
			};
		},
		get resolutionKey() {
			return resolutionKey;
		},
		get reserved() {
			return { ...reserved };
		},
	};
}
