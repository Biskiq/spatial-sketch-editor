/**
 * Display rays that stay on the device. After each of a run of edits, those that were carried along
 * are set beside rays that a new store casts, which must say the very same, and what the device
 * gathers beside what the host does with rays that it holds.
 */
import { DataUtils } from 'three';
import type { DisplayProduct, DisplayRequest } from '$lib/render/diffuse/display';
import { recordedSamples } from '$lib/render/diffuse/display-pages';
import { displayPointKey, gatherDisplay } from '$lib/render/diffuse/display';
import { DiffuseEngine } from '$lib/render/diffuse/engine';
import { buildOperator, dimmedSums, isHeld, operatorOfLinks, operatorRows } from '$lib/render/diffuse/operator';
import { residentLinks, residentSky, spectralExchange } from '$lib/render/diffuse/resident-exchange';
import { completeSpectralChords } from '$lib/render/diffuse/exchange';
import { skyIrradiance, skyRadiance as skyRadianceOf } from '$lib/render/diffuse/sources';
import { DEFAULT_OPTIONS } from '$lib/render/diffuse/types';
import { solve as solveExactly } from '$lib/render/diffuse/solve';
import { solveHeld } from '$lib/render/diffuse/held-solve';
import { packD1OperatorForGpu, solvePackedD1CpuReference } from '$lib/render/gpu-photons/resident-d1-gpu';
import type { PointHelp } from '$lib/render/diffuse/point-blocks';
import type { GatherAsked, ResidentRays } from '$lib/render/diffuse/resident-rays';
import type { PatchSet } from '$lib/render/diffuse/exchange';
import type { CausticJob } from '$lib/render/g4/caustic-producer';
import { createGpuPatchRays } from '$lib/render/gpu-photons/patch-rays';
import { openDevice, type GpuDevice } from '$lib/render/gpu-view/device';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { OpticalScene } from '$lib/render/optics/scene';
import { yieldCooperative } from '$lib/render/optics/yield';
import type { OccurrenceBoundsChange } from '$lib/render/optics/types';
import { IRRADIANCE_SIZE, paddedOctTile } from '$lib/render/skylight/sampling';
import { chartNormals, chartPosition, type SurfaceChart, type SurfaceLayout } from '$lib/render/skylight/surface-layout';
import type { PhotonProblem } from './problem';

type Vec3 = readonly [number, number, number];
/** One right-hand side solved on the device, in the worker with the packed rows, and there in 64 bits. */
type Coupled = {
	readonly name: string;
	readonly gpu: {
		readonly status: string;
		readonly near: boolean;
		readonly sweeps: number;
		readonly device: boolean;
		readonly refinedMs: number;
		readonly error: number;
		readonly endToEndError: number;
		readonly bound: number;
	};
	readonly worker: { readonly error: number; readonly bound: number; readonly packing: number };
	readonly exact: number;
	readonly hostExact: number;
	readonly referenceMs: number;
	readonly peak: number;
	readonly assembled: number;
	readonly remote: {
		readonly patches: number;
		readonly peak: number;
		readonly error: number;
		readonly endToEndError: number;
	};
};
type Update = PhotonProblem['update'];
type Record_ = Update['changed'][number];
type Edit = {
	readonly name: string;
	/** Which occurrence, by its place among those that move, and where to from where it began. */
	readonly move?: readonly [which: number, by: Vec3];
	readonly remove?: number;
	readonly restore?: boolean;
	/** Checks after which the update is stopped, once for each number, before it is let finish. */
	readonly stops?: readonly number[];
	/** Goes back to the solve of an earlier edit instead, by its place in this list. */
	readonly back?: number;
	/** Asks for more places of the World that is solved already, and has no new solve. */
	readonly more?: boolean;
	/** Before it something else needs the room, so that every ray that is kept goes. */
	readonly crowded?: boolean;
};
const EDITS: readonly Edit[] = [
	{ name: 'before' },
	{ name: 'nothing changed' },
	{ name: 'one moved', move: [0, [0.3, 0, -0.2]] },
	{ name: 'another moved', move: [1, [-0.2, 0.1, 0.1]] },
	{ name: 'one gone', remove: 0 },
	{ name: 'back to the second, as an undo does', back: 3 },
	{ name: 'back to the first', back: 0 },
	{ name: 'moved, and stopped on the way', move: [1, [0.1, 0.3, 0]], stops: [0.2, 0.5, 0.8] },
	{ name: 'one gone, and stopped on the way', remove: 1, stops: [0.3, 0.7] },
	{ name: 'all where they were', restore: true },
	{ name: 'moved out of the World', move: [0, [0, 0, 300]] },
	{ name: 'more places, and stopped on the way', more: true, stops: [2, 5, 9, 14, 20] },
	{ name: 'moved after all rays had to go', move: [0, [0.1, 0, 0]], crowded: true },
];

