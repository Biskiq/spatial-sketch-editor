/**
 * G4 C1e · exchange rays that stay on the device that cast them. The host works out once where the
 * rays of a patch start and lead, and from then on reads only what they add up to: how many met each
 * patch, which leave the World, and the few that something dimmed. After an edit it reads that of
 * patches with a stale ray alone. Rays weigh whole steps, so the sums are exact and the operator is
 * that of the same rays held on the host; only what fog takes is rounded once for each ray.
 *
 * A row grows by whole chunks, each as long as all before it, so any prefix that refinement asks for
 * is a sum of chunks.
 */
import type { SkyRadianceMapData } from '../atmosphere/spectral/field';
import type { Vec3 } from '../atmosphere/types';
import type { OpticalScene } from '../optics/scene';
import {
	castRay,
	classify,
	countHit,
	emptyRow,
	rayOf,
	REJECTED,
	WEIGHT_STEP,
	type CastWork,
	type PatchSet,
	type RayRow,
} from './exchange';
import { coveredArea, disagreement, shared } from './operator';
import {
	keepDoubts,
	keepLinks,
	type KeptDoubts,
	type KeptLinks,
	type LinkRows,
} from './kept-links';
import type { DiffuseWork } from './passes';
import { newPortalStats, PortalGuide } from './portal';
import { streamForKey, vec3 } from './random';
import {
	OWN_WAYS,
	ResidentLost,
	type OwnLinks,
	type OwnRays,
	type RaySums,
	type ResidentDisplay,
	type ResidentPoint,
	type ResidentRays,
} from './resident-rays';
import { samePatch, type Box } from './retention';
import type { DiffuseOptions, Rgb } from './types';
import { fogDepth, type Fog } from '../weather/bounds';
import { queryOpticalScene } from '../optics/query';

/** Rays that one chunk may have: what the device adds up at a time. */
const CHUNK_MOST = 256;
/** Rejected by covered material, as the device names it. */
const REJECTED_THERE = -8;

/** What the rays of a row met, without the rays. */
export type RowSums = {
	readonly cast: number;
	readonly accepted: number;
	/** What each of its first chunks adds up to, with the ray that it begins with. */
	readonly chunks: readonly { readonly from: number; readonly sums: RaySums }[];
	/** Where a ray starts and leads, as the device has it. */
	readonly way: (k: number) => { readonly origin: Vec3; readonly direction: Vec3 };
	/** The weight of one ray, and what fog leaves of it. */
	readonly weigh: (k: number) => { readonly weight: number; readonly through: number };
};
export type SummedRows = {
	readonly rows: readonly RowSums[];
	/** Which patch each place is of, or -1. */
	readonly patchAt: Int32Array;
};
type SkySum = {
	readonly key: string;
	readonly chunks: readonly RaySums[];
	readonly value: Rgb;
};
export type ResidentExchange = SummedRows & {
	readonly rays: ResidentRays;
	/** What the rays of each patch are called for as long as it stays. */
	readonly names: readonly string[];
	/** Chunks that each patch has, of which refinement may use fewer. */
	readonly stored: readonly number[];
	/** What rays were drawn with, to work one out again. */
	readonly guide: PortalGuide | null;
	readonly uncertain: number;
	readonly lost: number;
	/** The proposal that the rays were drawn from; `''` for none. */
	readonly proposal: string;
	/** Light of the sky by the name of a patch, for the sky and the rays that it was added up of. */
	readonly sky: Map<string, SkySum>;
	/** What this exchange and those before it were put together into, the last one first. */
	readonly links: KeptLinks[];
	/** How far patches were from saying the same of one another, by the pass that asked. */
	readonly doubts: readonly KeptDoubts[];
};
/** Patches whose doubt is this close to `DOUBT` are for 64 bits to judge. */
const CLOSE = 1e-3;
/** Patches that are further than this from saying the same as others get more rays (`exchangePhase`). */
const DOUBT = 2;
/** As many as the device keeps. */
const KEPT_LINKS = 4;

let serial = 0;
const chunkKey = (name: string, chunk: number) => `${name}/${chunk}`;

/** Where chunks begin and the last one ends, or `null` where one would be too long. */
export function chunkBounds({ rays, maxRays }: DiffuseOptions): number[] | null {
	const bounds = [0, rays];
	while (bounds.at(-1)! < maxRays) bounds.push(Math.min(maxRays, 2 * bounds.at(-1)!));
	return bounds.every((to, i) => i === 0 || to - bounds[i - 1]! <= CHUNK_MOST) ? bounds : null;
}

