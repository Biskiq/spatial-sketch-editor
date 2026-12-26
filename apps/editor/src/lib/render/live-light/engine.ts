/** Follows the lamps of a solved World on the device that draws it. See `wgsl.ts`. */
import type { GpuBuffer, GpuDevice, GpuEncoder, GpuPipeline } from '../gpu-view/device';
import { USAGE } from '../gpu-view/device';
import { IRRADIANCE_SIZE } from '../skylight/sampling';
import { SURFACE_COLUMNS, SURFACE_NORMALS } from '../skylight/surface-layout';
import { kitBytes, type LiveKit, PROBE_WORDS, SITE_NORMALS, TEXEL_WORDS } from './kit';
import { followable, type LampShare, lampShares, type LiveLamp, packLamp } from './lamps';
import {
	GATHER_PROGRAM,
	LOOK_GROUP,
	LOOK_PROGRAM,
	LOOK_UNIFORM_WORDS,
	SHOW_PROGRAM,
	SHOW_UNIFORM_WORDS,
	SOLVE_PROGRAM,
	SOLVE_UNIFORM_WORDS,
} from './wgsl';

/** How often light is passed on in one frame, and until how little of it is left. */
const PASSES = 4;
const LEFT = 1e-4;
/** Passes that no World needs more than. */
const MOST_PASSES = 160;
/** Lamps whose view of the World is kept. Those of the solve are kept besides. */
const KEPT_LAMPS = 4;
/** Room above the brightest settled light, in powers of two, for a lamp that comes near. */
export const HEADROOM = 5;

