/** WS8 · all that the kernels of one view read, put together. */
import { drainSteps } from '../optics/cooperative';
import type { FlatSheet } from '../optics/flat-sheet';
import { MAX_STACK } from '../transport/vertex';
import { byteDirections } from '../transport/pixel-sampler';
import type { StackEntry, TraceContext } from '../transport/context';
import { patchTargets } from '../diffuse/guide-targets';
import type { DiffuseSources } from '../diffuse/types';
import type { TraceView } from '../transport/view-rays';
import {
	buildAimTreeSteps,
	LIST_ROWS,
	MOST_PANES,
	NODE_ROWS,
	packAimTargets,
	type AimTree,
} from './aim-tree';
import { packClosure, packPatchLight } from './closure-pack';
import { lightRefusal, packLights } from './light-pack';
import { materialRefusal, packMaterialsSteps } from './material-pack';
import { packDaylight } from './daylight-pack';
import {
	causticRefusal,
	packCellLightSteps,
	type ResidentView,
	packPlacesSteps,
	type CausticWorld,
} from './receiver-pack';
import { MOST_PATCHES } from './wgsl/patches';
import { packScene, sceneRefusal, NONE, type PackedScene } from './scene-pack';

export type PackedWorld = {
	readonly scene: PackedScene;
	/** The buffers, in the order of their bindings after the uniforms. */
	readonly geometry: Uint32Array;
	readonly world: Float32Array;
	readonly patches: Uint32Array;
	readonly patchLight: Float32Array;
	/** Light of the cells that the GPU writes into `patchLight` itself. */
	readonly resident?: ResidentView;
	/** The first twelve words of the uniforms, and the twelve that tell of caustic light. */
	readonly uniforms: readonly number[];
	readonly caustic: readonly number[];
	/** Six words that tell where to aim. */
	readonly aims: readonly number[];
	readonly patchCount: number;
	/** Whether caustic light has lists of its own. */
	readonly causticLists: boolean;
	/** The cells of caustic light in the order of their numbers. */
	readonly cells: readonly { readonly cellId: string }[];
	readonly lists: AimLists;
};

export type AimLists = {
	/** How many patches in a row share a list, as a power of two. */
	readonly sharing: number;
	readonly count: number;
	readonly bytes: number;
};

/**
 * Lists for all patches, shared as often as `sharing` says. A shared list aims less well, which
 * costs noise and never light: every direction is divided by the chance that this list gives it.
 */
export function aimListsOf(patches: number, caustic: boolean, sharing: number): AimLists {
	const count = Math.ceil(patches / 2 ** sharing);
	const rows = LIST_ROWS.both + (caustic ? LIST_ROWS.straight : 0);
	return { sharing, count, bytes: Math.max(16, rows * count * 16) };
}