/** The same guide with counts of its own: rays that are worked out again are no new ones. */
function guideOf(guide: PortalGuide | null): PortalGuide | null | undefined {
	if (!guide) return null;
	const plain = guide.plain();
	return plain ? new PortalGuide(plain.table, plain.shares, null, newPortalStats()) : undefined;
}
/** Whether the device can add up rays drawn like this: 256 of them must weigh less than 1024. */
export const canSum = (guide: PortalGuide | null): boolean =>
	!guide || (guide.streamDomain === '' && guide.stats.cosineShare > 0.25 && !!guide.plain());

/**
 * The chunks of a patch as one row. Made out here, as rows stay with the exchange: one made
 * in the phase would hold all that the phase was given, which is the solve and the exchange before.
 */
function summedRow(
	from: {
		readonly scene: OpticalScene;
		readonly set: PatchSet;
		readonly options: DiffuseOptions;
		readonly guide: PortalGuide | null;
		readonly fog: Fog;
	},
	i: number,
	cast: number,
	chunks: RowSums['chunks'],
): RowSums {
	const { scene, set, options, guide, fog } = from;
	const accepted = chunks.reduce((sum, { sums }) => sum + sums.accepted, 0);
	const rayAt = (k: number) => {
		const patch = set.patches[i]!;
		const sample = streamForKey(options.seed, patch.samplingKey ?? patch.key, '');
		const occurrence = scene.occurrences.get(patch.path)!;
		return rayOf(patch, occurrence, sample, k, options.offset, guide)!;
	};
	const at = (v: Vec3) => vec3((c) => Math.fround(v[c]!));
	const way = (k: number) => {
		const { origin, direction } = rayAt(k);
		return { origin: at(origin), direction: at(direction) };
	};
	const weigh = (k: number) => {
		const ray = rayAt(k);
		if (!fog?.length) return { weight: ray.weight, through: ray.weight };
		const { from, sums } = chunks.findLast(({ from }) => from <= k)!;
		const { distance } = sums.dimmed.find((one) => one.k === k - from)!;
		const depth = fogDepth(fog, at(ray.origin), at(ray.direction), distance);
		return { weight: ray.weight, through: ray.weight * Math.exp(-depth) };
	};
	return { cast, accepted, chunks, way, weigh };
}

/** The rays `from … to` of a patch, as `castInto` casts them. */
function chunkRays(
	scene: OpticalScene,
	set: PatchSet,
	index: number,
	from: number,
	to: number,
	{ seed, offset }: DiffuseOptions,
	guide: PortalGuide | null,
	again: PortalGuide | null,
): OwnRays {
	const patch = set.patches[index]!;
	const occurrence = scene.occurrences.get(patch.path)!;
	const ray = (k: number) => {
		const sample = streamForKey(seed, patch.samplingKey ?? patch.key, '');
		return rayOf(patch, occurrence, sample, k, offset, again);
	};
	return {
		count: to - from,
		rows() {
			const sample = streamForKey(seed, patch.samplingKey ?? patch.key, '');
			const rows = new Float32Array(8 * (to - from));
			for (let k = from; k < to; k++) {
				const found = rayOf(patch, occurrence, sample, k, offset, guide);
				const at = 8 * (k - from);
				if (!found) rows[at + 3] = -1;
				else {
					rows.set(found.direction, at);
					rows.set(found.origin, at + 4);
					rows[at + 7] = found.weight;
				}
			}
			return rows;
		},
		cast(k, work) {
			const { origin, direction } = ray(from + k)!;
			const hit = classify(set, castRay(scene, origin, direction, work));
			countHit(work, hit.target);
			const { target, distance, transmission } = hit;
			// A way through glass is told apart even where the glass takes nothing.
			const dims = target >= 0 ? hit.chord : target === -1 && transmission.some((t) => t !== 1);
			return { target, distance, left: dims ? transmission : null };
		},
	};
}

