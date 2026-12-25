/** The rays of the diffuse solve, cast by the GPU and by the CPU, and compared one by one. */
import { castPointsTogether, type PointHelp } from '$lib/render/diffuse/point-blocks';
import { castRowsTogether } from '$lib/render/diffuse/row-blocks';
import { castShadowsTogether } from '$lib/render/diffuse/shadow-blocks';
import { castRay, classify, emptyRow, type CastWork } from '$lib/render/diffuse/exchange';
import { directionSet } from '$lib/render/diffuse/directions';
import { hemisphereOf } from '$lib/render/diffuse/point-blocks';
import { createDiffuseHost } from '$lib/render/diffuse/host';
import { createGpuPatchRays } from '$lib/render/gpu-photons/patch-rays';
import { yieldCooperative as yieldTask } from '$lib/render/optics/yield';
import type { OpticalScene } from '$lib/render/optics/scene';
import type { CausticJob } from '$lib/render/g4/caustic-producer';

const OFFSET = 1e-4;
const SEED = 7;
/** A solve on the CPU alone. */
const NOBODY: PointHelp = { fewest: 0, open() {}, helpers: () => [], end() {} };

/** How far a ray is shaken to see whether it lies on a border: what rounding to 32 bits moves it by. */
const SHAKE = 5e-6;

type Count = { rays: number; apart: number; sure: number; examples: unknown[]; distance: number; tint: number; kinds: Record<string, number>; gpuMs: number; cpuMs: number };

