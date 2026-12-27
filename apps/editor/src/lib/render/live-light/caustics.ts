/** Light that glass and polished metal throw, on the device that draws it. See `caustic-wgsl.ts`. */
import {
	MAP_READ,
	USAGE,
	type GpuBuffer,
	type GpuDevice,
	type GpuEncoder,
	type GpuPipeline,
	hasRoom,
} from '../gpu-view/device';
import { halfBy, placeBy, sideBy } from '../gpu-view/way';
import { ENTRY_WORDS } from '../gpu-view/scene-pack';
import { coneSolidAngle } from '../emitters/sampling';
import { DISTANT_ANGULAR_RADIUS } from '../transport/lights';
import { MATERIAL_ROWS } from '../gpu-view/material-pack';
import type { Vec3 } from '../atmosphere/types';
import {
	CARRY_PROGRAM,
	CELL_WORDS,
	FRAME_WORDS,
	JOB_WORDS,
	FLUX_WORDS,
	LOOK_PROGRAM,
	MOST_JOBS,
	POOL_PROGRAM,
	SHOW_PROGRAM,
	SKY_JOB,
	MOVED_WORDS,
	SKY_TABLES,
	SPREAD_PROGRAM,
	SPREADS,
	SUM_PROGRAM,
	THIN,
	THROW_GROUP,
	THROW_PROGRAM,
} from './caustic-wgsl';
import { LAMP, LOOK_UNIFORM_WORDS } from './wgsl';
import { SKY_TEXELS, type LiveEngine, type LiveMove, type LiveWorld } from './engine';
import type { LiveKit } from './kit';
import { packLamp } from './lamps';
import { type Ball, PARTS, sideToward, skyParts, skyTable } from './sky-parts';
import type { Gloss } from './surfaces';

/** Photons of one frame while something moves and once all is still, and after how many frames of one view nothing more is to be gained. */
const PHOTONS = [1 << 17, 1 << 18] as const;
const FRAMES = 48;
/** Frames after an edit or another view that are made in haste, because the next may come at once. */
const MOVING = 2;
/** Frames that stand ready while other light is on screen, so that an edit does not start from none. */
const READY = 16;
/** Frames that light from before an edit counts for, and after how many it no longer counts. */
const HISTORY = 8;
const FADES = 16;
/** Error that light of panes from before an edit may bring along, and how far beyond a pane it lands (m). */
const LAG = 0.1;
const LANDS = 4;
/** Frames of photons that a sudden change of that light is given at once, and for how long nothing may have changed (ms). */
const BURST = 8;
const CALM_MS = 500;
/** Share of the photons that go to light which the last edit changed. */
const CHANGED = 0.35;
/** What light is divided by, so that it fits a half float. */
export const CAUSTIC_DECODE = 64;
/** Share of the photons of a job that never reach anything, at least, that go on looking. */
const LOOKING = 0.02;

/** The camera as the World is drawn: column by column, as Three keeps a matrix. */
export type LiveView = {
	readonly projection: ArrayLike<number>;
	/** The projection after the way from the World to the eye. */
	readonly full: ArrayLike<number>;
	/** The camera's place in the World. */
	readonly world: ArrayLike<number>;
	readonly eye: Vec3;
	/** Pixels of the picture. */
	readonly width: number;
	readonly height: number;
};
export type CausticKernels = {
	readonly look: GpuPipeline;
	readonly carry: GpuPipeline;
	readonly throw_: GpuPipeline;
	readonly store: GpuPipeline;
	readonly pool: GpuPipeline;
	readonly sum: GpuPipeline;
	readonly spreads: readonly GpuPipeline[];
	readonly show: GpuPipeline;
};

export async function compileCausticKernels(device: GpuDevice): Promise<CausticKernels> {
	const pipeline = (code: string, entryPoint: string, constants?: Record<string, number>) =>
		device.createComputePipelineAsync({
			layout: 'auto',
			compute: { module: device.createShaderModule({ code }), entryPoint, constants },
		});
	const [look, carry, throw_, store, pool, sum, show, ...spreads] = await Promise.all([
		pipeline(LOOK_PROGRAM, 'look_'),
		pipeline(CARRY_PROGRAM, 'carry_'),
		pipeline(THROW_PROGRAM, 'throw_'),
		pipeline(POOL_PROGRAM, 'store_'),
		pipeline(POOL_PROGRAM, 'pool_'),
		pipeline(SUM_PROGRAM, 'sum_'),
		pipeline(SHOW_PROGRAM, 'show_'),
		...Array.from({ length: SPREADS }, (_, k) =>
			pipeline(SPREAD_PROGRAM, 'spread_', { level: k + 1 }),
		),
	]);
	return {
		look: look!,
		carry: carry!,
		throw_: throw_!,
		store: store!,
		pool: pool!,
		sum: sum!,
		show: show!,
		spreads,
	};
}