export async function residentExchangePhase(args: {
	readonly scene: OpticalScene;
	readonly set: PatchSet;
	/** The exchange to go on from, and the patches that it is of. */
	readonly previous: { readonly exchange: ResidentExchange; readonly set: PatchSet } | null;
	readonly reused: ReadonlySet<string>;
	readonly boxes: readonly Box[];
	readonly options: DiffuseOptions;
	readonly work: DiffuseWork;
	readonly device: ResidentDisplay;
	readonly guide: PortalGuide | null;
	readonly fog: Fog;
	readonly checkpoint: () => Promise<void>;
}): Promise<{ exchange: ResidentExchange; exchangeChanged: boolean } | null> {
	const { scene, set, reused, boxes, options: o, work, device, guide, fog, checkpoint } = args;
	const bounds = chunkBounds(o);
	const again = guideOf(guide);
	if (!bounds || again === undefined || !canSum(guide)) return null;
	const proposal = guide?.key ?? '';
	// Rays of another proposal lead elsewhere.
	const previous = args.previous?.exchange.proposal === proposal ? args.previous : null;
	const names: string[] = [];
	const stored: number[] = [];
	/** Rays that each row used before; none of a new one. */
	const before: number[] = [];
	let exchangeChanged = !previous || previous.set.patches.length !== set.patches.length;
	for (const [i, patch] of set.patches.entries()) {
		const old = previous ? samePatch(previous.set, patch, reused) : undefined;
		if (old !== i) exchangeChanged = true;
		names.push(old === undefined ? `patch-${++serial}` : previous!.exchange.names[old]!);
		stored.push(old === undefined ? 1 : previous!.exchange.stored[old]!);
		before.push(old === undefined ? 0 : previous!.exchange.rows[old]!.cast);
	}
	const pointsOf = (index: number, first: number, end: number): ResidentPoint[] =>
		Array.from({ length: end - first }, (_, n) => {
			const c = first + n;
			return {
				key: chunkKey(names[index]!, c),
				origin: vec3((k) => set.patches[index]!.triangles[k]!),
				hemisphere: null,
				own: chunkRays(scene, set, index, bounds[c]!, bounds[c + 1]!, o, guide, again),
			};
		});
	const all: ResidentPoint[] = [];
	for (const [i, chunks] of stored.entries()) {
		all.push(...pointsOf(i, 0, chunks));
		if (i % 64 === 63) await checkpoint();
	}
	const asked = { stride: OWN_WAYS, set, checkpoint, work: work.exchange };
	const followed = await device.follow({
		...asked,
		points: all,
		previous: previous && { rays: previous.exchange.rays, set: previous.set },
		reused,
		boxes,
		onStart() {},
	});
	if (!followed) return null;
	const { rays } = followed;
	work.exchange.recast += followed.recast;
	work.exchange.retained += followed.retained;
	if (followed.recast) exchangeChanged = true;

	/** Of every chunk that there is, as rows use more of them. */
	let known = await rays.sums(
		all.map(({ key }) => key),
		fog,
	);
	if (!known) return null;
	const depth = names.map(() => 1);
	const from = { scene, set, options: o, guide: again, fog };
	const rowOf = (i: number): RowSums => {
		const chunks = Array.from({ length: depth[i]! }, (_, c) => ({
			from: bounds[c]!,
			sums: known!.of.get(chunkKey(names[i]!, c))!,
		}));
		return summedRow(from, i, bounds[depth[i]!]!, chunks);
	};
	const rows = names.map((_, i) => rowOf(i));
	const summed = (): SummedRows => ({ rows, patchAt: known!.patchAt });
	const doubts: KeptDoubts[] = [];
	for (let pass = 1; pass < bounds.length - 1; pass++) {
		await checkpoint();
		const now = linkRows(set, names, summed(), fog);
		const kept = await keepDoubts(now, previous?.exchange.doubts[pass - 1], (only) =>
			rays.doubts({ ...rowsAlone(now, only), only, checkpoint }),
		);
		if (kept) doubts[pass - 1] = kept;
		// So the same patches get more rays as where the host adds up all of them.
		const z =
			kept && !kept.doubts.some((z) => Math.abs(z - DOUBT) < CLOSE)
				? kept.doubts
				: disagreement(set, summed());
		const finer = rows.flatMap((_, i) =>
			z[i]! > DOUBT && depth[i]! < bounds.length - 1 ? [i] : [],
		);
		if (!finer.length) break;
		const added = finer.flatMap((i) =>
			depth[i]! < stored[i]! ? [] : pointsOf(i, depth[i]!, depth[i]! + 1),
		);
		if (added.length) {
			const grown = await device.follow({
				...asked,
				points: added,
				previous: { rays, set },
				reused: new Set(),
				boxes: [],
				grow: true,
				onStart() {},
			});
			// The same generation, or its rays went and others came.
			if (grown?.rays !== rays) return null;
			const more = await rays.sums(
				added.map(({ key }) => key),
				fog,
			);
			if (!more) return null;
			known = { of: new Map([...known.of, ...more.of]), patchAt: more.patchAt };
		}
		for (const i of finer) {
			depth[i]!++;
			stored[i] = Math.max(stored[i]!, depth[i]!);
			rows[i] = rowOf(i);
		}
	}
	for (const [i, { cast }] of rows.entries())
		if (cast !== before[i]) {
			exchangeChanged = true;
			if (cast > o.rays) work.refinedRows++;
		}
	let [uncertain, lost] = [0, 0];
	for (const sums of known.of.values()) {
		uncertain += sums.uncertain;
		lost += sums.lost;
	}
	const sky = new Map<string, SkySum>();
	for (const name of names) {
		const old = previous?.exchange.sky.get(name);
		if (old) sky.set(name, old);
	}
	return {
		exchange: {
			...summed(),
			rays,
			names,
			stored,
			uncertain,
			lost,
			proposal,
			guide: again,
			sky,
			links: [...(previous?.exchange.links ?? [])],
			doubts,
		},
		exchangeChanged,
	};
}

