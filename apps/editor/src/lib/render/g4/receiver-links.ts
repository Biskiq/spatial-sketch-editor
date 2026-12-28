/**
 * G4 Stage 6b WS8 · packed face links of a receiver mesh.
 *
 * A link object with its fragments and points costs about 540 bytes, and a
 * 0.125 m exhibition has 120,000 of them. This keeps the two cells and each
 * shared edge as flat numbers and derives the rest when a link is read, with the
 * arithmetic the eager builder used, so every value is bit-identical.
 */
import { distancePointToSegment, type BoundaryFragment, type Point2 } from './chart-geometry';
import { encodeCanonicalElement, encodeCanonicalTuple } from './contract';
import type {
	ReceiverCell,
	ReceiverFaceFragment,
	ReceiverFaceLink,
	ReceiverMesh,
} from './receiver-coverage';

/** Numbers per shared edge: length in metres, start point, end point. */
const EDGE_STRIDE = 5;

export type PackedFaceLinks = {
	/** Leaves by ascending id; the link arrays index into it. */
	readonly leaves: readonly ReceiverCell[];
	readonly cellA: Uint32Array;
	readonly cellB: Uint32Array;
	readonly edgeStart: Uint32Array;
	readonly edges: Float64Array;
	readonly acrossProvedSeam: Uint8Array;
	readonly bytes: number;
};

/** One link without its canonical id, which only the compatibility view needs. */
export type ReceiverFace = Omit<ReceiverFaceLink, 'linkId'>;

const PACKED_LINKS = new WeakMap<ReceiverMesh, PackedFaceLinks>();

export const packedLinksOf = (mesh: ReceiverMesh): PackedFaceLinks | undefined =>
	PACKED_LINKS.get(mesh);

export function packedLinkBytes(mesh: ReceiverMesh): number {
	return PACKED_LINKS.get(mesh)?.bytes ?? 0;
}

const averageScale = (a: ReceiverCell, b: ReceiverCell): number =>
	(Math.sqrt(a.chartAreaScaleM2) + Math.sqrt(b.chartAreaScaleM2)) / 2;

/** Collects links, then packs them in canonical link-id order. */
export function createLinkPacker(leaves: readonly ReceiverCell[]) {
	const pairs: number[] = [];
	const counts: number[] = [];
	const seams: number[] = [];
	const numbers: number[] = [];
	return {
		/** `a` and `b` index `leaves`. */
		add(a: number, b: number, edges: readonly BoundaryFragment[], acrossSeam: boolean): void {
			const scale = averageScale(leaves[Math.min(a, b)]!, leaves[Math.max(a, b)]!);
			pairs.push(Math.min(a, b), Math.max(a, b));
			counts.push(edges.length);
			seams.push(acrossSeam ? 1 : 0);
			for (const { lengthChart, startChart, endChart } of edges)
				numbers.push(lengthChart * scale, startChart[0], startChart[1], endChart[0], endChart[1]);
		},
		/** Link `k` of an earlier mesh, whose cells `a` and `b` are the same. */
		copy(links: PackedFaceLinks, k: number, a: number, b: number): void {
			const from = links.edgeStart[k]!;
			const to = links.edgeStart[k + 1]!;
			pairs.push(Math.min(a, b), Math.max(a, b));
			counts.push(to - from);
			seams.push(links.acrossProvedSeam[k]!);
			for (let e = from * EDGE_STRIDE; e < to * EDGE_STRIDE; e++) numbers.push(links.edges[e]!);
		},
		*finish(): Generator<void, PackedFaceLinks, void> {
			const n = counts.length;
			const rank = canonicalRank(leaves);
			yield;
			// Both ranks and the position in one number, so the sort needs no comparison callback.
			const cells = leaves.length;
			if (cells * cells * Math.max(1, n) > Number.MAX_SAFE_INTEGER)
				throw new Error('receiver-links-too-large');
			const order = new Float64Array(n);
			for (let k = 0; k < n; k++)
				order[k] = (rank(pairs[2 * k]!) * cells + rank(pairs[2 * k + 1]!)) * n + k;
			order.sort();
			yield;
			const from = new Uint32Array(n + 1);
			for (let k = 0; k < n; k++) from[k + 1] = from[k]! + counts[k]!;
			const cellA = new Uint32Array(n);
			const cellB = new Uint32Array(n);
			const edgeStart = new Uint32Array(n + 1);
			const edges = new Float64Array(numbers.length);
			const acrossProvedSeam = new Uint8Array(n);
			for (let k = 0; k < n; k++) {
				if (k % 4096 === 4095) yield;
				const at = order[k]! % n;
				cellA[k] = pairs[2 * at]!;
				cellB[k] = pairs[2 * at + 1]!;
				acrossProvedSeam[k] = seams[at]!;
				edgeStart[k + 1] = edgeStart[k]! + counts[at]!;
				for (let e = 0; e < counts[at]! * EDGE_STRIDE; e++)
					edges[edgeStart[k]! * EDGE_STRIDE + e] = numbers[from[at]! * EDGE_STRIDE + e]!;
			}
			return {
				leaves,
				cellA,
				cellB,
				edgeStart,
				edges,
				acrossProvedSeam,
				bytes:
					cellA.byteLength +
					cellB.byteLength +
					edgeStart.byteLength +
					edges.byteLength +
					acrossProvedSeam.byteLength +
					48 +
					8 * leaves.length +
					512,
			};
		},
	};
}

