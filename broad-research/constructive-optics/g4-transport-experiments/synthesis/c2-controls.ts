// CP3C.2 · the three B controls, through the production samplers of this repository.
// Run from apps/editor, one control at a time (`sphere`, `block` or `mirror`):
//   ../../node_modules/.bin/vite-node --config vitest.config.ts ../../broad-research/constructive-optics/g4-transport-experiments/synthesis/c2-controls.ts block
//
// The scenes and the truth of their cells are those of `flux/`. The general arm is the production
// photon walk behind the production launch guide. The other arm pays for everything it needs:
// finding its words, its receiver index, clipping, fan-out, accumulation and the photons that
// carry all light it does not own. The amounts of work are chosen on design seeds; the 48 pairs
// that decide are drawn afterwards, in random order within each pair.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { BoxGeometry, DoubleSide, Mesh, MeshStandardMaterial, PlaneGeometry, SphereGeometry } from 'three';
import { buildEastRig } from '../../../../apps/editor/tests/lib/render/g4/c2-fixture';
import { createGeometryLaunchGuide } from '../../../../apps/editor/src/lib/render/g4/launch-guide';
import type { ForwardSourceCandidate } from '../../../../apps/editor/src/lib/render/g4/forward-source-admission';
import { computeOpticalSceneAperture } from '../../../../apps/editor/src/lib/render/g4/forward-aperture';
import { traceForwardRoot, validateForwardProducerBinding } from '../../../../apps/editor/src/lib/render/g4/forward-transport';
import { buildPlanarReceiverIndex, integratePlanarWordsSteps } from '../../../../apps/editor/src/lib/render/g4/planar-integrator';
import { PlanarBranchHistory } from '../../../../apps/editor/src/lib/render/g4/planar-ownership';
import { discoverPlanarWords, type PlanarWordDispatchTable } from '../../../../apps/editor/src/lib/render/g4/planar-words';
import { spectralBundlePower } from '../../../../apps/editor/src/lib/render/g4/wavelength-lanes';
import { createOpticalCapture } from '../../../../apps/editor/src/lib/render/optics/capture';
import { drainSteps } from '../../../../apps/editor/src/lib/render/optics/cooperative';
import { createExactSurfaceAdmission, registerExactCandidate } from '../../../../apps/editor/src/lib/render/optics/exact-surface-admission';
import { applyExactSurface } from '../../../../apps/editor/src/lib/render/resources/exact-surface-material';
import { OpticalScene } from '../../../../apps/editor/src/lib/render/optics/scene';
import type { SurfaceShading } from '../../../../apps/editor/src/lib/render/optics/types';
import { createOpticalSolidMaterial } from '../../../../apps/editor/src/lib/render/resources/optical-solid-material';

type Name = 'sphere' | 'block' | 'mirror';
const name = process.argv[2] as Name;
const PAIRS = Number(process.env.PAIRS ?? 48);
const DESIGN = 16;
const REPLICATES = 8;
type V = [number, number, number];

const truths = JSON.parse(
	execFileSync('python3', ['-B', 'export_reference.py'], {
		cwd: new URL('../flux/', import.meta.url).pathname,
		encoding: 'utf8',
		maxBuffer: 1 << 24,
	}),
);
const truth = truths[name] as { cells: number[][]; coarse: number[][]; step: number; [key: string]: unknown };
const SIDE = truth.cells.length;
const STEP = truth.step;

/* The scene, with the light travelling down: flux z is `-y` here. */
const glass = () =>
	createOpticalSolidMaterial({
		transmittance: [1, 1, 1].map(() => Math.exp(-truths.absorption)) as V,
		distance: 1,
		refraction: { kind: 'cauchy', a: 1.49, b: 0.005 },
		roughness: 0,
	});