/** Pauses between its parts, none of which takes long. */
export function* packWorldSteps(
	ctx: TraceContext,
	sources: DiffuseSources,
	caustic: CausticWorld | null = null,
	panes: readonly FlatSheet[] = [],
): Generator<undefined, PackedWorld | { readonly refused: string }, undefined> {
	const state = ctx.closure?.state?.();
	const early =
		sceneRefusal(ctx.scene) ??
		lightRefusal(sources) ??
		(caustic && (state ? causticRefusal(caustic) : 'no-closure'));
	if (early) return { refused: early };
	if (state && state.patches.length > MOST_PATCHES) return { refused: 'patch-count' };
	const scene = packScene(ctx.scene);
	yield;
	const late = materialRefusal(scene.materials, ctx.shading);
	if (late) return { refused: late };
	const materials = yield* packMaterialsSteps(scene.materials, ctx.shading);
	yield;
	const lights = packLights(sources, ctx.lights);
	yield;
	const closure = state && packClosure(scene, state);
	yield;
	const daylight = caustic && packDaylight(ctx.scene, scene, caustic.runtime);
	const world = joined(Float32Array, materials, lights.rows, daylight?.rows);
	const base = materials.length / 4;
	yield;
	const places = caustic && state ? yield* packPlacesSteps(scene, state, caustic) : null;
	if (places && 'refused' in places) return places;
	yield;
	const light = places && caustic && (yield* packCellLightSteps(places, caustic, ctx.shading));
	yield;
	const patches = state?.patches ?? [];
	/** Filled by `packCausticLightSteps` once it is solved. */
	const solved = caustic && new Float32Array(4 * patches.length);
	/** Where each part of a buffer begins, in groups of four words. */
	const starts = (...parts: ({ readonly length: number } | null | undefined)[]) => {
		let at = 0;
		return parts.map((part) => {
			const start = at;
			at += (part?.length ?? 0) / 4;
			return start;
		});
	};
	const words = [closure?.references, places?.records, places?.under, places?.outlines];
	const lit = [closure?.light, solved, light?.cells, light?.bands];
	const [, placesAt, underAt, , targetsAt] = starts(...words, null);
	const [, solvedAt, cellsAt, bandsAt, treesAt] = starts(...lit, null);
	let aims: number[] = new Array<number>(6).fill(0);
	if (state && closure) {
		const nowhere = () => -1;
		const ordinary = yield* buildAimTreeSteps(patchTargets(patches, state.exitance, nowhere));
		yield;
		yield;
		const room = caustic && new Float32Array(Math.max(1, 2 * patches.length - 1) * NODE_ROWS * 4);
		const leaves = new Float32Array(4 * patches.length).fill(-1);
		for (let i = 0; i < patches.length; i++) leaves[4 * i] = ordinary.leafOf[i]!;
		const shown = panes.slice(0, MOST_PANES);
		const targets = packAimTargets(scene, patches, shown);
		words.push(targets.words);
		lit.push(ordinary.nodes, room, leaves);
		const [, causticAt, leavesAt] = starts(ordinary.nodes, room, null);
		aims = [
			treesAt!,
			room ? treesAt! + causticAt! : 0,
			treesAt! + leavesAt!,
			targetsAt!,
			targetsAt! + targets.panesAt,
			shown.length,
		];
		yield;
	}
	const sun = base + lights.rows.length / 4;
	return {
		...(light?.resident
			? { resident: { ...light.resident, cellsAt: cellsAt!, bandsAt: bandsAt! } }
			: {}),
		scene,
		// The panes have got their numbers by now.
		geometry: joined(Uint32Array, scene.geometry, Uint32Array.from(byteDirections)),
		world,
		patches: closure ? joined(Uint32Array, ...words) : new Uint32Array(4),
		patchLight: closure ? joined(Float32Array, ...lit) : new Float32Array(4),
		uniforms: [
			scene.at.entries,
			scene.at.triangles,
			scene.at.normals,
			scene.geometry.length / 4,
			base,
			lights.far,
			lights.near,
			base + lights.skyTable,
			base + lights.skyImage,
			lights.skyWidth,
			lights.skyHeight,
			closure ? 1 : 0,
		],
		caustic:
			places && light && daylight
				? [
						placesAt!,
						underAt!,
						places.under.length / 4,
						solvedAt!,
						cellsAt!,
						bandsAt!,
						light.bands.length ? 1 : 0,
						sun,
						daylight.suns,
						sun + daylight.groupsAt,
						daylight.groups,
						sun + daylight.nodesAt,
					]
				: new Array<number>(12).fill(0),
		aims,
		patchCount: patches.length,
		lists: aimListsOf(patches.length, !!caustic, 0),
		causticLists: !!caustic,
		cells: places?.cells ?? [],
	};
}

/** Where to aim for caustic light, and once it is solved the light itself: put into `patchLight`. */
export function* packCausticLightSteps(
	world: PackedWorld,
	/** Its powers say how much to aim at each patch. */
	targets: Parameters<typeof buildAimTreeSteps>[0],
	/** Three values for each patch. */
	exitance: Float64Array | null,
): Generator<undefined, readonly { readonly at: number; readonly count: number }[], undefined> {
	const { patchLight, patchCount } = world;
	const tree: AimTree = yield* buildAimTreeSteps(targets);
	const [, treeAt, leavesAt] = world.aims.map((row) => 4 * row);
	patchLight.set(tree.nodes, treeAt);
	for (let i = 0; i < patchCount; i++) patchLight[leavesAt! + 4 * i + 1] = tree.leafOf[i]!;
	const changed = [
		{ at: treeAt!, count: tree.nodes.length },
		{ at: leavesAt!, count: 4 * patchCount },
	];
	if (exitance) {
		const at = 4 * world.caustic[3]!;
		patchLight.set(packExitance(exitance), at);
		changed.push({ at, count: 4 * patchCount });
	}
	return changed;
}