type Body = Ball & {
	readonly number: number;
	readonly pane: boolean;
	/** Glass that parts colours: each photon goes on with one of the three, and with all their light. */
	readonly parts: boolean;
};
type Job = {
	readonly key: string;
	readonly caster: number;
	/** Whether it is a pane that light is sent at. */
	readonly pane: boolean;
	readonly ball: Ball;
	readonly parts: boolean;
	/** Words 4 to 19: light before it is shared among photons, and the lamp. */
	readonly words: Float32Array;
	/** About how much light it sends at its body. */
	readonly power: number;
	/** How often light is sent from each part of the sky, summed up. */
	readonly table: Float32Array | null;
	/** Whether the last edit made it another one. */
	changed: boolean;
};
type Bank = {
	readonly width: number;
	readonly height: number;
	readonly shown: GpuBuffer;
	readonly cells: GpuBuffer;
	/** What pixels see and the light that they had, of either side. */
	readonly seen: readonly GpuBuffer[];
	readonly light: readonly GpuBuffer[];
	readonly buffers: readonly GpuBuffer[];
	/** What is bound when either of the two sides holds what is so now. */
	readonly sides: readonly [Sides, Sides];
};
type Sides = {
	readonly look: unknown;
	readonly carry: unknown;
	readonly throw_: unknown;
	readonly sum: unknown;
	readonly spreads: readonly unknown[];
	readonly show: unknown;
};

export type LiveCaustics = ReturnType<typeof createLiveCaustics>;
type History = {
	readonly bank: Bank;
	readonly side: 0 | 1;
	readonly carried: readonly [number, number];
	readonly frames: number;
	readonly stale: boolean;
	readonly unit: number;
	readonly seed: number;
	readonly view: LiveView;
};

const luminance = (c: ArrayLike<number>) => 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
const M_DISPERSIVE = 2;
const F_SHEET = 8;
const F_SPHERE = 64;

/** How much of the light that a pane throws is another one now, or lands elsewhere: 0 to 1. */
function shiftOf(was: Pick<Job, 'words' | 'power'>, job: Pick<Job, 'words' | 'power' | 'ball'>) {
	let apart = Math.abs(job.power - was.power) / Math.max(job.power, was.power);
	// The sky has its colours and directions in a table of the World's own.
	if (job.words[3] !== SKY_JOB) {
		const [now, then] = [job.words, was.words];
		for (let c = 0; c < 3; c++)
			apart = Math.max(apart, Math.abs(now[c]! - then[c]!) / Math.max(1e-30, now[c]!, then[c]!));
		const way = Math.hypot(...[4, 5, 6].map((i) => now[i]! - then[i]!));
		apart += (way * (now[3] === LAMP.distant ? LANDS : 1)) / (2 * job.ball.radius);
	}
	return Math.min(1, apart);
}

/** Bytes that a pixel of the map takes on the device, and those of its largest buffer. */
const LEVEL_BYTES = 16 * (SPREADS + 1);
export const PIXEL_BYTES = CELL_WORDS * 4 + 8 + LEVEL_BYTES + 2 * (16 + 32);
/** Below this many pixels light that is thrown would be no more than blots. */
const FEWEST_PIXELS = 1 << 14;

/**
 * The map of a picture: half its pixels each way, in rows that a texture takes, and half of that
 * again for as long as there are more than `most`.
 */
export function causticSize({ width, height }: LiveView, most = Infinity) {
	for (let part = 2; ; part *= 2) {
		const size = {
			width: Math.max(32, Math.ceil(width / (32 * part)) * 32),
			height: Math.max(1, Math.ceil(height / part)),
		};
		if (size.width * size.height <= most || size.height === 1) return size;
	}
}

