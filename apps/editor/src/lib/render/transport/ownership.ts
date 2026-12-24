/**
 * Which pixels of a view the tile owns: the raster keeps what traced paths would not improve.
 *
 * Rows are independent of each other, so blocks of them are shared with whoever helps.
 */
import {
	OWNERSHIP_PROBES,
	resolvePixelOwnership,
	type OwnershipProbeResult,
} from '../g4/composition-policy';
import type { CausticTraceRuntime } from '../g4/publication';
import { uReceiverEntryForLeaf } from '../g4/u-receiver';
import { findUReceiverTableLeaf } from '../g4/u-receiver-table';
import { queryOpticalScene } from '../optics/query';
import type { OpticalScene } from '../optics/scene';
import type { OpticalHit, SurfaceShading } from '../optics/types';
import { specularOwned } from './surface';
import { primaryRay, type TraceView } from './view-rays';

/** Rows of a block, about 50 ms of work. */
export const OWNERSHIP_ROWS = 4;
/** Pixels settled between two pauses. */
const STEP_PIXELS = 8;

type PixelProbeHit = {
	readonly result: OwnershipProbeResult;
	readonly surfaceId: string | null;
	readonly distance: number;
	readonly opaqueNonG4: boolean;
};

export type BoundaryPixelMeta = {
	readonly centerSurfaceId: string | undefined;
	readonly probes: readonly PixelProbeHit[];
	readonly minOwnedDistance: number;
};

function uReceiverTransportAvailable(runtime: CausticTraceRuntime, hit: OpticalHit): boolean {
	const store = runtime.uStore;
	const resolver = runtime.uPointResolver;
	if (!store || !resolver) return false;
	const point = resolver.resolve(hit);
	if (!point || point.side !== hit.side) return false;
	const entry = uReceiverEntryForLeaf(store, point.leafId);
	if (!entry) {
		const leaf = store.table ? findUReceiverTableLeaf(store.table, point.leafId) : null;
		return leaf !== null && leaf.side === point.side;
	}
	if (entry.side !== point.side || entry.coverage === 'unavailable') return false;
	if (!entry.response.incidentEligible || entry.response.class !== 'U') return false;
	// Empty source evidence (for example an unsampled producer leaf) cannot
	// answer an exact U query. Keep it with the raster path instead of letting
	// G4 own and refuse the pixel.
	return entry.events.some(
		(event) => event.family === entry.response.family && event.side === point.side,
	);
}

export type OwnershipView = {
	readonly view: TraceView;
	readonly width: number;
	readonly height: number;
	/** Whether the tile is coarser than the view. */
	readonly capped: boolean;
};

export type OwnershipBlock = {
	readonly owned: Int32Array;
	/** Owned pixels that only the caustic light brings in. */
	readonly g4Only: Int32Array;
	readonly boundaries: readonly (readonly [number, BoundaryPixelMeta])[];
	readonly unresolved: number;
	readonly labels: readonly string[];
};

