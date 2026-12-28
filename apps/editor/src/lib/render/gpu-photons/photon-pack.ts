/** WS9 · what the photon kernels read: materials, sources and what each path is asked to do. */
import { pointProposalFor } from '../g4/forward-emission';
import { profileRows } from '../gpu-view/profile-pack';
import { airRows } from '../gpu-view/air-pack';
import { coneSolidAngle, emitterArea, emitterNormal, type RectEmitter } from '../emitters/sampling';
import type { AdmittedForwardSource } from '../g4/forward-source-admission';
import type { ForwardTransportContext } from '../g4/forward-transport';
import { pathShares, pathAim, pathSeed } from '../g4/path-budgets';
import type { OrderedRootRange } from '../g4/measure-types';
import { reflectsBroadly } from '../g4/reflected-gather';
import { wavelengthTables, WAVELENGTH_NODES } from '../g4/wavelength-lanes';
import {
	bakeAlbedo,
	MATERIAL_ROWS,
	materialRefusal,
	packMaterialsSteps,
} from '../gpu-view/material-pack';
import { sceneRefusal, type PackedScene } from '../gpu-view/scene-pack';
import type { OpticalScene } from '../optics/scene';
import type { SurfaceShading } from '../optics/types';
import { hashed } from '../transport/random';
import { createSkySampler } from '../transport/sky-sampler';
import { evaluateForwardSkyField } from '../g4/forward-emission';
import { BOX_ROWS, FACE_TABLE_WORDS, SOURCE_KIND, SOURCE_ROWS } from './wgsl/launch';
import { OCCURRENCE, SOURCE_FLAG, SURFACE_LABELS } from './wgsl/photons';

const NONE = 0xffffffff;
type Vec3 = readonly [number, number, number];

/** Why the GPU leaves the paths of this source to the CPU, or `null`. */
export function sourceRefusal(ctx: ForwardTransportContext): string | null {
	const { source, spectral, scene } = ctx;
	if (!ctx.pathBudget || !ctx.launchGuide) return 'no-path-budget';
	if (spectral.mode !== 'hero-wavelength-bundle' || spectral.laneCount !== 8)
		return 'spectral-mode';
	if (ctx.skyCasterGuide) return 'sky-caster-guide';
	if ((ctx.opaqueProposalMode ?? 's-only-proposal') !== 's-only-proposal') return 'proposal-mode';
	if (source.kind === 'emissive-mesh') return 'emissive-mesh';
	const reach = reachOf(source);
	if (reach && startsInGlass(scene, reach.center, reach.half)) return 'starts-in-glass';
	return null;
}

/** The box that a near light starts its paths from. */
function reachOf(source: AdmittedForwardSource): { center: Vec3; half: Vec3 } | null {
	if (source.kind === 'point') return { center: source.light.position, half: [0, 0, 0] };
	if (source.kind === 'disc') {
		const { center, radius } = source.emitter;
		return { center, half: [radius, radius, radius] };
	}
	if (source.kind !== 'rect') return null;
	const { center, u, v } = source.emitter;
	const half = ([0, 1, 2] as const).map((c) => Math.abs(u[c]) + Math.abs(v[c]));
	return { center, half: half as unknown as Vec3 };
}

/** Whether a solid may enclose the start of a path, which would have to know of it. */
function startsInGlass(scene: OpticalScene, center: Vec3, half: Vec3): boolean {
	const margin = 1e-3;
	for (const { solid, bounds } of scene.occurrences.values()) {
		if (solid?.status !== 'qualified') continue;
		const lo = bounds.min.toArray();
		const hi = bounds.max.toArray();
		if (
			[0, 1, 2].every(
				(c) => center[c]! + half[c]! + margin > lo[c]! && center[c]! - half[c]! - margin < hi[c]!,
			)
		)
			return true;
	}
	return false;
}

