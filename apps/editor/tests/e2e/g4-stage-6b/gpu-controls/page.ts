/**
 * The B controls as production would run them: all photons on the GPU, the integral of planar words on
 * the CPU. The integral is charged with finding its words, its index, clipping and adding up, and with
 * the photons for the light that it does not own.
 */
import { createGeometryLaunchGuide } from '$lib/render/g4/launch-guide';
import { PATH_CYCLE, type PathBudget } from '$lib/render/g4/path-budgets';
import { computeOpticalSceneAperture } from '$lib/render/g4/forward-aperture';
import type { ForwardSourceCandidate } from '$lib/render/g4/forward-source-admission';
import { DEFAULT_FORWARD_LIMITS } from '$lib/render/g4/forward-surface-address';
import type { ForwardTransportContext } from '$lib/render/g4/forward-transport';
import { buildPlanarReceiverIndex, integratePlanarWordsSteps } from '$lib/render/g4/planar-integrator';
import { discoverPlanarWords } from '$lib/render/g4/planar-words';
import { createGpuResidentPhotons } from '$lib/render/gpu-photons/resident-photons';
import { drainSteps } from '$lib/render/optics/cooperative';
import { buildEastRig } from '../../../lib/render/g4/c2-fixture';
import { buildControl, type ControlName } from '../../../lib/render/g4/c2-control-scenes';

const REPLICATES = 8;
type Rig = ReturnType<typeof buildEastRig>;
type Work = { readonly draws: number; readonly residual: number };

/** Shares of a cycle: roots that start anywhere, then those aimed at each box. */
type Aims = { readonly general: number; readonly aimed: readonly number[] };
const budgetOf = ({ general, aimed }: Aims) => (stream: string, roots: number): PathBudget => {
	const cycle = Math.min(roots, PATH_CYCLE);
	return { stream, cycle, general: general * cycle, aimed: aimed.map((share) => share * cycle) };
};