const plaster = new MeshStandardMaterial({ side: DoubleSide, roughness: 1, metalness: 0 });
const mirrorMaterial = new MeshStandardMaterial({ side: DoubleSide, roughness: 0, metalness: 1 });
const place = (mesh: Mesh, id: string, x: number, y: number, z: number) => {
	mesh.name = mesh.uuid = id;
	mesh.position.set(x, y, z);
	mesh.updateMatrixWorld(true);
	return mesh;
};
const lampAt = (y: number, down: boolean) => {
	const [a, b] = truth.lamp as [number, number];
	return { kind: 'rect' as const, center: [0, y, 0] as V, u: [a, 0, 0] as V, v: [0, 0, down ? b : -b] as V };
};
const slab = truth as unknown as { air: number; thick: number; front: number; x: number; width: number; height: number; target: number; mirror: number };
const meshes: Mesh[] = [];
let floorY: number;
let patchX = 0;
let candidate: ForwardSourceCandidate;
if (name === 'sphere') {
	const r = truth.radius as number;
	floorY = -(truth.plane as number);
	const ball = new Mesh(new SphereGeometry(0.5, 32, 24), glass());
	ball.scale.setScalar(2 * r);
	const undo = registerExactCandidate(ball, {
		kind: 'sphere',
		material: () => ball.material,
		bind: (exact) => applyExactSurface(ball.material as never, exact!),
	});
	const admission = createExactSurfaceAdmission(() => true);
	admission.sync([ball]);
	if (admission.stats().exact !== 1) throw new Error('the ball is not exact');
	undo();
	meshes.push(place(ball, 'glass', 0, 0, 0), place(new Mesh(new PlaneGeometry(2, 2).rotateX(-Math.PI / 2), plaster), 'floor', 0, floorY, 0));
	candidate = {
		kind: 'distant', sourceId: 'light', storedGain: 1, irradiance: [1, 1, 1],
		cone: { kind: 'cone', direction: [0, 1, 0], angularRadius: truth.alpha as number }, calibration: 'exact-normal-irradiance',
	};
} else {
	patchX = slab.target;
	const lampY = 0;
	// Behind a mirror everything after it is turned over: the lamp shines up, the light comes down.
	const turned = name === 'mirror' ? 2 * slab.mirror : 0;
	const at = (z: number) => turned - z;
	floorY = at(slab.air + slab.thick);
	const pane = new Mesh(new BoxGeometry(2 * slab.width, slab.thick, 2 * slab.height), glass());
	meshes.push(place(pane, 'glass', slab.x, at(slab.front + slab.thick / 2), 0));
	// 60 cells of 4 cm, twelve to each patch of a chart. Half a cell aside, some of them are ours.
	meshes.push(place(new Mesh(new PlaneGeometry(60 * STEP, 60 * STEP).rotateX(-Math.PI / 2), plaster), 'floor', patchX + STEP / 2, floorY, STEP / 2));
	if (name === 'mirror')
		meshes.push(place(new Mesh(new PlaneGeometry(0.54, 0.5).rotateX(Math.PI / 2), mirrorMaterial), 'mirror', 0.51, slab.mirror, 0));
	candidate = { kind: 'rect', sourceId: 'light', storedGain: 1, emitter: lampAt(lampY, name === 'block'), radiance: [1, 1, 1], shadow: true } as ForwardSourceCandidate;
}
const install = async (roots: Mesh[]) => {
	const captured = await createOpticalCapture()(roots, { project: 'p', source: 1, assets: 0, acceptance: 1 }, null);
	const scene = new OpticalScene();
	const installed = scene.install(captured.update);
	if (installed.status !== 'installed') throw new Error(JSON.stringify(installed));
	return scene;
};
const scene = await install(meshes);
const pathOf = (part: string) => [...scene.occurrences.keys()].find((path) => path.includes(part))!;
const surface = (f: number, metal: number): SurfaceShading => ({ rho: [0.5, 0.5, 0.5].map((v) => v * (1 - metal)) as V, f0: [f, f, f], roughness: metal ? 0 : 1, metalness: metal, emission: [0, 0, 0], labels: [] });
const shading = new Map<string, SurfaceShading>();
for (const [path, occurrence] of scene.occurrences)
	for (const material of occurrence.materials)
		if (material?.surface.kind === 'opaque') {
			// A floor that mirrors nothing: what comes after it is no part of these controls.
			const own = path.includes('mirror') ? surface(0.91, 1) : surface(0, 0);
			shading.set(material.id, own);
			if (material.drawableId) shading.set(material.drawableId, own);
		}