/** Why the GPU traces no photons in this scene, or `null`. */
export function photonRefusal(
	scene: OpticalScene,
	materials: PackedScene['materials'],
	shading: ReadonlyMap<string, SurfaceShading>,
): string | null {
	return sceneRefusal(scene) ?? materialRefusal(materials, shading);
}

export type PackedPhotonMaterials = {
	readonly rows: Float32Array;
	/** What each bit of a path's labels says. */
	readonly labels: readonly string[];
};

/**
 * The records of the view, and in their last row what only photons ask: the two tables of a metal,
 * whether receivers gather what it reflects, and its labels. `null` when it has too many labels.
 */
export function* packPhotonMaterialsSteps(
	materials: PackedScene['materials'],
	shading: ReadonlyMap<string, SurfaceShading>,
): Generator<void, PackedPhotonMaterials | null, undefined> {
	const known = MATERIAL_PACKS.get(materials);
	if (known && sameShading(known.shading, shading)) return known.packed;
	const packed = yield* packAnewSteps(materials, shading);
	MATERIAL_PACKS.set(materials, { shading: new Map(shading), packed });
	return packed;
}

/** What was packed last for the materials of a scene. Paths, pilots and gathers all read the same. */
const MATERIAL_PACKS = new WeakMap<
	object,
	{
		readonly shading: ReadonlyMap<string, SurfaceShading>;
		readonly packed: PackedPhotonMaterials | null;
	}
>();

const sameShading = (
	a: ReadonlyMap<string, SurfaceShading>,
	b: ReadonlyMap<string, SurfaceShading>,
): boolean =>
	a.size === b.size &&
	[...b].every(([id, own]) => {
		const other = a.get(id);
		return other === own || (!!other && JSON.stringify(other) === JSON.stringify(own));
	});

function* packAnewSteps(
	materials: PackedScene['materials'],
	shading: ReadonlyMap<string, SurfaceShading>,
): Generator<void, PackedPhotonMaterials | null, undefined> {
	const packed = yield* packMaterialsSteps(materials, shading);
	const labels: string[] = [];
	const more: number[] = [];
	const tables = new Map<string, number>();
	const tableOf = function* (roughness: number, fresnel: 'schlick-rise' | null) {
		const key = `${roughness}|${fresnel}`;
		if (!tables.has(key)) {
			tables.set(key, (packed.length + more.length) / 4);
			more.push(...(yield* bakeAlbedo(roughness, fresnel)));
		}
		return tables.get(key)!;
	};
	for (const [i, { id, drawableId }] of materials.entries()) {
		const s = shading.get(drawableId ?? id);
		if (!s) continue;
		let bits = 0;
		for (const label of s.labels) {
			let bit = labels.indexOf(label);
			if (bit < 0) bit = labels.push(label) - 1;
			if (bit >= SURFACE_LABELS) return null;
			bits += bits & (1 << bit) ? 0 : 1 << bit;
		}
		const metal = s.metalness > 0;
		packed.set(
			[
				metal ? yield* tableOf(s.roughness, null) : 0,
				metal ? yield* tableOf(s.roughness, 'schlick-rise') : 0,
				reflectsBroadly(s) ? 1 : 0,
				bits,
			],
			(i * MATERIAL_ROWS + MATERIAL_ROWS - 1) * 4,
		);
	}
	const rows = new Float32Array(packed.length + more.length);
	rows.set(packed);
	rows.set(more, packed.length);
	return { rows, labels };
}

