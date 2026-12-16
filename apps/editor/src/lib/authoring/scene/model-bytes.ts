/**
 * Approved model bytes for rendering.
 *
 * A Scene entity names a `model` resource id (a creator derivative) or a
 * shipped catalogue `asset` id. Creator bytes are the resource pin's immutable
 * derivative; this module fetches each through the owner-only hash-keyed model
 * route, keeps one object URL per content hash while it is referenced, and
 * revokes it when the accepted source no longer needs it. A shipped asset is
 * already an immutable static file, so it resolves directly and is never
 * revoked. A fresh reopen resolves the pins again instead of trusting a stale
 * session URL.
 *
 * Runtime-safe callers (Preview's visitor surface) receive the URL map; they
 * never learn about editor sessions, API routes or authoring modules.
 */
import type { ProjectEnvelope } from '@portfolio/project-model/units';
import {
	getShippedModelByAssetId,
	shippedModelContentRevision,
} from '@portfolio/project-model/package';

import { createModelImportClient, type ModelImportClient } from '$lib/platform/model-import-client';

export type ApprovedModelSources = {
	/** `assetId` → approved object URL or shipped static file. */
	readonly urls: ReadonlyMap<string, string>;
	/** `assetId` → why its bytes are unavailable; the fallback box stays honest. */
	readonly failures: ReadonlyMap<string, string>;
	/** Revoke exactly the URLs this resolution acquired. */
	dispose(): void;
};

type CachedBytes = {
	/** The object URL handed to the renderer. */
	readonly url: string;
	/** The Blob behind that URL; it owns the bytes, so holding it costs nothing extra. */
	readonly blob: Blob;
	refs: number;
};

/** One immutable derivative per pin hash, shared by every instance. */
const cache = new Map<string, CachedBytes>();

/** In-flight verified-bytes observations, keyed by the immutable derivative hash. */
const observationInFlight = new Map<string, Promise<void>>();

function acquire(hash: string, bytes: Uint8Array): string {
	const existing = cache.get(hash);
	if (existing !== undefined) {
		existing.refs += 1;
		return existing.url;
	}
	const blob = new Blob([bytes.slice() as unknown as BlobPart], { type: 'model/gltf-binary' });
	const url = URL.createObjectURL(blob);
	cache.set(hash, { url, blob, refs: 1 });
	return url;
}

/** Take one more reference to bytes already resolved for the same hash. */
function retainExisting(hash: string): CachedBytes | null {
	const existing = cache.get(hash);
	if (existing === undefined) return null;
	existing.refs += 1;
	return existing;
}

async function observe(
	input: ResolveApprovedModelsInput,
	pin: ApprovedModelPin,
	bytes: () => Promise<Uint8Array>,
): Promise<void> {
	const onBytes = input.onBytes;
	if (onBytes === undefined) return;
	if (input.needsBytes?.(pin.hash) === false) return;
	// One observation per immutable derivative digest, even when a fresh and a
	// cached acquisition race. Both paths hand the pin's exact bytes to the same
	// pure analysis; a completion that lands after a newer Scene revision can
	// populate the digest cache but can never patch the current target.
	const pending = observationInFlight.get(pin.hash);
	if (pending !== undefined) {
		await pending;
		return;
	}
	const job = (async () => {
		try {
			await onBytes({ assetId: pin.assetId, hash: pin.hash, bytes: await bytes() });
		} catch {
			// The analysis is an authoring capability; the approved bytes are still
			// drawable and a missing analysis stays `target-pending`. The next
			// resolution asks again because the host still lacks the digest.
		}
	})();
	observationInFlight.set(pin.hash, job);
	try {
		await job;
	} finally {
		if (observationInFlight.get(pin.hash) === job) observationInFlight.delete(pin.hash);
	}
}

function release(hash: string): void {
	const existing = cache.get(hash);
	if (existing === undefined) return;
	existing.refs -= 1;
	if (existing.refs > 0) return;
	URL.revokeObjectURL(existing.url);
	cache.delete(hash);
}

export type ApprovedModelPin = {
	readonly assetId: string;
	readonly hash: string;
	/** A shipped static file; absent for creator derivatives fetched by hash. */
	readonly url?: string;
};

/**
 * Every approved model resource one envelope can render.
 *
 * Creator models are pinned `model` resources whose bytes are fetched by hash.
 * Shipped catalogue models are pinned `asset` resources: their content revision
 * is the shipped pin's own digest and their bytes are a static file, so they
 * need no API fetch. Both forms are approved sources for the renderer and the
 * style overlay; an unresolved or revision-mismatched asset is refused.
 */
