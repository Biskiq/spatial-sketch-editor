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
};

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
		const candidate = request.candidate;
		const candidateKey =
			'generation' in candidate
				? [
						'g',
						candidate.generation.generationId,
						candidate.generation.residentBytes,
						candidate.generation.patchKeysDigest,
						candidate.uStore ? inlineId(candidate.uStore as object) : 0,
						candidate.spectralFirst === true ? 1 : 0,
					]
				: [
						'i',
						inlineId(candidate as object),
						candidate.uStore ? inlineId(candidate.uStore as object) : 0,
						candidate.spectralFirst === true ? 1 : 0,
					];
		const reflectance = [...request.identity.reflectance.entries()].map(([id, entry]) => [
			id,
			entry.rho[0],
			entry.rho[1],
			entry.rho[2],
			entry.labels?.join(',') ?? '',
		]);
		return JSON.stringify([
			options.surface,
			candidateKey,
			fullIdentity.viewKey,
			fullIdentity.width,
			fullIdentity.height,
			request.identity.sceneRevision,
			request.identity.dependencies,
			request.identity.expected,
			reflectance,
			request.identity.responseByCell ?? null,
			request.identity.uExpectedIdentity ?? null,
			request.identity.diagnosticOptIn === true,
		]);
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
		/** Current valid publication, or null on any withheld/invalid/absent state. */
		current(): CausticAnyPublication | null {
			return state === 'valid' ? publication : null;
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
