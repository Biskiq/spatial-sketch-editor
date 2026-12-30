/**
 * WS8 · the optical scene as the GPU view reads it.
 *
 * Two levels, like V1's own index: a tree over world boxes, and below it the very trees V1 built
 * for its meshes, so nothing is built twice and an object that repeats is stored once. An entry is
 * one material range of one occurrence. Exact spheres and cylinders stay exact.
 */
import { after, boxBy, placeBy, turnBy, type Way } from './way';
import { OPTICAL_TREE_NODE, opticalTreeArrays, type OpticalTree } from '../bvh-adapter';
import type { BuiltOccurrence, OpticalScene } from '../optics/scene';
import type { OpticalMaterial } from '../optics/types';
import { byteDirections } from '../transport/pixel-sampler';
import { buildBoxTree, LEAF, NODE_WORDS, writeChild, writeNoChild } from './box-tree';

/** 32-bit words of one entry, and of one triangle: corners, each with a spare word. */
export const ENTRY_WORDS = 36;
export const TRIANGLE_WORDS = 12;
/** Smooth parts an exact surface may have. */
export const EXACT_PARTS = 3;
/** An entry whose shading normal is the geometric one, or that has no patches. */
export const NONE = 0xffffffff;
/** Bits of an entry's flags, above the two bits of the side it is drawn from. */
export const ENTRY_FLAG = {
	blocksBoth: 1 << 2,
	sheet: 1 << 3,
	dielectric: 1 << 4,
	unsupported: 1 << 5,
	sphere: 1 << 6,
	cylinder: 1 << 7,
} as const;

/** Most triangles one leaf of a tree may name, and most of all together. */
const LEAF_MOST = 0x7f;
const TRIANGLES_MOST = 0xffffff;

export type PackedEntry = {
	readonly path: string;
	readonly occurrence: BuiltOccurrence;
	readonly range: number;
	readonly material: OpticalMaterial;
	/** Its triangles are `first … first + count` of the pack. */
	readonly first: number;
	readonly count: number;
};

export type PackedScene = {
	/** Upper tree, lower trees, entries, triangles, normals, and the directions that the view draws from. */
	readonly geometry: Uint32Array;
	/** Where each part begins, in groups of four words. */
	readonly at: {
		readonly nodes: number;
		readonly entries: number;
		readonly triangles: number;
		readonly normals: number;
		readonly directions: number;
	};
	readonly entries: readonly PackedEntry[];
	/** Occurrence paths in V1's order, by the number an entry gives. */
	readonly paths: readonly string[];
	/** Materials, by the number an entry gives. */
	readonly materials: readonly OpticalMaterial[];
	/** Face of the source mesh in each triangle slot. */
	readonly sourceTriangles: Uint32Array;
	/** Least and greatest corner of each entry in the World. */
	readonly boxes: Float64Array;
};

type PackedTree = { root: number; first: number; count: number; normals: number };

/** Why the GPU cannot trace this scene, or `null`. */
export function sceneRefusal(scene: OpticalScene): string | null {
	for (const occurrence of scene.occurrences.values())
		for (const { range } of occurrence.mesh.ranges)
			if (occurrence.materials[range.materialIndex]?.coverage) return 'coverage';
	return scene.unqualified.length ? 'unqualified-participants' : null;
}

/** The pack of each scene as it stands since its last update. */
const PACKS = new WeakMap<OpticalScene, { readonly epoch: object; readonly packed: PackedScene }>();

/**
 * The scene for the GPU, packed once for all who read it: nobody may write to it. Updates of a scene
 * give it a new epoch, and its pack is made anew.
 */
export function packScene(scene: OpticalScene): PackedScene {
	const epoch = scene.epoch();
	const known = PACKS.get(scene);
	if (epoch && known?.epoch === epoch) return known.packed;
	const packed = packAnew(scene);
	if (epoch) PACKS.set(scene, { epoch, packed });
	return packed;
}