export function createLiveCaustics(
	device: GpuDevice,
	kernels: CausticKernels,
	kit: LiveKit,
	/** Where the surfaces stand now and which patch lies where, and where light on patches goes. */
	{ geometry, places, thrown }: Pick<LiveEngine, 'geometry' | 'places' | 'thrown'>,
	gloss: ReadonlyMap<string, Gloss>,
	/**
	 * Asks for all the bytes that the map takes from now on. False when there is no room, unless
	 * it `must` have them.
	 */
	lend: (bytes: number, must?: boolean) => boolean = () => true,
) {
	/** The most pixels that the device takes, and that there was room for so far. */
	let most = Math.floor(device.limits.maxStorageBufferBindingSize / LEVEL_BYTES);
	const buffers = new Set<GpuBuffer>();
	const room = (size: number, usage: number = USAGE.storage | USAGE.to | USAGE.from) => {
		const buffer = device.createBuffer({ size: Math.max(16, size), usage });
		buffers.add(buffer);
		return buffer;
	};
	const drop = (buffer: GpuBuffer | undefined) => {
		if (buffer && buffers.delete(buffer)) buffer.destroy();
	};
	const frameWords = room(FRAME_WORDS * 4, USAGE.uniform | USAGE.to);
	const jobWords = room((SKY_TABLES + MOST_JOBS * PARTS) * 4);
	const landed = room((MOST_JOBS + kit.patches * FLUX_WORDS) * 4);
	const stored = room(kit.patches * 2 * 16);
	const areas = room(kit.areas.byteLength);
	device.queue.writeBuffer(areas, 0, kit.areas);
	const rows = kit.sheets.slice();
	for (const [i, id] of kit.materials.entries()) {
		const own = gloss.get(id);
		if (own) rows.set([own.roughness, ...own.f0, own.metal ? 1 : 0.5], i * MATERIAL_ROWS * 4 + 3);
	}
	const skyAt = rows.length / 4;
	let world: GpuBuffer | null = null;
	let skyData: Float32Array | null = null;
	let skySize: readonly [number, number] = [0, 0];
	let skyMean = 0;
	let skyLight: Float64Array = new Float64Array(PARTS);
	let tablesSent: Job[] | null = null;

	const numbers = new Uint32Array(kit.geometry.buffer, kit.geometry.byteOffset);
	const floats = new Float32Array(kit.geometry.buffer, kit.geometry.byteOffset);
	/** A ball around each body as it was solved. */
	const balls = new Map<string, Body>();
	/** How far off its way a pane may turn light that is aimed at a body behind it. */
	let drift = 0;
	const whole = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
	{
		const boxes = new Map<number, number[]>();
		const exact = new Map<number, Ball>();
		const panes = new Set<number>();
		const parting = new Set<number>();
		for (let i = 0; i < kit.boxes.length / 6; i++) {
			const at = 4 * kit.at.entries + i * ENTRY_WORDS;
			const number = numbers[at + 26]!;
			const box = boxes.get(number) ?? [...whole.map((_, k) => (k < 3 ? Infinity : -Infinity))];
			boxes.set(number, box);
			for (let k = 0; k < 3; k++) {
				const [lo, hi] = [kit.boxes[6 * i + k]!, kit.boxes[6 * i + 3 + k]!];
				box[k] = Math.min(box[k]!, lo);
				box[k + 3] = Math.max(box[k + 3]!, hi);
				whole[k] = Math.min(whole[k]!, lo);
				whole[k + 3] = Math.max(whole[k + 3]!, hi);
			}
			const material = numbers[at + 25]! * MATERIAL_ROWS * 4;
			if (kit.sheets[material + 11]! & M_DISPERSIVE) parting.add(number);
			if (numbers[at + 27]! & F_SHEET) {
				panes.add(number);
				const rough = kit.sheets[material + 15]!;
				if (rough <= THIN) drift = Math.max(drift, 0.02 * Math.min(1, (rough / 0.04) ** 2));
			}
			if (numbers[at + 27]! & F_SPHERE)
				exact.set(number, {
					center: [floats[at + 12]!, floats[at + 13]!, floats[at + 14]!],
					radius: floats[at + 15]! * 1.0001,
					half: null,
				});
		}
		for (const [number, b] of boxes) {
			const center = [0, 1, 2].map((k) => (b[k]! + b[k + 3]!) / 2) as unknown as Vec3;
			const half = [0, 1, 2].map((k) => (b[k + 3]! - b[k]!) / 2 + 1e-4) as unknown as Vec3;
			const radius = Math.hypot(...half);
			balls.set(kit.paths[number]!, {
				...(exact.get(number) ?? { center, radius, half }),
				number,
				pane: panes.has(number),
				parts: parting.has(number),
			});
		}
	}
	const reach = Math.hypot(whole[3]! - whole[0]!, whole[4]! - whole[1]!, whole[5]! - whole[2]!);

	let jobs: Job[] = [];
	let moved: readonly LiveMove[] = [];
	let bank: Bank | null = null;
	/** Of each job, the share of its photons that landed somewhere. */
	const success = new Map<string, number>();
	let reading: Promise<void> | null = null;
	let seed = 0;
	/** Which side holds what the pixels see now, and the light that was carried over. */
	let side: 0 | 1 = 0;
	/** Frames of light from panes and from bodies that were carried over, and of all that came since. */
	let carried: readonly [number, number] = [0, 0];
	let frames = 0;
	/** Whether what was carried over is of another World than the one that is shown. */
	let stale = false;
	let edited = true;
	/** Whether the last edit changed light that bodies throw. */
	let bodiesChanged = true;
	/** How much of the light that panes throw the edits since the last frame changed, and whether bodies moved. */
	let shift = 0;
	let displaced = false;
	let editedAt = -Infinity;
	let calm = true;
	let aimed: { readonly key: string; readonly view: LiveView } | null = null;
	let unit = 0;
	let fluxUnit = 0;
	let ended = false;

	function jobsOf({ lamps, sky, casters, moves }: LiveWorld): Job[] {
		const ways = new Map(moves.map(({ path, way }) => [path, way]));
		const found: Job[] = [];
		for (const path of casters) {
			const own = balls.get(path);
			if (!own) continue;
			const way = ways.get(path);
			const center = way ? placeBy(way.to, own.center) : own.center;
			const wider = own.pane ? 0 : drift;
			const box = own.half && way ? halfBy(way.to, own.half) : own.half;
			const half = box && (box.map((v) => v + wider) as unknown as Vec3);
			const radius = box ? Math.hypot(...box) : own.radius * (way?.size ?? 1);
			const ball = { center, half, radius: radius + wider };
			const disc = Math.PI * ball.radius ** 2;
			const add = (key: string, words: Float32Array, power: number, table: Job['table'] = null) => {
				if (power > 0)
					found.push({
						key: `${path}|${key}`,
						caster: own.number,
						pane: own.pane,
						parts: own.parts,
						ball,
						words,
						power,
						table,
						changed: false,
					});
			};
			for (const lamp of lamps) {
				const { light, strength } = lamp;
				if (light.kind !== 'distant' && light.shadow === false) continue;
				const packed = new Uint32Array(LOOK_UNIFORM_WORDS);
				packLamp(lamp, packed);
				const read = new Float32Array(packed.buffer);
				const words = new Float32Array(16);
				words.set(strength);
				words[3] = packed[4]!;
				words.set(read.subarray(8, 20), 4);
				// The rows end with what a lamp's own words begin with: range and fall-off.
				words[7] = read[7]!;
				words[15] = read[6]!;
				if (light.kind === 'distant') {
					words[11] = coneSolidAngle(DISTANT_ANGULAR_RADIUS);
					if (half) words.set(half, 12);
					add(lamp.key, words, luminance(strength) * sideToward(ball, light.direction));
					continue;
				}
				const from = light.kind === 'rect' ? light.emitter.center : light.position;
				const far = Math.hypot(...center.map((v, k) => v - from[k]!));
				const angle = Math.min(4 * Math.PI, disc / Math.max(1e-6, far) ** 2);
				let size = 1;
				if (light.kind === 'rect') {
					const { u, v } = light.emitter;
					size = 4 * Math.hypot(...u) * Math.hypot(...v);
				}
				add(lamp.key, words, luminance(strength) * size * angle);
			}
			if (sky && skyMean > 0) {
				const words = new Float32Array(16);
				words.fill(1, 0, 3);
				words[3] = SKY_JOB;
				if (half) words.set(half, 12);
				const { table, power } = skyTable(skyLight, ball);
				add('sky', words, power, table);
			}
		}
		return found.sort((a, b) => b.power - a.power).slice(0, MOST_JOBS);
	}

	const grows = ({ way }: LiveMove) => way.size !== 1;
	/** Areas of the patches as large as their objects are now. */
	function grownAreas(moves: readonly LiveMove[]): Float32Array {
		const ways = new Map(
			moves.filter(grows).map(({ path, way }) => [kit.paths.indexOf(path), way]),
		);
		return kit.areas.map((area, i) => {
			const way = ways.get(kit.owners[i]!);
			if (!way) return area;
			if (way.size !== null) return area * way.size ** 2;
			const at = 8 * i * kit.samples + 4;
			return area * sideBy(way, kit.points.subarray(at, at + 3)).area;
		});
	}

	/** Brings the materials and the sky to the device. */
	function heaven({ sky }: LiveWorld): void {
		const field = sky?.field ?? null;
		if (world && (field?.data ?? null) === skyData) return;
		skyData = (field?.data as Float32Array | undefined) ?? null;
		skySize = field ? [field.width, field.height] : [0, 0];
		const texels = new Float32Array(rows.length + 4 * (3 + skySize[0] * skySize[1]));
		texels.set(rows);
		skyMean = 0;
		if (field) {
			const { east, up, north } = field.frame;
			texels.set([...east, 0, ...up, 0, ...north, 0], rows.length);
			const count = field.width * field.height;
			for (let i = 0; i < count; i++)
				texels.set(field.data.subarray(3 * i, 3 * i + 3), rows.length + 4 * (3 + i));
			skyLight = skyParts(field);
			skyMean = skyLight.reduce((a, b) => a + b, 0) / PARTS;
		}
		// What pixels know of another Sky is still worth something, so its rows go where the old ones
		// were, also those of the coarser one that is there while an hour is dragged.
		if (!world || world.size < texels.byteLength) {
			dropBank();
			drop(world ?? undefined);
			world = room(Math.max(texels.byteLength, rows.byteLength + 16 * (3 + SKY_TEXELS)));
		}
		device.queue.writeBuffer(world, 0, texels);
	}
	function dropBank(): void {
		for (const buffer of bank?.buffers ?? []) drop(buffer);
		bank = null;
		carried = [0, 0];
		frames = 0;
		aimed = null;
	}
	function bankOf({ width, height }: { width: number; height: number }): Bank {
		if (bank?.width === width && bank.height === height) return bank;
		dropBank();
		let made!: Bank;
		// The device may still have less room than was lent.
		void hasRoom(device, () => (made = makeBank(width, height))).then((has) => {
			if (has || bank !== made) return;
			dropBank();
			most = Math.floor((width * height) / 4);
		});
		return (bank = made);
	}
	function makeBank(width: number, height: number): Bank {
		const pixels = width * height;
		const cells = room(pixels * CELL_WORDS * 4);
		const shown = room(pixels * 8);
		const levels = room(pixels * LEVEL_BYTES);
		const [seen, light] = [16, 32].map((size) => [room(pixels * size), room(pixels * size)]);
		const bind = (kernel: GpuPipeline, ...list: readonly GpuBuffer[]) =>
			device.createBindGroup({
				layout: kernel.getBindGroupLayout(0),
				entries: [frameWords, ...list].map((buffer, binding) => ({
					binding,
					resource: { buffer },
				})),
			});
		const sideOf = (now: 0 | 1): Sides => {
			const [see, saw] = [seen![now]!, seen![1 - now]!];
			const [has, had] = [light![now]!, light![1 - now]!];
			return {
				look: bind(kernels.look, geometry, see),
				carry: bind(kernels.carry, see, saw, cells, had, has),
				throw_: bind(kernels.throw_, geometry, world!, jobWords, cells, landed, see, places),
				sum: bind(kernels.sum, cells, has, levels),
				spreads: kernels.spreads.map((kernel) => bind(kernel, see, levels)),
				show: bind(kernels.show, see, levels, shown),
			};
		};
		return {
			width,
			height,
			cells,
			shown,
			seen: seen!,
			light: light!,
			buffers: [cells, shown, levels, ...seen!, ...light!],
			sides: [sideOf(0), sideOf(1)],
		};
	}
	const bindPatches = (kernel: GpuPipeline, map: Readonly<Record<number, GpuBuffer>>) =>
		device.createBindGroup({
			layout: kernel.getBindGroupLayout(0),
			entries: Object.entries(map).map(([binding, buffer]) => ({
				binding: Number(binding),
				resource: { buffer },
			})),
		});
	const storing = bindPatches(kernels.store, { 0: frameWords, 1: landed, 2: stored });
	const pooling = bindPatches(kernels.pool, {
		0: frameWords,
		1: landed,
		2: stored,
		3: areas,
		4: thrown,
	});
	const acrossPatches = Math.ceil(kit.patches / 64);
	/** Photons of each job, in whole groups: more where more light arrives, or where it is new. */
	function shareOut(photons: number = PHOTONS[frames < MOVING ? 0 : 1]): number[] {
		const wants = jobs.map(
			({ key, power, parts }) =>
				Math.sqrt(power * Math.max(LOOKING, success.get(key) ?? 0.3)) * (parts ? 3 : 1),
		);
		const of = (changed: boolean) =>
			wants.reduce((a, b, i) => a + (jobs[i]!.changed === changed ? b : 0), 0);
		const [steady, changed] = [of(false), of(true)];
		const part = changed > 0 ? Math.max(steady > 0 ? CHANGED : 1, changed / (steady + changed)) : 0;
		const free = photons / THROW_GROUP - jobs.length;
		return wants.map((want, i) => {
			const share = jobs[i]!.changed ? (want / changed) * part : (want / steady) * (1 - part);
			return (1 + Math.floor(free * share)) * THROW_GROUP;
		});
	}
	/** What light from before the last edit still counts for. */
	const keeps = () => (stale ? Math.max(0, 1 - frames / FADES) : 1);
	const lookedAt = ({ full, eye }: LiveView, size: { width: number; height: number }) =>
		[...Array.from(full, (v) => v.toPrecision(7)), ...eye, size.width, size.height].join();
	const known = () => (stale ? 0 : Math.min(...carried)) + frames;

	/** What pixels know by now. It holds for any solve of the same World. */
	const history = (): History | null =>
		bank && aimed && !edited && !ended
			? { bank, side, carried, frames, stale, unit, seed, view: aimed.view }
			: null;

	/** The size of the map for a view, or null when there is no room for a useful one. */
	function sizeFor(view: LiveView): { width: number; height: number } | null {
		for (;;) {
			const size = causticSize(view, most);
			const pixels = size.width * size.height;
			if (pixels > most) return null;
			if (bank?.width === size.width && bank.height === size.height) return size;
			// Nothing is held twice: the old map goes when the new one is made.
			if (lend(pixels * PIXEL_BYTES)) return size;
			if (pixels / 4 < FEWEST_PIXELS) return null;
			most = pixels - 1;
		}
	}

	return {
		history,
		/** The size of the map that this view has from now on, or null when there is no room for one. */
		fit: sizeFor,
		/** Goes on from what another solve of this World knows, so that its light is never gone. */
		adopt(before: { history(): History | null }): void {
			const known = before.history();
			if (!known || ended) return;
			// Both are there until the other solve is dropped, which happens at once.
			lend(known.bank.width * known.bank.height * PIXEL_BYTES, true);
			const own = bankOf(known.bank);
			const encoder = device.createCommandEncoder();
			for (const [from, to] of [
				[known.bank.cells, own.cells],
				[known.bank.seen[known.side]!, own.seen[known.side]!],
				[known.bank.light[known.side]!, own.light[known.side]!],
			] as const)
				encoder.copyBufferToBuffer(from, 0, to, 0, from.size);
			device.queue.submit([encoder.finish()]);
			({ side, carried, frames, stale, unit, seed } = known);
			aimed = { key: '', view: known.view };
			shift = 0;
			edited = displaced = false;
		},
		/** The World from now on. */
		follow(next: LiveWorld): void {
			const before = new Map(jobs.map((job) => [job.key, job]));
			const sky = skyData;
			const order = jobs;
			const stood = JSON.stringify(moved);
			heaven(next);
			jobs = jobsOf(next);
			if (next.moves.some(grows) || moved.some(grows))
				device.queue.writeBuffer(areas, 0, grownAreas(next.moves));
			moved = next.moves;
			for (const job of jobs) {
				const was = before.get(job.key);
				job.changed =
					!was ||
					(job.key.endsWith('|sky') && sky !== skyData) ||
					[...was.ball.center, ...was.words].join() !== [...job.ball.center, ...job.words].join();
			}
			// A solve of the World that is followed already changes nothing that photons meet.
			if (
				!edited &&
				sky === skyData &&
				jobs.length === order.length &&
				jobs.every((job, i) => !job.changed && job.key === order[i]!.key) &&
				JSON.stringify(moved) === stood
			)
				return;
			bodiesChanged =
				(edited && bodiesChanged) ||
				before.size !== jobs.length ||
				jobs.some(({ changed, pane }) => changed && !pane);
			let [turned, panes] = [0, 0];
			for (const job of jobs) {
				if (!job.pane) continue;
				const was = before.get(job.key);
				panes += job.power;
				turned += job.power * (was ? shiftOf(was, job) : 1);
			}
			shift = Math.min(1, shift + (panes > 0 ? turned / panes : 0));
			displaced ||= JSON.stringify(moved) !== stood;
			if (!edited) calm = performance.now() - editedAt > CALM_MS;
			editedAt = performance.now();
			edited = true;
		},
		/** Whether light of panes is so much another one that what is known of it is of no use, and no body moved. */
		jumped: () => edited && !displaced && shift > LAG,
		/** Frames that the picture on screen is made of. */
		frames: () => (edited ? 0 : known()),
		/** Whether light on patches is now known so much better that they should send it on anew. */
		better: () => frames <= 2 || Number.isInteger(Math.log2(frames)) || frames === FRAMES,
		/** Whether anything here focuses light. */
		any: () => jobs.length > 0,
		/** Whether another frame would show this view better, or be of use to the next edit. */
		pending: (view: LiveView, ahead = false) =>
			!ended &&
			jobs.length > 0 &&
			(edited ||
				known() < (ahead ? READY : FRAMES) ||
				lookedAt(view, causticSize(view, most)) !== aimed?.key),
		/** One frame of work, and where it puts the picture. */
		encode(encoder: GpuEncoder, view: LiveView): Bank {
			const own = bankOf(causticSize(view, most));
			const { width, height } = own;
			const { projection, full, eye, world: camera } = view;
			const pixel = (2 / projection[0]! / width) * (2 / projection[5]! / height);
			const key = lookedAt(view, own);
			const again = edited || key !== aimed?.key;
			const uniforms = new Uint32Array(FRAME_WORDS);
			const reals = new Float32Array(uniforms.buffer);
			let counts = shareOut();
			const fresh = fluxUnit === 0;
			let burst = 1;
			const steps = [Math.ceil(width / 8), Math.ceil(height / 8)] as const;
			if (again) {
				// Light that is known is taken along, unless there is none or it is counted otherwise.
				const h = keeps();
				const totals = carried.map((own) => own * h + frames);
				let bright = 0;
				for (const [i, { ball, power }] of jobs.entries()) {
					const far = Math.max(0.5, Math.hypot(...ball.center.map((v, k) => v - eye[k]!)));
					bright = Math.max(bright, power / counts[i]! / (pixel * far * far));
				}
				// The brightest photon counts as about a thousand, so that a faint one counts too.
				const wanted = 1024 / Math.max(1e-30, bright);
				const counted = unit > wanted / 8 && unit < wanted * 8;
				const kept = totals.map((total, k) =>
					!aimed || !counted || (edited && k === 1 && bodiesChanged)
						? 0
						: Math.min(
								edited ? HISTORY : FRAMES,
								total,
								edited && k === 0 ? LAG / shift : Infinity,
							),
				);
				if (aimed && edited && calm && shift > LAG) {
					burst = BURST;
					counts = shareOut(PHOTONS[0]);
				}
				reals.set([h, frames, 0, 0, ...kept], 24);
				reals.set(Array.from((aimed?.view ?? view).full), 48);
				reals.set((aimed?.view ?? view).eye, 64);
				stale = Math.max(...kept) > 0 && (edited || (stale && h > 0));
				if (!edited) for (const job of jobs) job.changed = false;
				if (!edited) counts = shareOut();
				if (!counted) unit = wanted;
				const fluxed = 1024 / Math.max(...jobs.map(({ power }, i) => power / counts[i]!));
				reals.set([fluxUnit || fluxed, kit.patches, 0, fluxUnit ? fluxed / fluxUnit : 0], 20);
				fluxUnit = fluxed;
				carried = [kept[0]!, kept[1]!];
				frames = 0;
				edited = bodiesChanged = displaced = false;
				shift = 0;
				side = side === 0 ? 1 : 0;
				aimed = { key, view: { ...view, full: Array.from(full), eye: [...eye] } };
			}
			const still = frames >= MOVING;
			frames += burst;
			const words = new Float32Array(jobs.length * JOB_WORDS);
			const whole_ = new Uint32Array(words.buffer);
			let first = 0;
			for (const [i, { ball, caster, pane, words: lamp }] of jobs.entries()) {
				const at = i * JOB_WORDS;
				words.set([...ball.center, ball.radius], at);
				words.set(lamp, at + 4);
				for (let c = 0; c < 3; c++) words[at + 4 + c]! /= counts[i]!;
				whole_.set([first, caster, pane ? 1 : 0, i], at + 20);
				first += burst * counts[i]!;
			}
			device.queue.writeBuffer(jobWords, 0, words);
			if (tablesSent !== jobs) {
				for (const [i, { table }] of jobs.entries())
					if (table) device.queue.writeBuffer(jobWords, (SKY_TABLES + i * PARTS) * 4, table);
				tablesSent = jobs;
			}
			if (moved.length) {
				const ways = new Float32Array(MOVED_WORDS * moved.length);
				for (const [m, { path, way }] of moved.entries()) {
					new Uint32Array(ways.buffer)[MOVED_WORDS * m] = kit.paths.indexOf(path);
					ways.set(way.back, MOVED_WORDS * m + 4);
				}
				device.queue.writeBuffer(jobWords, MOST_JOBS * JOB_WORDS * 4, ways);
			}
			const groups = first / THROW_GROUP;
			const { entries, triangles, normals } = kit.at;
			uniforms.set([entries, triangles, normals, ++seed, skyAt, ...skySize, jobs.length]);
			uniforms.set([width, height, first, groups], 8);
			reals.set([...eye, unit, pixel, reach + 1, 1 / (unit * CAUSTIC_DECODE)], 12);
			reals.set(Array.from(full), 32);
			// The way through a pixel, from the camera's own axes.
			const axis = (k: number, by: number) => [0, 1, 2].map((c) => camera[4 * k + c]! * by);
			const [x, y] = [2 / width / projection[0]!, 2 / height / projection[5]!];
			const to = (h: number, v: number) => {
				const [right, up, back] = [axis(0, h), axis(1, v), axis(2, -1)];
				return right.map((r, c) => r + up[c]! + back[c]!);
			};
			const left = (-1 + projection[8]!) / projection[0]! + x / 2;
			const top = (1 + projection[9]!) / projection[5]! - y / 2;
			reals.set([...to(left, top), 0, ...axis(0, x), 0, ...axis(1, -y), 0], 68);
			const bound = own.sides[side];
			const pass = (list: readonly (readonly [GpuPipeline, unknown, number, number])[]) => {
				const run = encoder.beginComputePass();
				for (const [kernel, group, across, down] of list) {
					run.setPipeline(kernel);
					run.setBindGroup(0, group);
					run.dispatchWorkgroups(across, down);
				}
				run.end();
			};
			if (again) {
				// What this pass reads differs from what the next one does, so it goes ahead of it.
				const ahead = device.createCommandEncoder();
				device.queue.writeBuffer(frameWords, 0, uniforms);
				const run = ahead.beginComputePass();
				for (const [kernel, group, across, down] of [
					[kernels.look, bound.look, ...steps],
					[kernels.carry, bound.carry, ...steps],
					[kernels.store, storing, acrossPatches, 1],
				] as const) {
					run.setPipeline(kernel);
					run.setBindGroup(0, group);
					run.dispatchWorkgroups(across, down);
				}
				run.end();
				ahead.clearBuffer(own.cells, 0, width * height * CELL_WORDS * 4);
				ahead.clearBuffer(landed, 0, (MOST_JOBS + kit.patches * FLUX_WORDS) * 4);
				// Light that was taken over is known for pixels, and not for these patches.
				if (fresh) ahead.clearBuffer(stored, 0, kit.patches * 2 * 16);
				device.queue.submit([ahead.finish()]);
			}
			const h = keeps();
			if (h === 0) {
				stale = false;
				carried = [0, 0];
			}
			// With few photons, light of one colour alone would show as blots.
			reals.set([h, frames, still ? 1 : 0], 24);
			reals.set([fluxUnit, kit.patches, moved.length, 1], 20);
			device.queue.writeBuffer(frameWords, 0, uniforms);
			encoder.clearBuffer(landed, 0, MOST_JOBS * 4);
			pass([
				[kernels.throw_, bound.throw_, groups, 1],
				[kernels.pool, pooling, acrossPatches, 1],
				[kernels.sum, bound.sum, ...steps],
				...kernels.spreads.map((kernel, k) => [kernel, bound.spreads[k], ...steps] as const),
				[kernels.show, bound.show, ...steps],
			]);
			if (!reading) {
				const copy = device.createBuffer({
					size: MOST_JOBS * 4,
					usage: USAGE.read | USAGE.to,
					label: 'live-light:caustics-probes',
				});
				encoder.copyBufferToBuffer(landed, 0, copy, 0, MOST_JOBS * 4);
				const asked = jobs.map(({ key }, i) => [key, burst * counts[i]!] as const);
				// Mapped once this frame has been submitted.
				reading = Promise.resolve()
					.then(() => copy.mapAsync(MAP_READ, 0, MOST_JOBS * 4))
					.then(() => {
						const got = new Uint32Array(copy.getMappedRange(0, MOST_JOBS * 4));
						for (const [i, [key, count]] of asked.entries())
							success.set(key, 0.5 * ((success.get(key) ?? got[i]! / count) + got[i]! / count));
					})
					.catch(() => {}) // A device that is gone; whoever draws finds out.
					.finally(() => {
						copy.destroy();
						reading = null;
					});
			}
			return own;
		},
		end(): void {
			if (ended) return;
			ended = true;
			for (const buffer of buffers) buffer.destroy();
			buffers.clear();
		},
	};
}
