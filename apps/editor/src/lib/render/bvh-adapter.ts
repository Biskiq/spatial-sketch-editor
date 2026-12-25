// BV1 · isolated adapter for the pinned optical BVH dependency.
//
// This is the only module allowed to import `biskiq-optics-bvh`
// (`tests/lib/render/optics-bvh-boundary.arch.case.ts`). Callers receive the
// narrow functions and plain records below; library classes are not
// re-exported. The WebGPU subpath is loaded lazily so the GPU adapter stays out
// of WebGL2 and ordinary startup.

import { estimateMemoryInBytes, MeshBVH, ObjectBVH, REVISION, SAH } from 'biskiq-optics-bvh';
import {
	Box3,
	BufferAttribute,
	BufferGeometry,
	Mesh,
	Sphere,
	type Matrix4,
	type Triangle,
} from 'three';
import { slabReach } from './optics/bounds';

/** The revision reported by the installed optics package, not a copied literal. */
export const OPTICS_BVH_REVISION: string = REVISION;

export interface OpticalMeshBVHOptions {
	targetLeafSize?: number;
	/** Upstream build depth cap (default 40). Deeper trees are refused at install. */
	maxDepth?: number;
}

const DEFAULT_TARGET_LEAF_SIZE = 8;

/**
 * Build a worker-local optical `MeshBVH`. The tree is always indirect so it
 * keeps original triangle indices; a non-identity index permutation must not
 * be re-resolved.
 */
export function buildOpticalMeshBVH(
	geometry: BufferGeometry,
	options: OpticalMeshBVHOptions = {},
): MeshBVH {
	return new MeshBVH(geometry, {
		indirect: true,
		targetLeafSize: options.targetLeafSize ?? DEFAULT_TARGET_LEAF_SIZE,
		...(options.maxDepth === undefined ? {} : { maxDepth: options.maxDepth }),
	});
}

/**
 * S1 · the traversal-slot → original-triangle order of one indirect optical
 * tree, resolved exactly once per slot through the library's public resolver.
 * A packed hit's `indices.w` is a slot; the side table reads this order and
 * must never resolve a second time (that corrupts any non-identity order).
 */
export function opticalBvhSlotOrder(bvh: MeshBVH, triangleCount: number): Uint32Array {
	const order = new Uint32Array(triangleCount);
	for (let slot = 0; slot < triangleCount; slot += 1) order[slot] = bvh.resolveTriangleIndex(slot);
	return order;
}

/** CPU callbacks report the original primitive index directly. */
export function opticalTriangleCast(
	tree: MeshBVH,
	entry: (box: Box3) => number,
	intersects: (box: Box3) => boolean,
	triangle: (value: Triangle, index: number) => boolean,
): void {
	tree.shapecast({
		boundsTraverseOrder: entry,
		intersectsBounds: intersects,
		intersectsTriangle: triangle,
	});
}

export type OpticalTree = MeshBVH;

/**
 * Where the parts of one node are in `opticalTreeArrays`, counted from the node: its box in
 * `box`, the first slot of a leaf or the way to the second child in `words`, the rest in `halves`
 * from twice the node. The first child is the next node.
 */
export const OPTICAL_TREE_NODE = {
	stride: 8,
	second: 6,
	count: 14,
	leaf: 15,
	isLeaf: 0xffff,
} as const;

export type OpticalTreeArrays = {
	readonly roots: readonly {
		readonly box: Float32Array;
		readonly words: Uint32Array;
		readonly halves: Uint16Array;
	}[];
	/** Triangle in each slot of the leaves. */
	readonly order: ArrayLike<number>;
	readonly index: ArrayLike<number>;
	readonly position: ArrayLike<number>;
	/** Largest distance from zero of any coordinate of a box. */
	readonly reach: number;
};

const treeArrays = new WeakMap<MeshBVH, OpticalTreeArrays>();

/** The memory of an indexed, indirect tree over plain positions, for a walk without callbacks. */
export function opticalTreeArrays(tree: MeshBVH): OpticalTreeArrays {
	let arrays = treeArrays.get(tree);
	if (arrays) return arrays;
	const { roots, index, indirectBuffer } = MeshBVH.serialize(tree, { cloneBuffers: false });
	const position = tree.geometry.getAttribute('position');
	if (!index || !indirectBuffer || !(position instanceof BufferAttribute))
		throw new Error('optical-tree-layout');
	arrays = {
		roots: roots.map((root) => ({
			box: new Float32Array(root),
			words: new Uint32Array(root),
			halves: new Uint16Array(root),
		})),
		order: indirectBuffer,
		index,
		position: position.array,
		reach: Math.max(
			...roots.map((root) => slabReach(new Float32Array(root), OPTICAL_TREE_NODE.stride)),
		),
	};
	treeArrays.set(tree, arrays);
	return arrays;
}

