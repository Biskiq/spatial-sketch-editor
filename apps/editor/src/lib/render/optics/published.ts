/**
 * V1 · read-only publication views and frozen metadata for installed scene
 * generations. Installed geometry buffers remain V1-owned capture data.
 */
import type { BuiltOccurrence } from './scene';
import type { OccurrenceTree } from './tlas';

const readonlyMapViews = new WeakMap<Map<unknown, unknown>, ReadonlyMap<unknown, unknown>>();
const publishedTreeViews = new WeakMap<OccurrenceTree, OccurrenceTreeView>();
const frozenObjects = new WeakSet<object>();
const frozenMeshes = new WeakSet<BuiltOccurrence['mesh']>();

/** A frozen read-only view with no mutation methods over a scene-owned Map. */
export function readonlyMapView<K, V>(map: Map<K, V>): ReadonlyMap<K, V> {
	const existing = readonlyMapViews.get(map);
	if (existing) return existing as ReadonlyMap<K, V>;
	const view: ReadonlyMap<K, V> = Object.freeze({
		get size() {
			return map.size;
		},
		get: (key: K) => map.get(key),
		has: (key: K) => map.has(key),
		entries: () => map.entries(),
		keys: () => map.keys(),
		values: () => map.values(),
		forEach: (callback: (value: V, key: K, map: ReadonlyMap<K, V>) => void, thisArg?: unknown) => {
			map.forEach((value, key) => {
				callback.call(thisArg, value, key, view);
			});
		},
		[Symbol.iterator]: () => map.entries(),
	});
	readonlyMapViews.set(map, view as ReadonlyMap<unknown, unknown>);
	return view;
}

export type OccurrenceTreeView = Pick<
	OccurrenceTree,
	'nodes' | 'numericBytes' | 'cost' | 'baseline' | 'cast'
>;

/** A frozen query-only view of one installed occurrence index (no refit). */
export function publishedOccurrenceTree(tree: OccurrenceTree): OccurrenceTreeView {
	const existing = publishedTreeViews.get(tree);
	if (existing) return existing;
	const view = Object.freeze({
		nodes: tree.nodes,
		numericBytes: tree.numericBytes,
		cost: () => tree.cost(),
		baseline: tree.baseline,
		cast: tree.cast,
	});
	publishedTreeViews.set(tree, view);
	return view;
}

function freezePlainData(value: unknown): void {
	if (value === null || typeof value !== 'object' || frozenObjects.has(value)) return;
	if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return;
	frozenObjects.add(value);
	if (!Object.isFrozen(value)) Object.freeze(value);
	if (Array.isArray(value)) {
		for (const entry of value) freezePlainData(entry);
		return;
	}
	for (const key of Object.keys(value)) {
		const descriptor = Object.getOwnPropertyDescriptor(value, key);
		if (descriptor && 'value' in descriptor) freezePlainData(descriptor.value);
	}
}

function freezeMeshIdentity(mesh: BuiltOccurrence['mesh']): void {
	if (frozenMeshes.has(mesh)) return;
	frozenMeshes.add(mesh);
	Object.freeze(mesh.ranges);
	for (const range of mesh.ranges) {
		freezePlainData(range.range);
		freezePlainData(range.primitive);
		Object.freeze(range);
	}
	freezePlainData(mesh.data);
	freezePlainData(mesh.bounds);
	Object.freeze(mesh);
}

/** Freeze one published occurrence wrapper and all ownership metadata it exposes. */
export function freezePublishedOccurrence(occurrence: BuiltOccurrence): void {
	freezePlainData(occurrence.record);
	freezePlainData(occurrence.world);
	freezePlainData(occurrence.inverse);
	freezePlainData(occurrence.bounds);
	if (occurrence.previousBounds) freezePlainData(occurrence.previousBounds);
	freezePlainData(occurrence.normal);
	freezePlainData(occurrence.materials);
	freezePlainData(occurrence.solid);
	freezeMeshIdentity(occurrence.mesh);
	Object.freeze(occurrence);
}
