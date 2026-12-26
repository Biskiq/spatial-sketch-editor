/** Follows the light of a solved World on the device that draws it. See `wgsl.ts`. */
import type { GpuBuffer, GpuDevice, GpuEncoder, GpuPipeline } from '../gpu-view/device';
import { USAGE } from '../gpu-view/device';
import type { Rgb } from '../diffuse/types';
import type { SkyInput } from '../skylight/atlas';
import { IRRADIANCE_SIZE } from '../skylight/sampling';
import { SURFACE_COLUMNS, SURFACE_NORMALS } from '../skylight/surface-layout';
import { kitBytes, type LiveKit, NO_ROW, PROBE_WORDS, SITE_NORMALS, TEXEL_WORDS } from './kit';
import { followable, type LampGroup, lampGroups, type LiveLamp, packLamp } from './lamps';
import {
	GATHER_PROGRAM,
	LOOK_GROUP,
	LOOK_PROGRAM,
	LOOK_UNIFORM_WORDS,
	SHOW_PROGRAM,
	SHOW_UNIFORM_WORDS,
	SKY_PROGRAM,
	SKY_UNIFORM_WORDS,
	SOLVE_PROGRAM,
	SOLVE_UNIFORM_WORDS,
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

const KERNELS = {
	look: LOOK_PROGRAM,
	heaven: SKY_PROGRAM,
	open_: SKY_PROGRAM,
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

/** All that the light of a World comes from while its surfaces stay where they are. */
export type LiveWorld = {
	readonly lamps: readonly LiveLamp[];
	readonly sky: SkyInput | null;
	/** What each drawable reflects. */
	readonly reflectance: ReadonlyMap<string, { readonly rho: Rgb }>;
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
	kit.rows * 16 +
	2 * (banks.sites.values.byteLength + (banks.charts?.values.byteLength ?? 0)) +
	kit.directions.byteLength;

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
	const reflect = room(patches * 16);
	const offsets = filled(kit.offsets);
	const links = filled(kit.links);
	const met = room(patches * samples * 16);
	/** Light sent out at once, light passed on, and both. */
	const sent = room(patches * 16);
	const passed = room(patches * 16);
	const light = filled(kit.light);
	/** The sky's own light on each patch. */
	const open = room(patches * 16);
	const rows = room(kit.rows * 16);
	const directions = filled(kit.directions);
	const sky = room(kit.directions.byteLength);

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
	const gathering: Step = {
		kernel: 'gather',
		group: bind('gather', {
			0: uniform(new Uint32Array([probes, 0, 0, 0])),
			1: filled(kit.probes),
			2: filled(kit.rays),
			3: directions,
			4: filled(kit.normals),
			5: filled(kit.tints),
			6: light,
			7: sky,
			8: rows,
		}),
		x: Math.ceil(probes / 16),
	};
	const shown: Partial<Record<Part, ShownBank>> = {};
	const showing: Step[] = [];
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
	/** Makes room for light that is so many times as bright as what was solved. */
	function scale(part: Part, times: number): void {
		const { words, texels, decode: solved } = bases.get(part)!;
		const uniforms = new Uint32Array(SHOW_UNIFORM_WORDS);
		const decode = solved * 2 ** (HEADROOM + Math.ceil(Math.log2(Math.max(1, times))));
		uniforms.set(
			part === 'sites'
				? [texels, SITE_NORMALS, SURFACE_COLUMNS, IRRADIANCE_SIZE + 2]
				: [texels, SURFACE_NORMALS, 0, 0],
		);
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
		showing.push({
			kernel: 'show',
			group: bind('show', { 0: words, 1: filled(kit[part]), 2: rows, 3: settled, 4: buffer }),
			x: Math.ceil(texels / 64),
		});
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
	const skyWords = [kit.directions.length / 4, patches].map((count) => {
		const words = room(SKY_UNIFORM_WORDS * 4, USAGE.uniform | USAGE.to);
		return { words, count };
	});
	const escapes = filled(kit.escapes);
	const skyOffsets = filled(kit.skyOffsets);
	let skySteps: Step[] = [];
	/** Brings a sky to the device, and says what has to run before its light is there. */
	function skyStepsOf(input: SkyInput): Step[] {
		const { data, width, height, frame } = input.field;
		const texels = new Float32Array(4 * (3 + width * height));
		texels.set([...frame.east, 0, ...frame.up, 0, ...frame.north, 0]);
		for (let i = 0; i < width * height; i++)
			texels.set(data.subarray(3 * i, 3 * i + 3), 4 * (3 + i));
		if (!field || fieldSize !== texels.byteLength) {
			field = room(texels.byteLength);
			fieldSize = texels.byteLength;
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
		}
		device.queue.writeBuffer(field, 0, texels);
		for (const { words, count } of skyWords)
			device.queue.writeBuffer(words, 0, new Uint32Array([0, width, height, count, 0, 0, 0, 0]));
		return skySteps;
	}
	/** The brightest that the lamps and the sky of a World are, whichever is brighter. */
	const peakOf = ({ lamps, sky: input }: LiveWorld) => {
		let peak = 0;
		for (const { strength } of lamps) peak = Math.max(peak, ...strength);
		if (input) for (const v of input.field.data) if (v > peak) peak = v;
		return peak;
	};

	let now = then;
	/** What the buffers on the device were made for. */
	let shownSky: SkyInput | null = null;
	let shownReflectance: LiveWorld['reflectance'] | null = null;
	let peak: number | null = null;
	let changed = false;
	let left = 0;
	let clean = true;
	let ended = false;

	/** The view of a lamp, and what has to run before it is there. */
	function viewOf({ lamp }: LampGroup, inUse: ReadonlySet<string>, steps: Step[]): View {
		let view = views.get(lamp.aim);
		if (!view) {
			const spare =
				views.size < inUse.size + KEPT_LAMPS
					? undefined
					: [...views.keys()].find((aim) => !inUse.has(aim));
			view = spare === undefined ? makeView() : views.get(spare)!;
			if (spare !== undefined) views.delete(spare);
			const words = new Uint32Array(LOOK_UNIFORM_WORDS);
			words.set([kit.at.entries, kit.at.triangles, kit.at.normals, patches * samples]);
			packLamp(lamp, words);
			words[20] = width;
			device.queue.writeBuffer(view.lamp, 0, words);
			steps.push(...view.look);
		}
		views.delete(lamp.aim);
		views.set(lamp.aim, view);
		return view;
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
	function paint(reflectance: LiveWorld['reflectance']): void {
		const of = kit.drawables.map((drawable) => reflectance.get(drawable)?.rho ?? [0, 0, 0]);
		const values = new Float32Array(4 * patches);
		for (let i = 0; i < patches; i++)
			if (kit.drawn[i] !== NO_ROW) values.set(of[kit.drawn[i]!]!, 4 * i);
		device.queue.writeBuffer(reflect, 0, values);
		shownReflectance = reflectance;
	}
	const passesNeeded = Math.min(
		MOST_PASSES,
		Math.ceil(Math.log(LEFT) / Math.log(Math.min(0.97, Math.max(0.3, kit.passes)))),
	);

	return {
		shown,
		/** The World from now on; false when its light cannot be worked out here. */
		follow(world: LiveWorld): boolean {
			if (!followable(then.lamps, world.lamps) || !world.sky !== !then.sky) return false;
			now = world;
			changed = true;
			clean = false;
			return true;
		},
		/** Another solve of the same surfaces is on screen; false when it is laid out in another way. */
		rebase(next: LiveBanks, world: LiveWorld): boolean {
			for (const part of PARTS)
				if ((next[part] ? rowsOf(next[part]) : undefined) !== shown[part]?.rows) return false;
			for (const part of PARTS) if (next[part] && bases.has(part)) settle(part, next[part]);
			then = now = world;
			peak = null;
			changed = false;
			clean = true;
			left = 0;
			return true;
		},
		/** Whether another frame would bring the light closer to what the lamps give. */
		pending: () => !ended && (changed || left > 0),
		/** Whether what is shown differs from what was solved. */
		apart: () => !clean,
		/** One frame of work, or false when there is none. */
		encode(encoder: GpuEncoder, passes = PASSES): boolean {
			if (ended || (!changed && left <= 0)) return false;
			const steps: Step[] = [];
			if (changed) {
				const { lamps, sky: input, reflectance } = now;
				if (reflectance !== shownReflectance) paint(reflectance);
				if (input && input.field.data !== shownSky?.field.data) {
					steps.push(...skyStepsOf(input));
					shownSky = input;
					passes = PASSES_AT_ONCE;
				}
				const groups = lampGroups(lamps);
				const inUse = new Set(groups.keys());
				const own = [...groups.values()].map(
					(group) => [viewOf(group, inUse, steps).seen, group.strength] as const,
				);
				if (input) own.push([open, [1, 1, 1]]);
				encoder.clearBuffer(sent, 0, patches * 16);
				steps.push(...own.map(([seen, strength], n) => driveOf(n, seen, strength)));
				const times = peakOf(now) / Math.max(1e-30, (peak ??= peakOf(then)));
				for (const part of bases.keys()) scale(part, times);
				left = passesNeeded;
				changed = false;
			}
			for (let k = 0; k < Math.min(passes, left); k++) steps.push(exchanging, joining);
			left -= passes;
			steps.push(gathering, ...showing);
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
