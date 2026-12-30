/** Follows the light of a solved World on the device that draws it. See `wgsl.ts`. */
import type { GpuBuffer, GpuDevice, GpuEncoder, GpuPipeline } from '../gpu-view/device';
import { USAGE } from '../gpu-view/device';
import { passedOn } from '../diffuse/passed-on';
import type { Rgb } from '../diffuse/types';
import type { SkyInput } from '../skylight/atlas';
import { IRRADIANCE_SIZE } from '../skylight/sampling';
import { WORLD_ATMOSPHERE_QUALITY } from '../atmosphere/spectral/world';
import { SURFACE_COLUMNS, SURFACE_NORMALS } from '../skylight/surface-layout';
import { ENTRY_FLAG, ENTRY_WORDS, movedEntries } from '../gpu-view/scene-pack';
import { boxBy, placeBy, sideBy, turnBy, type Way } from '../gpu-view/way';
import {
	BLOCK_WORDS,
	CAST_WORDS,
	kitBytes,
	type LiveKit,
	NO_ROW,
	PROBE_WORDS,
	SPOT_WORDS,
	SITE_NORMALS,
	TEXEL_WORDS,
} from './kit';
import { type LampGroup, lampGroups, type LiveLamp, packLamp, veiled } from './lamps';
import {
	GATHER_PROGRAM,
	LOOK_GROUP,
	LOOK_PROGRAM,
	LOOK_UNIFORM_WORDS,
	SHOW_PROGRAM,
	MOST_MOVES,
	MOVE_WORDS,
	SHOW_UNIFORM_WORDS,
	VEIL_LETTERS,
	VEIL_MOVE_WORDS,
	VEIL_PROGRAM,
	VEIL_SAMPLES,
	VEIL_UNIFORM_WORDS,
	SKY_PROGRAM,
	SKY_UNIFORM_WORDS,
	TURN_ROWS,
	SOLVE_PROGRAM,
	SOLVE_UNIFORM_WORDS,
	TURN_CASTS_PROGRAM,
	TURN_UNIFORM_WORDS,
	TURN_VIEW_PROGRAM,
} from './wgsl';

/** How often light is passed on in one frame, also when all of it may have changed. */
const PASSES = 4;
const PASSES_AT_ONCE = 16;
/** How little is left to pass on in the end. */
const LEFT = 1e-4;
/** Passes that no World needs more than. */
const MOST_PASSES = 160;
/** Places of lamps that are kept besides those where lamps are now. */
const KEPT_LAMPS = 4;
/** Room above the brightest settled light, in powers of two, for a lamp that comes near. */
export const HEADROOM = 5;

/** Texels of the finest sky that a World has. A sky that is dragged is coarser, and takes the same room. */
export const SKY_TEXELS =
	WORLD_ATMOSPHERE_QUALITY.full.field.width * WORLD_ATMOSPHERE_QUALITY.full.field.height;

/**
 * How often light is passed on until little enough is left. `share` is the most that any patch passed
 * on when it was solved, and paint that passes on more raises it: at most as much as one paint grew,
 * and never beyond what the brightest passes on.
 */
export function passesFor(
	share: number,
	paints: Iterable<{ readonly was: Rgb; readonly is: Rgb }>,
): number {
	let [grown, brightest] = [1, 0];
	for (const { was, is } of paints)
		for (let c = 0; c < 3; c++) {
			brightest = Math.max(brightest, is[c]!);
			if (is[c]! > was[c]!) grown = Math.max(grown, is[c]! / Math.max(1e-6, was[c]!));
		}
	const now = grown > 1 ? Math.max(share, Math.min(share * grown, brightest)) : share;
	return Math.min(
		MOST_PASSES,
		Math.ceil(Math.log(LEFT) / Math.log(Math.min(0.97, Math.max(0.3, now)))),
	);
}

const KERNELS = {
	look: LOOK_PROGRAM,
	heaven: SKY_PROGRAM,
	open_: SKY_PROGRAM,
	veil: VEIL_PROGRAM,
	shiftOpen: SKY_PROGRAM,
	turnView: TURN_VIEW_PROGRAM,
	turnCasts: TURN_CASTS_PROGRAM,
	shift: SOLVE_PROGRAM,
	tally: SOLVE_PROGRAM,
	drive: SOLVE_PROGRAM,
	join: SOLVE_PROGRAM,
	exchange: SOLVE_PROGRAM,
	gather: GATHER_PROGRAM,
	show: SHOW_PROGRAM,
} as const;
type Kernel = keyof typeof KERNELS;
export type LiveKernels = Readonly<Record<Kernel, GpuPipeline>>;

