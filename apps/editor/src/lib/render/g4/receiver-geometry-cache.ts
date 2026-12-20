/**
 * G4 Stage 6b WS4a · receiver geometry reuse per geometry epoch.
 *
 * Receiver charts and patch bindings depend only on the accepted scene's
 * geometry epoch, its occurrence/mesh/transform/material structure, and the
 * receiver build budget. They do not depend on sources, shading, the caustic
 * transport route or a display-page replan. One bounded entry is retained per
 * optical scene and is replaced (released) when the geometry key changes; the
 * entry is never a second solver, scheduler or capacity authority.
 */
import type { OpticalScene } from '../optics/scene';
import type { DependencyProof, ReceiverGeometryDependencies } from './lifecycle-dependencies';
import {
	bindReceiverGeometryDependencies,
	proveReceiverGeometryReuse,
	receiverGeometryKey,
} from './lifecycle-dependencies';
import type { buildV1ReceiverGeometry } from './receiver-v1-geometry';

export type BuiltReceiverGeometry = Extract<
	ReturnType<typeof buildV1ReceiverGeometry>,
	{ ok: true }
>;

export type ReceiverGeometryCacheStats = {
	readonly builds: number;
	readonly reuses: number;
	readonly invalidations: number;
	readonly releases: number;
	/** Modeled payload size of the single resident entry (not a ledger figure). */
	readonly residentBytesModeled: number;
	readonly residentKey: string | null;
	readonly lastProof: DependencyProof | null;
};

export type ReceiverGeometryAcquireResult = {
	readonly key: string;
	readonly dependencies: ReceiverGeometryDependencies;
	readonly built: BuiltReceiverGeometry;
	readonly resolvedCellSizeM: number;
	readonly coarsened: boolean;
	readonly reused: boolean;
	readonly proof: DependencyProof;
};

type CacheEntry = {
	readonly key: string;
	readonly dependencies: ReceiverGeometryDependencies;
	readonly built: BuiltReceiverGeometry;
	readonly resolvedCellSizeM: number;
	readonly coarsened: boolean;
	readonly modeledBytes: number;
};

type CacheState = {
	entry: CacheEntry | null;
	builds: number;
	reuses: number;
	invalidations: number;
	releases: number;
	lastProof: DependencyProof | null;
};

const caches = new WeakMap<OpticalScene, CacheState>();

function mix(hash: number, value: string): number {
	let h = hash >>> 0;
	for (let i = 0; i < value.length; i++) h = Math.imul(h ^ value.charCodeAt(i), 0x01000193) >>> 0;
	return h;
}

/**
 * Exact occurrence/material structure digest: paths, mesh revisions, world
 * matrices, parity, material ids (which encode optical material content) and
 * unqualified markers, in sorted path order. Deterministic across renders.
 */
export function receiverGeometrySceneDigest(scene: OpticalScene): string {
	const paths = [...scene.occurrences.keys()].sort();
	let a = 0x811c9dc5;
	let b = 0x9e3779b9;
	const add = (value: string): void => {
		a = mix(a, value);
		b = mix(b, value);
		b = Math.imul(b ^ 0x85ebca6b, 0x01000193) >>> 0;
	};
	add(`occurrences:${paths.length}`);
	for (const path of paths) {
		const occurrence = scene.occurrences.get(path);
		if (!occurrence) continue;
		add(`path:${path}`);
		add(`mesh:${occurrence.record.mesh}`);
		add(`world:${occurrence.record.world.join(',')}`);
		add(`parity:${occurrence.parity}`);
		add(`materials:${occurrence.materials.map((material) => material?.id ?? '-').join('\u0001')}`);
	}
	add(`unqualified:${scene.unqualified.join('\u0001')}`);
	return `v1-geom:${paths.length}:${a.toString(16).padStart(8, '0')}${b
		.toString(16)
		.padStart(8, '0')}`;
}

/** Modeled payload bytes of one cached receiver geometry, from array counts. */
export function estimateReceiverGeometryBytes(built: BuiltReceiverGeometry): number {
	const cells = built.mesh.cells.length;
	const links = built.mesh.faceLinks.length;
	const bindings = built.patchBindings.length;
	const leafKeys = Object.keys(built.leafPatchKeys).length;
	const occ = built.occurrences ? Object.keys(built.occurrences).length : 0;
	return cells * 320 + links * 32 + bindings * 512 + leafKeys * 48 + occ * 64;
}

