/** The rays of the diffuse solve, cast by the GPU and by the CPU, and compared one by one. */
import { castPointsTogether, type PointHelp } from '$lib/render/diffuse/point-blocks';
import { castRowsTogether } from '$lib/render/diffuse/row-blocks';
import { castShadowsTogether, shadowPoints } from '$lib/render/diffuse/shadow-blocks';
import { castShadow, emptyShadows } from '$lib/render/diffuse/sources';
import { castRay, classify, emptyRow, type CastWork } from '$lib/render/diffuse/exchange';
import { ESCAPE } from '$lib/render/diffuse/types';
import { directionSet } from '$lib/render/diffuse/directions';
import { hemisphereOf } from '$lib/render/diffuse/point-blocks';
import { createDiffuseHost } from '$lib/render/diffuse/host';
import { DoubleSide, Mesh, MeshStandardMaterial, PlaneGeometry, type Material } from 'three';
import { createOpticalCapture } from '$lib/render/optics/capture';
import { createThinPaneMaterial } from '$lib/render/resources/thin-pane-material';
import { createGpuPatchRays } from '$lib/render/gpu-photons/patch-rays';
import { yieldCooperative as yieldTask } from '$lib/render/optics/yield';
import { OpticalScene } from '$lib/render/optics/scene';
import type { CausticJob } from '$lib/render/g4/caustic-producer';

const OFFSET = 1e-4;
const SEED = 7;
/** A solve on the CPU alone. */
const NOBODY: PointHelp = { fewest: 0, open() {}, helpers: () => [], end() {} };

/** How far a ray is shaken to see whether it lies on a border: what rounding to 32 bits moves it by. */
const SHAKE = 5e-6;

/** What a ray that went through nothing has left. */
const CLEAR = [1, 1, 1];

type Count = { rays: number; apart: number; sure: number; examples: unknown[]; distance: number; tint: number; /** Rays that came into the open through glass. */ dimmed: number; /** The least that any had left on the CPU, and the most that the GPU is off as a share of it. */ faintest: number; share: number; kinds: Record<string, number>; gpuMs: number; cpuMs: number };

