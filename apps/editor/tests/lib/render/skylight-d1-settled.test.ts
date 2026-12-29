/** Who traces with D1's light goes on when only the place it is shown in is another. */
import { PointLight, Scene } from 'three';
import { describe, expect, it } from 'vitest';
import { createD1Stage } from '$lib/render/skylight/bounce-d1';
import { sourceStep } from '$lib/render/skylight/producer';

const EPOCH = { project: 'p', source: 1, assets: 1, acceptance: 1 };

describe('another source', () => {
	const at = { active: true, paused: false, key: 'noon', draft: false };
	it('is solved when a drag ends on the sky that it showed last, and only then', () => {
		const dragged = { ...at, key: 'dusk', draft: true };
		expect(sourceStep(at, dragged)).toBe('change');
		expect(sourceStep(dragged, dragged)).toBe('none');
		expect(sourceStep(dragged, { ...dragged, draft: false })).toBe('solve');
		expect(sourceStep({ ...at, draft: true }, at)).toBe('solve');
		expect(sourceStep(at, at)).toBe('none');
		expect(sourceStep(dragged, at)).toBe('change');
		expect(sourceStep({ ...dragged, paused: true }, { ...at, key: 'dusk', paused: true })).toBe('none');
	});
});

describe('the settled light of a D1 stage', () => {
	function open() {
		let reused = false;
		let epoch = EPOCH;
		const seen: (object | null)[] = [];
		const jobs: (string | null)[] = [];
		const client = {
			epoch: () => epoch,
			async diffuse(job: { display?: { level: 'coarse' | 'fine' } }) {
				jobs.push(job.display?.level ?? null);
				await Promise.resolve();
				seen.push(stage.settled());
				return {
					status: 'published' as const,
					epoch,
					result: {
						...(reused ? { reused } : {}),
						display: { level: job.display?.level, irradiance: new Uint16Array(0), exponent: 1, surface: null, direct: null, components: null, stats: { rays: 0, recast: 0, retained: 0, direct: null } },
						quality: 'qualified', status: 'converged', labels: [],
						work: { exchange: { rays: 1 }, shadow: { rays: 0 }, milliseconds: { solve: 0, display: 0 }, retainedBytes: 0, memory: null },
					},
				};
			},
		};
		const scene = new Scene();
		const stage = createD1Stage({
			owner: { backend: 'webgpu' } as never,
			receiver: { installDisplay: () => undefined, displayBytes: () => 0 } as never,
			roots: () => [], scene: () => scene, surface: () => undefined, current: () => true,
			acceptedAt: () => 0, publish: () => undefined, request: () => undefined, optical: client as never,
		});
		const sky = { field: { sample: () => null }, skyIrradiance: [0, 0, 0], opticalKey: 'k' } as never;
		return {
			stage, seen, jobs, sky,
			set: (next: { reused?: boolean; epoch?: typeof EPOCH }) => {
				reused = next.reused ?? reused;
				epoch = next.epoch ?? epoch;
			},
			run: (light: string, layout: number) => stage.run(light, layout, { sites: [] }, sky, new AbortController().signal),
		};
	}

	it('stays through a new layout of the same solution', async () => {
		const { stage, seen, set, run } = open();
		await run('sky', 1);
		const settled = stage.settled();
		expect(settled).not.toBeNull();
		set({ reused: true });
		stage.forget('sky');
		await run('sky', 2);
		expect(seen.slice(-2)).toEqual([settled, settled]);
		expect(stage.settled()).toBe(settled);
	});

	it('is another after a new solve, a new light, a new world or a lost surface', async () => {
		const { stage, seen, set, run } = open();
		await run('sky', 1);
		const first = stage.settled();
		await run('sky', 2);
		const solved = stage.settled();
		expect(solved).not.toBe(first);
		set({ reused: true });
		await run('dusk', 2);
		expect(seen.at(-1)).toBeNull();
		const dusk = stage.settled();
		expect(dusk).not.toBe(solved);
		set({ epoch: { ...EPOCH, acceptance: 2 } });
		await run('dusk', 3);
		expect(stage.settled()).not.toBe(dusk);
		stage.forget();
		expect(stage.settled()).toBeNull();
	});

	it('solves ahead of the capture once at a time, and shows only after that', async () => {
		const { stage, jobs, sky, run } = open();
		stage.prepare('sky', sky);
		stage.prepare('sky', sky);
		await run('sky', 1);
		expect(jobs).toEqual([null, 'coarse', 'fine']);
	});

	it('is there as soon as it is solved, and the same once it is shown', async () => {
		const { stage, sky, set, run } = open();
		stage.prepare('sky', sky);
		expect(stage.settled('sky')).toBeNull();
		await new Promise((resolve) => setTimeout(resolve));
		const ahead = stage.settled('sky');
		expect(ahead).not.toBeNull();
		expect(stage.settled('dusk')).toBeNull();
		// The place it is shown in arrives, and then its display.
		set({ reused: true });
		stage.forget('sky');
		await run('sky', 1);
		expect(stage.settled('sky')).toBe(ahead);
		stage.forget('dusk');
		expect(stage.settled()).toBeNull();
	});

	it('is not taken from a solve that something overtook', async () => {
		for (const overtake of ['surface', 'world'] as const) {
			const { stage, sky, set } = open();
			stage.prepare('sky', sky);
			if (overtake === 'surface') stage.forget();
			else set({ epoch: { ...EPOCH, acceptance: 2 } });
			await new Promise((resolve) => setTimeout(resolve));
			expect(stage.settled()).toBeNull();
		}
	});
});