/** Sums with the spectral weights of glass, by those that they were made of. */
const spectral = new WeakMap<RaySums, RaySums>();
/**
 * The exchange as `completeSpectralChords` weighs it: the light that glass leaves on the way to a
 * patch, by wavelength. It takes one query for each such ray, once for as long as the ray stands.
 */
export async function spectralExchange(
	scene: OpticalScene,
	exchange: ResidentExchange,
	work: CastWork,
	checkpoint: () => Promise<void>,
): Promise<ResidentExchange> {
	const rows: RowSums[] = [];
	for (const row of exchange.rows) {
		const chunks: { from: number; sums: RaySums }[] = [];
		for (const { from, sums } of row.chunks) {
			let own = spectral.get(sums);
			if (!own) {
				const dimmed = sums.dimmed.map((one) => {
					if (one.seat < 0) return one;
					const result = queryOpticalScene(scene, {
						kind: 'incident',
						ray: { ...row.way(from + one.k), mip: 0, blockBackfaces: true },
						dielectrics: 'chord',
						spectral: { kind: 'dual-lane' },
					});
					work.triangles += result.work.triangles;
					work.spectralChords = (work.spectralChords ?? 0) + 1;
					const found = result.status === 'incident' ? result.dielectric?.spectral : undefined;
					// Stored rays are FP32: one that now grazes another edge keeps its RGB weight.
					if (found?.kind !== 'dual-lane') return one;
					return { ...one, left: vec3((c) => Math.fround(found.laneWeights[c]!)) };
				});
				own = dimmed.some(({ seat }) => seat >= 0) ? { ...sums, dimmed } : sums;
				spectral.set(sums, own);
				if (own !== sums) await checkpoint();
			}
			chunks.push({ from, sums: own });
		}
		rows.push({ ...row, chunks });
	}
	return { ...exchange, rows };
}

/** The rows as `kept-links` compares them. */
function linkRows(
	set: PatchSet,
	names: readonly string[],
	{ rows, patchAt }: SummedRows,
	fog: Fog,
): LinkRows {
	return {
		names,
		covered: coveredArea(set, { rows, patchAt }),
		shares: Float64Array.from(rows, ({ accepted }) => (accepted ? 1 / accepted : 0)),
		sums: rows.map(({ chunks }) => chunks.map((chunk) => chunk.sums)),
		patchAt,
		fog,
	};
}
/** What the device needs to know of these patches alone, each by its place among them. */
function rowsAlone({ names, covered, shares, sums }: LinkRows, only: Uint32Array) {
	let most = 0;
	const chunks: { key: string; patch: number }[] = [];
	for (const [row, patch] of only.entries())
		for (const [c, { seats, dimmed }] of sums[patch]!.entries()) {
			most += seats.length + dimmed.length;
			chunks.push({ key: chunkKey(names[patch]!, c), patch: row });
		}
	const of = (values: Float64Array) => Float64Array.from(only, (patch) => values[patch]!);
	return { chunks, covered: of(covered), shares: of(shares), most: Math.max(1, most) };
}