const boxOf = (part: string) => {
	const { min, max } = scene.occurrences.get(pathOf(part))!.bounds;
	const flat = part === 'mirror' ? { min: [min.x, slab.mirror, min.z] as V, max: [max.x, slab.mirror, max.z] as V } : { min: min.toArray() as V, max: max.toArray() as V };
	return { targetId: part, occurrencePath: pathOf(part), ...flat };
};
const guide = createGeometryLaunchGuide({ supportKey: 'b', boxes: ['glass', ...(name === 'mirror' ? ['mirror'] : [])].map(boxOf) });
if (!guide.ok) throw new Error(JSON.stringify(guide));
// A little over the cell, so that rounding of the floor's edge adds none.
const cellSizeM = name === 'sphere' ? 0.5 : STEP * 1.01;
const general = buildEastRig(scene, 'spectral-first', { source: candidate, shading, cellSizeM, launchGuide: guide.value, words: { lamps: false } });

/** Which cell of the patch a point lies in, or -1. */
const cellOf = (p: ArrayLike<number>): number => {
	const i = Math.floor((p[0]! - patchX) / STEP + SIDE / 2);
	const j = Math.floor(p[2]! / STEP + SIDE / 2);
	return i >= 0 && j >= 0 && i < SIDE && j < SIDE ? i * SIDE + j : -1;
};
const CELLS = SIDE * SIDE;
const reference = truth.cells.flat();
const peak = reference.indexOf(Math.max(...reference));
/** What the reference follows: through the glass by opposite faces, over the mirror where there is one. */
const isWord = (history: PlanarBranchHistory): boolean => {
	const met = history.current();
	const glassPart = name === 'mirror' ? met.slice(1) : met;
	if (name === 'mirror' && met[0]?.kind !== 'opaque') return false;
	const [entry, exit] = glassPart;
	if (glassPart.length !== 2 || entry?.kind !== 'dielectric' || exit?.kind !== 'dielectric') return false;
	if (entry.event !== 'transmission' || exit.event !== 'transmission') return false;
	return name === 'sphere' || (Math.abs(entry.normal[1]) > 0.99 && Math.abs(exit.normal[1]) > 0.99);
};
type Field = { all: Float64Array; word: Float64Array };
function photons(rig: typeof general, seed: string, roots: number, guard: boolean, classify: boolean): Field {
	const { ctx } = rig.makeContext(`c2-controls-${name}-${seed}`, REPLICATES, roots, guard, { sheets: false });
	const all = new Float64Array(CELLS);
	const word = new Float64Array(CELLS);
	for (let r = 0; r < REPLICATES; r++) {
		const binding = validateForwardProducerBinding(ctx, `r${r}`, 0, roots);
		if (!binding.ok) throw new Error(binding.message);
		for (let o = 0; o < roots; o++) {
			const owned: boolean[] = [];
			const history = new PlanarBranchHistory();
			const { rawHistory } = traceForwardRoot(ctx, `r${r}`, o, binding, undefined, classify ? (event) => {
				if (event.kind === 'opaque' && event.deposited) owned.push(isWord(history));
				history.observe(event);
			} : undefined);
			let k = 0;
			for (const { payload, address } of rawHistory.sink) {
				if (payload.kind !== 'spectral-bundle') continue;
				const mine = classify && owned[k++];
				const cell = cellOf(address!.position);
				if (cell < 0) continue;
				const e = spectralBundlePower(payload) / 400 / (REPLICATES * roots * STEP * STEP);
				all[cell]! += e;
				if (mine) word[cell]! += e;
			}
		}
	}
	return { all, word };
}

