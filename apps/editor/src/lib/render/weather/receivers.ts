/**
 * Receiver-relative E2 reflections. Under a geographic cloud layer the exterior
 * specular field depends on where the reflecting surface stands: a reflected
 * cloud, its gaps and its shadowed ground belong to the receiver's footprint.
 * The camera position never enters a reflection product; the background alone
 * is evaluated at the viewer.
 *
 * Receivers quantize to the 32 m horizontal / 4 m vertical footprint the cloud
 * miss cache uses. A footprint claims residency only while a reflecting
 * material subscribes, so surfaces that never reflect hold no cell. At most
 * `MAX_RECEIVER_CELLS` prefiltered fields are resident; an unsubscribed cell
 * yields its slot, otherwise a further receiver reuses the nearest resident
 * cell, and that coalescing is counted rather than hidden.
 */
import type { WebGPURenderer } from 'three/webgpu';
import type { SceneSkySource } from '@portfolio/project-model/units';
import { worldReflectionRequest } from '../materials/world-reflection-pmrem';
import { createReflectionStore, type ReflectionBinding } from '../resources/reflection-store';
import { worldReflectionSources, type ReflectionAnchor } from '../world-reflection';

export const WEATHER_FOOTPRINT = [32, 4, 32] as const;
export const MAX_RECEIVER_CELLS = 4;

export function receiverCell(point: ReflectionAnchor): ReflectionAnchor {
	const snap = (i: 0 | 1 | 2) =>
		WEATHER_FOOTPRINT[i] * Math.round(point[i] / WEATHER_FOOTPRINT[i]) + 0;
	return [snap(0), snap(1), snap(2)];
}

export type ReceiverReflectionStats = {
	readonly cells: readonly ReflectionAnchor[];
	/** Receivers bound to the nearest resident cell instead of their own, monotone. */
	readonly coalesced: number;
	/** Cells withdrawn because no subscribed receiver held them, monotone. */
	readonly evicted: number;
};

type Handle = ReturnType<ReturnType<typeof createReflectionStore>['createHandle']>;
type Cell = {
	readonly origin: ReflectionAnchor;
	readonly handle: Handle;
	users: number;
	sourceKey: string | null;
};
/** One footprint's binding. It claims residency only while a receiver subscribes. */
type Claim = { readonly binding: ReflectionBinding; subscribers: number; cell: Cell | null };
let claimIds = 0;

export function receiverReflections(options: {
	readonly sky: () => SceneSkySource | null;
	readonly renderer: () => WebGPURenderer | null;
	readonly onInstall: () => void;
}) {
	const store = createReflectionStore(options.onInstall, MAX_RECEIVER_CELLS);
	const cells = new Map<string, Cell>();
	const claims = new Map<string, Claim>();
	let coalesced = 0;
	let evicted = 0;

	function request(cell: Cell) {
		const sky = options.sky();
		const renderer = options.renderer();
		const source =
			sky === null
				? null
				: (worldReflectionSources(sky, undefined, {
						allowSyncGeographic: false,
						origin: cell.origin,
					})?.exterior ?? null);
		const key = renderer === null || source === null ? null : source.key;
		if (key === cell.sourceKey) return;
		cell.sourceKey = key;
		cell.handle.request(
			renderer === null || source === null
				? null
				: worldReflectionRequest(renderer, source, JSON.stringify(sky)),
		);
	}

	function release(key: string) {
		cells.get(key)?.handle.release();
		cells.delete(key);
	}

	function nearest(origin: ReflectionAnchor): Cell {
		let best: Cell | undefined;
		let distance = Infinity;
		for (const cell of cells.values()) {
			const d = Math.hypot(
				cell.origin[0] - origin[0],
				cell.origin[1] - origin[1],
				cell.origin[2] - origin[2],
			);
			if (d < distance) [distance, best] = [d, cell];
		}
		return best!;
	}

	/** Resident cell for a subscribed footprint: own, a freed slot, or the nearest (counted). */
	function acquire(origin: ReflectionAnchor): Cell {
		const key = origin.join(',');
		let cell = cells.get(key);
		if (cell === undefined && cells.size >= MAX_RECEIVER_CELLS) {
			const idle = [...cells].find(([, c]) => c.users === 0);
			if (idle === undefined) {
				coalesced += 1;
				cell = nearest(origin);
			} else {
				release(idle[0]);
				evicted += 1;
			}
		}
		if (cell === undefined) {
			cell = { origin, handle: store.createHandle('analytic'), users: 0, sourceKey: null };
			cells.set(key, cell);
			request(cell);
		}
		cell.users += 1;
		return cell;
	}

	return {
		/** The prefiltered exterior field evaluated at this receiver's footprint. */
		bindingAt(anchor: ReflectionAnchor): ReflectionBinding {
			const origin = receiverCell(anchor);
			const key = origin.join(',');
			const existing = claims.get(key);
			if (existing) return existing.binding;
			const claim: Claim = {
				subscribers: 0,
				cell: null,
				binding: {
					id: -++claimIds,
					kind: 'analytic',
					subscribe(update) {
						claims.set(key, claim);
						claim.subscribers += 1;
						claim.cell ??= acquire(origin);
						const off = claim.cell.handle.binding.subscribe(update);
						let live = true;
						return () => {
							if (!live) return;
							live = false;
							off();
							claim.subscribers -= 1;
							if (claim.subscribers === 0 && claim.cell) {
								claim.cell.users -= 1;
								claim.cell = null;
								claims.delete(key);
							}
						};
					},
				},
			};
			claims.set(key, claim);
			return claim.binding;
		},
		/** A changed accepted sky or arrived product re-evaluates resident cells in place. */
		refresh() {
			for (const cell of cells.values()) request(cell);
		},
		/** Receivers may have moved; true when bound receivers must re-resolve. */
		regenerate(): boolean {
			return claims.size > 0;
		},
		clear() {
			for (const key of [...cells.keys()]) release(key);
			for (const claim of claims.values()) claim.cell = null;
			claims.clear();
		},
		settled: store.settled,
		stats(): ReceiverReflectionStats & ReturnType<typeof store.stats> {
			return {
				...store.stats(),
				cells: [...cells.values()].map((cell) => cell.origin),
				coalesced,
				evicted,
			};
		},
		dispose() {
			cells.clear();
			claims.clear();
			store.dispose();
		},
	};
}
