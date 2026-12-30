/**
 * What the page is given to follow a lamp is enough to reach the next solve. Here the kernels'
 * sums are written out on the CPU over a real kit; `tests/e2e/g4-stage-6b/live-light` compares the
 * kernels themselves, on a GPU, with the solves of the mounted editor.
 */
import { passesFor } from '$lib/render/live-light/engine';
import { DataUtils, type MeshLambertMaterial } from 'three';
import { describe, expect, it } from 'vitest';
import { createDiffuseHost, type DiffuseJob } from '$lib/render/diffuse/host';
import { castShadow, emptyShadows, addDirect } from '$lib/render/diffuse/sources';
import { castDirectSample, directCorrection, emptyDirectRow, settledDirect } from '$lib/render/diffuse/direct';
import { hashString, streamOf } from '$lib/render/diffuse/random';
import type { DiffuseLight, Rgb } from '$lib/render/diffuse/types';
import {
	type LiveKit,
	NO_ROW,
	PROBE_WORDS,
	RAY_NOTHING,
	RAY_SKY,
	SITE_NORMALS,
	TEXEL_WORDS,
	ESCAPE_WORDS,
	BLOCK_WORDS,
	CAST_WORDS,
	SPOT_WORDS,
} from '$lib/render/live-light/kit';
import { lampGroups, liveLamps, packLamp, veiled } from '$lib/render/live-light/lamps';
import type { Vec3 } from '$lib/render/atmosphere/types';
import { rehydrateSkyRadianceMap } from '$lib/render/atmosphere/spectral/field';
import type { SkyInput } from '$lib/render/skylight/atlas';
import type { OpticalScene } from '$lib/render/optics/scene';
import {
	layoutFromDirectory,
	makeSurfaceDirectory,
	SURFACE_NORMALS,
} from '$lib/render/skylight/surface-layout';
import { card, group, lambert, uniformSky } from '../diffuse/fixtures';
import { opticalWorld } from '../diffuse/world';

const lamp = (position: Vec3, intensity: Rgb, key = 'a'): DiffuseLight => ({
	kind: 'point',
	key,
	position,
	intensity,
	range: 6,
});
const lampsOf = (...lights: DiffuseLight[]) => {
	const lamps = liveLamps(lights);
	if (typeof lamps === 'string') throw new Error(lamps);
	return lamps;
};

type Look = {
	readonly lights: DiffuseLight[];
	readonly sky: SkyInput;
	readonly reflectance: ReadonlyMap<string, { rho: Rgb }>;
};

const panel = (center: Vec3, radiance: Rgb, shadow = true): DiffuseLight => ({
	kind: 'rect',
	key: 'panel',
	emitter: { kind: 'rect', center, u: [0.5, 0, 0], v: [0, 0, 0.3] },
	radiance,
	shadow,
});

/** What surfaces hide of area lamps, in rows, as the kernel `veil` finds it for the points of a kit. */
function hide(kit: LiveKit, scene: OpticalScene, { lights }: Look) {
	const rows = new Float64Array(3 * kit.rows);
	const settled = settledDirect(lights);
	const starts = new Float32Array(kit.spots.buffer);
	for (let s = 0; s < kit.spots.length; s += SPOT_WORDS) {
		const start = [...starts.subarray(s, s + 3)] as unknown as Vec3;
		const [name, normal, normals, row] = kit.spots.subarray(s + 4, s + 8);
		const found = new Map(
			settled.sources.map((source) => {
				const own = emptyDirectRow('', kit.samples);
				const uv = streamOf(kit.seed, hashString(source.key, name));
				const work = { rays: 0, triangles: 0, uncertain: 0 };
				for (let k = 0; k < kit.samples; k++) castDirectSample(scene, source, start, own, k, uv, work);
				return [source.key, own];
			}),
		);
		for (let i = 0; i < normals!; i++) {
			const own: [number, number, number] = [0, 0, 0];
			const n = [...kit.normals.subarray(4 * (normal! + i), 4 * (normal! + i) + 3)] as unknown as Vec3;
			directCorrection(settled, found, start, n, own);
			rows.set(own, 3 * (row! + i));
		}
	}
	return rows;
}