/** The same in one go. */
export const packWorld = (...input: Parameters<typeof packWorldSteps>) =>
	drainSteps(packWorldSteps(...input));

/** Radiance of patches from what leaves them, four values each. */
function packExitance(exitance: Float64Array): Float32Array {
	const out = new Float32Array((exitance.length / 3) * 4);
	for (let i = 0; 3 * i < exitance.length; i++)
		for (let c = 0; c < 3; c++) out[4 * i + c] = exitance[3 * i + c]! / Math.PI;
	return out;
}

function joined<T extends Float32Array | Uint32Array>(
	Kind: new (length: number) => T,
	...parts: (T | null | undefined)[]
): T {
	const all = new Kind(parts.reduce((sum, part) => sum + (part?.length ?? 0), 0));
	let at = 0;
	for (const part of parts) {
		if (part) all.set(part, at);
		at += part?.length ?? 0;
	}
	return all;
}
export { packPatchLight };

/** Size of the uniforms in bytes. */
export const UNIFORM_BYTES = 272;

export type ViewSetup = {
	readonly view: TraceView;
	/** Most samples any pixel gets. */
	readonly samples: number;
	readonly seed: number;
	/** Seed of the caustic samples. */
	readonly eyeSeed?: number;
	/** Whether bounces aim; the lists must be made first. */
	readonly aimed?: boolean;
	readonly stack: readonly StackEntry[];
};

/** The solids around the camera from outside in, or `null` when the GPU has no way to tell. */
export function cameraMedia(
	{ scene }: PackedWorld,
	stack: readonly StackEntry[],
): readonly number[] | null {
	const media = stack.map(({ path }) =>
		scene.entries.findIndex((e) => e.path === path && e.material.surface.kind === 'dielectric'),
	);
	return media.length > MAX_STACK || media.includes(-1) ? null : media;
}

/** The uniforms of one view; words 41 to 43 say which pixels and which sample. */
export function packView(world: PackedWorld, setup: ViewSetup): ArrayBuffer {
	const buffer = new ArrayBuffer(UNIFORM_BYTES);
	const words = new Uint32Array(buffer);
	const floats = new Float32Array(buffer);
	const { view, stack } = setup;
	words.set(world.uniforms);
	words.set(
		[view.width, view.height, 2 ** Math.ceil(Math.log2(Math.max(1, setup.samples))), setup.seed],
		12,
	);
	// A primary ray is linear in the position on the screen, so three directions give them all.
	const [middle, right, up] = [ray(view, 0, 0), ray(view, 1, 0), ray(view, 0, 1)];
	floats.set(view.world.slice(12, 15), 16);
	floats.set(middle, 20);
	floats.set(
		right.map((v, k) => v - middle[k]!),
		24,
	);
	floats.set(
		up.map((v, k) => v - middle[k]!),
		28,
	);
	words.fill(NONE, 32, 40);
	words.set(cameraMedia(world, stack)!, 32);
	words[40] = stack.length;
	words.set(world.caustic, 44);
	words[56] = setup.eyeSeed ?? 0;
	const [trees, targets] = [world.aims.slice(0, 3), world.aims.slice(3)];
	const { sharing, count } = world.lists;
	words.set([...trees, LIST_ROWS.both * count, ...targets, setup.aimed ? 1 : 0], 57);
	words.set([sharing, world.patchCount], 65);
	return buffer;
}

/** A primary ray whose length keeps it linear (`view-rays.ts` gives the unit one). */
function ray(view: TraceView, x: number, y: number): number[] {
	const at = (m: readonly number[], v: readonly number[]) =>
		[0, 1, 2, 3].map((r) => m[r]! * v[0]! + m[4 + r]! * v[1]! + m[8 + r]! * v[2]! + m[12 + r]!);
	const point = (depth: number) => {
		const v = at(view.inverseProjection, [x, y, depth]);
		return v.slice(0, 3).map((c) => c / v[3]!);
	};
	const [a, b] = [point(0.25), point(0.75)];
	const d = b.map((v, k) => v - a[k]!);
	return at(
		view.world.map((v, i) => (i >= 12 ? 0 : v)),
		d,
	).slice(0, 3);
}
