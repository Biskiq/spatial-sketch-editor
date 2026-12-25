/**
 * The shadow samples of many patches, cut into blocks. A sample depends on nothing but the scene,
 * its patch, its light and the random stream of the patch, so whoever casts it gets the same.
 */
import { shareBlocks } from '../optics/shared-blocks';
import type { OpticalScene } from '../optics/scene';
import { coveredAt } from './exchange';
import type { CastWork } from './exchange';
import { samplePatch } from './exchange';
import type { PatchGeometry } from './patches';
import type { PointHelp } from './point-blocks';
import { stream, vec3 } from './random';
import { castShadow, emptyShadows, rejectShadow, type ShadowRow } from './sources';
import type { DiffuseLight } from './types';

/** Samples of a block, about 20 ms of work. */
const BLOCK_SAMPLES = 2048;
/** Fewer samples than this are cast before a helper could start. */
const WORTH_SHARING = 30_000;

export type ShadowRequest = {
	readonly light: DiffuseLight;
	readonly patches: readonly PatchGeometry[];
	readonly count: number;
	readonly seed: number;
	readonly offset: number;
};

export type ShadowBlock = { readonly rows: ShadowRow[]; readonly work: CastWork };

export function castPatchShadows(
	scene: OpticalScene,
	patch: PatchGeometry,
	light: DiffuseLight,
	row: ShadowRow,
	samples: Iterable<number>,
	{ seed, offset }: { readonly seed: number; readonly offset: number },
	work: CastWork,
) {
	const occurrence = scene.occurrences.get(patch.path)!;
	const sample = stream(seed, `${patch.key}#shadow`);
	for (const k of samples) {
		const point = samplePatch(patch, sample(k, 0), sample(k, 1), sample(k, 2));
		if (patch.covered && !coveredAt(occurrence, patch, point.face, point.position)) {
			rejectShadow(row, k);
			continue;
		}
		const origin = vec3((j) => point.position[j]! + point.normal[j]! * offset);
		castShadow(scene, light, origin, point.normal, row, k, work, undefined, [
			sample(k, 3),
			sample(k, 4),
		]);
	}
}

export function* shadowBlockSteps(
	scene: OpticalScene,
	request: ShadowRequest,
): Generator<void, ShadowBlock, void> {
	const work: CastWork = { rays: 0, triangles: 0, uncertain: 0 };
	const { light, count, patches } = request;
	const rows = emptyShadows(patches.length, count, light);
	const all = Array.from({ length: count }, (_, k) => k);
	for (const [i, patch] of patches.entries()) {
		castPatchShadows(scene, patch, light, rows[i]!, all, request, work);
		yield;
	}
	return { rows, work };
}

export function shadowBlockBuffers({ rows }: ShadowBlock): ArrayBuffer[] {
	const buffers = rows.flatMap(({ start, end, value, uncertain, g4Owned }) =>
		[start, end, value, uncertain, g4Owned].flatMap((a) => (a ? [a.buffer as ArrayBuffer] : [])),
	);
	return [...new Set(buffers)];
}

/** New rows for these patches under each light, with whoever helps; `null` when too few to share. */
export async function castShadowsTogether(input: {
	readonly scene: OpticalScene;
	readonly wanted: readonly {
		readonly light: DiffuseLight;
		readonly patches: readonly PatchGeometry[];
	}[];
	readonly count: number;
	readonly seed: number;
	readonly offset: number;
	readonly help: PointHelp;
	readonly checkpoint: () => Promise<void>;
	readonly work: CastWork;
}): Promise<Map<DiffuseLight, Map<PatchGeometry, ShadowRow>> | null> {
	const { scene, wanted, count, seed, offset, help, checkpoint, work } = input;
	if (wanted.reduce((sum, { patches }) => sum + patches.length * count, 0) < WORTH_SHARING)
		return null;
	const size = Math.max(1, Math.floor(BLOCK_SAMPLES / count));
	const requests: ShadowRequest[] = [];
	for (const { light, patches } of wanted)
		for (let from = 0; from < patches.length; from += size)
			requests.push({ light, patches: patches.slice(from, from + size), count, seed, offset });
	const done: ShadowBlock[] = [];
	let checked = performance.now();
	await shareBlocks<ShadowBlock>({
		count: requests.length,
		steps: (k) => shadowBlockSteps(scene, requests[k]!),
		helpers: () =>
			help.helpers().map((helper) => ({
				get room() {
					return helper.room;
				},
				ask: (k) => helper.shadows(requests[k]!),
			})),
		due: () => performance.now() - checked >= 2,
		async pause() {
			await checkpoint();
			checked = performance.now();
			return true;
		},
		finish: (k, block) => void (done[k] = block),
	});
	const rows = new Map<DiffuseLight, Map<PatchGeometry, ShadowRow>>();
	for (const [k, block] of done.entries()) {
		const { light, patches } = requests[k]!;
		const own = rows.get(light) ?? new Map<PatchGeometry, ShadowRow>();
		rows.set(light, own);
		for (const [i, patch] of patches.entries()) own.set(patch, block.rows[i]!);
		for (const [name, n] of Object.entries(block.work) as [keyof CastWork, number][])
			work[name] = (work[name] ?? 0) + n;
	}
	return rows;
}