/** All light that the kernels together would write, in rows, for a World. */
function follow(kit: LiveKit, scene: OpticalScene, { lights, sky, reflectance }: Look) {
	const { patches, samples } = kit;
	const incident = new Float64Array(3 * patches);
	for (const [aim, { lamp, strength }] of lampGroups(lampsOf(...lights))) {
		const known = kit.lit.find(([of]) => of === aim)?.[1];
		for (let i = 0; i < patches; i++) {
			const unit = new Float64Array(3);
			if (known) unit.set(known.subarray(4 * i, 4 * i + 3));
			else {
				const [row] = emptyShadows(1, samples, lamp.light);
				for (let k = 0; k < samples; k++) {
					const p = kit.points.subarray(8 * (i * samples + k));
					if (p[3]! < 0) row!.start[3 * k] = Number.NaN;
					else
						castShadow(
							scene,
							lamp.light,
							[p[0]!, p[1]!, p[2]!],
							[p[4]!, p[5]!, p[6]!],
							row!,
							k,
							{ rays: 0, triangles: 0, uncertain: 0 },
							undefined,
							[p[3]!, p[7]!],
						);
				}
				addDirect(row!, { ...lamp.light, intensity: [1, 1, 1], radiance: [1, 1, 1] } as unknown as DiffuseLight, unit, 0);
			}
			for (let c = 0; c < 3; c++) incident[3 * i + c]! += strength[c]! * unit[c]!;
		}
	}
	const field = rehydrateSkyRadianceMap(sky.field);
	const escapes = new Float32Array(kit.escapes.buffer);
	for (let i = 0; i < patches; i++)
		for (let k = kit.skyOffsets[i]!; k < kit.skyOffsets[i + 1]!; k++) {
			const [x, y, z, , ...share] = escapes.subarray(ESCAPE_WORDS * k, ESCAPE_WORDS * k + 7);
			const L = field.sample([x!, y!, z!]);
			for (let c = 0; c < 3; c++) incident[3 * i + c]! += share[c]! * L[c]!;
		}
	const reflect = new Float64Array(3 * patches);
	for (let i = 0; i < patches; i++)
		if (kit.drawn[i] !== NO_ROW) reflect.set(reflectance.get(kit.drawables[kit.drawn[i]!]!.split('\n')[1]!)!.rho, 3 * i);
	const sent = incident.map((v, k) => v * reflect[k]!);
	const shares = new Float32Array(kit.links.buffer);
	let light = Float64Array.from({ length: 3 * patches }, (_, k) => kit.light[4 * Math.floor(k / 3) + (k % 3)]!);
	for (let pass = 0; pass < 60; pass++) {
		const next = sent.slice();
		for (let i = 0; i < patches; i++)
			for (let e = kit.offsets[i]!; e < kit.offsets[i + 1]!; e++)
				for (let c = 0; c < 3; c++)
					next[3 * i + c]! +=
						reflect[3 * i + c]! * shares[4 * e + c]! * light[3 * kit.links[4 * e + 3]! + c]!;
		light = next;
	}
	const met = new Uint16Array(kit.rays.buffer);
	const rows = new Float64Array(3 * kit.rows);
	for (let p = 0; p < kit.probes.length; p += PROBE_WORDS) {
		const [ray, count, direction, normal, both, row, tint, tints] = kit.probes.subarray(p, p + 8);
		const normals = both! & 0xffff;
		const glass = new Map<number, Float32Array>();
		for (let t = tint!; t < tint! + tints!; t++)
			glass.set(kit.tints[4 * t + 3]!, kit.tints.subarray(4 * t, 4 * t + 3));
		for (let k = 0; k < count!; k++) {
			const target = met[ray! + k]!;
			if (target === RAY_NOTHING) continue;
			const d = kit.directions.subarray(4 * (direction! + k), 4 * (direction! + k) + 4);
			const L =
				target === RAY_SKY
					? field.sample([d[0]!, d[1]!, d[2]!])
					: [0, 1, 2].map((c) => light[3 * target + c]! / Math.PI);
			for (let i = 0; i < normals; i++) {
				const n = kit.normals.subarray(4 * (normal! + i));
				const share = (d[3]! * Math.max(0, n[0]! * d[0]! + n[1]! * d[1]! + n[2]! * d[2]!));
				for (let c = 0; c < 3; c++)
					rows[3 * (row! + i) + c]! += share * L[c]! * (1 + (glass.get(k)?.[c] ?? 0));
			}
		}
	}
	return rows;
}
const texel = (kit: LiveKit, of: 'sites' | 'charts', at: number, normal: number, rows: Float64Array) => {
	const shares = new Float32Array(kit[of].buffer);
	return [0, 1, 2].map((c) => {
		let sum = 0;
		for (let k = 0; k < 4; k++) {
			const row = kit[of][TEXEL_WORDS * at + k]!;
			if (row !== NO_ROW) sum += shares[TEXEL_WORDS * at + 4 + k]! * rows[3 * (row + normal) + c]!;
		}
		return sum;
	});
};