/** Rank of a leaf when ids are compared as `encodeCanonicalTuple` writes them. */
function canonicalRank(leaves: readonly ReceiverCell[]): (leaf: number) => number {
	// Characters above the closing quote that need no escape keep their order.
	if (leaves.every((cell) => /^[#-[\]-~]*$/.test(cell.cellId))) return (leaf) => leaf;
	const encoded = leaves.map((cell) => encodeCanonicalElement(cell.cellId));
	const rank = new Uint32Array(leaves.length);
	Array.from(leaves.keys())
		.sort((a, b) => (encoded[a]! < encoded[b]! ? -1 : 1))
		.forEach((leaf, at) => {
			rank[leaf] = at;
		});
	return (leaf) => rank[leaf]!;
}

function faceAt(links: PackedFaceLinks, k: number): ReceiverFace {
	const a = links.leaves[links.cellA[k]!]!;
	const b = links.leaves[links.cellB[k]!]!;
	const scaleA = Math.sqrt(a.chartAreaScaleM2);
	const scaleB = Math.sqrt(b.chartAreaScaleM2);
	const fragments: ReceiverFaceFragment[] = [];
	let sharedEdgeLengthM = 0;
	let centerToFaceA = Number.POSITIVE_INFINITY;
	let centerToFaceB = Number.POSITIVE_INFINITY;
	for (let e = links.edgeStart[k]!; e < links.edgeStart[k + 1]!; e++) {
		const at = e * EDGE_STRIDE;
		const { edges } = links;
		const lengthM = edges[at]!;
		const startChart: Point2 = [edges[at + 1]!, edges[at + 2]!];
		const endChart: Point2 = [edges[at + 3]!, edges[at + 4]!];
		sharedEdgeLengthM += lengthM;
		centerToFaceA = Math.min(
			centerToFaceA,
			distancePointToSegment(a.centroidChart, startChart, endChart) * scaleA,
		);
		centerToFaceB = Math.min(
			centerToFaceB,
			distancePointToSegment(b.centroidChart, startChart, endChart) * scaleB,
		);
		fragments.push({
			lengthM,
			startChart,
			endChart,
			midpointChart: [(startChart[0] + endChart[0]) / 2, (startChart[1] + endChart[1]) / 2],
		});
	}
	return {
		cellA: a.cellId,
		cellB: b.cellId,
		sharedEdgeLengthM,
		centerToFaceA: Number.isFinite(centerToFaceA) ? centerToFaceA : 0,
		centerToFaceB: Number.isFinite(centerToFaceB) ? centerToFaceB : 0,
		centroidDistanceM:
			Math.hypot(a.centroidChart[0] - b.centroidChart[0], a.centroidChart[1] - b.centroidChart[1]) *
			averageScale(a, b),
		fragments,
		acrossProvedSeam: links.acrossProvedSeam[k] === 1,
	};
}

/** The mesh's links, read one at a time. */
export function receiverFaces(mesh: ReceiverMesh): {
	readonly count: number;
	at(k: number): ReceiverFace;
} {
	const links = PACKED_LINKS.get(mesh);
	if (links) return { count: links.cellA.length, at: (k) => faceAt(links, k) };
	const { faceLinks } = mesh;
	return { count: faceLinks.length, at: (k) => faceLinks[k]! };
}

/** Neighbour ids of each leaf, ascending. The table lives as long as the returned lookup. */
export function receiverNeighbors(mesh: ReceiverMesh): (cellId: string) => readonly string[] {
	const links = PACKED_LINKS.get(mesh);
	if (!links) {
		const { neighbors } = mesh;
		return (cellId) => neighbors[cellId] ?? [];
	}
	const lists = neighborLists(links);
	const at = new Map(links.leaves.map((cell, k) => [cell.cellId, k]));
	return (cellId) => {
		const k = at.get(cellId);
		return k === undefined ? [] : lists(k);
	};
}

function neighborLists(links: PackedFaceLinks): (leaf: number) => readonly string[] {
	const { leaves, cellA, cellB } = links;
	const start = new Uint32Array(leaves.length + 1);
	for (let k = 0; k < cellA.length; k++) {
		start[cellA[k]! + 1]!++;
		start[cellB[k]! + 1]!++;
	}
	for (let k = 0; k < leaves.length; k++) start[k + 1]! += start[k]!;
	const next = start.slice(0, -1);
	const items = new Uint32Array(2 * cellA.length);
	for (let k = 0; k < cellA.length; k++) {
		items[next[cellA[k]!]!++] = cellB[k]!;
		items[next[cellB[k]!]!++] = cellA[k]!;
	}
	return (leaf) =>
		Array.from(items.slice(start[leaf]!, start[leaf + 1]!).sort(), (k) => leaves[k]!.cellId);
}

/**
 * Give a mesh its packed links. `faceLinks` and `neighbors` stay readable as
 * object views built on each access; production code uses `receiverFaces` and
 * `receiverNeighbors` instead.
 */
export function attachPackedLinks(
	draft: Omit<ReceiverMesh, 'faceLinks' | 'neighbors'>,
	links: PackedFaceLinks,
): ReceiverMesh {
	Object.defineProperties(draft, {
		faceLinks: {
			get: () =>
				Object.freeze(
					Array.from(links.cellA, (_, k): ReceiverFaceLink => {
						const face = faceAt(links, k);
						return {
							linkId: encodeCanonicalTuple(['g4-face-link/v1', face.cellA, face.cellB]),
							...face,
						};
					}),
				),
		},
		neighbors: {
			get: () => {
				const lists = neighborLists(links);
				return Object.freeze(
					Object.fromEntries(links.leaves.map((cell, k) => [cell.cellId, lists(k)])),
				);
			},
		},
	});
	const mesh = Object.freeze(draft) as ReceiverMesh;
	PACKED_LINKS.set(mesh, links);
	return mesh;
}