/** Grows by whole rows of four words. */
export class Rows {
	#floats = new Float32Array(4096);
	#words = new Uint32Array(this.#floats.buffer);
	#rows = 0;
	/** The first of `count` new rows. */
	add(count: number): number {
		const first = this.#rows;
		this.#rows += count;
		if (this.#rows * 4 > this.#floats.length) {
			const next = new Float32Array(Math.max(this.#rows * 4, this.#floats.length * 2));
			next.set(this.#floats);
			this.#floats = next;
			this.#words = new Uint32Array(next.buffer);
		}
		return first;
	}
	floats(row: number, values: Iterable<number> & ArrayLike<number>, from = 0): void {
		this.#floats.set(values, row * 4 + from);
	}
	words(row: number, values: readonly number[], from = 0): void {
		this.#words.set(values, row * 4 + from);
	}
	pack = () => this.#floats.slice(0, this.#rows * 4);
}

export type PackedLaunch = {
	readonly rows: Float32Array;
	readonly basis: number;
	readonly rects: number;
	readonly rectCount: number;
	/** First row of each source, by id. */
	readonly sources: ReadonlyMap<string, number>;
};

/** Every source of one solve, and what they share. */
export function packLaunch(
	contexts: readonly ForwardTransportContext[],
	paths: readonly string[],
): PackedLaunch {
	const rows = new Rows();
	const { basis: values } = wavelengthTables();
	const basis = rows.add(WAVELENGTH_NODES);
	for (let node = 0; node < WAVELENGTH_NODES; node++)
		rows.floats(basis + node, values.subarray(3 * node, 3 * node + 3));
	const emitters: readonly RectEmitter[] = contexts[0]?.rectEmitters ?? [];
	const rects = rows.add(3 * emitters.length);
	for (const [i, { center, u, v }] of emitters.entries())
		for (const [k, value] of [center, u, v].entries()) rows.floats(rects + 3 * i + k, value);
	// Right after the area lights, where the kernels look for them.
	const air = airRows(contexts[0] ?? {});
	rows.floats(rows.add(air.length / 4), air);
	const sources = new Map<string, number>();
	for (const ctx of contexts) sources.set(ctx.source.sourceId, packSource(rows, ctx, paths));
	return { rows: rows.pack(), basis, rects, rectCount: emitters.length, sources };
}

function packSource(rows: Rows, ctx: ForwardTransportContext, paths: readonly string[]): number {
	const { source, aperture } = ctx;
	const guide = ctx.launchGuide!;
	const [general, ...aimed] = pathShares(ctx.pathBudget!);
	const { units } = ctx.plan.getSpec();
	const scale = units.kind === 'relative' ? 1 : units.spectrumScale * units.powerConversion;
	const at = rows.add(SOURCE_ROWS);
	const occurrences = rows.add(Math.ceil(paths.length / 4));
	const casters = new Set(ctx.casterOccurrencePaths);
	const gathered = new Set(ctx.gatheredSheets);
	rows.words(
		occurrences,
		paths.map(
			(path) =>
				(casters.has(path) ? OCCURRENCE.caster : 0) |
				(gathered.has(path) ? OCCURRENCE.gathered : 0),
		),
	);
	const boxes = rows.add(BOX_ROWS * guide.boxes.length);
	guide.boxes.forEach(({ min, max, faces, tables }, b) => {
		let table = NONE;
		if (tables.some(({ mode }) => mode === 'fitted')) {
			table = rows.add((6 * FACE_TABLE_WORDS) / 4);
			for (const [slot, { faceIndex }] of faces.entries()) {
				const { mode, cdf } = tables[slot]!;
				rows.floats(table + (faceIndex * FACE_TABLE_WORDS) / 4, [
					...cdf,
					mode === 'fitted' ? 1 : 0,
				]);
			}
		}
		const row = boxes + BOX_ROWS * b;
		rows.floats(row, [...min, aimed[b]!]);
		rows.floats(row + 1, max);
		rows.words(row + 1, [table], 3);
	});
	const shadow = 'shadow' in source ? source.shadow : true;
	const flags =
		(shadow ? SOURCE_FLAG.shadow : 0) |
		(gathered.size ? SOURCE_FLAG.gathers : 0) |
		(ctx.gathersReflected ? SOURCE_FLAG.reflects : 0) |
		('cloud' in source && source.cloud && ctx.weather ? SOURCE_FLAG.cloud : 0);
	rows.words(at, [
		SOURCE_KIND[source.kind as keyof typeof SOURCE_KIND],
		flags,
		aimed.length,
		boxes,
	]);
	const pathIndex = new Map(paths.map((p, i) => [p, i]));
	const ownedPairs: number[] = [];
	if (ctx.ownedPlanarWords?.length) {
		for (const w of ctx.ownedPlanarWords) {
			const si = w.sheetPath === null ? NONE : pathIndex.get(w.sheetPath);
			const gi = pathIndex.get(w.solidPath);
			if (si !== undefined && gi !== undefined) ownedPairs.push(si, gi);
		}
	}
	const ownedWordCount = ownedPairs.length / 2;
	const ownedWordsRow = ownedWordCount > 0 ? rows.add(Math.ceil(ownedPairs.length / 4)) : 0;
	if (ownedWordCount > 0) rows.words(ownedWordsRow, ownedPairs);
	const aimedCasters = guide.boxes.map((box) => pathIndex.get(box.occurrencePath) ?? NONE);
	const aimedCastersRow =
		aimedCasters.length > 0 ? rows.add(Math.ceil(aimedCasters.length / 4)) : 0;
	if (aimedCasters.length > 0) rows.words(aimedCastersRow, aimedCasters);
	rows.words(at + 1, [occurrences, ownedWordCount, ownedWordsRow, aimedCastersRow]);
	const light = (rgb: ArrayLike<number>, size: number) =>
		rows.floats(at + 4, [rgb[0]! * scale, rgb[1]! * scale, rgb[2]! * scale, size]);
	rows.floats(at + 5, [-10], 3);
	rows.floats(at + 7, [2, 0, general!, 0]);
	switch (source.kind) {
		case 'distant': {
			const { angularRadius, direction } = source.cone;
			const omega = coneSolidAngle(angularRadius);
			const facing =
				source.calibration === 'exact-normal-irradiance'
					? Math.PI * Math.sin(angularRadius) ** 2
					: omega;
			// Radiance over the density of its direction; a light without a disc has neither.
			const gain = angularRadius === 0 ? 1 : omega / facing;
			rows.floats(at + 2, [...aperture.center, aperture.radius]);
			rows.floats(at + 3, [...direction, aperture.launchDistance]);
			light(
				source.irradiance.map((c) => c * gain),
				angularRadius === 0 ? 0 : omega,
			);
			break;
		}
		case 'sky': {
			rows.floats(at + 2, [...aperture.center, aperture.radius]);
			rows.floats(at + 3, [0, 1, 0, aperture.launchDistance]);
			light([1, 1, 1], 0);
			const { field } = source;
			const grid = field.kind === 'uniform' ? { columns: 1, rows: 1, rgb: field.radiance } : field;
			const image = rows.add(grid.columns * grid.rows);
			for (let i = 0; i < grid.columns * grid.rows; i++)
				rows.floats(image + i, [grid.rgb[3 * i]!, grid.rgb[3 * i + 1]!, grid.rgb[3 * i + 2]!]);
			const { cumulative, density, share } = createSkySampler(
				(d) => evaluateForwardSkyField(field, d).radiance,
			).table();
			const table = rows.add(cumulative.length / 2);
			for (let i = 0; i < cumulative.length; i += 2)
				rows.floats(table + i / 2, [
					cumulative[i]!,
					density[i]!,
					cumulative[i + 1]!,
					density[i + 1]!,
				]);
			rows.floats(at + 7, [share], 3);
			rows.words(at + 8, [grid.columns, grid.rows, image, table]);
			break;
		}
		case 'point': {
			const { position, intensity, cone, profile, decay = 2, range = 0 } = source.light;
			rows.floats(at + 2, [...position, 0]);
			rows.floats(at + 3, [...(cone?.axis ?? [0, 1, 0]), 0]);
			light(intensity, 0);
			if (cone) {
				rows.floats(at + 5, [cone.cosOuter], 3);
				rows.floats(at + 6, [cone.cosInner], 3);
			}
			rows.floats(at + 7, [decay, range]);
			const proposal = pointProposalFor(source);
			if (!profile || !proposal) break;
			const table = profileRows(profile);
			const shape = rows.add(table.length / 4);
			rows.floats(shape, table);
			const { cdf, mass, omega, totalMass, uniformShare } = proposal;
			const ways = rows.add(cdf.length / 2);
			for (let i = 0; i < cdf.length; i++)
				rows.floats(
					ways + (i >> 1),
					[cdf[i]!, totalMass > 0 ? mass[i]! / (totalMass * omega[i]!) : 0],
					2 * (i & 1),
				);
			rows.words(at + 8, [shape, ways]);
			rows.floats(at + 7, [1 - uniformShare], 3);
			break;
		}
		case 'rect':
		case 'disc': {
			const { emitter } = source;
			rows.floats(at + 2, [...emitter.center, emitter.kind === 'disc' ? emitter.radius : 0]);
			rows.floats(at + 3, [...emitterNormal(emitter), 0]);
			light(source.radiance, emitterArea(emitter));
			if (emitter.kind === 'rect') {
				rows.floats(at + 5, emitter.u);
				rows.floats(at + 6, emitter.v);
			}
			break;
		}
		default:
			throw new Error(`gpu-photon-source: ${source.kind}`);
	}
	return at;
}

/** What each root of a range is asked to do; an idle one is left out. */
export function askPaths(
	ctx: ForwardTransportContext,
	range: OrderedRootRange,
	sourceRow: number,
	/** Only these roots, when some of them are known. */
	wanted?: Uint8Array,
): { readonly asked: Uint32Array; readonly places: Uint32Array } {
	const budget = ctx.pathBudget!;
	const asked = new Uint32Array(range.count * 4);
	const places = new Uint32Array(range.count);
	let n = 0;
	let seed: readonly [number, number] = [0, 0];
	let seeded = NONE;
	for (let i = 0; i < range.count; i++) {
		if (wanted && !wanted[i]) continue;
		const aim = pathAim(budget, range.firstOrdinal + i);
		if (!aim) continue;
		if (aim.box !== seeded) {
			const target = aim.box < 0 ? '' : ctx.launchGuide!.boxes[aim.box]!.occurrencePath;
			seed = pathSeed(budget.stream, ctx.source.sourceId, range.replicateId, target);
			seeded = aim.box;
		}
		places[n] = i;
		asked.set(
			[
				hashed(seed[0] ^ hashed(aim.index)),
				hashed(seed[1] ^ hashed(aim.index + 0x9e3779b9)),
				aim.box + 1,
				sourceRow,
			],
			4 * n++,
		);
	}
	return { asked: asked.subarray(0, 4 * n), places: places.subarray(0, n) };
}

/** Bits that a path note has. */
const NOTE_BITS = 6;
export type NoteGrid = { readonly from: Vec3; readonly scale: Vec3; readonly cells: Vec3 };
/** At most 64 cells over a box, as near to cubes as halving allows. */
export function noteGridOf(min: Vec3, max: Vec3): NoteGrid {
	const size = [0, 1, 2].map((c) => Math.max(1e-3, max[c]! - min[c]!));
	const cells = [1, 1, 1];
	for (let bit = 0; bit < NOTE_BITS; bit++) {
		const wide = [0, 1, 2].reduce((a, b) => (size[b]! / cells[b]! > size[a]! / cells[a]! ? b : a));
		cells[wide]! *= 2;
	}
	return {
		from: [...min] as unknown as Vec3,
		scale: cells.map((n, c) => n / size[c]!) as unknown as Vec3,
		cells: cells as unknown as Vec3,
	};
}