describe('the kit of a solved World', () => {
	it('gives all light of an edited World as the next solve finds it', { timeout: 60_000 }, async () => {
		// Two walls and a floor under the open sky.
		const paint = lambert([0.7, 0.4, 0.3]);
		const room = card([2, 0, 2], [0, 1, 0], 4, paint);
		const walls = [card([2, 2, 0], [0, 0, 1], 4, paint), card([0, 2, 2], [1, 0, 0], 4, paint)];
		const screen = card([2, 1, 2], [0, 0, 1], 1.5, lambert([0.2, 0.6, 0.6], 2));
		const world = opticalWorld([group(room, ...walls, screen)]);
		const { epoch } = await world.install();
		const host = createDiffuseHost(world.scene);
		host.installed(world.take());
		// A wall of the room, with a fine page beside its coarse charts.
		const [a, b, c, d]: Vec3[] = [[0, 0, 0.001], [4, 0, 0.001], [0, 3, 0.001], [4, 3, 0.001]] as Vec3[];
		const directory = makeSurfaceDirectory(
			{
				triangles: [
					{ a: a!, b: b!, c: c!, coverage: null },
					{ a: c!, b: b!, c: d!, coverage: null },
				],
				meshes: [
					{ index: 0, key: 'wall', charts: [{ triangle: 0, side: 1 }, { triangle: 1, side: 1 }] },
				],
				provisional: 0,
			},
			2,
		);
		const charts = layoutFromDirectory(directory, new Map([[directory.tiles[0]!.key, 0]]), 1);
		expect(charts.pages).toHaveLength(1);
		const sites: (Vec3 | null)[] = [[1, 1.2, 1], null, [3, 1.2, 3.2]];
		const reflectanceOf = (own: Rgb) => [room, screen].map((mesh) => {
			const { color, uuid } = mesh.material as MeshLambertMaterial;
			return [uuid, { rho: mesh === screen ? own : ([color.r, color.g, color.b] as Rgb) }] as const;
		});
		const solve = async (id: number, key: string, { lights, sky, reflectance }: Look) => {
			const outcome = await host.run(id, epoch, {
				options: { rays: 64, maxRays: 64, tolerance: 1e-9 },
				reflectance: [...reflectance],
				sources: { sky, lights, key },
				receivers: [],
				gatherRays: 256,
				display: { level: 'coarse', sites, charts, sky, components: false },
			} as unknown as DiffuseJob);
			if (outcome.status !== 'published') throw new Error(outcome.reason);
			return outcome.result.display!;
		};
		const then: Look = {
			lights: [lamp([1, 2.2, 1], [30, 30, 20]), lamp([3, 2, 3], [5, 9, 9], 'b'), panel([1, 2.4, 3], [6, 6, 4])],
			sky: uniformSky(2),
			reflectance: new Map(reflectanceOf([0.2, 0.6, 0.6])),
		};
		// One lamp moves behind the screen, the other only changes its colour. All else changes too.
		const now: Look = {
			lights: [lamp([2.4, 0.9, 3], [30, 30, 20]), lamp([3, 2, 3], [9, 2, 1], 'b'), panel([2.2, 2.4, 2.8], [4, 9, 4])],
			sky: uniformSky(5),
			reflectance: new Map(reflectanceOf([0.7, 0.1, 0.2])),
		};
		const before = await solve(1, 'then', then);
		const request = { sources: 'then', level: 'coarse', sites, charts, chartOwners: [], fog: false } as const;
		const outcome = await host.live(epoch, request, () => false);
		if (outcome.status !== 'published') throw new Error(outcome.reason);
		const { kit } = outcome;
		expect(kit.skyOffsets.at(-1)).toBeGreaterThan(1000);
		// Every display ray is in one block, and every ray between patches says what it met.
		const asked = new Uint8Array(kit.rays.length * 2);
		for (let b = 0; b < kit.blocks.length; b += BLOCK_WORDS)
			for (let k = 0; k < kit.blocks[b + 5]!; k++) asked[kit.blocks[b + 4]! + k]!++;
		let probed = 0;
		for (let p = 0; p < kit.probes.length; p += PROBE_WORDS)
			for (let k = 0; k < kit.probes[p + 1]!; k++, probed++) expect(asked[kit.probes[p]! + k]).toBe(1);
		expect(probed).toBeGreaterThan(1000);
		const skies = kit.casts.filter((word, i) => i % CAST_WORDS === 3 && (word & 0xffff) === RAY_SKY);
		expect(skies).toHaveLength(kit.skyOffsets.at(-1)!);
		const [rowsThen, rows] = [follow(kit, world.scene, then), follow(kit, world.scene, now)];

		expect((await host.live(epoch, { ...request, fog: true }, () => false)).status).toBe('refused');
		const after = await solve(2, 'now', now);
		// The solve of other lamps is on screen now.
		expect((await host.live(epoch, request, () => false)).status).toBe('refused');

		const half = DataUtils.fromHalfFloat;
		// What is hidden of the area lamp has banks of its own, and is less than nothing.
		const [hiddenThen, hiddenNow] = [hide(kit, world.scene, then), hide(kit, world.scene, now)];
		for (const [product, rows, other] of [
			[before, hiddenThen, hiddenNow],
			[after, hiddenNow, hiddenThen],
		] as const) {
			const { values, decode } = product.direct!.surface!;
			let [least, apart] = [0, 0];
			for (let s = 0; s < charts.samples; s++)
				for (let n = 0; n < SURFACE_NORMALS; n++) {
					const [own, others] = [texel(kit, 'charts', s, n, rows), texel(kit, 'charts', s, n, other)];
					for (let c = 0; c < 3; c++) {
						const solved = half(values[4 * (s * SURFACE_NORMALS + n) + c]!) * decode;
						expect(Math.abs(own[c]! - solved)).toBeLessThan(1e-3 * Math.max(0.01, Math.abs(solved)));
						least = Math.min(least, solved);
						apart = Math.max(apart, Math.abs(others[c]! - solved));
					}
				}
			expect(least).toBeLessThan(-0.05);
			expect(apart).toBeGreaterThan(0.05);
		}
		let [moved, checked] = [0, 0];
		/** Both banks are half floats, each within a 2048th of its own light. */
		const check = (was: number[], next: number[], own: number[], ownThen: number[]) => {
			const most = Math.max(...was, ...next);
			if (most === 0) return; // Cut away: no light then or now.
			for (let c = 0; c < 3; c++) {
				expect(Math.abs(own[c]! - next[c]!)).toBeLessThan(1.1e-3 * most);
				expect(Math.abs(ownThen[c]! - was[c]!)).toBeLessThan(1.1e-3 * most);
				moved = Math.max(moved, Math.abs(next[c]! - was[c]!) / most);
			}
			checked++;
		};
		const rgb = (values: Uint16Array, at: number, decode: number) =>
			[0, 1, 2].map((c) => half(values[at + c]!) * decode);
		const decode = 2 ** -after.exponent;
		const wasDecode = 2 ** -before.exponent;
		const tile = Math.sqrt(SITE_NORMALS);
		const across = 128 / tile;
		for (const [i, site] of sites.entries()) {
			if (!site) continue;
			for (let n = 0; n < SITE_NORMALS; n++) {
				const at =
					4 *
					((Math.floor(i / across) * tile + Math.floor(n / tile)) * 128 + (i % across) * tile + (n % tile));
				check(
					rgb(before.irradiance, at, wasDecode),
					rgb(after.irradiance, at, decode),
					texel(kit, 'sites', i, n, rows),
					texel(kit, 'sites', i, n, rowsThen),
				);
			}
		}
		const [was, next] = [before.surface!, after.surface!];
		for (let s = 0; s < charts.samples; s++)
			for (let n = 0; n < SURFACE_NORMALS; n++) {
				const at = 4 * (s * SURFACE_NORMALS + n);
				check(
					rgb(was.values, at, was.decode),
					rgb(next.values, at, next.decode),
					texel(kit, 'charts', s, n, rows),
					texel(kit, 'charts', s, n, rowsThen),
				);
			}
		expect(moved).toBeGreaterThan(0.1);
		expect(checked).toBeGreaterThan(250);
	});
});