function packAnew(scene: OpticalScene): PackedScene {
	const paths = [...scene.occurrences.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
	const nodeParts: Uint32Array[] = [];
	const trianglePart: number[][] = [];
	const normalPart: number[][] = [];
	const sources: number[] = [];
	const trees = new Map<OpticalTree, Map<object, PackedTree>>();
	const materials: OpticalMaterial[] = [];
	const materialAt = new Map<OpticalMaterial, number>();
	const entries: (PackedEntry & { tree: PackedTree | null; occurrenceAt: number })[] = [];
	let nodes = 0;
	let triangles = 0;
	let normals = 0;

	const packTree = (occurrence: BuiltOccurrence, rangeAt: number): PackedTree => {
		const { primitive, tree } = occurrence.mesh.ranges[rangeAt]!;
		const { data } = occurrence.mesh;
		const known = trees.get(tree)?.get(data);
		if (known) return known;
		const { roots, order, index, position } = opticalTreeArrays(tree);
		const first = triangles;
		const slots = order.length;
		if (first + slots > TRIANGLES_MOST) throw new RangeError('gpu-triangle-budget');
		const floats = new Float32Array(slots * TRIANGLE_WORDS);
		for (let slot = 0; slot < slots; slot++)
			for (let corner = 0; corner < 3; corner++) {
				const vertex = index[3 * order[slot]! + corner]!;
				for (let k = 0; k < 3; k++)
					floats[slot * TRIANGLE_WORDS + 4 * corner + k] = position[3 * vertex + k]!;
			}
		const words = new Uint32Array(floats.buffer);
		for (let slot = 0; slot < slots; slot++) {
			const source = primitive.sourceTriangle[order[slot]!]!;
			words[slot * TRIANGLE_WORDS + 3] = source;
			sources.push(source);
		}
		trianglePart.push(words as unknown as number[]);
		triangles += slots;
		const smooth = smoothNormals(occurrence, order, primitive.indices);
		const normalAt = smooth ? normals : NONE;
		if (smooth) {
			normalPart.push(new Uint32Array(smooth.buffer) as unknown as number[]);
			normals += slots;
		}
		const packed = {
			root: packNodes(roots, first),
			first,
			count: slots,
			normals: normalAt,
		};
		const byMesh = trees.get(tree) ?? new Map<object, PackedTree>();
		trees.set(tree, byMesh.set(data, packed));
		return packed;
	};

	/** V1's nodes carry their own box; here a node carries those of its children. */
	const packNodes = (
		roots: ReturnType<typeof opticalTreeArrays>['roots'],
		firstTriangle: number,
	): number => {
		if (roots.length !== 1) throw new Error('gpu-tree-roots');
		const { box, words, halves } = roots[0]!;
		const { stride, second, count, leaf, isLeaf } = OPTICAL_TREE_NODE;
		const isLeafAt = (node: number) => halves[2 * node + leaf] === isLeaf;
		const out: { node: number; children: [number, number] }[] = [];
		const refOf = (node: number): number => {
			if (!isLeafAt(node)) return visit(node);
			const most = halves[2 * node + count]!;
			if (most > LEAF_MOST) throw new RangeError('gpu-leaf-size');
			return (LEAF | (most << 24) | (firstTriangle + words[node + second]!)) >>> 0;
		};
		const base = nodes;
		const visit = (node: number): number => {
			const at = out.push({ node, children: [0, 0] }) - 1;
			const left = node + stride;
			const right = node + words[node + second]! * stride;
			out[at]!.children = [refOf(left), refOf(right)];
			return base + at;
		};
		if (isLeafAt(0)) {
			const single = new Uint32Array(NODE_WORDS);
			writeChild(single, 0, 0, box, 0, refOf(0));
			writeNoChild(single, 0, 1);
			nodeParts.push(single);
			nodes += 1;
			return base;
		}
		visit(0);
		const packed = new Uint32Array(out.length * NODE_WORDS);
		out.forEach(({ node, children }, at) => {
			writeChild(packed, at, 0, box, node + stride, children[0]);
			writeChild(packed, at, 1, box, node + words[node + second]! * stride, children[1]);
		});
		nodeParts.push(packed);
		nodes += out.length;
		return base;
	};

	paths.forEach((path, occurrenceAt) => {
		const occurrence = scene.occurrences.get(path)!;
		occurrence.mesh.ranges.forEach(({ range }, rangeAt) => {
			const material = occurrence.materials[range.materialIndex];
			if (!material) return;
			if (!materialAt.has(material)) materialAt.set(material, materials.push(material) - 1);
			const tree = occurrence.exact ? null : packTree(occurrence, rangeAt);
			entries.push({
				path,
				occurrence,
				range: rangeAt,
				material,
				first: tree?.first ?? 0,
				count: tree?.count ?? 0,
				tree,
				occurrenceAt,
			});
		});
	});

	const boxes = new Float64Array(entries.length * 6);
	entries.forEach(({ occurrence: { bounds } }, i) => {
		bounds.min.toArray(boxes, 6 * i);
		bounds.max.toArray(boxes, 6 * i + 3);
	});
	const upper = buildBoxTree(boxes);
	const upperNodes = upper.length / NODE_WORDS;
	const entryAt = (upperNodes + nodes) * NODE_WORDS;
	const triangleAt = entryAt + entries.length * ENTRY_WORDS;
	const normalAt = triangleAt + triangles * TRIANGLE_WORDS;
	const directionsAt = normalAt + normals * TRIANGLE_WORDS;
	const geometry = new Uint32Array(directionsAt + byteDirections.length);
	geometry.set(byteDirections, directionsAt);
	geometry.set(upper, 0);
	let cursor = upper.length;
	for (const part of nodeParts) {
		for (let o = 3; o < part.length; o += 8) if (part[o]! < LEAF) part[o]! += upperNodes;
		geometry.set(part, cursor);
		cursor += part.length;
	}
	let references = 0;
	entries.forEach((entry, i) => {
		packEntry(geometry, entryAt + i * ENTRY_WORDS, entry, {
			root: entry.tree ? entry.tree.root + upperNodes : 0,
			material: materialAt.get(entry.material)!,
			references,
		});
		references += entry.occurrence.exact ? EXACT_PARTS : entry.count;
	});
	cursor = triangleAt;
	for (const part of [...trianglePart, ...normalPart]) {
		geometry.set(part, cursor);
		cursor += part.length;
	}
	return {
		geometry,
		at: {
			nodes: 0,
			entries: entryAt / 4,
			triangles: triangleAt / 4,
			normals: normalAt / 4,
			directions: directionsAt / 4,
		},
		entries,
		paths,
		materials,
		sourceTriangles: Uint32Array.from(sources),
		boxes,
	};
}

/**
 * The upper tree and the entries of a packed scene after some of its occurrences moved, each its own
 * way: the first words of the geometry, up to its triangles. All below stays as it is.
 */
export function movedEntries(
	{
		geometry,
		at,
		boxes,
	}: Pick<PackedScene, 'geometry' | 'boxes'> & {
		readonly at: Pick<PackedScene['at'], 'entries' | 'triangles'>;
	},
	/** The way that the occurrence with this number went, if it did. */
	wayOf: (occurrence: number) => Way | undefined,
): Uint32Array {
	const words = geometry.slice(0, at.triangles * 4);
	const floats = new Float32Array(words.buffer);
	const moved = boxes.slice();
	for (let i = 0; i < boxes.length / 6; i++) {
		const o = 4 * at.entries + i * ENTRY_WORDS;
		const way = wayOf(words[o + 26]!);
		if (!way) continue;
		moved.set(boxBy(way, boxes.subarray(6 * i, 6 * i + 6)), 6 * i);
		// The way back into the object, then the object's place or its exact measures.
		floats.set(after([...floats.subarray(o, o + 12)], way.back), o);
		if (!(words[o + 27]! & (ENTRY_FLAG.sphere | ENTRY_FLAG.cylinder))) {
			floats.set(after(way.to, [...floats.subarray(o + 12, o + 24)]), o + 12);
			continue;
		}
		floats.set(placeBy(way.to, floats.subarray(o + 12, o + 15)), o + 12);
		floats[o + 15]! *= way.size ?? 1;
		if (words[o + 27]! & ENTRY_FLAG.cylinder) {
			floats.set(turnBy(way.turn, floats.subarray(o + 16, o + 19)), o + 16);
			floats[o + 19]! *= way.size ?? 1;
		}
	}
	words.set(buildBoxTree(moved), 0);
	return words;
}

function packEntry(
	geometry: Uint32Array,
	at: number,
	entry: { occurrence: BuiltOccurrence; range: number; material: OpticalMaterial } & {
		tree: PackedTree | null;
		occurrenceAt: number;
	},
	{ root, material, references }: { root: number; material: number; references: number },
): void {
	const floats = new Float32Array(geometry.buffer, geometry.byteOffset, geometry.length);
	const { occurrence, tree } = entry;
	const rows = (matrix: ArrayLike<number>, o: number) => {
		for (let row = 0; row < 3; row++)
			for (let column = 0; column < 4; column++)
				floats[at + o + 4 * row + column] = matrix[4 * column + row]!;
	};
	rows(occurrence.inverse.elements, 0);
	const { exact } = occurrence;
	if (exact) {
		floats.set([...exact.centre, exact.radius], at + 12);
		if (exact.kind === 'cylinder') floats.set([...exact.axis, exact.half], at + 16);
	} else rows(occurrence.world.elements, 12);
	const { surface, side, blockBothSides } = entry.material;
	const refused = surface.kind === 'dielectric' && occurrence.solid?.status !== 'qualified';
	geometry[at + 24] = root;
	geometry[at + 25] = material;
	geometry[at + 26] = entry.occurrenceAt;
	geometry[at + 27] =
		side |
		(blockBothSides ? ENTRY_FLAG.blocksBoth : 0) |
		(surface.kind === 'thin-sheet' ? ENTRY_FLAG.sheet : 0) |
		(surface.kind === 'dielectric' ? ENTRY_FLAG.dielectric : 0) |
		(surface.kind === 'unsupported' || refused ? ENTRY_FLAG.unsupported : 0) |
		(exact?.kind === 'sphere' ? ENTRY_FLAG.sphere : 0) |
		(exact?.kind === 'cylinder' ? ENTRY_FLAG.cylinder : 0);
	geometry[at + 28] = tree?.first ?? 0;
	geometry[at + 29] = tree?.normals ?? NONE;
	geometry[at + 30] = references;
	geometry[at + 31] = occurrence.mesh.ranges[entry.range]!.range.groupIndex;
	geometry.fill(NONE, at + 32, at + 36);
}

/** Corner normals in slot order, or `null` when all agree with their triangle. */
function smoothNormals(
	occurrence: BuiltOccurrence,
	order: ArrayLike<number>,
	indices: ArrayLike<number>,
): Float32Array | null {
	const normal = occurrence.mesh.data.attributes.normal?.values;
	if (!normal) return null;
	const { position } = occurrence.mesh.data;
	const out = new Float32Array(order.length * TRIANGLE_WORDS);
	let smooth = false;
	for (let slot = 0; slot < order.length; slot++) {
		const ids = [0, 1, 2].map((c) => indices[3 * order[slot]! + c]! * 3) as [
			number,
			number,
			number,
		];
		const edge = (i: number, k: number) => position[ids[i]! + k]! - position[ids[0] + k]!;
		const face = [1, 2, 0].map((k, i) => {
			const m = [2, 0, 1][i]!;
			return edge(1, k) * edge(2, m) - edge(1, m) * edge(2, k);
		});
		const length = Math.hypot(...face);
		ids.forEach((id, corner) => {
			let along = 0;
			for (let k = 0; k < 3; k++) {
				out[slot * TRIANGLE_WORDS + 4 * corner + k] = normal[id + k]!;
				along += (normal[id + k]! * face[k]!) / length;
			}
			// Three turns the shading normal to the front of its triangle.
			if (length > 0 && Math.abs(Math.abs(along) - 1) > 1e-6) smooth = true;
		});
	}
	return smooth ? out : null;
}
