/** In which order the light on screen is brought up to date, and what is given back when it cannot be. */
import { Texture } from 'three';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createOpticalCapacity } from '$lib/render/optics/capacity';

const { calls, fails } = vi.hoisted(() => ({ calls: [] as string[], fails: { compile: 0, caustics: false } }));
vi.mock('$lib/render/live-light/engine', async (original) => ({
	...(await original<object>()),
	compileLiveKernels: async () => {
		if (fails.compile-- > 0) throw new Error('no kernels');
		return {};
	},
	createLiveEngine: () => {
		let [placed, moves, pending] = ['', '', false];
		return {
			shown: {},
			geometry: {}, places: {}, thrown: {},
			veil: () => null,
			sendThrown() {}, thrownAnew() {},
			follow: (world: { moves: readonly object[] }) => {
				moves = JSON.stringify(world.moves);
				return (pending = true);
			},
			misplaced: () => (moves || '[]') !== (placed || '[]'),
			pending: () => pending,
			apart: () => false,
			encode: () => {
				placed = moves;
				pending = false;
				calls.push('bounce');
			},
			end: () => calls.push('engine ends'),
		};
	},
}));
vi.mock('$lib/render/live-light/caustics', async (original) => ({
	...(await original<object>()),
	compileCausticKernels: async () => ({}),
	createLiveCaustics: () => {
		if (fails.caustics) throw new Error('no caustics');
		return {
			follow() {}, end() {}, any: () => true, jumped: () => false, pending: () => true, better: () => false, frames: () => 1,
			fit: () => ({ width: 32, height: 1 }),
			encode: () => (calls.push('throw'), { shown: {} }),
		};
	},
}));
vi.mock('$lib/render/live-light/surfaces', () => ({
	sameSurfaces: () => true,
	changesOf: (_: unknown, now: ReadonlyMap<string, unknown>) => ({
		reflectance: new Map(), casters: ['orb'],
		moves: now.has('moved') ? [{ path: 'orb', way: { to: [1] } }] : [],
	}),
}));

const { createLiveLight } = await import('$lib/render/live-light/stage');

const VIEW = { full: [1], eye: [0, 0, 0], width: 64, height: 2 } as never;
const target = { texture: new Texture(), row: 0 };
function open() {
	const capacity = createOpticalCapacity();
	const encoder = { copyBufferToTexture() {}, finish: () => null };
	const device = {
		pushErrorScope() {}, popErrorScope: async () => null,
		createCommandEncoder: () => encoder,
		queue: { submit() {} },
	};
	const live = createLiveLight({
		renderer: { backend: { device, get: () => ({}) }, initTexture() {} } as never,
		receiver: {
			displayTargets: () => ({ sites: target, charts: null, veil: { sites: target, charts: null } }),
			decodeDisplay() {}, decodeVeil() {}, carrySurfaces() {},
			hasCaustics: () => false, showsReturn: () => false, causticView: () => null,
		},
		kit: async () => ({ status: 'published', kit: KIT }) as never,
		capacity: () => capacity,
		invalidate() {},
	});
	const scene = (moved = false) =>
		({ air: '', surfaces: new Map(moved ? [['moved', { mesh: 1, drawables: [], gloss: [] }]] : []), lights: [], sky: null, reflectance: new Map() }) as never;
	const basis = { scene: scene(), layout: '', sources: { key: 's' }, request: {}, display: { irradiance: new Uint16Array(4), exponent: 0, surface: null } } as never;
	return { live, basis, scene, used: () => capacity.stats().used };
}
const bytes = { byteLength: 16 };
const KIT = new Proxy({ patches: 1, samples: 1, rows: 1, passes: 0.5, lit: [] } as Record<string, unknown>, { get: (own, key) => own[key as string] ?? bytes });
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

describe('the light on screen while a World is edited', () => {
	beforeEach(() => {
		calls.length = 0;
		Object.assign(fails, { compile: 0, caustics: false });
	});

	it('throws light past objects that stand where they are now, also in its first picture', async () => {
		const { live, basis, scene } = open();
		live.settled(basis);
		await settle();
		expect(live.stats()).toMatchObject({ ready: true, refused: null });
		live.follow(scene());
		live.frame(VIEW);
		// First what glass throws, so that surfaces send it on in the same picture.
		expect(calls).toEqual(['throw', 'bounce']);

		const other = open();
		other.live.settled(other.basis);
		await settle();
		calls.length = 0;
		other.live.follow(other.scene(true) as never);
		other.live.frame(VIEW);
		expect(calls.slice(0, 2)).toEqual(['bounce', 'throw']);
	});

	it('gives back what it took when it cannot be made', async () => {
		const { live, basis, used } = open();
		fails.caustics = true;
		live.settled(basis);
		await settle();
		expect(live.stats()).toMatchObject({ ready: false, refused: 'no caustics' });
		expect(calls).toEqual(['engine ends']);
		expect(used()).toMatchObject({ gpu: 0, cpu: 0 });
	});

	it('compiles again for the next solve when that failed', async () => {
		const { live, basis } = open();
		fails.compile = 1;
		live.settled(basis);
		await settle();
		expect(live.stats()).toMatchObject({ ready: false, refused: 'no kernels' });
		live.settled(basis);
		await settle();
		expect(live.stats().ready).toBe(true);
	});
});
