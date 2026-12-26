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
import { shared, type PointHelp } from './point-blocks';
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
	/** For each patch the samples that are wanted, if not all: its row has no others. */
	readonly samples?: readonly (readonly number[])[];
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
	const pointOf = shadowPoints(scene, patch, { seed, offset });
	for (const k of samples) {
		const point = pointOf(k);
		if (!point) rejectShadow(row, k);
		else castShadow(scene, light, point.origin, point.normal, row, k, work, undefined, point.uv);
	}
}

/** Where each shadow sample of a patch starts, `null` where covered material lies on it. */
export function shadowPoints(
	scene: OpticalScene,
	patch: PatchGeometry,
	{ seed, offset }: { readonly seed: number; readonly offset: number },
) {
	const occurrence = scene.occurrences.get(patch.path)!;
	const sample = stream(seed, `${patch.key}#shadow`);
	return (k: number) => {
		const { position, normal, face } = samplePatch(patch, sample(k, 0), sample(k, 1), sample(k, 2));
		if (patch.covered && !coveredAt(occurrence, patch, face, position)) return null;
		const origin = vec3((j) => position[j]! + normal[j]! * offset);
		return { origin, normal, uv: [sample(k, 3), sample(k, 4)] as const };
	};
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
		castPatchShadows(scene, patch, light, rows[i]!, request.samples?.[i] ?? all, request, work);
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

/**
 * New rows for these patches under each light, with whoever helps, or only the `stale` samples of
 * them; `null` when too few to share.
 */
export async function castShadowsTogether(input: {
	readonly scene: OpticalScene;
	readonly wanted: readonly {
		readonly light: DiffuseLight;
		readonly patches: readonly PatchGeometry[];
		readonly stale?: ReadonlyMap<PatchGeometry, readonly number[]>;
	}[];
	readonly count: number;
	readonly seed: number;
	readonly offset: number;
	readonly help: PointHelp;
	readonly checkpoint: () => Promise<void>;
	readonly work: CastWork;
}): Promise<Map<DiffuseLight, Map<PatchGeometry, ShadowRow>> | null> {
	const { scene, wanted, count, seed, offset, help, checkpoint, work } = input;
	const total = wanted.reduce(
		(sum, { patches, stale }) =>
			sum + patches.length * count + [...(stale?.values() ?? [])].reduce((n, k) => n + k.length, 0),
		0,
	);
	if (total === 0 || total < (help.fewest ?? WORTH_SHARING)) return null;
	const size = Math.max(1, Math.floor(BLOCK_SAMPLES / count));
	const requests: ShadowRequest[] = [];
	for (const { light, patches, stale } of wanted) {
		for (let from = 0; from < patches.length; from += size)
			requests.push({ light, patches: patches.slice(from, from + size), count, seed, offset });
		const parts = [...(stale ?? [])];
		for (let from = 0; from < parts.length; from += size) {
			const part = parts.slice(from, from + size);
			requests.push({
				light,
				patches: part.map(([patch]) => patch),
				samples: part.map(([, samples]) => samples),
				count,
				seed,
				offset,
			});
		}
	}
	const done: ShadowBlock[] = [];
	let checked = performance.now();
	await shareBlocks<ShadowBlock>({
		count: requests.length,
		steps: (k) => shadowBlockSteps(scene, requests[k]!),
		helpers: () =>
			help.helpers().map((helper) => shared(helper, (k) => helper.shadows(requests[k]!))),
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