describe('passes of light', () => {
	const paint = (was: number, is: number) => ({
		was: [was, was, was] as [number, number, number],
		is: [is, is, is] as [number, number, number],
	});
	it('grow with paint that passes on more than what was solved, and never beyond the brightest', () => {
		const solved = passesFor(0.5, []);
		expect(passesFor(0.5, [paint(0.5, 0.5)])).toBe(solved);
		expect(passesFor(0.5, [paint(0.5, 0.2)])).toBe(solved);
		// What is left after them is what the solved World would have left, as it passes on more.
		for (const [was, is, share] of [[0.5, 0.9, 0.9], [0.5, 0.6, 0.6], [0, 0.8, 0.8]] as const) {
			const passes = passesFor(0.5, [paint(was, is), paint(0.4, 0.4)]);
			expect(share ** passes).toBeLessThanOrEqual(1e-4 * 1.0001);
			expect(share ** (passes - 2)).toBeGreaterThan(1e-4);
		}
	});
});

describe('lamps that are followed', () => {
	const [here, there]: Vec3[] = [
		[1, 2, 1],
		[2, 2, 1],
	] as Vec3[];

	it('look once from each place, however many lamps are there', () => {
		const groups = lampGroups(
			lampsOf(lamp(here!, [3, 3, 3]), lamp(there!, [1, 0, 0], 'b'), lamp(here!, [1, 2, 3], 'c')),
		);
		expect([...groups.values()].map(({ strength }) => strength)).toEqual([
			[4, 5, 6],
			[1, 0, 0],
		]);
	});

	it('are drawn without shadows when they are areas that cast some', () => {
		const lamps = lampsOf(panel(here!, [1, 2, 3]), panel(there!, [1, 1, 1], false), lamp(there!, [1, 1, 1]));
		expect(veiled(lamps)).toMatchObject([{ key: 'panel', strength: [1, 2, 3], emitter: { center: here } }]);
	});

	it('writes a cone as the falloff reads it', () => {
		const words = new Uint32Array(24);
		const floats = new Float32Array(words.buffer);
		packLamp(
			lampsOf({
				...lamp([1, 2, 3], [1, 1, 1]),
				shadow: false,
				decay: 1,
				cone: { axis: [0, -1, 0], cosOuter: 0.5, cosInner: 0.75 },
			} as DiffuseLight)[0]!,
			words,
		);
		expect([...words.slice(4, 6)]).toEqual([1, 0]);
		expect([...floats.slice(6, 11)]).toEqual([1, 6, 1, 2, 3]);
		expect([...floats.slice(12, 18)]).toEqual([0, -1, 0, 0.5, 1, 0.75]);
	});
});