/** What the patches exchange along these rays, put together where the rays are. */
export async function residentLinks(
	set: PatchSet,
	{ rays, names, rows, patchAt, links }: ResidentExchange,
	fog: Fog,
	checkpoint: () => Promise<void>,
	/** Whether light that was dimmed is as `rows` say, and not as the rays on the device do. */
	reweighed = false,
): Promise<OwnLinks | null> {
	const now = linkRows(set, names, { rows, patchAt }, fog);
	const kept = await keepLinks(now, links, (only, group) => {
		const asked = { ...rowsAlone(now, only), only, group, fog, checkpoint };
		if (!reweighed) return rays.links(asked);
		const rowOf = new Int32Array(rows.length).fill(-1);
		for (const [row, patch] of only.entries()) rowOf[patch] = row;
		const dimmed: number[] = [];
		for (const [row, patch] of only.entries()) {
			const { chunks: own, weigh } = rows[patch]!;
			for (const { from, sums } of own)
				for (const { k, seat, left } of sums.dimmed) {
					if (seat < 0) continue;
					const { through } = weigh(from + k);
					const steps = left.map((share) => shared(through, share) / WEIGHT_STEP);
					if (steps.some((some) => some > 0)) dimmed.push(row, rowOf[patchAt[seat]!]!, ...steps);
				}
		}
		return rays.links({ ...asked, dimmed: Uint32Array.from(dimmed) });
	});
	if (!kept) return null;
	links.unshift(kept);
	links.length = Math.min(links.length, KEPT_LINKS);
	return kept.links;
}

type OpenSkyRay = {
	readonly origin: Vec3;
	readonly direction: Vec3;
	readonly weight: number;
	readonly t: readonly [number, number, number] | null;
};
const openSkyRays = new WeakMap<RaySums, readonly OpenSkyRay[]>();

/** `skyIrradiance` of every patch. A row that met the same under the same sky is not added up again. */
export async function residentSky(
	{ rows, names, sky, rays, guide: again }: ResidentExchange,
	scene: OpticalScene,
	set: PatchSet,
	{ seed, offset }: DiffuseOptions,
	/** What the device adds up; the host does by `radiance` where that cannot be had. */
	field: SkyRadianceMapData | null,
	fog: Fog,
	radiance: (d: Vec3, o?: Vec3) => Rgb,
	/** Names the sky that `radiance` tells of. */
	key: string,
	out: Float64Array,
	checkpoint: () => Promise<void>,
): Promise<void> {
	const stale = rows.flatMap(({ chunks }, i) => {
		const known = sky.get(names[i]!);
		const same =
			known?.key === key &&
			known.chunks.length === chunks.length &&
			chunks.every(({ sums }, c) => sums === known.chunks[c]);
		return same ? [] : [i];
	});
	const lights = (sums: RaySums) =>
		sums.open.some((bits) => bits !== 0) || sums.dimmed.some(({ seat }) => seat < 0);
	const asked = stale.flatMap((i) =>
		rows[i]!.chunks.flatMap(({ sums }, c) => (lights(sums) ? [chunkKey(names[i]!, c)] : [])),
	);
	const found = !field || !stale.length ? null : await rays.sky(asked, field, fog, checkpoint);
	if (found) {
		let at = 0;
		for (const i of stale) {
			const { chunks, accepted } = rows[i]!;
			const sum = [0, 0, 0];
			for (const { sums } of chunks)
				if (lights(sums)) for (let c = 0; c < 3; c++) sum[c]! += found[at++]!;
			const scale = accepted ? Math.PI / accepted : 0;
			const value: Rgb = [sum[0]! * scale, sum[1]! * scale, sum[2]! * scale];
			sky.set(names[i]!, { key, chunks: chunks.map(({ sums }) => sums), value });
		}
	}
	for (const [i, { chunks, accepted }] of rows.entries()) {
		const known = sky.get(names[i]!);
		let value: Rgb;
		if (
			known?.key === key &&
			known.chunks.length === chunks.length &&
			chunks.every(({ sums }, c) => sums === known.chunks[c])
		)
			value = known.value;
		else {
			await checkpoint();
			const sum = [0, 0, 0];
			let patch: PatchSet['patches'][number] | null = null;
			let occurrence: ReturnType<OpticalScene['occurrences']['get']> | undefined;
			let sample: ReturnType<typeof streamForKey> | null = null;
			for (const { from, sums } of chunks) {
				let cached = openSkyRays.get(sums);
				if (!cached) {
					patch ??= set.patches[i]!;
					occurrence ??= scene.occurrences.get(patch.path)!;
					sample ??= streamForKey(seed, patch.samplingKey ?? patch.key, '');
					const list: OpenSkyRay[] = [];
					const dimmed = new Map(sums.dimmed.map(({ k, left }) => [k, left]));
					for (const [w, bits] of sums.open.entries())
						for (let left = bits; left !== 0; left &= left - 1) {
							const k = 32 * w + 31 - Math.clz32(left & -left);
							const ray = rayOf(patch, occurrence, sample, from + k, offset, again)!;
							const t = dimmed.get(k);
							list.push({
								origin: vec3((c) => Math.fround(ray.origin[c]!)),
								direction: vec3((c) => Math.fround(ray.direction[c]!)),
								weight: ray.weight,
								t: t ? [Math.fround(t[0]!), Math.fround(t[1]!), Math.fround(t[2]!)] : null,
							});
						}
					// Some that leave by way of glass in two words that hold no such light.
					for (const { k, seat, left } of sums.dimmed) {
						if (seat >= 0 || (sums.open[k >> 5]! >>> (k & 31)) & 1) continue;
						const ray = rayOf(patch, occurrence, sample, from + k, offset, again)!;
						list.push({
							origin: ray.origin,
							direction: ray.direction,
							weight: ray.weight,
							t: [Math.fround(left[0]!), Math.fround(left[1]!), Math.fround(left[2]!)],
						});
					}
					cached = list;
					openSkyRays.set(sums, cached);
				}
				for (const { origin, direction, weight, t } of cached) {
					const l = radiance(direction, origin);
					for (let c = 0; c < 3; c++) sum[c]! += weight * (t ? t[c]! : 1) * l[c]!;
				}
			}
			const scale = accepted ? Math.PI / accepted : 0;
			value = [sum[0]! * scale, sum[1]! * scale, sum[2]! * scale];
			sky.set(names[i]!, { key, chunks: chunks.map(({ sums }) => sums), value });
		}
		out.set(value, 3 * i);
	}
}