/** Places in the air and on a plane that stands within the World. */
function layoutOf(scene: OpticalScene, sites: number): Pick<DisplayRequest, 'sites' | 'charts'> {
	const low = [Infinity, Infinity, Infinity];
	const high = [-Infinity, -Infinity, -Infinity];
	for (const { bounds } of scene.occurrences.values())
		for (let k = 0; k < 3; k++) {
			low[k] = Math.min(low[k]!, bounds.min.getComponent(k));
			high[k] = Math.max(high[k]!, bounds.max.getComponent(k));
		}
	const at = (u: number, v: number, w: number): [number, number, number] => [low[0]! + u * (high[0]! - low[0]!), low[1]! + v * (high[1]! - low[1]!), low[2]! + w * (high[2]! - low[2]!)];
	const golden = 0.6180339887;
	const chart = (y: number, up: 1 | -1, index: number): SurfaceChart =>
		({
			anchor: at(0.2, y, 0.2),
			edgeU: [0.5 * (high[0]! - low[0]!), 0, 0],
			edgeV: [0, 0, 0.5 * (high[2]! - low[2]!)],
			inverseU: [0, 0, 0],
			inverseV: [0, 0, 0],
			normal: [0, up, 0],
			tangent: [1, 0, 0],
			rectangle: true,
			width: 8,
			height: 8,
			offset: 64 * index,
			cuts: [],
			key: `made-up|${index}`,
		}) as unknown as SurfaceChart;
	const charts = [chart(0.31, 1, 0), chart(0.72, -1, 1)];
	return {
		sites: Array.from({ length: sites }, (_, i) => (i % 9 === 8 ? null : at(0.05 + 0.9 * ((i * golden) % 1), 0.05 + 0.9 * ((i * 0.7548776662) % 1), 0.05 + 0.9 * ((i * 0.5698402909) % 1)))),
		charts: { charts, ranges: Int32Array.from([0, 2]), samples: 128, capacity: 128, omitted: 0, trimmed: 0, coarseLevel: 1, pages: [] } as SurfaceLayout,
	};
}

/** A light for each patch that depends on nothing but its name. */
function madeUp({ patches }: PatchSet): Float64Array {
	const out = new Float64Array(3 * patches.length);
	for (const [i, { key }] of patches.entries()) {
		let hash = 2166136261;
		for (let k = 0; k < key.length; k++) hash = Math.imul(hash ^ key.charCodeAt(k), 16777619);
		for (let c = 0; c < 3; c++) out[3 * i + c] = ((hash >>> (8 * c)) & 255) / 64;
	}
	return out;
}

/** Greatest difference of two banks, as a share of the brightest value. */
function apart(a: DisplayProduct, b: DisplayProduct): number {
	let [worst, most] = [0, 0];
	const banks = (of: DisplayProduct) => [[of.irradiance, of.exponent], [of.surface?.values, of.surface && -Math.log2(of.surface.decode)]] as const;
	for (const [i, [mine, exponent]] of banks(a).entries()) {
		const [theirs, other] = banks(b)[i]!;
		if (!mine || !theirs) {
			if (mine !== theirs && (mine || theirs)) return Infinity;
			continue;
		}
		if (mine.length !== theirs.length) return Infinity;
		for (let k = 0; k < mine.length; k++) {
			if (k % 4 === 3) continue;
			const [x, y] = [DataUtils.fromHalfFloat(mine[k]!) * 2 ** -exponent!, DataUtils.fromHalfFloat(theirs[k]!) * 2 ** -other!];
			worst = Math.max(worst, Math.abs(x - y));
			most = Math.max(most, Math.abs(y));
		}
	}
	return most > 0 ? worst / most : Infinity;
}
const partsApart = (a: DisplayProduct, b: DisplayProduct): number => {
	let worst = 0;
	for (const part of ['sky', 'bounceOne', 'remaining'] as const) {
		const [mine, theirs] = [a.components![part], b.components![part]];
		let [off, most] = [0, 1e-30];
		for (let i = 0; i < theirs.length; i++) {
			off = Math.max(off, Math.abs(mine[i]! - theirs[i]!));
			most = Math.max(most, Math.abs(theirs[i]!));
		}
		worst = Math.max(worst, mine.length === theirs.length ? off / most : Infinity);
	}
	return worst;
};