/** The other arm. */
const pupil = (() => {
	if (name !== 'sphere') return null;
	// Every ray that meets the ball crosses the disc of its own radius: none beside it is drawn.
	const whole = computeOpticalSceneAperture(scene);
	const radius = (truth.radius as number) * (1 + 1e-9);
	return buildEastRig(scene, 'spectral-first', { source: candidate, shading, cellSizeM, aperture: { ...whole, center: [0, 0, 0], radius, area: Math.PI * radius * radius } });
})();
const unfolded = name === 'mirror' ? await install(meshes.filter((mesh) => mesh.name !== 'mirror')) : scene;
const integrated = name === 'sphere' ? null : (() => {
	const emitter = lampAt(name === 'mirror' ? 2 * slab.mirror : 0, true);
	return buildEastRig(unfolded, 'spectral-first', { source: { ...candidate, emitter } as ForwardSourceCandidate, shading, cellSizeM, words: { lamps: true }, launchGuide: guide.value });
})();
function discover(): PlanarWordDispatchTable {
	return discoverPlanarWords(unfolded, [integrated!.sun], { lamps: true });
}
const leafCell = new Map<string, number>();
if (integrated) {
	const frames = new Map(integrated.v1.patchBindings.map((b) => [b.chartKey, b.frame]));
	for (const leaf of integrated.v1.mesh.cells) {
		if (!leaf.isLeaf || leaf.side !== 'front' || !leaf.occurrencePath.includes('floor')) continue;
		const { origin, uAxis, vAxis, normal } = frames.get(leaf.chartKey)!;
		if (normal[1]! < 0.9) continue;
		const { uMin, uMax, vMin, vMax } = leaf.bounds;
		if (Math.abs(uMax - uMin - STEP) > 1e-6 || Math.abs(vMax - vMin - STEP) > 1e-6) throw new Error(`cells differ from the reference: ${uMax - uMin} × ${vMax - vMin}`);
		const p = [0, 1, 2].map((k) => origin[k]! + ((uMin + uMax) / 2) * uAxis[k]! + ((vMin + vMax) / 2) * vAxis[k]!);
		const i = cellOf(p);
		if (i >= 0) leafCell.set(leaf.cellId, i);
	}
	if (leafCell.size !== CELLS) throw new Error(`patch has ${leafCell.size} cells`);
}
let fanOut = { beams: 0, overlaps: 0, fallbacks: 0, words: 0 };
function other(seed: number, work: { draws: number; residual: number }): Field {
	if (pupil) return photons(pupil, `pupil-${seed}`, work.draws, false, false);
	const dispatch = discover();
	const index = buildPlanarReceiverIndex(integrated!.v1.mesh, integrated!.v1.patchBindings, integrated!.v1.leafPatchKeys);
	const result = drainSteps(
		integratePlanarWordsSteps({ scene: unfolded, index, dispatch, sources: [integrated!.sun], replicates: REPLICATES, seed: 7 * seed + 1, draws: { lamp: work.draws } }),
	).get('light')!;
	fanOut = { beams: result.beamsEvaluated, overlaps: result.cellOverlaps, fallbacks: result.fallbackOverlaps, words: dispatch.entries.length };
	const word = new Float64Array(CELLS);
	// Grey light on grey glass: the green moment is its power.
	const gain = name === 'mirror' ? (truth.gain as number) : 1;
	for (const [i, id] of index.leafIds.entries()) {
		const cell = leafCell.get(id);
		if (cell !== undefined) word[cell] = (gain * result.meanExtensive[3 * i + 1]!) / (STEP * STEP);
	}
	// The rest of the light stays with photons. The mirror's prefix has no owner in production, so
	// there they walk everything and what the integral owns is taken out by its history.
	const rest = name === 'mirror' ? photons(general, `rest-${seed}`, work.residual, false, true) : photons({ ...integrated! }, `rest-${seed}`, work.residual, true, false);
	const all = word.map((value, cell) => value + rest.all[cell]! - rest.word[cell]!);
	return { all, word };
}