/**
 * G3 · every triangle pair of two optical trees whose bounds overlap, with the
 * second tree's triangles in the first tree's local frame. `visit` returns true
 * to stop. Triangles are pooled: copy what must outlive the call.
 */
export function opticalTreePairs(
	first: MeshBVH,
	second: MeshBVH,
	secondToFirst: Matrix4,
	visit: (a: Triangle, b: Triangle, faceA: number, faceB: number) => boolean,
): boolean {
	return first.bvhcast(second, secondToFirst, {
		intersectsTriangles: (a, b, faceA, faceB) => visit(a, b, faceA, faceB),
	});
}

export function opticalTreeBytes(tree: MeshBVH) {
	const { roots, indirectBuffer } = MeshBVH.serialize(tree, { cloneBuffers: false });
	return roots.reduce((sum, root) => sum + root.byteLength, indirectBuffer?.byteLength ?? 0);
}

/** Snapshot-only proxies for the ObjectBVH comparison. Its public refit visits all nodes. */
export function opticalObjectIndex(entries: readonly { path: string; bounds: Box3 }[]) {
	const proxies = new Map<string, Mesh>();
	const paths = new Map<Mesh, string>();
	// ObjectBVH stores Float32 bounds, and its full refit writes extrema directly.
	const pad = (box: Box3) =>
		box.expandByScalar(
			4 *
				2 ** -23 *
				Math.max(1, ...box.min.toArray().map(Math.abs), ...box.max.toArray().map(Math.abs)),
		);
	for (const { path, bounds } of entries) {
		const geometry = new BufferGeometry();
		geometry.boundingBox = pad(bounds.clone());
		geometry.boundingSphere = bounds.getBoundingSphere(new Sphere());
		const proxy = new Mesh(geometry);
		proxy.visible = false; // optical broad phase is independent of authoring visibility
		proxies.set(path, proxy);
		paths.set(proxy, path);
	}
	const tree = new ObjectBVH([...proxies.values()], { strategy: SAH, includeInstances: false });
	let nodes = 0;
	tree.traverse(() => {
		nodes += 1;
	});
	return {
		nodes,
		bytes: estimateMemoryInBytes(tree),
		refit(changed: readonly { path: string; bounds: Box3 }[]) {
			for (const { path, bounds } of changed) {
				const geometry = proxies.get(path)!.geometry;
				pad(geometry.boundingBox!.copy(bounds));
				bounds.getBoundingSphere(geometry.boundingSphere!);
			}
			tree.refit();
			return nodes;
		},
		cast(intersects: (box: Box3) => boolean, visit: (path: string) => boolean) {
			tree.shapecast({
				intersectsBounds: intersects,
				intersectsObject: (object) => visit(paths.get(object as Mesh)!),
			});
		},
	};
}

type OpticsWebgpu = typeof import('biskiq-optics-bvh/webgpu');
type ComputeData = InstanceType<OpticsWebgpu['BVHComputeData']>;
type ComputeDataObjects = ConstructorParameters<OpticsWebgpu['BVHComputeData']>[0];
type ComputeDataOptions = ConstructorParameters<OpticsWebgpu['BVHComputeData']>[1];

let webgpu: Promise<OpticsWebgpu> | null = null;

/** Load the generation-local WebGPU module once. */
export function loadOpticsBvhWebgpu(): Promise<OpticsWebgpu> {
	webgpu ??= import('biskiq-optics-bvh/webgpu');
	return webgpu;
}

/**
 * Construct `BVHComputeData` over disposable snapshot meshes. It is not usable
 * until {@link installOpticalBvhComputeData} reports `installed`.
 */
export async function createOpticalBvhComputeData(
	meshes: ComputeDataObjects,
	options?: ComputeDataOptions,
): Promise<ComputeData> {
	const { BVHComputeData } = await loadOpticsBvhWebgpu();
	return new BVHComputeData(meshes, options);
}

/**
 * Bytes and counts of one packed optical BVH, measured from the storage arrays
 * `update()` produced, before any dispatch uploads them.
 */
export interface OpticalBvhPackedLayout {
	geometryBytes: number;
	nodesBytes: number;
	objectsBytes: number;
	primitiveCount: number;
	nodeCount: number;
}

export interface OpticalBvhDeviceLimits {
	maxBufferSize: number;
	maxStorageBufferBindingSize: number;
}

export interface OpticalBvhGenerationBudget {
	maxPrimitives: number;
	maxNodes: number;
}

/** Size of one packed GPU node in 0.10.1 (`GPU_BYTES_PER_NODE`, packBVHBufferUtils). */
const PACKED_NODE_BYTES = 64;