export function approvedModelPins(envelope: ProjectEnvelope): readonly ApprovedModelPin[] {
	const pins: ApprovedModelPin[] = [];
	for (const resource of envelope.units.resources.data.resources) {
		if (
			resource.kind === 'model' &&
			resource.pin !== null &&
			resource.unresolved === null &&
			resource.model !== undefined
		) {
			pins.push({ assetId: resource.id, hash: resource.pin.hash });
			continue;
		}
		if (resource.kind !== 'asset' || resource.unresolved !== null) continue;
		const shipped = getShippedModelByAssetId(resource.id);
		if (shipped === undefined || shipped.pin === null || shipped.productionFile === null) continue;
		if (resource.contentRevision !== shippedModelContentRevision(shipped.pin)) continue;
		pins.push({
			assetId: resource.id,
			hash: shipped.pin.sha256,
			url: shipped.productionFile,
		});
	}
	return pins;
}

export type ResolveApprovedModelsInput = {
	readonly envelope: ProjectEnvelope;
	readonly projectId: string;
	readonly apiOrigin: string;
	readonly signal?: AbortSignal;
	/** Test seam: the transport, or `null` when the API is not configured. */
	readonly client?: Pick<ModelImportClient, 'loadContent'> | null;
	/**
	 * Observe the exact approved derivative bytes once, before they become a
	 * render URL. The host uses this to derive the target analysis the Finish
	 * planners read; a failure here must not stop the model from drawing.
	 */
	readonly onBytes?: (input: {
		readonly assetId: string;
		readonly hash: string;
		readonly bytes: Uint8Array;
	}) => Promise<void> | void;
	/**
	 * Whether the observer still needs this digest's bytes. A hash already held
	 * by the shared URL cache is not fetched again, but its bytes are still
	 * offered when the observer (a new project session, or one whose earlier
	 * analysis failed) has no analysis for it. Absent means always.
	 */
	readonly needsBytes?: (hash: string) => boolean;
};

/**
 * Resolve every approved derivative for one accepted source.
 *
 * Failures are reported per resource rather than thrown: one unavailable model
 * must not blank the Stage, and the fallback box carries the same approved
 * footprint so the reading stays truthful about what is missing.
 */
export async function resolveApprovedModels(
	input: ResolveApprovedModelsInput,
): Promise<ApprovedModelSources> {
	const pins = approvedModelPins(input.envelope);
	const client =
		input.client === undefined ? createModelImportClient(input.apiOrigin) : input.client;
	const urls = new Map<string, string>();
	const failures = new Map<string, string>();
	const acquired: string[] = [];
	const seen = new Set<string>();
	for (const pin of pins) {
		if (seen.has(pin.assetId)) continue;
		seen.add(pin.assetId);
		// A shipped static file is already an immutable URL; it needs no fetch and
		// must never be revoked with the object URLs this resolution acquired.
		if (pin.url !== undefined) {
			urls.set(pin.assetId, pin.url);
			continue;
		}
		if (client === null) {
			failures.set(
				pin.assetId,
				'The API is not configured, so approved model bytes are unavailable.',
			);
			continue;
		}
		// Two instances of one immutable revision share one fetch and one URL: the
		// pin hash is the byte identity, so a live cache entry, whether taken by
		// this resolution or an earlier one still held, adds a reference rather
		// than downloading the same derivative again.
		const retained = retainExisting(pin.hash);
		if (retained !== null) {
			urls.set(pin.assetId, retained.url);
			acquired.push(pin.hash);
			await observe(input, pin, async () => new Uint8Array(await retained.blob.arrayBuffer()));
			continue;
		}
		try {
			const bytes = await client.loadContent(input.projectId, pin.hash, input.signal);
			await observe(input, pin, async () => bytes);
			urls.set(pin.assetId, acquire(pin.hash, bytes));
			acquired.push(pin.hash);
		} catch (error) {
			if (input.signal?.aborted === true) {
				for (const hash of acquired) release(hash);
				throw error;
			}
			failures.set(
				pin.assetId,
				error instanceof Error ? error.message : 'The approved model could not be loaded.',
			);
		}
	}
	return {
		urls,
		failures,
		dispose() {
			for (const hash of acquired) release(hash);
			acquired.length = 0;
		},
	};
}

/** The empty resolution a route holds before any source is admitted. */
export const NO_APPROVED_MODELS: ApprovedModelSources = {
	urls: new Map(),
	failures: new Map(),
	dispose() {},
};
