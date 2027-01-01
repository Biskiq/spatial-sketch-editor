/**
 * WS8 · the solved light of the patches, as the GPU view reads it.
 *
 * Every triangle of every entry has two references, one for each side: the patch it lies in, a face
 * cut into cells, or a patch that another surface cuts. They follow the geometry; the light of the
 * patches is apart from them, so that a lamp edit replaces that alone.
 */
import type { ClosureState } from '../diffuse/closure';
import type { OccurrenceEntry } from '../diffuse/exchange';
import { facePatches } from '../diffuse/patches';
import { drainSteps } from '../optics/cooperative';
import { EXACT_PARTS, NONE, type PackedScene } from './scene-pack';

/** The two highest bits of a reference. */
export const REFERENCE = { cells: 0x40000000, split: 0x80000000 } as const;

export type PackedClosure = {
	/** References in pairs, then the records some of them name. */
	readonly references: Uint32Array;
	/** Four per patch: its radiance, and whether it may be read. */
	readonly light: Float32Array;
};

/** References and light of all patches, in small steps. */
export function* packClosureSteps(
	scene: PackedScene,
	state: ClosureState,
): Generator<undefined, PackedClosure, undefined> {
	const references = yield* packPatchReferencesSteps(scene, state.occurrences);
	yield;
	return { references, light: packPatchLight(state) };
}

export const packPatchReferences = (
	...given: Parameters<typeof packPatchReferencesSteps>
): Uint32Array => drainSteps(packPatchReferencesSteps(...given));

/** Triangles between two pauses. */
const REFERENCES_STEP = 512;

/** The same in small steps. */
export function* packPatchReferencesSteps(
	scene: PackedScene,
	occurrences: ClosureState['occurrences'],
): Generator<undefined, Uint32Array, undefined> {
	let count = 0;
	for (const entry of scene.entries) count += entry.occurrence.exact ? EXACT_PARTS : entry.count;
	const pairs = new Uint32Array(Math.ceil(count / 2) * 4).fill(NONE);
	const records: number[] = [];
	const floats = new Float32Array(1);
	const word = new Uint32Array(floats.buffer);
	const bits = (value: number) => {
		floats[0] = value;
		return word[0]!;
	};
	const recordAt = () => (pairs.length + records.length) / 4;
	const splitAt = new Map<object, number>();

	const patchReference = (occurrence: OccurrenceEntry, local: number): number => {
		const cut = occurrence.splits.get(local);
		if (!cut) {
			const patch = occurrence.global[local]!;
			return patch < 0 ? NONE : patch;
		}
		const known = splitAt.get(cut);
		if (known !== undefined) return known;
		const reference = (REFERENCE.split | recordAt()) >>> 0;
		splitAt.set(cut, reference);
		const total = cut.split.patches.reduce((sum, p) => sum + p.triangles.length / 9, 0);
		records.push(total, 0, 0, 0);
		cut.split.patches.forEach(({ triangles }, c) => {
			for (let t = 0; t < triangles.length; t += 3)
				records.push(
					bits(triangles[t]!),
					bits(triangles[t + 1]!),
					bits(triangles[t + 2]!),
					cut.first + c,
				);
		});
		return reference;
	};

	let first = 0;
	for (const entry of scene.entries) {
		const occurrence = occurrences.get(entry.path);
		const { exact } = entry.occurrence;
		const parts = exact ? EXACT_PARTS : entry.count;
		if (occurrence) {
			const { groupIndex } = entry.occurrence.mesh.ranges[entry.range]!.range;
			for (let i = 0; i < parts; i++) {
				if ((first + i) % REFERENCES_STEP === 0) yield;
				const face = exact ? i : scene.sourceTriangles[entry.first + i]!;
				for (const side of [0, 1] as const) {
					const found = facePatches(occurrence.local, groupIndex, face, side);
					if (found === undefined) continue;
					let reference: number;
					if (typeof found === 'number') reference = patchReference(occurrence, found);
					else {
						const { frame, cells } = found;
						const named: number[] = [];
						for (let c = 0; c < cells.length; c += 3)
							named.push(cells[c]!, cells[c + 1]!, patchReference(occurrence, cells[c + 2]!), 0);
						reference = (REFERENCE.cells | recordAt()) >>> 0;
						records.push(...frame.origin.map(bits), cells.length / 3);
						records.push(...frame.u.map((v) => bits(v / frame.du)), frame.nu);
						records.push(...frame.v.map((v) => bits(v / frame.dv)), frame.nv, ...named);
					}
					pairs[2 * (first + i) + side] = reference;
				}
			}
		}
		first += parts;
	}
	const references = new Uint32Array(pairs.length + records.length);
	references.set(pairs);
	references.set(records, pairs.length);
	return references;
}

/** The part of a packed closure that a change of the light alone replaces. */
export function packPatchLight({ patches, exitance, withheld }: ClosureState): Float32Array {
	const light = new Float32Array(Math.max(1, patches.length) * 4);
	for (let i = 0; i < patches.length; i++) {
		for (let c = 0; c < 3; c++) light[4 * i + c] = exitance[3 * i + c]! / Math.PI;
		light[4 * i + 3] = withheld?.[i] ? 0 : 1;
	}
	return light;
}