interface StorageNode {
	value?: { array: { byteLength: number }; dispose(): void } | null;
}

function storageAttribute(data: ComputeData, key: 'geometry' | 'nodes' | 'objects') {
	return (data.storage as unknown as Record<string, StorageNode>)[key].value ?? null;
}

/** Measure the layout `update()` packed. */
export function measureOpticalBvhLayout(data: ComputeData): OpticalBvhPackedLayout {
	const bytes = (key: 'geometry' | 'nodes' | 'objects') =>
		storageAttribute(data, key)?.array.byteLength ?? 0;
	const nodesBytes = bytes('nodes');
	if (nodesBytes % PACKED_NODE_BYTES !== 0) {
		throw new Error(
			`Optical BVH node buffer (${nodesBytes} bytes) is not a whole number of ${PACKED_NODE_BYTES}-byte nodes.`,
		);
	}
	return {
		geometryBytes: bytes('geometry'),
		nodesBytes,
		objectsBytes: bytes('objects'),
		primitiveCount: data.getAllObjectInfo().reduce((total, info) => total + info.primitiveCount, 0),
		nodeCount: nodesBytes / PACKED_NODE_BYTES,
	};
}

/**
 * Return why a packed optical BVH cannot be installed, or null when it fits.
 * Checks each storage buffer against the device limits and the build counts
 * against the generation budget.
 */
export function getOpticalBvhRefusal(
	layout: OpticalBvhPackedLayout,
	limits: OpticalBvhDeviceLimits,
	budget: OpticalBvhGenerationBudget,
): string | null {
	const buffers: Array<[string, number]> = [
		['geometry', layout.geometryBytes],
		['nodes', layout.nodesBytes],
		['objects', layout.objectsBytes],
	];
	for (const [name, bytes] of buffers) {
		if (!Number.isFinite(bytes) || bytes <= 0) {
			return `Optical BVH ${name} buffer size (${bytes}) is not a measured byte count.`;
		}
		if (bytes > limits.maxBufferSize) {
			return `Optical BVH ${name} buffer (${bytes} bytes) exceeds maxBufferSize (${limits.maxBufferSize}).`;
		}
		if (bytes > limits.maxStorageBufferBindingSize) {
			return `Optical BVH ${name} buffer (${bytes} bytes) exceeds maxStorageBufferBindingSize (${limits.maxStorageBufferBindingSize}).`;
		}
	}
	if (layout.primitiveCount > budget.maxPrimitives) {
		return `Optical BVH primitive count (${layout.primitiveCount}) exceeds the generation budget (${budget.maxPrimitives}).`;
	}
	if (layout.nodeCount > budget.maxNodes) {
		return `Optical BVH node count (${layout.nodeCount}) exceeds the generation budget (${budget.maxNodes}).`;
	}
	return null;
}

/** Latest install call per compute data; only that call may report `installed`. */
const installTokens = new WeakMap<ComputeData, number>();

export type OpticalBvhInstall =
	| { status: 'installed'; layout: OpticalBvhPackedLayout }
	| { status: 'superseded' }
	| { status: 'refused'; reason: string; layout: OpticalBvhPackedLayout | null };

/**
 * Pack the current snapshot and admit it for dispatch.
 *
 * - `superseded`: a later install or `dispose()` replaced this call; it wrote
 *   nothing and the latest call owns the storage. Pack only through this
 *   function so the latest call is known.
 * - `refused`: the build overran the traversal stack or the packed layout
 *   exceeds a device limit or the generation budget. The compute data is
 *   disposed and must be discarded; nothing it packed may be dispatched.
 * - `installed`: the packed storage fits and may be dispatched.
 */
export async function installOpticalBvhComputeData(
	data: ComputeData,
	limits: OpticalBvhDeviceLimits,
	budget: OpticalBvhGenerationBudget,
): Promise<OpticalBvhInstall> {
	const token = (installTokens.get(data) ?? 0) + 1;
	installTokens.set(data, token);
	const before = storageAttribute(data, 'geometry');
	try {
		await data.update();
	} catch (error) {
		if (installTokens.get(data) !== token) return { status: 'superseded' };
		data.dispose();
		return {
			status: 'refused',
			reason: error instanceof Error ? error.message : String(error),
			layout: null,
		};
	}
	// A later install owns the storage, or dispose() dropped this write.
	if (installTokens.get(data) !== token || storageAttribute(data, 'geometry') === before) {
		return { status: 'superseded' };
	}
	const layout = measureOpticalBvhLayout(data);
	const reason = getOpticalBvhRefusal(layout, limits, budget);
	if (reason !== null) {
		data.dispose();
		return { status: 'refused', reason, layout };
	}
	return { status: 'installed', layout };
}