export async function castBoth(scene: OpticalScene, { options, reflectance, sources }: CausticJob, rays: number) {
	const host = createDiffuseHost(scene);
	const epoch = scene.epoch()!;
	const solved = await host.run(1, epoch, { options, reflectance, sources, receivers: [], gatherRays: 0 });
	if (solved.status !== 'published') throw new Error(`${solved.status}: ${solved.reason}`);
	const set = host.patches(epoch, sources.key)!;
	const { patches, occurrences } = set;
	const gpu = createGpuPatchRays({});
	const refused: string[] = [];
	const timed = async <T>(run: (help: PointHelp, work: CastWork) => Promise<T>) => {
		const out: { value: T; ms: number; work: CastWork }[] = [];
		for (const own of [false, true]) {
			const help = own
				? NOBODY
				: gpu.begin(scene, () => {
						refused.push(gpu.status().refused ?? 'gone');
						return NOBODY;
					});
			const work: CastWork = { rays: 0, triangles: 0, uncertain: 0 };
			const from = performance.now();
			const value = await run(help, work);
			out.push({ value, ms: performance.now() - from, work });
			help.end();
		}
		return out as [(typeof out)[0], (typeof out)[0]];
	};
	const tally = (): Count => ({ rays: 0, apart: 0, sure: 0, examples: [], distance: 0, tint: 0, kinds: {}, gpuMs: 0, cpuMs: 0 });
	/** What the CPU finds along this ray and along those right beside it. */
	const around = (origin: ArrayLike<number>, direction: ArrayLike<number>) => {
		const found = new Set<number>();
		const work: CastWork = { rays: 0, triangles: 0, uncertain: 0 };
		for (let n = 0; n < 27; n++) {
			const by = [n % 3, Math.floor(n / 3) % 3, Math.floor(n / 9)].map((v) => (v - 1) * SHAKE);
			const at = [0, 1, 2].map((c) => origin[c]! + by[c]!) as [number, number, number];
			found.add(classify(set, castRay(scene, at, Array.from(direction) as [number, number, number], work)).target);
		}
		return found;
	};
	const note = (sum: Count, a: { target: number; distance: number }, b: { target: number; distance: number }, ray: () => [ArrayLike<number>, ArrayLike<number>]) => {
		sum.rays++;
		if (a.target !== b.target) {
			sum.apart++;
			const near = Math.abs(a.distance - b.distance) <= 1e-3 * (1 + b.distance);
			const kind = a.target >= 0 && b.target >= 0 ? `patch ${near ? 'beside' : 'elsewhere'}` : `${Math.min(a.target, 0)} for ${Math.min(b.target, 0)}`;
			sum.kinds[kind] = (sum.kinds[kind] ?? 0) + 1;
			const [origin, direction] = ray();
			if (!around(origin, direction).has(a.target)) {
				sum.sure++;
				if (sum.examples.length < 8) sum.examples.push({ kind, gpu: a, cpu: b, origin: [...Array.from(origin)], direction: [...Array.from(direction)], paths: [a, b].map(({ target }) => patches[target]?.path ?? null) });
			}
		} else if (Number.isFinite(b.distance)) sum.distance = Math.max(sum.distance, Math.abs(a.distance - b.distance) / (1 + b.distance));
	};

	const rows = tally();
	{
		const [a, b] = await timed(async (help, work) => {
			const wanted = patches.map((patch, index) => ({ index, row: emptyRow(patch.key), count: rays }));
			await castRowsTogether({ scene, set, wanted, seed: SEED, offset: OFFSET, guide: null, help, checkpoint: yieldTask, work });
			return wanted.map(({ row }) => row);
		});
		for (const [i, row] of a.value.entries())
			for (let k = 0; k < rays; k++) {
				const other = b.value[i]!;
				note(rows, { target: row.target[k]!, distance: row.distance[k]! }, { target: other.target[k]!, distance: other.distance[k]! }, () => [row.origin.subarray(3 * k, 3 * k + 3), row.direction.subarray(3 * k, 3 * k + 3)]);
				for (let c = 0; c < 3; c++) rows.tint = Math.max(rows.tint, Math.abs(row.transmission[3 * k + c]! - other.transmission[3 * k + c]!));
			}
		Object.assign(rows, { gpuMs: a.ms, cpuMs: b.ms, gpuWork: a.work, cpuWork: b.work });
	}
	const points = tally();
	{
		const above = hemisphereOf(directionSet(1));
		const every = Math.max(1, Math.ceil(patches.length / 1500));
		const asked = patches
			.filter((_, i) => i % every === 0)
			.map(({ centroid, normal }) => ({ origin: [0, 1, 2].map((c) => centroid[c]! + normal[c]! * OFFSET) as [number, number, number], hemisphere: normal }));
		const [a, b] = await timed(async (help, work) => {
			const out: { target: ArrayLike<number>; distance: Float32Array; transmission: Map<number, readonly number[]> }[] = [];
			await castPointsTogether({ scene, occurrences, points: asked, stride: 1, wide: patches.length > 0x7fff, help, checkpoint: yieldTask, work, onCast: (i, cast) => void (out[i] = cast) });
			return out;
		});
		for (const [i, mine] of a.value.entries()) {
			const other = b.value[i]!;
			for (let k = 0; k < above(asked[i]!.hemisphere).length; k++) {
				note(points, { target: mine.target[k]!, distance: mine.distance[k]! }, { target: other.target[k]!, distance: other.distance[k]! }, () => [asked[i]!.origin, directionSet(1).direction[above(asked[i]!.hemisphere)[k]!]!]);
				if (mine.target[k] !== other.target[k]) continue;
				const [p, q] = [mine.transmission.get(k) ?? [1, 1, 1], other.transmission.get(k) ?? [1, 1, 1]];
				for (let c = 0; c < 3; c++) points.tint = Math.max(points.tint, Math.abs(p[c]! - q[c]!));
			}
		}
		Object.assign(points, { gpuMs: a.ms, cpuMs: b.ms, gpuWork: a.work, cpuWork: b.work });
	}
	const shadows = tally();
	{
		const [a, b] = await timed((help, work) =>
			castShadowsTogether({ scene, wanted: sources.lights.map((light) => ({ light, patches })), count: 16, seed: SEED, offset: OFFSET, help, checkpoint: yieldTask, work }),
		);
		if (a.value && b.value)
			for (const [light, own] of a.value)
				for (const [patch, row] of own) {
					const other = b.value.get(light)!.get(patch)!;
					for (let k = 0; k < row.count; k++) {
						const width = other.rgb ? 3 : 1;
						const [p, q] = [row, other].map((r) => (r.rgb ? r.value[3 * k]! : r.value[k]!)) as [number, number];
						shadows.rays++;
						const same = Math.abs(p - q) <= 1e-5 * (1 + Math.abs(q)) && (row.g4Owned?.[k] ?? 0) === (other.g4Owned?.[k] ?? 0) && (row.caster?.[k] ?? '') === (other.caster?.[k] ?? '');
						if (!same) {
							shadows.apart++;
							const kind = `${light.kind} ${p > 0 ? 'lit' : 'dark'} for ${q > 0 ? 'lit' : 'dark'}`;
							shadows.kinds[kind] = (shadows.kinds[kind] ?? 0) + 1;
						}
						void width;
					}
				}
		Object.assign(shadows, { gpuMs: a.ms, cpuMs: b.ms, gpuWork: a.work, cpuWork: b.work });
	}
	return { patches: patches.length, refused, rows, points, shadows, status: gpu.status() };
}
