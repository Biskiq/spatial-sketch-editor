/** A stand-in for the light that the GPU solves, for tests that keep it there. */
import type {
	LightPage,
	ResidentLight,
	ResidentLightSolver,
	SourceTallies,
} from '$lib/render/gpu-photons/resident-light';
import { PAGE } from '$lib/render/gpu-photons/wgsl/resident-light';

export type ReadMode = 'ok' | 'fail' | 'cancel-during-read' | 'pre-filled-consumer';

export function createStubResidentLight(
	input: Parameters<ResidentLightSolver['solve']>[0],
	options: {
		readonly mode: ReadMode;
		readonly onReadStart?: (sourceId: string) => Promise<void> | void;
		readonly counters: { readCalls: number; letGoCalls: number; holders: number };
	},
): ResidentLight {
	const cells = input.areasM2.length;
	const pages = new Map<string, LightPage>();
	const tallies = new Map<string, SourceTallies>();
	for (const src of input.sources) {
		pages.set(src.sourceId, {
			runs: [null, null as never],
			places: new Uint32Array(cells),
			placed: null as never,
			checks: [0, 1, 2].map((lane) => ({
				lane,
				ok: true,
				massBefore: 1,
				massAfter: 1,
				massRelativeError: 0,
				maxComponentMassDrift: 0,
				residualInf: 0,
				minValue: 0,
			})),
			origin: null as never,
		});
		const kept = Math.min(3, input.slots.length) * input.replicates;
		const photons = new Float64Array(kept);
		photons.fill(0.25);
		tallies.set(src.sourceId, {
			photons,
			gathered: null,
			planar: null,
			variance: new Float32Array(input.slots.length),
			gatheredScale: new Float32Array(input.slots.length),
		});
	}
	let holders = 1;
	options.counters.holders = holders;
	const light: ResidentLight = {
		device: null as never,
		cells,
		pages,
		tallies,
		irradiance: null as never,
		noise: input.noise ? 0.01 : null,
		work: { field: cells, moments: 0, kept: 0, written: cells, dark: 0, noise: 0 },
		bytes: 0,
		get gone() {
			return holders === 0;
		},
		get alone() {
			return holders === 1;
		},
		hold() {
			if (holders > 0) {
				holders++;
				options.counters.holders = holders;
			}
		},
		letGo() {
			if (holders > 0) {
				holders--;
				options.counters.holders = holders;
				if (holders === 0) options.counters.letGoCalls++;
			}
			return null;
		},
		show: async () => false,
		shown: null,
		readCells: async () => null,
		takeAlong: () => {},
		regained: async () => null,
		readShown: async () => null,
		readIrradiance: async () => new Float32Array(cells * 3),
		async read(sourceId: string) {
			options.counters.readCalls++;
			await options.onReadStart?.(sourceId);
			if (options.mode === 'fail') return null;
			const out = new Float32Array(cells * PAGE.stride);
			for (let c = 0; c < cells; c++) {
				out[c * PAGE.stride] = 0.25;
				out[c * PAGE.stride + 1] = 0.25;
				out[c * PAGE.stride + 2] = 0.25;
			}
			return out;
		},
	};
	return light;
}