/** A floor under panes of clear and of coloured glass, two of them one behind the other. */
export async function castThroughPanes(rays: number, kind: 'coloured' | 'dark' = 'coloured') {
	const matte = new MeshStandardMaterial({ side: DoubleSide });
	const flat = (id: string, material: Material, size: number, y: number, x = 0) => {
		const mesh = new Mesh(new PlaneGeometry(size, size), material);
		mesh.uuid = id;
		mesh.position.set(x, y, 0);
		// Turned a little: where a ray meets the very diagonal of a pane, the CPU counts both its triangles.
		mesh.rotation.set(-Math.PI / 2, 0, material === matte ? 0 : 0.31);
		mesh.updateMatrixWorld();
		return mesh;
	};
	const glass = (colour: string) => createThinPaneMaterial({ colour, roughness: 0 }).material;
	// Seven sheets that pass about a tenth each: what is left is under a step of the kernel's answers.
	const dark = Array.from({ length: 7 }, (_, i) => flat(`dark-${i}`, glass('#5d5d5d'), 1.2, 1 + 0.05 * i, -1));
	const roots = kind === 'dark' ? [flat('floor', matte, 4, 0), ...dark] : [flat('floor', matte, 4, 0), flat('clear', glass('#ffffff'), 1.5, 1, -1), flat('red', glass('#e04020'), 1.5, 1, 1), flat('blue', glass('#2060f0'), 1, 1.4, 0.7)];
	const { update } = await createOpticalCapture()(roots, { project: 'panes', source: 1, assets: 0, acceptance: 1 }, null);
	const scene = new OpticalScene();
	const installed = scene.install(update);
	if (installed.status !== 'installed') throw new Error(installed.reason);
	const reflectance = [[matte.uuid, { rho: [0.5, 0.5, 0.5] }]] as unknown as CausticJob['reflectance'];
	const sources = { sky: null, lights: [{ kind: 'distant', key: 'sun', direction: [0, 1, 0], irradiance: [3, 2, 1] }], key: 'panes' } as unknown as CausticJob['sources'];
	return castBoth(scene, { options: { portals: 'auto', portalShare: 0.5, skyShare: 0 }, reflectance, sources } as unknown as CausticJob, rays);
}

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
	const tally = (): Count => ({ rays: 0, apart: 0, sure: 0, examples: [], distance: 0, tint: 0, dimmed: 0, faintest: 1, share: 0, kinds: {}, gpuMs: 0, cpuMs: 0 });
	type Met = { readonly target: number; readonly distance: number; readonly transmission: ArrayLike<number> };
	/** Another surface, or the same one by another way: farther off, or through other glass. */
	const farther = (a: Met, b: Met) => (a.distance === b.distance ? 0 : Math.abs(a.distance - b.distance) / (1 + b.distance));
	const tinted = (a: Met, b: Met) => Math.max(...[0, 1, 2].map((c) => Math.abs(a.transmission[c]! - b.transmission[c]!)));
	// Without a patch nobody reads how far it was; what comes in from the open is dimmed by the way.
	const agree = (a: Met, b: Met) =>
		a.target === b.target &&
		(a.target === ESCAPE ? tinted(a, b) <= 1e-3 : a.target < 0 || farther(a, b) <= 1e-3);
	/** What the CPU finds along this ray and along those right beside it. */
	const around = (origin: ArrayLike<number>, direction: ArrayLike<number>) => {
		const found: Met[] = [];
		const work: CastWork = { rays: 0, triangles: 0, uncertain: 0 };
		for (let n = 0; n < 27; n++) {
			const by = [n % 3, Math.floor(n / 3) % 3, Math.floor(n / 9)].map((v) => (v - 1) * SHAKE);
			const at = [0, 1, 2].map((c) => origin[c]! + by[c]!) as [number, number, number];
			const met = classify(set, castRay(scene, at, Array.from(direction) as [number, number, number], work));
			found.push({ ...met, transmission: met.chord ? met.transmission : CLEAR });
		}
		return found;
	};
	const note = (sum: Count, a: Met, b: Met, ray: () => [ArrayLike<number>, ArrayLike<number>]) => {
		sum.rays++;
		if (agree(a, b)) {
			if (a.target >= 0) sum.distance = Math.max(sum.distance, farther(a, b));
			if (a.target !== ESCAPE) return;
			sum.tint = Math.max(sum.tint, tinted(a, b));
			if (tinted(b, { ...b, transmission: CLEAR }) > 0) sum.dimmed++;
			for (const c of [0, 1, 2]) {
				const left = b.transmission[c]!;
				if (!(left > 0)) continue;
				sum.faintest = Math.min(sum.faintest, left);
				sum.share = Math.max(sum.share, Math.abs(a.transmission[c]! - left) / left);
			}
			return;
		}
		sum.apart++;
		const kind = a.target === b.target ? `${Math.min(a.target, 0)} by another way` : a.target >= 0 && b.target >= 0 ? `patch ${farther(a, b) <= 1e-3 ? 'beside' : 'elsewhere'}` : `${Math.min(a.target, 0)} for ${Math.min(b.target, 0)}`;
		sum.kinds[kind] = (sum.kinds[kind] ?? 0) + 1;
		const [origin, direction] = ray();
		if (around(origin, direction).some((found) => agree(a, found))) return;
		sum.sure++;
		if (sum.examples.length < 8) sum.examples.push({ kind, gpu: a, cpu: b, origin: [...Array.from(origin)], direction: [...Array.from(direction)], paths: [a, b].map(({ target }) => patches[target]?.path ?? null) });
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
				const met = (of: typeof row): Met => ({ target: of.target[k]!, distance: of.distance[k]!, transmission: of.transmission.subarray(3 * k, 3 * k + 3).some((t) => t > 0) ? of.transmission.subarray(3 * k, 3 * k + 3) : CLEAR });
				note(rows, met(row), met(other), () => [row.origin.subarray(3 * k, 3 * k + 3), row.direction.subarray(3 * k, 3 * k + 3)]);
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
				const met = (of: typeof mine): Met => ({ target: of.target[k]!, distance: of.distance[k]!, transmission: of.transmission.get(k) ?? CLEAR });
				note(points, met(mine), met(other), () => [asked[i]!.origin, directionSet(1).direction[above(asked[i]!.hemisphere)[k]!]!]);
			}
		}
		Object.assign(points, { gpuMs: a.ms, cpuMs: b.ms, gpuWork: a.work, cpuWork: b.work });
	}
	const shadows = tally();
	type Seen = { rgb: number[]; owned: number; caster: string };
	type Row = ReturnType<typeof emptyShadows>[number];
	const seen = (r: Row, k: number): Seen => ({
		rgb: r.rgb ? [...r.value.subarray(3 * k, 3 * k + 3)] : [r.value[k]!],
		owned: r.g4Owned?.[k] ?? 0,
		caster: r.caster?.[k] ?? '',
	});
	const alike = (a: Seen, b: Seen) =>
		a.owned === b.owned && a.caster === b.caster && a.rgb.every((v, c) => Math.abs(v - (b.rgb[c] ?? b.rgb[0]!)) <= 1e-5 * (1 + Math.abs(b.rgb[c] ?? b.rgb[0]!)));
	{
		const [a, b] = await timed((help, work) =>
			castShadowsTogether({ scene, wanted: sources.lights.map((light) => ({ light, patches })), count: 16, seed: SEED, offset: OFFSET, help, checkpoint: yieldTask, work }),
		);
		if (a.value && b.value)
			for (const [light, own] of a.value)
				for (const [patch, row] of own) {
					const other = b.value.get(light)!.get(patch)!;
					for (let k = 0; k < row.count; k++) {
						shadows.rays++;
						const [mine, its] = [row, other].map((r) => seen(r, k)) as [Seen, Seen];
						if (alike(mine, its)) continue;
						shadows.apart++;
						const [p, q] = [mine, its].map(({ rgb }) => Math.max(...rgb) > 0);
						const kind = `${light.kind} ${p ? 'lit' : 'dark'} for ${q ? 'lit' : 'dark'}`;
						shadows.kinds[kind] = (shadows.kinds[kind] ?? 0) + 1;
						// What the CPU finds from right beside where the sample starts.
						const point = shadowPoints(scene, patch, { seed: SEED, offset: OFFSET })(k)!;
						const work: CastWork = { rays: 0, triangles: 0, uncertain: 0 };
						const near = Array.from({ length: 27 }, (_, n) => {
							const by = [n % 3, Math.floor(n / 3) % 3, Math.floor(n / 9)].map((v) => (v - 1) * SHAKE);
							const at = [0, 1, 2].map((c) => point.origin[c]! + by[c]!) as [number, number, number];
							const one = emptyShadows(1, row.count, light)[0]!;
							castShadow(scene, light, at, point.normal, one, k, work, undefined, point.uv);
							return seen(one, k);
						});
						if (near.some((found) => alike(mine, found))) continue;
						shadows.sure++;
						if (shadows.examples.length < 8) shadows.examples.push({ kind, gpu: mine, cpu: its, origin: point.origin });
					}
				}
		Object.assign(shadows, { gpuMs: a.ms, cpuMs: b.ms, gpuWork: a.work, cpuWork: b.work });
	}
	return { patches: patches.length, refused, rows, points, shadows, status: gpu.status() };
}
