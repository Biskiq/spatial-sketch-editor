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

/** What one point of a pixel looks at. */
export type OwnershipProbe =
	| { readonly status: 'nothing' }
	| { readonly status: 'uncertain'; readonly reason?: string }
	| {
			readonly status: 'surface';
			readonly surfaceId: string;
			readonly materialId: string;
			readonly opaque: boolean;
			readonly distance: number;
			/** Whether it has caustic light to show. */
			readonly caustic: boolean;
	  };

export const ownershipMode = (capped: boolean) =>
	capped ? ('capped-5x5' as const) : ('native-2x2' as const);

/** Surfaces that the tile shows with or without caustic light. */
export function ordinaryOwned(
	shading: ReadonlyMap<string, SurfaceShading>,
	materialId: string,
	opaque: boolean,
): boolean {
	const sh = shading.get(materialId);
	return !opaque || (sh !== undefined && specularOwned(sh));
}

/** Decides pixel by pixel, whoever looked at them. */
export function createOwnershipCollector(
	capped: boolean,
	shading: ReadonlyMap<string, SurfaceShading>,
	g4: boolean,
) {
	const mode = ownershipMode(capped);
	const owned: number[] = [];
	const g4Only: number[] = [];
	const boundaries: [number, BoundaryPixelMeta][] = [];
	const labels = new Set<string>();
	let unresolved = 0;
	return {
		/** The probes in the order of the mode; `centre` looks through the middle of the pixel. */
		add(pixel: number, probes: Iterable<OwnershipProbe>, centre: () => OwnershipProbe): void {
			const results: OwnershipProbeResult[] = [];
			const ordinaryResults: OwnershipProbeResult[] = [];
			const hits: PixelProbeHit[] = [];
			let ownedHits = 0;
			let minOwnedDistance = Number.POSITIVE_INFINITY;
			for (const probe of probes) {
				if (probe.status !== 'surface') {
					const result = probe.status === 'uncertain' ? 'unresolved' : 'raster';
					if (probe.status === 'uncertain' && probe.reason?.startsWith('solid-'))
						labels.add(probe.reason);
					results.push(result);
					ordinaryResults.push(result);
					hits.push({
						result,
						surfaceId: null,
						distance: Number.POSITIVE_INFINITY,
						opaqueNonG4: false,
					});
					if (result === 'unresolved') break;
					continue;
				}
				const ordinary = ordinaryOwned(shading, probe.materialId, probe.opaque);
				const isOwned = ordinary || probe.caustic;
				results.push(isOwned ? 'owned' : 'raster');
				ordinaryResults.push(ordinary ? 'owned' : 'raster');
				if (isOwned) {
					ownedHits++;
					minOwnedDistance = Math.min(minOwnedDistance, probe.distance);
				}
				hits.push({
					result: isOwned ? 'owned' : 'raster',
					surfaceId: probe.surfaceId,
					distance: probe.distance,
					opaqueNonG4: !isOwned && probe.opaque,
				});
			}
			const decision = resolvePixelOwnership(mode, results);
			for (const label of decision.labels) labels.add(label);
			if (decision.unresolved) unresolved++;
			else if (decision.owned) {
				owned.push(pixel);
				if (!resolvePixelOwnership(mode, ordinaryResults).owned) g4Only.push(pixel);
				if (g4 && ownedHits > 0 && ownedHits < hits.length) {
					const middle = centre();
					const centerSurfaceId = middle.status === 'surface' ? middle.surfaceId : undefined;
					boundaries.push([pixel, { centerSurfaceId, probes: hits, minOwnedDistance }]);
				}
			} else if (decision.deferredPartial) labels.add('mixed-resolution-conservative-ownership');
		},
		/** The same for a pixel that looks at owned surfaces only. */
		addWhole(pixel: number, onlyCaustic: boolean): void {
			owned.push(pixel);
			if (onlyCaustic) g4Only.push(pixel);
		},
		block: (): OwnershipBlock => ({
			owned: Int32Array.from(owned),
			g4Only: Int32Array.from(g4Only),
			boundaries,
			unresolved,
			labels: [...labels],
		}),
	};
}

/** Settle the pixels of some rows. */
export function* ownershipSteps(
	scene: OpticalScene,
	{ view, width, height, capped }: OwnershipView,
	shading: ReadonlyMap<string, SurfaceShading>,
	g4Runtime: CausticTraceRuntime | null,
	fromRow: number,
	toRow: number,
): Generator<void, OwnershipBlock, void> {
	const collector = createOwnershipCollector(capped, shading, g4Runtime !== null);
	const points = OWNERSHIP_PROBES[ownershipMode(capped)];
	const look = (x: number, y: number, ox: number, oy: number): OwnershipProbe => {
		const { origin, direction } = primaryRay(
			view,
			((x + ox) / width) * 2 - 1,
			1 - ((y + oy) / height) * 2,
		);
		const r = queryOpticalScene(scene, { kind: 'nearest', ray: { origin, direction, mip: 0 } });
		if (r.status === 'uncertain') return { status: 'uncertain', reason: r.reason };
		if (r.status !== 'hit') return { status: 'nothing' };
		return {
			status: 'surface',
			surfaceId: `${r.hit.instancePath}|${r.hit.materialId}`,
			materialId: r.hit.materialId,
			opaque: r.hit.mediumInterface.kind === 'opaque',
			distance: r.hit.distance,
			caustic:
				g4Runtime !== null &&
				(g4Runtime.provider.query(r.hit).ok || uReceiverTransportAvailable(g4Runtime, r.hit)),
		};
	};
	function* probesOf(x: number, y: number) {
		for (const [ox, oy] of points) yield look(x, y, ox, oy);
	}
	for (let y = fromRow; y < toRow; y++)
		for (let x = 0; x < width; x++) {
			if (x % STEP_PIXELS === 0) yield;
			collector.add(y * width + x, probesOf(x, y), () => look(x, y, 0.5, 0.5));
		}
	return collector.block();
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