function stateOf(scene: OpticalScene): CacheState {
	let state = caches.get(scene);
	if (!state) {
		state = {
			entry: null,
			builds: 0,
			reuses: 0,
			invalidations: 0,
			releases: 0,
			lastProof: null,
		};
		caches.set(scene, state);
	}
	return state;
}

export function receiverGeometryCache(scene: OpticalScene) {
	const state = stateOf(scene);
	return {
		/**
		 * Reuse only when a verified proof matches the retained geometry key. A
		 * different geometry epoch releases the old entry before the rebuild is
		 * attempted, so a refused build cannot leave stale geometry resident.
		 */
		lookup(dependencies: ReceiverGeometryDependencies): ReceiverGeometryAcquireResult | null {
			const key = receiverGeometryKey(dependencies);
			const entry = state.entry;
			if (!entry) return null;
			const proof = proveReceiverGeometryReuse(entry, dependencies);
			if (entry.key !== key || proof.outcome !== 'reusable') {
				state.entry = null;
				state.invalidations += 1;
				state.releases += 1;
				state.lastProof = proof.proof;
				return null;
			}
			state.reuses += 1;
			state.lastProof = proof.proof;
			return {
				key,
				dependencies,
				built: entry.built,
				resolvedCellSizeM: entry.resolvedCellSizeM,
				coarsened: entry.coarsened,
				reused: true,
				proof: proof.proof,
			};
		},
		/**
		 * Bind a fresh build to its requested-budget dependency proof and retain
		 * the resolved cell size (coarsening under `maxLeaves` is part of the
		 * cached result, not part of the requested key).
		 */
		store(
			dependencies: ReceiverGeometryDependencies,
			built: BuiltReceiverGeometry,
			resolvedCellSizeM = dependencies.cellSizeM,
		): ReceiverGeometryAcquireResult {
			const key = receiverGeometryKey(dependencies);
			if (state.entry && state.entry.key !== key) {
				state.invalidations += 1;
				state.releases += 1;
			}
			const coarsened = resolvedCellSizeM > dependencies.cellSizeM * (1 + 1e-9);
			state.builds += 1;
			const entry: CacheEntry = {
				key,
				dependencies,
				built,
				resolvedCellSizeM,
				coarsened,
				modeledBytes: estimateReceiverGeometryBytes(built),
			};
			state.entry = entry;
			const proof = bindReceiverGeometryDependencies(dependencies);
			state.lastProof = proof;
			return { key, dependencies, built, resolvedCellSizeM, coarsened, reused: false, proof };
		},
		/** Release a stale-epoch entry before early admission exits. */
		invalidateStaleEpoch(epoch: string): void {
			const entry = state.entry;
			if (!entry || entry.dependencies.epoch === epoch) return;
			const proof = proveReceiverGeometryReuse(entry, { ...entry.dependencies, epoch });
			state.entry = null;
			state.invalidations += 1;
			state.releases += 1;
			state.lastProof = proof.proof;
		},
		release(): void {
			if (!state.entry) return;
			state.entry = null;
			state.releases += 1;
		},
		stats(): ReceiverGeometryCacheStats {
			return {
				builds: state.builds,
				reuses: state.reuses,
				invalidations: state.invalidations,
				releases: state.releases,
				residentBytesModeled: state.entry?.modeledBytes ?? 0,
				residentKey: state.entry?.key ?? null,
				lastProof: state.lastProof,
			};
		},
	};
}

export type ReceiverGeometryCache = ReturnType<typeof receiverGeometryCache>;

/**
 * Release the retained geometry entry for a scene. Called when a snapshot
 * commits (the OpticalScene is mutated in place), on host disposal and by
 * tests. Counters remain available for the next epoch's report.
 */
export function releaseReceiverGeometry(scene: OpticalScene): void {
	const state = caches.get(scene);
	if (!state?.entry) return;
	state.entry = null;
	state.invalidations += 1;
	state.releases += 1;
	state.lastProof = null;
}