async function open(name: ControlName, truths: Parameters<typeof buildControl>[1], aims: Aims) {
	const pathBudget = budgetOf(aims);
	const made = await buildControl(name, truths, pathBudget, true);
	const { truth, scene, meshes, shading, candidate, cellSizeM, general, guide, slab, patchX, lampAt, install } = made;
	const [SIDE, STEP] = [truth.cells.length, truth.step];
	const cellOf = (p: ArrayLike<number>) => {
		const [i, j] = [Math.floor((p[0]! - patchX) / STEP + SIDE / 2), Math.floor(p[2]! / STEP + SIDE / 2)];
		return i >= 0 && j >= 0 && i < SIDE && j < SIDE ? i * SIDE + j : -1;
	};
	/** Cells of the patch by the leaves of a mesh that lie in them, in the order of its light. */
	const placesOf = (rig: Rig) => {
		const frames = new Map(rig.v1.patchBindings.map((b) => [b.chartKey, b.frame]));
		const leaves = rig.v1.mesh.cells.filter((cell) => cell.isLeaf).sort((a, b) => (a.cellId < b.cellId ? -1 : 1));
		const places = new Map<string, number>();
		for (const leaf of leaves) {
			if (leaf.side !== 'front' || !leaf.occurrencePath.includes('floor')) continue;
			const { origin, uAxis, vAxis, normal } = frames.get(leaf.chartKey)!;
			if (normal[1]! < 0.9) continue;
			const { uMin, uMax, vMin, vMax } = leaf.bounds;
			const at = [0, 1, 2].map((k) => origin[k]! + ((uMin + uMax) / 2) * uAxis[k]! + ((vMin + vMax) / 2) * vAxis[k]!);
			const cell = cellOf(at);
			if (cell >= 0) places.set(leaf.cellId, cell);
		}
		if (places.size !== SIDE * SIDE) throw new Error(`the patch has ${places.size} cells`);
		return { ids: leaves.map(({ cellId }) => cellId), places };
	};
	const photons = createGpuResidentPhotons({});
	/** Photons of one seed, ready to be traced: a World is packed once in production too. */
	const armed = async (rig: Rig, on: typeof scene, seed: string, roots: number, guard: boolean) => {
		const own = rig.makeContext(seed, REPLICATES, roots, guard, { sheets: false }).ctx;
		const ctx: ForwardTransportContext = { ...own, limits: { ...DEFAULT_FORWARD_LIMITS } };
		const shadingByMaterialId = new Map([...on.occurrences.values()].flatMap(({ materials }) => materials.flatMap((material) => {
			const own = material && shading.get(material.id);
			return own ? [[material.id, own] as const] : [];
		})));
		const session = photons.begin({ scene: on, contexts: [ctx], mesh: rig.v1.mesh, bindings: rig.v1.patchBindings, leafPatchKeys: rig.v1.leafPatchKeys, shadingByMaterialId, replicates: REPLICATES });
		if (!(await session.ready) || !session.accepts(ctx.source.sourceId)) throw new Error(`refused: ${photons.status().refused}`);
		return {
			async trace() {
				const result = await session.traceSource({ sourceId: ctx.source.sourceId, replicates: REPLICATES, rootsPerReplicate: roots, firstOrdinal: 0, stopped: () => false });
				if (!result) throw new Error(`refused: ${photons.status().refused}`);
				return { light: result.meanExtensive, undecided: result.undecidedCount };
			},
			end: () => session.end(),
		};
	};
	/** Power by cell of the patch; grey light on grey glass, so green is its power. */
	const cellsOf = (light: ArrayLike<number>, { ids, places }: ReturnType<typeof placesOf>) => {
		const cells = new Float64Array(SIDE * SIDE);
		for (const [i, id] of ids.entries()) {
			const cell = places.get(id);
			if (cell !== undefined) cells[cell]! += light[3 * i + 1]! / (STEP * STEP);
		}
		return cells;
	};
	const generalPlaces = placesOf(general);
	const whole = computeOpticalSceneAperture(scene);
	const radius = (truth.radius as number) * (1 + 1e-9);
	const pupil = name === 'sphere' ? (() => {
		// The disc is the whole proposal: its guide is there only because a budget has to name one.
		const most = 0.1 * radius;
		const occurrencePath = [...scene.occurrences.keys()].find((path) => path.includes('glass'))!;
		const inner = createGeometryLaunchGuide({ supportKey: 'pupil', boxes: [{ targetId: 'ball', occurrencePath, min: [-most, -most, -most], max: [most, most, most] }] });
		if (!inner.ok) throw new Error(JSON.stringify(inner));
		return buildEastRig(scene, 'spectral-first', { source: candidate, shading, cellSizeM, launchGuide: inner.value, pathBudget: budgetOf({ general: 1, aimed: [0] }), aperture: { ...whole, center: [0, 0, 0], radius, area: Math.PI * radius * radius } });
	})() : null;
	const unfolded = name === 'mirror' ? await install(meshes.filter((mesh) => mesh.name !== 'mirror')) : scene;
	const integrated = pupil ? null : buildEastRig(unfolded, 'spectral-first', {
		source: { ...candidate, emitter: lampAt(name === 'mirror' ? 2 * slab.mirror : 0, true) } as ForwardSourceCandidate,
		shading, cellSizeM, words: { lamps: true }, launchGuide: guide, pathBudget,
	});
	const pupilPlaces = pupil && placesOf(pupil);
	const integralPlaces = integrated && placesOf(integrated);

	return {
		reference: truth.cells.flat(),
		async general(seed: string, roots: number) {
			const arm = await armed(general, scene, seed, roots, false);
			return { end: arm.end, async run() {
				const { light, undecided } = await arm.trace();
				return { cells: cellsOf(light, generalPlaces), undecided };
			} };
		},
		async other(seed: number, work: Work) {
			if (pupil) {
				const arm = await armed(pupil, scene, `pupil-${seed}`, work.draws, false);
				return { end: arm.end, async run() {
					const { light, undecided } = await arm.trace();
					return { cells: cellsOf(light, pupilPlaces!), undecided, integralMs: 0 };
				} };
			}
			// Behind the mirror nothing on the GPU can leave out what the integral owns, so there the photons
			// are charged for and their light is not used.
			const rest = name === 'mirror' ? await armed(general, scene, `rest-${seed}`, work.residual, false) : await armed(integrated!, unfolded, `rest-${seed}`, work.residual, true);
			return { end: rest.end, async run() {
				const from = performance.now();
				const dispatch = discoverPlanarWords(unfolded, [integrated!.sun], { lamps: true });
				const index = buildPlanarReceiverIndex(integrated!.v1.mesh, integrated!.v1.patchBindings, integrated!.v1.leafPatchKeys);
				const word = drainSteps(integratePlanarWordsSteps({ scene: unfolded, index, dispatch, sources: [integrated!.sun], replicates: REPLICATES, seed: 7 * seed + 1, draws: { lamp: work.draws } })).get('light')!;
				const integralMs = performance.now() - from;
				const { light, undecided } = await rest.trace();
				const cells = cellsOf(word.meanExtensive, { ids: index.leafIds as string[], places: integralPlaces!.places });
				if (name === 'mirror') return { cells: null, undecided, integralMs };
				const left = cellsOf(light, integralPlaces!);
				return { cells: cells.map((value, cell) => value + left[cell]!), undecided, integralMs };
			} };
		},
	};
}

export type ControlPair = Awaited<ReturnType<typeof pairs>>['pairs'][number];
let state = 1;
const random = () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296);

async function pairs(name: ControlName, truths: Parameters<typeof buildControl>[1], aims: Aims, roots: number, work: Work, count: number, first = 0) {
	const control = await open(name, truths, aims);
	const peak = control.reference.indexOf(Math.max(...control.reference));
	const once = async <T>({ run, end }: { run: () => Promise<T>; end: () => void }) => {
		const from = performance.now();
		const got = await run();
		const ms = performance.now() - from;
		end();
		return { ...got, ms };
	};
	const out = [];
	// The first pairs compile and warm, and are not kept.
	for (let k = -2; k < count; k++) {
		const [a, b] = [await control.general(`gpu-pair-${first + k}`, roots), await control.other(first + k + 10, work)];
		const mineFirst = random() < 0.5;
		let [mine, theirs] = [null as never as Awaited<ReturnType<typeof a.run>> & { ms: number }, null as never as Awaited<ReturnType<typeof b.run>> & { ms: number }];
		for (const turn of [mineFirst, !mineFirst])
			if (turn) mine = await once(a);
			else theirs = await once(b);
		if (k >= 0)
			out.push({
				general: { ms: mine.ms, cells: [...mine.cells], undecided: mine.undecided },
				other: { ms: theirs.ms, integralMs: theirs.integralMs, cells: theirs.cells && [...theirs.cells], undecided: theirs.undecided },
			});
	}
	return { peak, reference: control.reference, pairs: out };
}

Object.assign(window, { controlPairs: pairs });