export async function compileLiveKernels(device: GpuDevice): Promise<LiveKernels> {
	const modules = new Map<string, unknown>();
	const moduleOf = (code: string) => {
		if (!modules.has(code)) modules.set(code, device.createShaderModule({ code }));
		return modules.get(code);
	};
	const made = await Promise.all(
		Object.entries(KERNELS).map(async ([entryPoint, code]) => [
			entryPoint,
			await device.createComputePipelineAsync({
				layout: 'auto',
				compute: { module: moduleOf(code), entryPoint },
			}),
		]),
	);
	return Object.fromEntries(made) as LiveKernels;
}

/** One texture's worth of settled light, as half floats, and what turns it into light. */
export type SettledBank = {
	readonly values: Uint16Array;
	readonly decode: number;
};
export type LiveBanks = {
	readonly sites: SettledBank;
	readonly charts: SettledBank | null;
};
/** Where the light of a frame is: halves in rows of `SURFACE_COLUMNS` texels. */
export type ShownBank = {
	readonly buffer: GpuBuffer;
	readonly rows: number;
	readonly decode: number;
};

/** The way that an occurrence went since it was solved. */
export type LiveMove = { readonly path: string; readonly way: Way };
/** All that the light of a World comes from, but for the shapes of its surfaces. */
export type LiveWorld = {
	readonly lamps: readonly LiveLamp[];
	readonly sky: SkyInput | null;
	/** What each surface reflects, by its `drawableKey` in the solve. */
	readonly reflectance: ReadonlyMap<string, { readonly rho: Rgb; readonly gloss?: Rgb }>;
	readonly moves: readonly LiveMove[];
	/** Bodies that focus light, by path. */
	readonly casters: readonly string[];
};

type Part = 'sites' | 'charts';
const PARTS = ['sites', 'charts'] as const;
type Step = {
	readonly kernel: Kernel;
	readonly group: unknown;
	readonly x: number;
	readonly y?: number;
};

export type LiveEngine = ReturnType<typeof createLiveEngine>;

export const liveBytes = (kit: LiveKit, banks: LiveBanks): number =>
	kitBytes(kit) +
	kit.patches * (kit.samples + KEPT_LAMPS + 4) * 16 +
	// Light that is seen, and what is hidden of the light of area lamps.
	2 * kit.rows * 16 +
	// A word for each ray that may turn.
	2 * kit.rays.byteLength +
	kit.casts.byteLength / CAST_WORDS +
	16 * (3 + SKY_TEXELS) +
	3 * (banks.sites.values.byteLength + (banks.charts?.values.byteLength ?? 0)) +
	(1 + MOST_MOVES) * kit.directions.byteLength;