const KERNELS = {
	look: LOOK_PROGRAM,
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
	lampsOfSolve: readonly LiveLamp[],
) {
	let then = lampsOfSolve;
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
	const reflect = filled(kit.reflect);
	const offsets = filled(kit.offsets);
	const links = filled(kit.links);
	const met = room(patches * samples * 16);
	/** Light sent out at once, light passed on, and both. */
	const sent = room(patches * 16);
	const passed = room(patches * 16);
	const light = room(patches * 16);
	const rows = room(kit.rows * 16);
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
			3: filled(kit.directions),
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
		{ readonly words: GpuBuffer; readonly settled: GpuBuffer; readonly texels: number }
	>();
	/** Rows of texels in a bank; whole ones, as a copy into a texture asks for. */
	const rowsOf = ({ values }: SettledBank) => Math.ceil(values.length / (4 * SURFACE_COLUMNS));
	function settle(part: Part, bank: SettledBank): void {
		const { words, settled, texels } = bases.get(part)!;
		const uniforms = new Uint32Array(SHOW_UNIFORM_WORDS);
		const decode = bank.decode * 2 ** HEADROOM;
		uniforms.set(
			part === 'sites'
				? [texels, SITE_NORMALS, SURFACE_COLUMNS, IRRADIANCE_SIZE + 2]
				: [texels, SURFACE_NORMALS, 0, 0],
		);
		new Float32Array(uniforms.buffer).set([bank.decode, 1 / decode], 4);
		device.queue.writeBuffer(words, 0, uniforms);
		// The device takes no odd number of halves.
		const values = new Uint16Array(4 * SURFACE_COLUMNS * rowsOf(bank));
		values.set(bank.values);
		device.queue.writeBuffer(settled, 0, values);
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
		bases.set(part, { words, settled, texels });
		shown[part] = { buffer, rows: count, decode: 1 };
		settle(part, bank);
		showing.push({
			kernel: 'show',
			group: bind('show', { 0: words, 1: filled(kit[part]), 2: rows, 3: settled, 4: buffer }),
			x: Math.ceil(texels / 64),
		});
	}

	type View = {
		aim: string;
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
			aim: '',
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
	/** What lamps see, those used last at the end. */
	const kept: View[] = [];
	const solved = new Map<string, View>();
	const drives: {
		readonly strength: GpuBuffer;
		readonly groups: Map<View, unknown>;
	}[] = [];
	let now: readonly LiveLamp[] = then;
	let changed = false;
	let left = 0;
	let clean = true;
	let ended = false;

	/** The view of a lamp, and what has to run before it is there. */
	function viewOf({ lamp }: LampShare, ofSolve: boolean, used: Set<View>, steps: Step[]): View {
		let view = solved.get(lamp.aim) ?? kept.find(({ aim }) => aim === lamp.aim);
		if (view) {
			if (ofSolve && kept.includes(view)) {
				kept.splice(kept.indexOf(view), 1);
				solved.set(lamp.aim, view);
			}
			used.add(view);
			return view;
		}
		if (ofSolve) solved.set(lamp.aim, (view = makeView()));
		else {
			const free = kept.length < KEPT_LAMPS ? undefined : kept.find((own) => !used.has(own));
			view = free ?? makeView();
			if (free) kept.splice(kept.indexOf(free), 1);
			kept.push(view);
		}
		used.add(view);
		view.aim = lamp.aim;
		const words = new Uint32Array(LOOK_UNIFORM_WORDS);
		words.set([kit.at.entries, kit.at.triangles, kit.at.normals, patches * samples]);
		packLamp(lamp, words);
		words[20] = width;
		device.queue.writeBuffer(view.lamp, 0, words);
		steps.push(...view.look);
		return view;
	}
	function driveOf(n: number, view: View, { strength }: LampShare): Step {
		const own = (drives[n] ??= {
			strength: room(SOLVE_UNIFORM_WORDS * 4, USAGE.uniform | USAGE.to),
			groups: new Map(),
		});
		const words = new Uint32Array(SOLVE_UNIFORM_WORDS);
		words.set([patches, samples]);
		new Float32Array(words.buffer).set(strength, 4);
		device.queue.writeBuffer(own.strength, 0, words);
		if (!own.groups.has(view))
			own.groups.set(view, bind('drive', { 0: own.strength, 1: view.seen, 2: sent, 3: reflect }));
		return { kernel: 'drive', group: own.groups.get(view)!, x: across };
	}
	const passesNeeded = Math.min(
		MOST_PASSES,
		Math.ceil(Math.log(LEFT) / Math.log(Math.min(0.97, Math.max(0.3, kit.passes)))),
	);

	return {
		shown,
		/** The lamps of the World from now on; false when their light cannot be worked out here. */
		follow(lamps: readonly LiveLamp[]): boolean {
			if (!followable(then, lamps)) return false;
			now = lamps;
			changed = true;
			return true;
		},
		/** Another solve of the same World is on screen; false when it is laid out in another way. */
		rebase(next: LiveBanks, lamps: readonly LiveLamp[]): boolean {
			for (const part of PARTS)
				if ((next[part] ? rowsOf(next[part]) : undefined) !== shown[part]?.rows) return false;
			for (const part of PARTS) if (next[part]) settle(part, next[part]);
			// What lamps see stays as it was; only which of them are solved is another matter now.
			kept.push(...solved.values());
			solved.clear();
			then = now = lamps;
			changed = !clean;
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
				const { before, after } = lampShares(then, now);
				const used = new Set<View>();
				const views: Step[] = [];
				const own = [
					...before.map((share) => [viewOf(share, true, used, views), share] as const),
					...after.map((share) => [viewOf(share, false, used, views), share] as const),
				];
				encoder.clearBuffer(sent, 0, patches * 16);
				steps.push(...views, ...own.map(([view, share], n) => driveOf(n, view, share)));
				clean = own.length === 0;
				// Nothing differs any more, so nothing is left to pass on either.
				if (clean) encoder.clearBuffer(passed, 0, patches * 16);
				left = clean ? 0 : passesNeeded;
				changed = false;
			}
			for (let k = 0; k < Math.min(passes, left); k++) steps.push(joining, exchanging);
			left -= passes;
			steps.push(joining, gathering, ...showing);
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