/**
 * The ways of the rays behind sums, as `residentRows` last worked them out: a portal guide proposes
 * each anew, which costs far more than reading what they met. Sums never change, and a chunk whose
 * rays did gets new ones, so these go with the sums and stand for them.
 */
const ways = new WeakMap<RaySums, Float32Array>();
/** For the memory ledger: what is kept beside `sums`. */
export const keptWays = (sums: RaySums): Float32Array | undefined => ways.get(sums);

/** The rows as the host would hold them, for the few who need single rays. Distances are left out. */
export async function residentRows(
	{ rays, names, rows, guide: again }: ResidentExchange,
	scene: OpticalScene,
	set: PatchSet,
	options: DiffuseOptions,
	pause: () => Promise<unknown>,
): Promise<RayRow[]> {
	const read = await rays.read(
		rows.flatMap(({ chunks }, i) => chunks.map((_, c) => chunkKey(names[i]!, c))),
	);
	if (!read) throw new ResidentLost('exchange-rays');
	const out: RayRow[] = [];
	for (const [i, { cast, accepted, chunks }] of rows.entries()) {
		const patch = set.patches[i]!;
		const row: RayRow = {
			...emptyRow(patch.key),
			cast,
			stored: cast,
			accepted,
			target: new Int32Array(cast),
			distance: new Float32Array(cast),
			origin: new Float32Array(3 * cast),
			direction: new Float32Array(3 * cast),
			transmission: new Float32Array(3 * cast),
			chord: new Uint8Array(cast),
			spectralChord: new Uint8Array(cast),
			weight: new Float32Array(cast),
		};
		for (const [c, { from, sums }] of chunks.entries()) {
			const { target, transmission } = read.get(chunkKey(names[i]!, c))!;
			let known = ways.get(sums);
			if (known?.length !== 8 * target.length) {
				known = chunkRays(scene, set, i, from, from + target.length, options, again, again).rows();
				ways.set(sums, known);
			}
			for (let k = 0; k < target.length; k++) {
				const at = from + k;
				const met = target[k]! === REJECTED_THERE ? REJECTED : target[k]!;
				row.target[at] = met;
				row.weight[at] = known[8 * k + 7]!;
				row.direction.set(known.subarray(8 * k, 8 * k + 3), 3 * at);
				row.origin.set(known.subarray(8 * k + 4, 8 * k + 7), 3 * at);
				const left = transmission.get(k);
				if (left) row.transmission.set(left, 3 * at);
				else if (met === -1) row.transmission.fill(1, 3 * at, 3 * at + 3);
				row.chord[at] = met >= 0 && left ? 1 : 0;
			}
		}
		out.push(row);
		if (i % 32 === 31) await pause();
	}
	return out;
}