const rms = (values: readonly number[]) => Math.sqrt(values.reduce((s, v) => s + v * v, 0) / values.length);
const mean = (values: readonly number[]) => values.reduce((s, v) => s + v, 0) / values.length;
const spread = (values: readonly number[], by: number) => {
	const m = mean(values);
	return Math.sqrt(values.reduce((s, v) => s + (v - m) ** 2, 0) / (values.length - 1)) / by;
};
const median = (values: readonly number[]) => {
	const s = [...values].sort((a, b) => a - b);
	return s.length % 2 ? s[(s.length - 1) / 2]! : (s[s.length / 2 - 1]! + s[s.length / 2]!) / 2;
};
const timed = <T>(run: () => T): [T, number] => {
	const from = performance.now();
	const out = run();
	return [out, performance.now() - from];
};
let state = 1;
const random = () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296);

if (process.env.LOOK) {
	console.log('general 1024×8', timed(() => photons(general, 'look', 1024, false, false))[1]);
	if (integrated) for (const draws of [16, 64, 256]) {
		const t0 = performance.now();
		const dispatch = discover();
		const t1 = performance.now();
		const index = buildPlanarReceiverIndex(integrated.v1.mesh, integrated.v1.patchBindings, integrated.v1.leafPatchKeys);
		const t2 = performance.now();
		const [r, ms] = timed(() => drainSteps(integratePlanarWordsSteps({ scene: unfolded, index, dispatch, sources: [integrated.sun], replicates: REPLICATES, seed: 1, draws: { lamp: draws } })).get('light')!);
		console.log(draws, { discover: t1 - t0, index: t2 - t1, ms, beams: r.beamsEvaluated, overlaps: r.cellOverlaps, fallbacks: r.fallbackOverlaps, flux: r.flux });
	}
	process.exit();
}

/* Work of either arm, on seeds that decide nothing else. */
const GENERAL = Number(process.env.ROOTS ?? 1024);
photons(general, 'warm', 512, false, false);
const designGeneral = Array.from({ length: DESIGN }, (_, k) => photons(general, `design-${k}`, GENERAL, false, true));
const target = spread(designGeneral.map((f) => f.all[peak]!), reference[peak]!);
// Fewer photons than 256 for the rest would hide its rare bright hits instead of drawing them.
const choices = pupil
	? [256, 512, 768, 1024, 1536].map((draws) => ({ draws, residual: 0 }))
	: (name === 'block' ? [64, 128] : [4, 16]).flatMap((draws) => [256, 512, 1024].map((residual) => ({ draws, residual })));
const design = choices.map((work) => {
	const runs = Array.from({ length: DESIGN }, (_, k) => timed(() => other(1000 + k, work)));
	return { ...work, ms: median(runs.map(([, ms]) => ms)), peak: spread(runs.map(([f]) => f.all[peak]!), reference[peak]!) };
});
// A margin for what sixteen seeds can say of a spread.
const good = design.filter((d) => d.peak <= target / 1.3).sort((a, b) => a.ms - b.ms);
const work = good[0] ?? design.at(-1)!;

/* The pairs that decide. */
const pairs = Array.from({ length: PAIRS }, (_, k) => {
	const first = random() < 0.5;
	let a!: [Field, number];
	let b!: [Field, number];
	for (const turn of [0, 1])
		if ((turn === 0) === first) a = timed(() => photons(general, `pair-${k}`, GENERAL, false, false));
		else b = timed(() => other(k, work));
	return { general: { peak: a[0].all[peak]!, ms: a[1], cells: [...a[0].all] }, other: { peak: b[0].all[peak]!, ms: b[1], cells: [...b[0].all], word: [...b[0].word] } };
});
const boot = (of: (sample: typeof pairs) => number) => {
	const values = Array.from({ length: 4000 }, () => of(pairs.map(() => pairs[Math.floor(random() * PAIRS)]!))).sort((a, b) => a - b);
	return [values[100]!, values[3899]!] as const;
};
const sd = (arm: 'general' | 'other', cell = peak) => (sample: typeof pairs) => spread(sample.map((p) => p[arm].cells[cell]!), reference[cell]!);
const speed = (sample: typeof pairs) => median(sample.map((p) => p.general.ms)) / median(sample.map((p) => p.other.ms));
const errorRatio = (sample: typeof pairs) => sd('other')(sample) / sd('general')(sample);
const worstCell = Math.max(...reference.map((_, cell) => sd('other', cell)(pairs) / sd('general', cell)(pairs)));

