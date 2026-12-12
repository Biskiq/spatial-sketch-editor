/**
 * Receiver-relative E2 reflections. Under a geographic cloud layer the exterior
 * specular field depends on where the reflecting surface stands: a reflected
 * cloud, its gaps and its shadowed ground belong to the receiver's footprint.
 * The camera position never enters a reflection product; the background alone
 * is evaluated at the viewer.
 *
 * Receivers quantize to the 32 m horizontal / 4 m vertical footprint the cloud
 * miss cache uses. At most `MAX_RECEIVER_CELLS` prefiltered fields are
 * resident; a further receiver reuses the nearest resident cell, and that
 * coalescing is counted rather than hidden.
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
	/** Cells withdrawn because no current receiver named them, monotone. */
	readonly evicted: number;
};

type Handle = ReturnType<ReturnType<typeof createReflectionStore>['createHandle']>;
type Cell = {
	readonly origin: ReflectionAnchor;
	readonly handle: Handle;
	generation: number;
	sourceKey: string | null;
};

export function receiverReflections(options: {
	readonly sky: () => SceneSkySource | null;
	readonly renderer: () => WebGPURenderer | null;
	readonly onInstall: () => void;
}) {
	const store = createReflectionStore(options.onInstall, MAX_RECEIVER_CELLS);
	const cells = new Map<string, Cell>();
	let generation = 0;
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

	return {
		/** The prefiltered exterior field evaluated at this receiver's footprint. */
		bindingAt(anchor: ReflectionAnchor): ReflectionBinding {
			const origin = receiverCell(anchor);
			const key = origin.join(',');
			const hit = cells.get(key);
			if (hit) {
				hit.generation = generation;
				return hit.handle.binding;
			}
			if (cells.size >= MAX_RECEIVER_CELLS) {
				const stale = [...cells].find(([, cell]) => cell.generation < generation);
				if (stale === undefined) {
					coalesced += 1;
					const near = nearest(origin);
					near.generation = generation;
					return near.handle.binding;
				}
				release(stale[0]);
				evicted += 1;
			}
			const cell: Cell = {
				origin,
				handle: store.createHandle('analytic'),
				generation,
				sourceKey: null,
			};
			cells.set(key, cell);
			request(cell);
			return cell.handle.binding;
		},
		/** A changed accepted sky or arrived product re-evaluates resident cells in place. */
		refresh() {
			for (const cell of cells.values()) request(cell);
		},
		/**
		 * Receivers may have moved. Resident cells stay bound until a current
		 * receiver needs the room; true when receivers must re-resolve.
		 */
		regenerate(): boolean {
			generation += 1;
			return cells.size > 0;
		},
		clear() {
			for (const key of [...cells.keys()]) release(key);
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
			store.dispose();
		},
	};
}