describe('the display of a D1 stage while a lamp moves', () => {
	function open() {
		const lamp = new PointLight(0xffffff, 10);
		lamp.userData.sourceId = 'lamp';
		const scene = new Scene().add(lamp);
		const calls: string[] = [];
		let can = true;
		let fresh = false;
		let meanwhile = () => Promise.resolve();
		const live = {
			settled: () => void calls.push('settled'),
			prepare: () => meanwhile(),
			follow: ({ lights, sky }: { lights: readonly { position: readonly number[] }[]; sky: { field: { data: string } } }) => {
				calls.push(`follow ${lights[0]!.position[0]} ${sky.field.data}`);
				return can;
			},
			following: () => fresh || (calls.at(-1)?.startsWith('follow') ?? false),
			drop: () => void calls.push('drop'),
		};
		const jobs: string[] = [];
		const stage = createD1Stage({
			owner: { backend: 'webgpu' } as never,
			receiver: {
				installDisplay: (display: object | null) => void calls.push(display ? 'install' : 'withdraw'),
				displayBytes: () => 0,
			} as never,
			roots: () => [], scene: () => scene, surface: () => undefined, current: () => true,
			acceptedAt: () => 0, publish: () => undefined, request: () => undefined,
			live: live as never,
			land: () => void calls.push('land'),
			optical: {
				epoch: () => EPOCH,
				async diffuse(job: { display?: { level: 'coarse' | 'fine' } }) {
					jobs.push(job.display!.level);
					return {
						status: 'published' as const,
						epoch: EPOCH,
						result: {
							display: { level: job.display!.level, irradiance: new Uint16Array(0), exponent: 1, surface: null, direct: null, components: null, stats: { rays: 0, recast: 0, retained: 0, direct: null } },
							quality: 'qualified', status: 'converged', labels: [],
							work: { exchange: { rays: 1 }, shadow: { rays: 0 }, milliseconds: { solve: 0, display: 0 }, retainedBytes: 0, memory: null },
						},
					};
				},
			} as never,
		});
		const skyOf = (data: string) => ({ field: { sample: () => null, data }, skyIrradiance: [0, 0, 0], opticalKey: 'k' }) as never;
		return {
			stage, calls, jobs,
			refuse: () => (can = false),
			/** Its light is on screen, and no picture was drawn with it yet. */
			undrawn: () => (fresh = true),
			/** What happens while the solve that is done gets ready to be followed. */
			during: (edit: () => void) => (meanwhile = async () => edit()),
			move(x: number) {
				lamp.position.x = x;
				scene.updateMatrixWorld(true);
				return stage.radianceChanged([]);
			},
			/** The lamp is elsewhere, and nobody is told. */
			moveUnseen(x: number) {
				lamp.position.x = x;
				scene.updateMatrixWorld(true);
			},
			light: (data: string) => stage.sourceChanged([], skyOf(data)),
			run: (data = 'noon', layout = 1) => stage.run(data, layout, { sites: [] }, skyOf(data), new AbortController().signal),
		};
	}

	it('stays and follows every edit, and is replaced by the finished solve alone', async () => {
		const { stage, calls, jobs, move, run } = open();
		await run();
		expect(stage.illumination()).not.toBeNull();
		calls.length = jobs.length = 0;
		for (const x of [1, 2, 3]) expect(move(x)).toBe(true);
		expect(calls).toEqual(['follow 1 noon', 'follow 2 noon', 'follow 3 noon']);
		// Whoever reads the light itself is not given that of the old lamps.
		expect(stage.illumination()).toBeNull();
		expect(stage.settled()).toBeNull();
		await run();
		expect(jobs).toEqual(['fine']);
		expect(calls.slice(3)).toEqual(['land', 'install', 'settled']);
	});

	it('stays when its places are laid out for another view, until the light there is solved', async () => {
		const { stage, calls, jobs, during, run } = open();
		await run();
		calls.length = jobs.length = 0;
		during(() => calls.push('ready'));
		expect(stage.holds('noon')).toBe(true);
		await run('noon', 2);
		expect(jobs).toEqual(['fine']);
		expect(calls).toEqual(['ready', 'land', 'install', 'settled']);
		// It is of no use under another sky, or once it is gone.
		expect(stage.holds('dusk')).toBe(false);
		stage.forget();
		expect(stage.holds('noon')).toBe(false);
	});

	it('goes when the lamp cannot be followed, and is not asked for again', async () => {
		const { calls, jobs, refuse, move, run } = open();
		await run();
		calls.length = jobs.length = 0;
		refuse();
		move(1);
		move(2);
		expect(calls).toEqual(['follow 1 noon', 'drop', 'withdraw']);
		await run();
		expect(jobs).toEqual(['coarse', 'fine']);
	});

	it('stays with the light that follows when an edit comes before its solve can be followed', async () => {
		const { move, during, calls, run } = open();
		await run();
		move(1);
		const from = calls.length; // One edit is followed.
		during(() => void move(2));
		await run();
		// The solve for 1 is not put on screen: nothing could follow it to 2.
		expect(calls.slice(from)).toEqual(['follow 2 noon']);
		during(() => {});
		await run();
		expect(calls.slice(from)).toEqual(['follow 2 noon', 'land', 'install', 'settled']);
	});

	it('keeps the display when its surfaces are moved and can be followed, and only then', async () => {
		const { stage, calls, refuse, run } = open();
		expect(stage.surfacesChanged([])).toBe(false); // Nothing is on screen yet.
		await run();
		calls.length = 0;
		expect(stage.surfacesChanged([])).toBe(true);
		expect(calls).toEqual(['follow 0 noon']);
		refuse();
		expect(stage.surfacesChanged([])).toBe(false);
		expect(calls.slice(1)).toEqual(['follow 0 noon', 'drop', 'withdraw']);
	});

	it('stays as it is under a sky that cannot be followed, whether that is taken or not', async () => {
		const { stage, calls, refuse, light, run } = open();
		await run();
		const [field, settled] = [stage.illumination(), stage.settled()];
		calls.length = 0;
		refuse();
		expect(light('storm')).toBe(false);
		expect(calls).toEqual(['follow 0 storm']);
		expect(stage.illumination()).toBe(field);
		expect(stage.settled()).toBe(settled);
		expect(stage.stats().installed).toBe(true);
		// The hour is put back where it was: nothing is solved again.
		await run();
		expect(calls).toEqual(['follow 0 storm']);
	});

	it('follows a sun that the World shows only after its sky', async () => {
		const { stage, calls, moveUnseen, light, run } = open();
		await run();
		calls.length = 0;
		stage.refresh(); // Nothing is followed, so there is nothing to look after.
		light('dusk');
		stage.refresh();
		moveUnseen(1);
		stage.refresh();
		stage.refresh();
		expect(calls).toEqual(['follow 0 dusk', 'follow 1 dusk']);
	});

	it('keeps its field and stays installed when a picture comes before the solve was drawn', async () => {
		const { stage, calls, moveUnseen, run, undrawn } = open();
		await run();
		const field = stage.illumination();
		expect(field).not.toBeNull();
		undrawn();
		calls.length = 0;
		stage.refresh();
		expect(calls).toEqual([]);
		expect(stage.illumination()).toBe(field);
		expect(stage.stats().installed).toBe(true);
		// Lamps that did move are followed all the same, and the field was that before the edit.
		moveUnseen(1);
		stage.refresh();
		expect(calls).toEqual(['follow 1 noon']);
		expect(stage.illumination()).toBeNull();
	});

	it('follows another sky, and the lamps under it, until that sky is solved', async () => {
		const { stage, calls, move, light, run } = open();
		expect(light('dusk')).toBe(false); // Nothing is on screen yet.
		await run();
		calls.length = 0;
		expect(light('dusk')).toBe(true);
		move(1);
		expect(calls).toEqual(['follow 0 dusk', 'follow 1 dusk']);
		expect(stage.following()).toBe(true);
		await run('dusk');
		expect(calls.slice(2)).toEqual(['land', 'install', 'settled']);
	});
});