export async function displayFollowed(update: Update, { options, reflectance, sources }: CausticJob, sites: number, components = false, most = EDITS.length) {
	const device = (await openDevice()) as GpuDevice;
	const scene = new OpticalScene();
	const pending: OccurrenceBoundsChange[] = [];
	let acceptance = update.epoch.acceptance;
	const install = (next: Partial<Update>) => {
		const installed = scene.install({ ...update, changed: [], moved: [], removed: [], ...next, epoch: { ...update.epoch, acceptance: ++acceptance } });
		if (installed.status !== 'installed') throw new Error(installed.reason);
		pending.push(...installed.bounds);
	};
	install({ changed: update.changed });
	const byDrawable = new Map(reflectance);
	const table = new Map(
		[...scene.occurrences.values()].flatMap(({ materials }) =>
			materials.flatMap((material) => {
				const entry = material && byDrawable.get(material.drawableId ?? material.id);
				return material && entry ? [[material.id, entry] as const] : [];
			}),
		),
	);
	const size = ({ path }: Record_) => {
		const { min, max } = scene.occurrences.get(path)!.bounds;
		return max.distanceTo(min);
	};
	/** What an edit moves: neither the shell of the World nor its specks. */
	const largest = Math.max(...update.changed.map(size));
	const movable = update.changed.filter((record) => size(record) > 0.05 && size(record) < largest / 2).sort((a, b) => size(b) - size(a));
	if (movable.length < 2) throw new Error('nothing-to-move');
	const layout = layoutOf(scene, sites);
	let display: DisplayRequest = { level: 'coarse', ...layout, sky: sources.sky, components };
	const keys: { key: string; normals: readonly (readonly [number, number, number])[] }[] = [];
	const tile = paddedOctTile(IRRADIANCE_SIZE);
	for (const origin of layout.sites) if (origin) keys.push({ key: displayPointKey('coarse', origin, null), normals: tile });
	for (const [chart, x, y] of recordedSamples(layout.charts!)) keys.push({ key: displayPointKey('coarse', chartPosition(chart, x, y), chart.normal), normals: chartNormals(chart) });

	const open = () => {
		const capacity = createOpticalCapacity();
		return { capacity, engine: new DiffuseEngine(options), rays: createGpuPatchRays({ capacity, device: async () => device }) };
	};
	type Own = ReturnType<typeof open>;
	const nobody: PointHelp = { fewest: 0, open() {}, helpers: () => [], end() {} };
	const solve = async ({ engine, rays }: Own, changes: readonly OccurrenceBoundsChange[], stopAfter = Infinity, same = false, held = false) => {
		const here = rays.begin(scene, () => nobody);
		const begun: PointHelp = held ? { ...here, display: null } : here;
		let checks = 0;
		const from = performance.now();
		const result = await engine.update(scene, { reflectance: table, sources, receivers: [], changes, same, display, help: begun, slice: 0, pause: yieldCooperative, shouldStop: () => ++checks > stopAfter });
		begun.end();
		return { result, checks, ms: performance.now() - from };
	};
	/** The display of what `mine` has solved, by whoever has no ray yet. */
	const anew = async ({ engine }: Own, here: boolean) => {
		const solved = engine.solve()!;
		const { set } = solved.state;
		const own = createGpuPatchRays({ capacity: createOpticalCapacity(), device: async () => device });
		const begun = own.begin(scene, () => nobody);
		begun.open(set.occurrences);
		const from = performance.now();
		const { offset, shadowRays, seed } = engine.options;
		const { x, first } = solved.published;
		const none = { state: { points: new Map(), set: null }, previous: null, reused: new Set<string>(), boxes: [] };
		const gathered = await gatherDisplay(scene, set, { x, first, fog: sources.fog }, display, none, async () => {}, sources.lights, offset, shadowRays, seed, here ? { ...begun, display: null } : begun);
		begun.end();
		return { ...gathered, set, ms: performance.now() - from, status: own.status().display };
	};
	/** How the solve of `mine` differs from one that begins anew with exchange rays on the host. */
	const exchangeApart = async ({ engine }: Own) => {
		const other = open();
		const whole = display;
		display = { ...display, sites: [], charts: null };
		const { ms, result } = await solve(other, [], Infinity, false, true);
		display = whole;
		const [a, b] = [engine.solve()!, other.engine.solve()!];
		const unlike = (x: ArrayLike<number> | undefined, y: ArrayLike<number> | undefined) => {
			if (!x || !y) return x === y ? 0 : Infinity;
			if (x.length !== y.length) return Infinity;
			let count = 0;
			for (let i = 0; i < x.length; i++) if (!Object.is(x[i], y[i])) count++;
			return count;
		};
		const far = (x: Float64Array, y: Float64Array) => {
			if (x.length !== y.length) return Infinity;
			let [off, most] = [0, 1e-30];
			for (let i = 0; i < y.length; i++) {
				if (Number.isNaN(x[i]!) && Number.isNaN(y[i]!)) continue;
				off = Math.max(off, Math.abs(x[i]! - y[i]!));
				most = Math.max(most, Math.abs(y[i]!));
			}
			return off / most;
		};
		/**
		 * Per-patch, per-colour local parity check with finite requirement and arithmetic-derived
		 * dark floor (no global peak masking). For 8-level FP32 binary reduction + 2 products,
		 * gamma_10 = 10u / (1 - 10u) ~= 5.96e-7 (u = 2^-24); darkFloor = 1e-12 catches any missing
		 * faint term (e.g. 5e-8) even next to a 1.0 peak.
		 */
		const U_F32 = 2 ** -24;
		const GAMMA_10 = (10 * U_F32) / (1 - 10 * U_F32);
		const localParity = (
			x: Float64Array,
			y: Float64Array,
			rel = 4 * GAMMA_10,
			darkFloor = 1e-12,
			subtracted?: Float64Array,
		) => {
			if (x.length !== y.length) return { ok: false, worstRatio: Infinity, nonFinite: 1 };
			let worstRatio = 0;
			let nonFinite = 0;
			for (let i = 0; i < y.length; i++) {
				const a = x[i]!;
				const b = y[i]!;
				if (!Number.isFinite(a) || !Number.isFinite(b)) {
					nonFinite++;
					continue;
				}
				const cancelFloor = subtracted ? 32 * Number.EPSILON * Math.abs(subtracted[i]!) : 0;
				const allowance = rel * Math.abs(b) + cancelFloor + darkFloor;
				const ratio = Math.abs(a - b) / allowance;
				if (ratio > worstRatio) worstRatio = ratio;
			}
			return { ok: nonFinite === 0 && worstRatio <= 1, worstRatio, nonFinite };
		};
		// Missing-term negative controls: verify dropped faint 5e-8 ray, channel swap, and paired NaN all fail.
		const parityNegatives = (() => {
			const ref = Float64Array.of(1.0, 0.5, 5e-8, 0.2, 0.1, 0.05);
			const dropped = Float64Array.of(1.0, 0.5, 0.0, 0.2, 0.1, 0.05);
			const swapped = Float64Array.of(0.5, 1.0, 5e-8, 0.2, 0.1, 0.05);
			const nanRef = Float64Array.of(1.0, Number.NaN, 0.0);
			const nanGot = Float64Array.of(1.0, Number.NaN, 0.0);
			const caughtDropped = !localParity(dropped, ref).ok;
			const caughtSwapped = !localParity(swapped, ref).ok;
			const caughtPairedNan = !localParity(nanGot, nanRef).ok;
			return {
				caughtDropped,
				caughtSwapped,
				caughtPairedNan,
				allCaught: caughtDropped && caughtSwapped && caughtPairedNan,
			};
		})();
		// Separate sky-only and lamp-only parity against the same inputs.
		const skyGpu = new Float64Array(a.published.first.length);
		const skyHost = new Float64Array(b.published.first.length);
		const skyRadiance = skyRadianceOf(sources.sky);
		if (a.state.exchange) {
			await residentSky(
				a.state.exchange,
				scene,
				a.state.set,
				DEFAULT_OPTIONS,
				sources.sky?.field ?? null,
				sources.fog,
				skyRadiance,
				`${sources.key}|sky-parity`,
				skyGpu,
				async () => {},
			);
		}
		b.state.rows.forEach((row, i) => {
			skyIrradiance(row, skyRadiance, skyHost, i * 3);
		});
		const lampGpu = Float64Array.from(a.published.first, (v, i) => v - skyGpu[i]!);
		const lampHost = Float64Array.from(b.published.first, (v, i) => v - skyHost[i]!);
		const held = isHeld(a.state.operator);
		// The display may have needed the room of the links once the light was there. As the next solve would.
		let mineNow = a.state.operator;
		const evicted = isHeld(mineNow) && !mineNow.links.there();
		if (evicted && a.state.exchange) {
			const links = await residentLinks(a.state.set, a.state.exchange, sources.fog, async () => {});
			if (links) mineNow = operatorOfLinks(a.state.set, a.state.exchange, 0, links);
		}
		const [p, q] = [(await operatorRows(mineNow))!, (await operatorRows(b.state.operator))!];
		if (result === 'cancelled') throw new Error('cancelled');
		if (!p || !q) throw new Error('the exchange cannot be read back');
		// The same links in 64 bits, to far less than the tolerance: no light may be further off than was proved.
		const { rho, send = rho, h0 } = result.patches;
		const exact = solveExactly(p, send, h0, null, { tolerance: 1e-11, maxSweeps: 4000, solver: 'sweep' }, undefined, null, rho);
		const { x } = a.published;
		const proved = a.published.result.solve;
		let error = 0;
		for (let k = 0; k < x.length; k++) error = Math.max(error, Math.abs(x[k]! - exact.x[k]!));
		const there = a.state.exchange;
		// What the host makes of the sums, in 64 bits: that of its own rays to the last bit.
		const summed = there && buildOperator(a.state.set, there, 0, 'balance', sources.fog);
		// The same rays with the spectral weights of glass, as a solve with caustic light has them.
		const spectral = { links: Infinity, apart: Infinity, moved: 0, dimmed: false };
		const coupled: Coupled[] = [];
		if (there) {
			const work = { rays: 0, triangles: 0, uncertain: 0 };
			const weighed = await spectralExchange(scene, there, work, async () => {});
			const links = await residentLinks(a.state.set, weighed, sources.fog, async () => {}, true);
			const heldLinks = links && operatorOfLinks(a.state.set, weighed, 0, links);
			const mine = heldLinks && (await operatorRows(heldLinks));
			for (const _ of completeSpectralChords(scene, b.state.rows, work));
			const theirs = buildOperator(b.state.set, b.state.rows, 0, 'balance', sources.fog, 'spectral');
			if (mine) {
				spectral.links = unlike(mine.rowPtr, theirs.rowPtr) + unlike(mine.col, theirs.col);
				spectral.apart = Math.max(far(mine.value, theirs.value), mine.valueRgb || theirs.valueRgb ? far(mine.valueRgb!, theirs.valueRgb!) : 0);
				spectral.moved = far(theirs.value, q.value);
				// Light of a caustic on a few patches, of either sign as spectral lanes have it: with the
				// light of the World, and alone, where what comes to patches far from it shows by itself.
				const peak = Math.max(...h0);
				const caustic = Float64Array.from(rho, (share, k) => (Math.floor(k / 3) % 37 === 5 ? share * peak * [1, 0.4, -0.2][k % 3]! : 0));
				const packed = packD1OperatorForGpu(mine, send);
				for (const [name, sky] of [['joint', h0], ['alone', new Float64Array(h0.length)]] as const) {
					const b = sky.map((v, k) => rho[k]! * v + caustic[k]!);
					const there = await solveHeld(heldLinks, send, b, null, 1e-3, async () => {});
					// As the engine does it: the host goes on in 64 bits where the device has no proof.
					const again = performance.now();
					const gpu = there.solution ?? solveExactly(mine, send, sky, there.near, { tolerance: 1e-3, maxSweeps: 500, solver: 'sweep' }, undefined, caustic, rho);
					const refinedMs = there.solution ? 0 : performance.now() - again;
					const inWorker = solvePackedD1CpuReference(packed, b, null, 1e-3, 512);
					const began = performance.now();
					const best = (of: typeof mine) => solveExactly(of, send, sky, null, { tolerance: 1e-11, maxSweeps: 4000, solver: 'sweep' }, undefined, caustic, rho);
					const reference = best(mine);
					const ms = performance.now() - began;
					const fromHost = best(theirs);
					const off = (x: Float64Array, y: Float64Array, only = (_: number) => true) => x.reduce((most, v, k) => (only(k) ? Math.max(most, Math.abs(v - y[k]!)) : most), 0);
					const near = new Uint8Array(mine.n);
					for (let i = 0; i < mine.n; i++)
						for (let e = mine.rowPtr[i]!; e < mine.rowPtr[i + 1]!; e++) if (mine.col[e]! % 37 === 5 || i % 37 === 5) near[i] = 1;
					const remote = (k: number) => !near[Math.floor(k / 3)];
					const zero = new Float64Array(b.length);
					coupled.push({
						name,
						gpu: {
							status: gpu.status,
							near: there.near !== null,
							sweeps: gpu.sweeps,
							device: !!gpu.device,
							refinedMs: Math.round(refinedMs),
							error: off(gpu.x, reference.x),
							endToEndError: off(gpu.x, fromHost.x),
							bound: gpu.bound,
						},
						worker: { error: off(inWorker.x, reference.x), bound: inWorker.certifiedBound, packing: packed.packedPerturbationNorm },
						exact: reference.bound,
						hostExact: fromHost.bound,
						referenceMs: Math.round(ms),
						peak: off(reference.x, zero),
						/** What assembling and balancing on the device in 32 bits comes to in the light. */
						assembled: off(reference.x, fromHost.x),
						remote: {
							patches: near.reduce((n, one) => n + (one ? 0 : 1), 0),
							peak: off(reference.x, zero, remote),
							error: off(gpu.x, reference.x, remote),
							endToEndError: off(gpu.x, fromHost.x, remote),
						},
					});
				}
			}
			spectral.dimmed = dimmedSums(there);
		}
		return {
			there: there !== null,
			spectral,
			coupled,
			/** Whether openings of the World guide its rays, which then weigh all kinds of shares. */
			guided: !!there?.guide?.table.portals.length,
			patches: q.n,
			castRays: b.state.rows.reduce((sum, { cast }) => sum + cast, 0),
			castsDiffer: there ? unlike(there.rows.map(({ cast }) => cast), b.state.rows.map(({ cast }) => cast)) : Infinity,
			acceptedDiffer: there ? unlike(there.rows.map(({ accepted }) => accepted), b.state.rows.map(({ accepted }) => accepted)) : Infinity,
			linksDiffer: unlike(p.rowPtr, q.rowPtr) + unlike(p.col, q.col),
			/** Entries that are not the same to the last bit, and how far they are apart. */
			valuesDiffer: unlike(summed?.value, q.value) + unlike(summed?.valueRgb, q.valueRgb),
			valuesApart: summed ? far(summed.value, q.value) : Infinity,
			/** What the device assembled and balanced, against that. */
			device: p.device ?? null,
			deviceApart: Math.max(far(p.value, q.value), far(p.rowSum, q.rowSum), p.valueRgb && q.valueRgb ? far(p.valueRgb, q.valueRgb) : 0),
			seenApart: far(p.observed, q.observed),
			massApart: Math.abs(p.projectionMass / q.projectionMass - 1),
			firstApart: far(a.published.first, b.published.first),
			firstLocal: localParity(a.published.first, b.published.first),
			skyLocal: localParity(skyGpu, skyHost),
			lampLocal: localParity(lampGpu, lampHost, 5e-4, 1e-11, skyHost),
			parityNegatives,
			/** Whether the ways to lamps are there, too. */
			lamps: a.state.lamps !== null,
			sweeps: p.balanceSweeps,
			links: p.col.length,
			/** How the parts of the exchange came out, with the rows in each kind. */
			parts: p.balance
				.flatMap(({ components }) => components)
				.reduce<Record<string, [number, number]>>((sum, { outcome, rows }) => {
					const [n, all] = sum[outcome] ?? [0, 0];
					return { ...sum, [outcome]: [n + 1, all + rows] };
				}, {}),
			lampKinds: [...(a.state.lamps?.lamps.values() ?? [])].map(({ light }) => light.kind),
			/** A warm start ends elsewhere within the tolerance. */
			lightApart: far(a.published.x, b.published.x),
			/** Whether links and solve stayed on the device, and what that proved. */
			held,
			evicted,
			solve: { device: !!proved.device, steps: proved.sweeps, status: proved.status, q: proved.q, bound: proved.bound, error, exact: exact.bound },
			heldMs: Math.round(ms),
		};
	};
	const asked = (set: PatchSet): GatherAsked => ({ points: keys, sent: madeUp(set), sky: () => ({ name: 'made up', radiance: () => Array.from({ length: 384 }, (_, j) => [1 + (j % 5), 2, 0.1 * (j % 7)] as [number, number, number]) }), fog: sources.fog, checkpoint: async () => {} });

	const enlarge = () => {
		const from = display.sites.length;
		display = { ...display, sites: layoutOf(scene, 2 * from).sites };
		keys.length = 0;
		for (const origin of display.sites) if (origin) keys.push({ key: displayPointKey('coarse', origin, null), normals: tile });
		for (const [chart, x, y] of recordedSamples(layout.charts!)) keys.push({ key: displayPointKey('coarse', chartPosition(chart, x, y), chart.normal), normals: chartNormals(chart) });
	};
	const mine = open();
	const kept: { solve: ReturnType<DiffuseEngine['solve']>; places: ReadonlyMap<string, Record_ | null> }[] = [];
	/** Where every record is now; `null` for one that is gone. */
	let now = new Map<string, Record_ | null>(update.changed.map((record) => [record.path, record]));
	const put = (next: Map<string, Record_ | null>) => {
		const changed = [...next].flatMap(([path, record]) => (record && now.get(path) !== record ? [record] : []));
		const removed = [...next].flatMap(([path, record]) => (!record && now.get(path) ? [path] : []));
		now = next;
		if (changed.length || removed.length) install({ changed, removed });
	};
	const results: Record<string, unknown>[] = [];
	let typical = 0;
	for (const { name, move, remove, restore, stops = [], back, more = false, crowded } of EDITS.slice(0, most)) {
		const next = new Map(now);
		if (move) {
			const record = movable[move[0]]!;
			next.set(record.path, { ...record, world: record.world.map((value, i) => value + (i >= 12 && i < 15 ? move[1][i - 12]! : 0)) } as Record_);
		}
		if (remove !== undefined) next.set(movable[remove]!.path, null);
		if (restore) for (const record of update.changed) next.set(record.path, record);
		if (back !== undefined) {
			put(new Map(kept[back]!.places));
			pending.length = 0;
			mine.engine.resume(kept[back]!.solve!);
		} else put(next);
		if (more) enlarge();
		if (crowded) {
			const { limits, used } = mine.capacity.stats();
			const ask = () => mine.capacity.reserve('somebody-else', { gpu: limits.gpu - used.gpu + 1, cpu: 0 }, 'reproducible-cache', 1e12);
			// Buffers that were let go stay charged until the device is done with them.
			let lease = ask();
			for (let i = 0; i < 100 && !lease; i++, lease = ask()) await new Promise((resolve) => setTimeout(resolve, 10));
			if (!lease) throw new Error('nothing-made-room');
			lease.release();
		}
		const before = mine.rays.status().display;
		let stopped = 0;
		for (const share of stops) {
			// An update that is stopped leaves its changes to the next.
			const { result } = await solve(mine, [...pending], more ? share : Math.max(1, Math.round(share * typical)), more);
			if (result === 'cancelled') stopped++;
			else pending.length = 0;
		}
		const ours = await solve(mine, [...pending], Infinity, more);
		pending.length = 0;
		if (ours.result === 'cancelled') throw new Error('cancelled');
		typical = ours.checks;
		kept.push({ solve: mine.engine.solve(), places: new Map(now) });
		const after = mine.rays.status().display;
		const exchange = await exchangeApart(mine);
		const [theirs, here] = [await anew(mine, false), await anew(mine, true)];
		const product = ours.result.display!;
		const { set } = theirs;
		const [a, b] = [mine.engine.displayRetained('coarse')!.state.resident?.rays, theirs.state.resident?.rays];
		const refused = [after.refused, theirs.status.refused].filter(Boolean);
		if (!a || !b) {
			results.push({ name, refused, rays: 0, stopped });
			continue;
		}
		// The rays, one by one.
		const names = keys.map(({ key }) => key);
		const [left, right] = [await a.read(names), await b.read(names)];
		const rayReadKb = Math.round((mine.rays.status().display.rayReadBytes - after.rayReadBytes) / 1024);
		let [rays, differ, hostDiffers, tinted] = [0, 0, 0, 0];
		for (const key of names) {
			const [x, y, z] = [left!.get(key)!, right!.get(key)!, here.state.points.get(key)!];
			for (let k = 0; k < y.target.length; k++) {
				rays++;
				const want = y.target[k]!;
				const [p, q, r] = [x.transmission.get(k), y.transmission.get(k), z.transmission.get(k)];
				if (q) tinted++;
				if (x.target[k]! !== want || String(p) !== String(q)) differ++;
				if (z.target[k]! !== want || (want !== -4 && [0, 1, 2].some((c) => Math.abs((r?.[c] ?? 1) - (q?.[c] ?? 1)) > 1e-6))) hostDiffers++;
			}
		}
		// Light that tells how far each ray goes, too, where there is fog.
		const [one, other] = [await a.gather(asked(set)), await b.gather(asked(set))];
		let gathersDiffer = one && other ? 0 : Infinity;
		for (const [i, p] of (one ?? []).entries()) {
			const q = other![i]!;
			if (p.peak !== q.peak || p.hits !== q.hits || p.lost !== q.lost || p.uncertain !== q.uncertain || p.unknown || p.values.some((value, k) => value !== q.values[k])) gathersDiffer++;
		}
		const { stats } = product;
		results.push({
			name,
			refused,
			stopped,
			rays,
			tinted,
			differ,
			hostDiffers,
			gathersDiffer,
			solved: ours.result.status,
			/** Against a new store, and against rays that the host holds. */
			productApart: apart(product, theirs.product),
			hostApart: apart(product, here.product),
			partsApart: components ? partsApart(product, here.product) : 0,
			/** Rays of stopped updates that did not have to be cast again. */
			points: keys.length,
			recast: stats.recast,
			retained: stats.retained,
			doubts: [stats.uncertain, theirs.product.stats.uncertain, here.product.stats.uncertain],
			lost: [stats.lost, theirs.product.stats.lost, here.product.stats.lost],
			cast: after.cast - before.cast,
			pending: after.pending - before.pending,
			stale: after.stale - before.stale,
			swapped: after.swapped - before.swapped,
			readKb: Math.round((after.readBytes - before.readBytes) / 1024),
			sentKb: Math.round((after.writtenBytes - before.writtenBytes) / 1024),
			/** Rays brought to the host for whoever needs them there, of this many in all. */
			rayReadKb,
			allRaysKb: Math.round((2 * rays) / 1024),
			maps: after.maps - before.maps,
			sumsKb: Math.round((after.sumReadBytes - before.sumReadBytes) / 1024),
			exchangeMs: Math.round(ours.result.work.milliseconds.exchange + ours.result.work.milliseconds.refine),
			skyMs: Math.round(ours.result.work.milliseconds.shadows),
			exchange,
			deviceKb: Math.round(after.bytes / 1024),
			generations: after.generations,
			dropped: after.dropped,
			lastDrop: after.lastDrop,
			solveMs: Math.round(ours.ms),
			/** What the budget refused last, if it did. */
			short: mine.capacity.stats().lastRefusal,
			phases: Object.fromEntries(
				Object.entries(ours.result.work.milliseconds)
					.map(([phase, ms]) => [phase, Math.round(ms)] as const)
					.filter(([, ms]) => ms > 0),
			),
			displayMs: [ours.result.work.milliseconds.display, theirs.ms, here.ms].map(Math.round),
		});
	}
	return { results, capacity: mine.capacity.stats() };
}