export function createLiveEngine(
	device: GpuDevice,
	kernels: LiveKernels,
	kit: LiveKit,
	banks: LiveBanks,
	solvedWorld: LiveWorld,
) {
	let then = solvedWorld;
	const { patches, samples } = kit;
	const buffers: GpuBuffer[] = [];
	const room = (size: number, usage: number = USAGE.storage | USAGE.to | USAGE.from) => {
		const buffer = device.createBuffer({
			size: Math.max(16, Math.ceil(size / 4) * 4),
			usage,
		});
		buffers.push(buffer);
		return buffer;
	};
	const filled = (data: ArrayBufferView, usage?: number) => {
		const buffer = room(data.byteLength, usage);
		device.queue.writeBuffer(buffer, 0, data);
		return buffer;
	};
	const uniform = (data: ArrayBufferView) => filled(data, USAGE.uniform | USAGE.to);
	const bind = (kernel: Kernel, map: Readonly<Record<number, GpuBuffer>>) =>
		device.createBindGroup({
			layout: kernels[kernel].getBindGroupLayout(0),
			entries: Object.entries(map).map(([binding, buffer]) => ({
				binding: Number(binding),
				resource: { buffer },
			})),
		});

	const geometry = filled(kit.geometry);
	const sheets = filled(kit.sheets);
	const points = filled(kit.points);
	const normals = filled(kit.normals);
	const reflect = room(patches * 32);
	const offsets = filled(kit.offsets);
	const links = filled(kit.links);
	const met = room(patches * samples * 16);
	/** Light sent out at once, light passed on, and both. */
	const sent = room(patches * 16);
	const passed = room(patches * 16);
	const light = filled(kit.light);
	/** The sky's own light on each patch. */
	const open = room(patches * 16);
	/** Light on each patch that glass and metal threw there; whoever finds it writes it. */
	const thrown = room(patches * 16);
	const rows = room(kit.rows * 16);
	const directions = filled(kit.directions);
	const blocks = filled(kit.blocks);
	const spots = filled(kit.spots);
	const sky = room((1 + MOST_MOVES) * kit.directions.byteLength);

	const plain = uniform(new Uint32Array([patches, samples, 0, 0, 0, 0, 0, 0]));
	const across = Math.ceil(patches / 64);
	const probes = kit.probes.length / PROBE_WORDS;
	const joining: Step = {
		kernel: 'join',
		group: bind('join', { 0: plain, 1: passed, 2: light, 4: sent }),
		x: across,
	};
	const exchanging: Step = {
		kernel: 'exchange',
		group: bind('exchange', {
			0: plain,
			1: light,
			2: passed,
			3: reflect,
			5: offsets,
			6: links,
		}),
		x: across,
	};
	const rays = filled(kit.rays);
	/** What rays meet since objects moved: those of the display, and those between patches. */
	const turnedRays = room(2 * kit.rays.byteLength);
	const turnedCasts = room(kit.casts.byteLength / CAST_WORDS);
	const casts = filled(kit.casts);
	const castOffsets = filled(kit.castOffsets);
	const places = filled(kit.places);
	const shared = [filled(kit.probes), normals, filled(kit.tints)] as const;
	const directionCount = kit.directions.length / 4;
	const gatherWords = [0, 1].map((turned) => {
		const words = new Uint32Array(4 + MOST_MOVES);
		words.set([probes, turned, directionCount]);
		return uniform(words);
	});
	const [gathering, gatheringTurned] = ([rays, turnedRays] as const).map(
		(own, turned): Step => ({
			kernel: 'gather',
			group: bind('gather', {
				0: gatherWords[turned]!,
				1: shared[0],
				2: own,
				3: directions,
				4: shared[1],
				5: shared[2],
				6: light,
				7: sky,
				8: rows,
			}),
			x: Math.ceil(probes / 16),
		}),
	) as [Step, Step];
	const shifting: Step = {
		kernel: 'shift',
		group: bind('shift', {
			0: plain,
			1: light,
			2: passed,
			3: reflect,
			5: castOffsets,
			6: casts,
			7: turnedCasts,
		}),
		x: Math.ceil(patches / 16),
	};
	const most_ = device.limits.maxComputeWorkgroupsPerDimension;
	const turns = (['turnView', 'turnCasts'] as const).map((kernel) => {
		const words = room(TURN_UNIFORM_WORDS * 4, USAGE.uniform | USAGE.to);
		const view = kernel === 'turnView';
		const count = view ? kit.blocks.length / BLOCK_WORDS : kit.castOffsets[patches]!;
		const groups = view ? count : Math.ceil(count / 64);
		const width = Math.min(most_, groups);
		const step = (): Step => ({
			kernel,
			group: bind(kernel, {
				0: words,
				1: geometry,
				2: places,
				3: sheets,
				...(view
					? { 4: blocks, 5: directions, 6: rays, 7: turnedRays }
					: { 4: casts, 5: turnedCasts }),
			}),
			x: width,
			y: Math.ceil(groups / width),
		});
		return { words, count, width, step: step() };
	});
	const shown: Partial<Record<Part, ShownBank>> = {};
	const showing: Step[] = [];
	/** What surfaces hide of the light of area lamps, which the World draws without shadows. */
	const veil: Partial<Record<Part, ShownBank>> = {};
	const veilRows = room(kit.rows * 16);
	const veilMoves = room(VEIL_MOVE_WORDS * 4, USAGE.uniform | USAGE.to);
	const veilWords = new Map<Part, { readonly words: GpuBuffer; readonly uniforms: Uint32Array }>();
	const veilShowing: Step[] = [];
	const veilLamps: { readonly words: GpuBuffer; readonly group: unknown }[] = [];
	const bases = new Map<
		Part,
		{
			readonly words: GpuBuffer;
			readonly settled: GpuBuffer;
			readonly texels: number;
			decode: number;
		}
	>();
	/** Rows of texels in a bank; whole ones, as a copy into a texture asks for. */
	const rowsOf = ({ values }: SettledBank) => Math.ceil(values.length / (4 * SURFACE_COLUMNS));
	function settle(part: Part, bank: SettledBank): void {
		const { settled } = bases.get(part)!;
		bases.get(part)!.decode = bank.decode;
		scale(part, 1);
		// The device takes no odd number of halves.
		const values = new Uint16Array(4 * SURFACE_COLUMNS * rowsOf(bank));
		values.set(bank.values);
		device.queue.writeBuffer(settled, 0, values);
	}
	function showUniforms(part: Part, texels: number): Uint32Array {
		const uniforms = new Uint32Array(SHOW_UNIFORM_WORDS);
		uniforms.set(
			part === 'sites'
				? [texels, SITE_NORMALS, SURFACE_COLUMNS, IRRADIANCE_SIZE + 2]
				: [texels, SURFACE_NORMALS, 0, 0],
		);
		return uniforms;
	}
	/** Makes room for light that is so many times as bright as what was solved. */
	function scale(part: Part, times: number): void {
		const { words, texels, decode: solved } = bases.get(part)!;
		const uniforms = showUniforms(part, texels);
		const decode = solved * 2 ** (HEADROOM + Math.ceil(Math.log2(Math.max(1, times))));
		new Float32Array(uniforms.buffer).set([solved / decode, 1 / decode], 4);
		device.queue.writeBuffer(words, 0, uniforms);
		shown[part] = { ...shown[part]!, decode };
	}
	for (const part of PARTS) {
		const bank = banks[part];
		const texels = kit[part].length / TEXEL_WORDS;
		if (!bank || texels === 0) continue;
		const count = rowsOf(bank);
		const size = 8 * SURFACE_COLUMNS * count;
		const words = room(SHOW_UNIFORM_WORDS * 4, USAGE.uniform | USAGE.to);
		const [settled, buffer] = [room(size), room(size)];
		bases.set(part, { words, settled, texels, decode: 1 });
		shown[part] = { buffer, rows: count, decode: 1 };
		settle(part, bank);
		const places = filled(kit[part]);
		showing.push({
			kernel: 'show',
			group: bind('show', { 0: words, 1: places, 2: rows, 3: settled, 4: buffer }),
			x: Math.ceil(texels / 64),
		});
		const hides = {
			words: room(SHOW_UNIFORM_WORDS * 4, USAGE.uniform | USAGE.to),
			uniforms: showUniforms(part, texels),
		};
		veilWords.set(part, hides);
		const veilBuffer = room(size);
		veil[part] = { buffer: veilBuffer, rows: count, decode: 1 };
		veilShowing.push({
			kernel: 'show',
			group: bind('show', { 0: hides.words, 1: places, 2: veilRows, 3: settled, 4: veilBuffer }),
			x: Math.ceil(texels / 64),
		});
	}
	/** Works out what is hidden of area lamps, and says what has to run for that. */
	function veilSteps(lamps: ReturnType<typeof veiled>): Step[] {
		// Never more is hidden than arrives, which is no more than this.
		const most = lamps.reduce((sum, { strength }) => sum + Math.PI * Math.max(...strength), 0);
		const decode = 2 ** Math.ceil(Math.log2(Math.max(1e-6, most) / 60000));
		for (const [part, { words, uniforms }] of veilWords) {
			new Float32Array(uniforms.buffer).set([0, 1 / decode, -65504], 4);
			device.queue.writeBuffer(words, 0, uniforms);
			veil[part] = { ...veil[part]!, decode };
		}
		const moves = new Uint32Array(VEIL_MOVE_WORDS);
		const moveFloats = new Float32Array(moves.buffer);
		moves[0] = placed.size;
		[...placed].forEach(([occurrence, { to, turn }], m) => {
			const at = 4 + 28 * m;
			moves[at] = occurrence;
			moveFloats.set(to, at + 4);
			for (let r = 0; r < 3; r++) moveFloats.set(turn.slice(3 * r, 3 * r + 3), at + 16 + 4 * r);
		});
		device.queue.writeBuffer(veilMoves, 0, moves);
		const count = kit.spots.length / SPOT_WORDS;
		const across = Math.max(1, Math.min(most_, count));
		const steps = lamps.map(({ key, strength, emitter }, n): Step => {
			if (!veilLamps[n]) {
				const words = room(VEIL_UNIFORM_WORDS * 4, USAGE.uniform | USAGE.to);
				const map = { 0: words, 1: geometry, 2: sheets, 3: spots, 4: normals, 5: veilRows };
				veilLamps[n] = { words, group: bind('veil', { ...map, 6: veilMoves }) };
			}
			const { words, group } = veilLamps[n]!;
			const uniforms = new Uint32Array(VEIL_UNIFORM_WORDS);
			const floats = new Float32Array(uniforms.buffer);
			const letters = Array.from(key.slice(0, VEIL_LETTERS), (_, i) => key.charCodeAt(i));
			uniforms.set([kit.at.entries, kit.at.triangles, kit.at.normals, count]);
			uniforms.set([across, Math.min(VEIL_SAMPLES, samples), kit.seed, letters.length], 4);
			floats.set(emitter.center, 8);
			floats.set(emitter.u, 12);
			floats.set(emitter.v, 16);
			floats.set(strength, 20);
			uniforms.set(letters, 24);
			device.queue.writeBuffer(words, 0, uniforms);
			return { kernel: 'veil', group, x: across, y: Math.ceil(count / across) };
		});
		return [...steps, ...veilShowing];
	}

	type View = {
		readonly seen: GpuBuffer;
		readonly lamp: GpuBuffer;
		readonly look: Step[];
	};
	const lookGroups = Math.ceil((patches * samples) / LOOK_GROUP);
	const width = Math.min(lookGroups, device.limits.maxComputeWorkgroupsPerDimension);
	const makeView = (): View => {
		const lamp = room(LOOK_UNIFORM_WORDS * 4, USAGE.uniform | USAGE.to);
		const seen = room(patches * 16);
		return {
			seen,
			lamp,
			look: [
				{
					kernel: 'look',
					group: bind('look', {
						0: lamp,
						1: geometry,
						2: sheets,
						3: points,
						4: met,
					}),
					x: width,
					y: Math.ceil(lookGroups / width),
				},
				{
					kernel: 'tally',
					group: bind('tally', { 0: plain, 1: met, 2: seen }),
					x: across,
				},
			],
		};
	};
	/** What each lamp sees from its place, those used last at the end. */
	const views = new Map<string, View>();
	for (const [aim, seen] of kit.lit) {
		const view = makeView();
		device.queue.writeBuffer(view.seen, 0, seen);
		views.set(aim, view);
	}
	const drives: { readonly strength: GpuBuffer; readonly groups: Map<GpuBuffer, unknown> }[] = [];

	let field: GpuBuffer | null = null;
	let fieldSize = 0;
	const skyWords = [directionCount, patches].map((count) => {
		const words = room(SKY_UNIFORM_WORDS * 4, USAGE.uniform | USAGE.to);
		return { words, count };
	});
	const escapes = filled(kit.escapes);
	const skyOffsets = filled(kit.skyOffsets);
	let skySteps: Step[] = [];
	let shiftingOpen: Step | null = null;
	/** Brings a sky to the device, and says what has to run before its light is there. */
	function skyStepsOf(input: SkyInput, again: boolean): Step[] {
		const { data, width, height, frame } = input.field;
		const turns = new Uint32Array(SKY_UNIFORM_WORDS);
		turns[4] = placed.size;
		[...placed].forEach(([occurrence, { turn }], m) => {
			const at = 8 + 4 * TURN_ROWS * m;
			turns[at] = occurrence;
			const rows = new Float32Array(turns.buffer);
			for (let r = 0; r < 3; r++) rows.set(turn.slice(3 * r, 3 * r + 3), at + 4 * (r + 1));
		});
		for (const { words, count } of skyWords) {
			turns.set([0, width, height, count]);
			device.queue.writeBuffer(words, 0, turns);
		}
		const stepsNow = () => [
			{ ...skySteps[0]!, x: Math.ceil((directionCount * (1 + placed.size)) / 64) },
			skySteps[1]!,
		];
		if (!again) return stepsNow();
		const texels = new Float32Array(4 * (3 + width * height));
		texels.set([...frame.east, 0, ...frame.up, 0, ...frame.north, 0]);
		for (let i = 0; i < width * height; i++)
			texels.set(data.subarray(3 * i, 3 * i + 3), 4 * (3 + i));
		if (!field || fieldSize < texels.byteLength) {
			fieldSize = Math.max(texels.byteLength, 16 * (3 + SKY_TEXELS));
			field = room(fieldSize);
			const [directionWords, patchWords] = skyWords as [(typeof skyWords)[0], (typeof skyWords)[0]];
			skySteps = [
				{
					kernel: 'heaven',
					group: bind('heaven', { 0: directionWords.words, 1: field, 2: directions, 3: sky }),
					x: Math.ceil(directionWords.count / 64),
				},
				{
					kernel: 'open_',
					group: bind('open_', {
						0: patchWords.words,
						1: field,
						2: escapes,
						3: open,
						4: skyOffsets,
					}),
					x: Math.ceil(patches / 16),
				},
			];
			shiftingOpen = {
				kernel: 'shiftOpen',
				group: bind('shiftOpen', {
					0: patchWords.words,
					1: field,
					2: casts,
					3: open,
					4: castOffsets,
					5: turnedCasts,
				}),
				x: Math.ceil(patches / 16),
			};
		}
		device.queue.writeBuffer(field, 0, texels);
		return stepsNow();
	}
	/** The brightest that the lamps and the sky of a World are, whichever is brighter. */
	const peakOf = ({ lamps, sky: input }: LiveWorld) => {
		let peak = 0;
		for (const { strength } of lamps) peak = Math.max(peak, ...strength);
		if (input) for (const v of input.field.data) if (v > peak) peak = v;
		return peak;
	};

	let now = then;
	let sends = false;
	let turnsOver = false;
	/** What the buffers on the device were made for. */
	let shownSky: SkyInput | null = null;
	let shownReflectance: LiveWorld['reflectance'] | null = null;
	let peak: number | null = null;
	/** Objects that do not stand where they were solved: by number, and as part of a view's name. */
	let placed: ReadonlyMap<number, Way> = new Map();
	let standing = '';
	/** What the hidden light on screen was worked out for. The settled one is there to begin with. */
	const veilKey = ({ lamps }: LiveWorld, stands: string) => {
		const own = veiled(lamps);
		return own.length ? JSON.stringify(own) + stands : '';
	};
	let hides = veilKey(then, '');
	let hidesOwn = false;
	let changed = false;
	let left = 0;
	let clean = true;
	let ended = false;

	/** The view of a lamp, and what has to run before it is there. */
	function viewOf({ lamp }: LampGroup, inUse: ReadonlySet<string>, steps: Step[]): View {
		const aim = lamp.aim + standing;
		let view = views.get(aim);
		if (!view) {
			const spare =
				views.size < inUse.size + KEPT_LAMPS
					? undefined
					: [...views.keys()].find((other) => !inUse.has(other));
			view = spare === undefined ? makeView() : views.get(spare)!;
			if (spare !== undefined) views.delete(spare);
			const words = new Uint32Array(LOOK_UNIFORM_WORDS);
			words.set([kit.at.entries, kit.at.triangles, kit.at.normals, patches * samples]);
			packLamp(lamp, words);
			words[20] = width;
			device.queue.writeBuffer(view.lamp, 0, words);
			steps.push(...view.look);
		}
		views.delete(aim);
		views.set(aim, view);
		return view;
	}
	/** Puts objects where they stand now, and says what has to run before rays know it. */
	function place(moves: readonly LiveMove[]): Step[] {
		const ways = new Map(moves.map(({ path, way }) => [kit.paths.indexOf(path), way] as const));
		const words = movedEntries(kit, (occurrence) => ways.get(occurrence));
		device.queue.writeBuffer(geometry, 0, words);
		// The points of a patch go with it.
		const stride = samples * 8;
		for (let i = 0; i < patches; i++) {
			const way = ways.get(kit.owners[i]!);
			if (!way && !placed.has(kit.owners[i]!)) continue;
			const own = kit.points.slice(i * stride, (i + 1) * stride);
			if (way)
				for (let at = 0; at < stride; at += 8) {
					own.set(placeBy(way.to, own.subarray(at, at + 3)), at);
					own.set(turnBy(way.turn, own.subarray(at + 4, at + 7)), at + 4);
				}
			device.queue.writeBuffer(points, i * stride * 4, own);
		}
		placed = ways;
		if (!moves.length) return [];
		const owners = new Uint32Array(1 + MOST_MOVES);
		owners.set([moves.length, ...ways.keys()]);
		device.queue.writeBuffer(gatherWords[1]!, 12, owners);
		return turns.map(({ words: into, count, width, step }) => {
			const uniforms = new Uint32Array(TURN_UNIFORM_WORDS);
			const { entries, triangles, normals } = kit.at;
			uniforms.set([entries, triangles, normals, count, width, moves.length]);
			const floats = new Float32Array(uniforms.buffer);
			[...ways].forEach(([occurrence, way], m) => {
				const at = 8 + m * MOVE_WORDS;
				const box = boxOf(occurrence);
				floats.set(box.slice(0, 3), at);
				uniforms[at + 3] = occurrence;
				floats.set(box.slice(3), at + 4);
				const stands = boxBy(way, box);
				floats.set(stands.slice(0, 3), at + 8);
				floats.set(stands.slice(3), at + 12);
				floats.set([...way.to, ...way.back], at + 16);
				for (let r = 0; r < 3; r++) floats.set(way.turn.slice(3 * r, 3 * r + 3), at + 40 + 4 * r);
			});
			device.queue.writeBuffer(into, 0, uniforms);
			return step;
		});
	}
	/** Where an occurrence was solved, with a little room for rounding. */
	function boxOf(occurrence: number): number[] {
		const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
		for (let i = 0; i < kit.boxes.length / 6; i++) {
			if (kit.geometry[4 * kit.at.entries + i * ENTRY_WORDS + 26] !== occurrence) continue;
			for (let k = 0; k < 3; k++) {
				box[k] = Math.min(box[k]!, kit.boxes[6 * i + k]! - 1e-4);
				box[k + 3] = Math.max(box[k + 3]!, kit.boxes[6 * i + 3 + k]! + 1e-4);
			}
		}
		return box;
	}
	/**
	 * Whether the light of an object can be told from that of the one that was solved. One that was
	 * stretched may only have sides that face where turning alone would have them face, since rays
	 * leave them as they left the solved ones.
	 */
	function carries({ path, way }: LiveMove): boolean {
		const occurrence = kit.paths.indexOf(path);
		if (occurrence < 0) return false;
		if (way.size !== null) return true;
		for (let i = 0; i < kit.boxes.length / 6; i++) {
			const at = 4 * kit.at.entries + i * ENTRY_WORDS;
			if (kit.geometry[at + 26] !== occurrence) continue;
			if (kit.geometry[at + 27]! & (ENTRY_FLAG.sphere | ENTRY_FLAG.cylinder)) return false;
		}
		for (let i = 0; i < patches; i++) {
			if (kit.owners[i] !== occurrence) continue;
			for (let k = 0; k < samples; k++) {
				const at = 8 * (i * samples + k);
				if (kit.points[at + 3]! < 0) continue;
				const normal = kit.points.subarray(at + 4, at + 7);
				const turned = turnBy(way.turn, normal);
				const is = sideBy(way, normal).normal;
				if (is[0] * turned[0] + is[1] * turned[1] + is[2] * turned[2] < 0.99999) return false;
			}
		}
		return true;
	}
	/** Light on patches that they send out again. */
	function driveOf(n: number, seen: GpuBuffer, strength: Rgb): Step {
		const own = (drives[n] ??= {
			strength: room(SOLVE_UNIFORM_WORDS * 4, USAGE.uniform | USAGE.to),
			groups: new Map(),
		});
		const words = new Uint32Array(SOLVE_UNIFORM_WORDS);
		words.set([patches, samples]);
		new Float32Array(words.buffer).set(strength, 4);
		device.queue.writeBuffer(own.strength, 0, words);
		if (!own.groups.has(seen))
			own.groups.set(seen, bind('drive', { 0: own.strength, 1: seen, 2: sent, 3: reflect }));
		return { kernel: 'drive', group: own.groups.get(seen)!, x: across };
	}
	const passing = (drawable: string, reflectance: LiveWorld['reflectance']) => {
		const { rho = [0, 0, 0], gloss = [0, 0, 0] } = reflectance.get(drawable) ?? {};
		return { rho, on: rho.map((v, c) => passedOn(v, gloss[c]!)) as unknown as Rgb };
	};
	const drawnRows = [...new Set(kit.drawn)].filter((row) => row !== NO_ROW);
	function paint(reflectance: LiveWorld['reflectance']): void {
		const of = kit.drawables.map((drawable) => {
			const { rho, on } = passing(drawable, reflectance);
			return [...rho, 0, ...on];
		});
		passesNeeded = passesFor(
			kit.passes,
			drawnRows.map((row) => ({
				was: passing(kit.drawables[row]!, solvedWorld.reflectance).on,
				is: passing(kit.drawables[row]!, reflectance).on,
			})),
		);
		const values = new Float32Array(8 * patches);
		for (let i = 0; i < patches; i++)
			if (kit.drawn[i] !== NO_ROW) values.set(of[kit.drawn[i]!]!, 8 * i);
		device.queue.writeBuffer(reflect, 0, values);
		shownReflectance = reflectance;
	}
	let passesNeeded = passesFor(kit.passes, []);
	const standsOf = (moves: readonly LiveMove[]) =>
		moves.map(({ path, way }) => `@${path}:${way.to}`).join('');

	return {
		shown,
		/** What is hidden of area lamps, when that is no longer what was settled. */
		veil: () => (hidesOwn ? veil : null),
		/** The surfaces as they stand, for whoever else sends rays, and which patch lies where. */
		geometry,
		places,
		thrown,
		/** Whether patches send on what is in `thrown`, too. */
		sendThrown(on: boolean): void {
			if (on === sends) return;
			sends = on;
			changed = true;
			// The settled light comes or goes in this very picture, and has a share of its own.
			turnsOver = true;
		},
		/** There is other light in `thrown`. */
		thrownAnew(): void {
			changed ||= sends;
		},
		/** The World from now on; false when its light cannot be worked out here. */
		follow(world: LiveWorld): boolean {
			if (!world.sky !== !then.sky) return false;
			if (world.moves.length > MOST_MOVES) return false;
			if (!world.moves.every(carries)) return false;
			now = world;
			changed = true;
			clean = false;
			return true;
		},
		/** Another solve of the same surfaces is on screen; false when it is laid out in another way. */
		rebase(next: LiveBanks, world: LiveWorld): boolean {
			if (placed.size || world.moves.length) return false;
			for (const part of PARTS)
				if ((next[part] ? rowsOf(next[part]) : undefined) !== shown[part]?.rows) return false;
			for (const part of PARTS) if (next[part] && bases.has(part)) settle(part, next[part]);
			then = now = world;
			hides = veilKey(world, '');
			hidesOwn = false;
			peak = null;
			changed = sends;
			clean = true;
			left = 0;
			return true;
		},
		/** Whether another frame would bring the light closer to what the lamps give. */
		pending: () => !ended && (changed || left > 0),
		/** Whether objects stand elsewhere than `geometry` has them until the next frame of work. */
		misplaced: () => standsOf(now.moves) !== standing,
		/** Whether what is shown differs from what was solved. */
		apart: () => !clean,
		/** One frame of work, or false when there is none. */
		encode(encoder: GpuEncoder, passes = PASSES): boolean {
			if (ended || (!changed && left <= 0)) return false;
			const steps: Step[] = [];
			if (changed) {
				const { lamps, sky: input, reflectance, moves } = now;
				if (reflectance !== shownReflectance) paint(reflectance);
				const stands = standsOf(moves);
				const moved = stands !== standing;
				if (moved) {
					steps.push(...place(moves));
					standing = stands;
				}
				if (input && (moved || input.field.data !== shownSky?.field.data)) {
					const again = input.field.data !== shownSky?.field.data;
					steps.push(...skyStepsOf(input, again));
					if (moves.length) steps.push(shiftingOpen!);
					shownSky = input;
					if (again) passes = PASSES_AT_ONCE;
				}
				const key = veilKey(now, standing);
				if (key !== hides) {
					encoder.clearBuffer(veilRows, 0, kit.rows * 16);
					steps.push(...veilSteps(veiled(lamps)));
					hides = key;
					hidesOwn = true;
				}
				const groups = lampGroups(lamps);
				const inUse = new Set([...groups.keys()].map((aim) => aim + standing));
				const own = [...groups.values()].map(
					(group) => [viewOf(group, inUse, steps).seen, group.strength] as const,
				);
				if (input) own.push([open, [1, 1, 1]]);
				if (sends) own.push([thrown, [1, 1, 1]]);
				if (turnsOver) passes = PASSES_AT_ONCE;
				turnsOver = false;
				encoder.clearBuffer(sent, 0, patches * 16);
				steps.push(...own.map(([seen, strength], n) => driveOf(n, seen, strength)));
				const times = peakOf(now) / Math.max(1e-30, (peak ??= peakOf(then)));
				for (const part of bases.keys()) scale(part, times);
				left = passesNeeded;
				changed = false;
			}
			const turned = placed.size > 0;
			for (let k = 0; k < Math.min(passes, left); k++)
				steps.push(exchanging, ...(turned ? [shifting] : []), joining);
			left -= passes;
			steps.push(turned ? gatheringTurned : gathering, ...showing);
			const pass = encoder.beginComputePass();
			for (const { kernel, group, x, y } of steps) {
				pass.setPipeline(kernels[kernel]);
				pass.setBindGroup(0, group);
				(pass.dispatchWorkgroups as (x: number, y?: number) => void)(x, y);
			}
			pass.end();
			return true;
		},
		end(): void {
			if (ended) return;
			ended = true;
			for (const buffer of buffers) buffer.destroy();
		},
	};
}