/** Settle the pixels of some rows. */
export function* ownershipSteps(
	scene: OpticalScene,
	{ view, width, height, capped }: OwnershipView,
	shading: ReadonlyMap<string, SurfaceShading>,
	g4Runtime: CausticTraceRuntime | null,
	fromRow: number,
	toRow: number,
): Generator<void, OwnershipBlock, void> {
	const owned: number[] = [];
	const g4Only: number[] = [];
	const boundaries: [number, BoundaryPixelMeta][] = [];
	const labels = new Set<string>();
	let unresolved = 0;
	const mode = capped ? ('capped-5x5' as const) : ('native-2x2' as const);
	const probes = OWNERSHIP_PROBES[mode];
	for (let y = fromRow; y < toRow; y++) {
		for (let x = 0; x < width; x++) {
			if (x % STEP_PIXELS === 0) yield;
			const results: OwnershipProbeResult[] = [];
			const ordinaryResults: OwnershipProbeResult[] = [];
			const hits: PixelProbeHit[] = [];
			let ownedHits = 0;
			let minOwnedDistance = Number.POSITIVE_INFINITY;
			for (const [ox, oy] of probes) {
				const { origin, direction } = primaryRay(
					view,
					((x + ox) / width) * 2 - 1,
					1 - ((y + oy) / height) * 2,
				);
				const r = queryOpticalScene(scene, {
					kind: 'nearest',
					ray: { origin, direction, mip: 0 },
				});
				if (r.status === 'uncertain') {
					if (r.reason.startsWith('solid-')) labels.add(r.reason);
					results.push('unresolved');
					ordinaryResults.push('unresolved');
					hits.push({
						result: 'unresolved',
						surfaceId: null,
						distance: Number.POSITIVE_INFINITY,
						opaqueNonG4: false,
					});
					break;
				}
				if (r.status !== 'hit') {
					results.push('raster');
					ordinaryResults.push('raster');
					hits.push({
						result: 'raster',
						surfaceId: null,
						distance: Number.POSITIVE_INFINITY,
						opaqueNonG4: false,
					});
					continue;
				}
				const face = r.hit.mediumInterface;
				const sh = shading.get(r.hit.materialId);
				const g4Receiver =
					g4Runtime !== null &&
					(g4Runtime.provider.query(r.hit).ok || uReceiverTransportAvailable(g4Runtime, r.hit));
				const ordinaryOwned = face.kind !== 'opaque' || (sh && specularOwned(sh));
				const isOwned = ordinaryOwned || g4Receiver;
				const surfaceId = `${r.hit.instancePath}|${r.hit.materialId}`;
				results.push(isOwned ? 'owned' : 'raster');
				ordinaryResults.push(ordinaryOwned ? 'owned' : 'raster');
				if (isOwned) {
					ownedHits++;
					minOwnedDistance = Math.min(minOwnedDistance, r.hit.distance);
				}
				hits.push({
					result: isOwned ? 'owned' : 'raster',
					surfaceId,
					distance: r.hit.distance,
					opaqueNonG4: !isOwned && face.kind === 'opaque',
				});
			}
			const decision = resolvePixelOwnership(mode, results);
			for (const label of decision.labels) labels.add(label);
			if (decision.unresolved) unresolved++;
			else if (decision.owned) {
				const pixel = y * width + x;
				owned.push(pixel);
				if (!resolvePixelOwnership(mode, ordinaryResults).owned) g4Only.push(pixel);
				if (g4Runtime !== null && ownedHits > 0 && ownedHits < hits.length) {
					let centerSurfaceId: string | undefined;
					if (capped) {
						centerSurfaceId = hits[0]?.surfaceId ?? undefined;
					} else {
						const centerRay = primaryRay(
							view,
							((x + 0.5) / width) * 2 - 1,
							1 - ((y + 0.5) / height) * 2,
						);
						const centerHit = queryOpticalScene(scene, {
							kind: 'nearest',
							ray: { origin: centerRay.origin, direction: centerRay.direction, mip: 0 },
						});
						if (centerHit.status === 'hit') {
							centerSurfaceId = `${centerHit.hit.instancePath}|${centerHit.hit.materialId}`;
						}
					}
					boundaries.push([pixel, { centerSurfaceId, probes: hits, minOwnedDistance }]);
				}
			} else if (decision.deferredPartial) labels.add('mixed-resolution-conservative-ownership');
		}
	}
	return {
		owned: Int32Array.from(owned),
		g4Only: Int32Array.from(g4Only),
		boundaries,
		unresolved,
		labels: [...labels],
	};
}

/** Put the blocks of a view together, in the order of its rows. */
export function joinOwnership(blocks: readonly OwnershipBlock[]) {
	return {
		owned: blocks.flatMap((block) => [...block.owned]),
		g4Only: new Set(blocks.flatMap((block) => [...block.g4Only])),
		boundaries: new Map(blocks.flatMap((block) => block.boundaries)),
		unresolved: blocks.reduce((sum, block) => sum + block.unresolved, 0),
		labels: blocks.flatMap((block) => block.labels),
	};
}