/* Against the truth: the followed word alone, and both arms with each other on everything. */
const wordOf = (fields: readonly ArrayLike<number>[], cell: number) => {
	const values = fields.map((f) => f[cell]!);
	return { mean: mean(values), se: spread(values, 1) / Math.sqrt(values.length) };
};
const wordCheck = (() => {
	const fields = designGeneral.map((f) => f.word);
	const z = reference.map((t, cell) => {
		const { mean: m, se } = wordOf(fields, cell);
		return se > 0 ? (m - t) / se : 0;
	});
	const total = fields.map((f) => f.reduce((s, v) => s + v, 0));
	const all = reference.reduce((s, v) => s + v, 0);
	return { rmsZ: rms(z), worstZ: Math.max(...z.map(Math.abs)), total: mean(total) / all, totalSe: spread(total, all) / Math.sqrt(DESIGN) };
})();
const patch = (arm: 'general' | 'other') => {
	const values = pairs.map((p) => p[arm].cells.reduce((s, v) => s + v, 0));
	return { mean: mean(values), se: spread(values, 1) / Math.sqrt(PAIRS) };
};
const [ga, ot] = [patch('general'), patch('other')];
const speedInterval = boot(speed);
const errorInterval = boot(errorRatio);
const result = {
	contract: 'c2-controls/v1',
	control: name,
	pairs: PAIRS,
	designSeeds: DESIGN,
	general: { rootsPerReplicate: GENERAL, replicates: REPLICATES, medianMs: median(pairs.map((p) => p.general.ms)), peakSd: sd('general')(pairs) },
	other: { kind: pupil ? 'pupil-disc launch' : 'flux integral with guarded photons', ...work, medianMs: median(pairs.map((p) => p.other.ms)), peakSd: sd('other')(pairs), fanOut },
	design: { target, choices: design },
	/** The word alone, which no image shows: the general arm still has to trace everything for it. */
	wordOnlySd: { general: spread(designGeneral.map((f) => f.word[peak]!), reference[peak]!), other: pupil ? null : spread(pairs.map((p) => p.other.word[peak]!), reference[peak]!) },
	speed: { median: speed(pairs), interval95: speedInterval },
	peakErrorRatio: { value: errorRatio(pairs), interval95: errorInterval },
	worstCellErrorRatio: worstCell,
	truth: { wordAgainstReference: wordCheck, patchDifferenceZ: (ot.mean - ga.mean) / Math.hypot(ot.se, ga.se), patchRelative: ot.mean / ga.mean - 1, patchRelativeSe: Math.hypot(ot.se, ga.se) / ga.mean },
	decision: {
		matchedPeakError: errorInterval[1] <= 1,
		clearsTen: errorInterval[1] <= 1 && speedInterval[0] >= 10,
		faster: errorInterval[1] <= 1 && speedInterval[0] > 1,
	},
};
writeFileSync(new URL(`./c2-controls-${name}.json`, import.meta.url), `${JSON.stringify(result, (_, v) => (typeof v === 'number' && !Number.isInteger(v) ? Number(v.toPrecision(5)) : v), '\t')}\n`);
console.log(JSON.stringify({ ...result, design: { target, chosen: work } }, (_, v) => (typeof v === 'number' && !Number.isInteger(v) ? Number(v.toPrecision(4)) : v), 1));
