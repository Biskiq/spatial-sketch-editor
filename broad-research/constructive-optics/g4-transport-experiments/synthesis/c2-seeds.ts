// CP3C.2 · what the production solve of the east cohort says of its own goals, seed by seed.
// Run from apps/editor (`sun` and `sky` may run at the same time):
//   ../../node_modules/.bin/vite-node --config vitest.config.ts ../../broad-research/constructive-optics/g4-transport-experiments/synthesis/c2-seeds.ts sun
//
// Eight solves of one scene, each with a design epoch of its own: pilots, plan, eight replicates and
// the terminal gate as shipped. First the counts and standard errors of the gate are found again from
// the captured replicates; only then is a technique's part replaced by its mean. Such an arm keeps
// the covariance of what is left within a stream. It says which part carries the spread, and never why.
import { strict as assert } from 'node:assert';
import { writeFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import type { Material, MeshStandardMaterial } from 'three';
import { buildEastCohortScene, EAST_SUN_TOWARD } from '../../../../apps/editor/tests/lib/render/g4/c2-fixture';
import { opticalWorld } from '../../../../apps/editor/tests/lib/render/diffuse/world';
import { opaqueShading, PRODUCTION_OPTIONS } from '../../../../apps/editor/tests/lib/render/g4/stage-6a-fixtures';
import { fieldDirection, fieldRowCenterElevation, SKY_FIELD_LAYOUT } from '../../../../apps/editor/src/lib/render/atmosphere/spectral/field';
import { createDiffuseHost, type DiffuseJob } from '../../../../apps/editor/src/lib/render/diffuse/host';
import type { DiffuseSources } from '../../../../apps/editor/src/lib/render/diffuse/types';
import type { CausticJob, CausticReport } from '../../../../apps/editor/src/lib/render/g4/caustic-producer';
import { analyzeWs6Attribution, type Ws6TerminalReplicates } from '../../../../apps/editor/src/lib/render/g4/ws6-attribution';
import type { Ws6BaselineInventory } from '../../../../apps/editor/src/lib/render/g4/ws6-baseline-inventory';
import { allocateCausticProductionPlan, openCausticContinuation } from '../../../../apps/editor/src/lib/render/g4/ws6-caustic-continuation';
import type { SkyInput } from '../../../../apps/editor/src/lib/render/skylight/atlas';
import { SKY } from './c2-independent';

const kind = process.argv[2] === 'sky' ? 'sky' : 'sun';
const SEEDS = (process.env.SEEDS ?? '9301,9302,9303,9304,9305,9306,9307,9308').split(',').map(Number);
const ROOTS = Number(process.env.ROOTS ?? 8192);

/** The sky of the oracle on the grid that a World hands over. */
function skyInput(): SkyInput {
	const [width, height] = [128, 64];
	const frame = { up: [0, 1, 0], north: [0, 0, -1], east: [1, 0, 0] } as const;
	const data = new Float32Array(width * height * 3);
	for (let y = 0; y < height; y++)
		for (let x = 0; x < width; x++) {
			const d = fieldDirection(frame, ((x + 0.5) / width) * 2 * Math.PI, fieldRowCenterElevation(y, height));
			const j = Math.min(SKY.rows - 1, Math.floor((Math.acos(d[1]) / Math.PI) * SKY.rows));
			const phi = Math.atan2(d[2], d[0]);
			const i = Math.floor(((phi < 0 ? phi + 2 * Math.PI : phi) / (2 * Math.PI)) * SKY.columns) % SKY.columns;
			for (let c = 0; c < 3; c++) data[(y * width + x) * 3 + c] = d[1] > 0 ? SKY.rgb[(j * SKY.columns + i) * 3 + c]! : 0;
		}
	return { field: { layout: SKY_FIELD_LAYOUT, width, height, profileKey: 'c2', observerHeightMeters: 0, frame, sourcesKey: 'c2', recipeKey: 'c2', data } } as SkyInput;
}

async function solve(seed: number) {
	const east = await buildEastCohortScene();
	const world = opticalWorld(east.meshes);
	try {
		await world.install();
		const host = createDiffuseHost(world.scene);
		host.installed(world.take());
		const epoch = world.scene.epoch()!;
		const opaque = new Map<string, MeshStandardMaterial>();
		for (const mesh of east.meshes) {
			const material = mesh.material as Material;
			if ((material as MeshStandardMaterial).isMeshStandardMaterial && !(material as { transmission?: number }).transmission) opaque.set(material.uuid, material as MeshStandardMaterial);
		}
		const rhoOf = ({ color }: MeshStandardMaterial): [number, number, number] => [color.r, color.g, color.b];
		const sources: DiffuseSources =
			kind === 'sun'
				? { sky: null, lights: [{ kind: 'distant', key: 'sun', direction: EAST_SUN_TOWARD, irradiance: [120, 105, 85] }], key: 'sun' }
				: { sky: skyInput(), lights: [], key: 'sky' };
		const reflectance: DiffuseJob['reflectance'] = [...opaque].map(([id, material]) => [id, { rho: rhoOf(material) }] as const);
		const diffuse: DiffuseJob = { options: PRODUCTION_OPTIONS, reflectance, sources, receivers: [], gatherRays: 0 };
		assert.equal((await host.run(1, epoch, diffuse)).status, 'published');
		const job: CausticJob = {
			revision: 'east',
			sources,
			reflectance,
			options: PRODUCTION_OPTIONS,
			shading: [...opaque].map(([id, material]) => [id, opaqueShading({ rho: rhoOf(material), f0: [0.04, 0.04, 0.04], roughness: 0.85 })] as const),
			budget: { replicates: 8, rootsPerReplicate: ROOTS, cellSizeM: 0.5, maxLeaves: 8192, pathBudgets: true },
			designEpochTag: `c2-seeds-${kind}-${seed}`,
		};
		const common = { scene: world.scene, d1: host, epoch, stopped: () => false };
		const from = performance.now();
		const planned = await allocateCausticProductionPlan({ ...common, job, observers: {}, id: 2 });
		if (!planned.ok) throw new Error(JSON.stringify(planned.outcome).slice(0, 2000));
		const captures: Ws6TerminalReplicates[] = [];
		const inventories: Ws6BaselineInventory[] = [];
		const opened = await openCausticContinuation({
			...common,
			job: { ...job, ws6Allocation: planned.allocation },
			observers: { onTerminalReplicates: (capture) => captures.push(capture), onTerminalInventory: (inventory) => inventories.push(inventory) },
			id: 3,
			continuationId: `seed-${seed}`,
			plan: planned.plan,
			physicalKey: `physical-${seed}`,
			realizationKey: `realization-${seed}`,
			epochKey: `${epoch.project}:${epoch.source}:${epoch.assets}:${epoch.acceptance}`,
			captureKey: `capture-${seed}`,
		});
		if (!opened.ok) throw new Error(JSON.stringify(opened.outcome).slice(0, 2000));
		let report: CausticReport | null = null;
		for (const [step, { ranges }] of planned.plan.milestones.entries()) {
			const outcome = await opened.continuation.runStep({ step, ranges, finalSeal: step === planned.plan.milestones.length - 1 });
			if (outcome.status !== 'published') throw new Error(JSON.stringify(outcome).slice(0, 2000));
			report = outcome.report;
		}
		assert.equal(captures.length, 1);
		assert.equal(inventories.length, 1);
		return { report: report!, capture: captures[0]!, inventory: inventories[0]!, ms: performance.now() - from };
	} finally {
		east.dispose();
	}
}

const mean = (values: readonly number[]) => values.reduce((a, b) => a + b, 0) / values.length;
const middle = (values: readonly number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? null;

const estimates = new Map<string, { mean: number; variance: number }[]>();
const seeds = [];
for (const seed of SEEDS) {
	const { report, capture, inventory, ms } = await solve(seed);
	const analysis = analyzeWs6Attribution(capture);
	/* The gate first: its counts and its worst standard errors, from the replicates alone. */
	const [gate] = analysis.arms;
	const found = new Map(gate!.groups.map((group) => [group.group, group]));
	let worstOff = 0;
	for (const group of report.terminal!.groups) {
		const own = found.get(group.group)!;
		assert.deepEqual([own.objectives, own.missed], [group.objectives, group.missed], group.group);
	}
	const rows = new Map(inventory.rows.map((row) => [row.objectiveId, row]));
	for (const { objectiveId, independentVariance } of analysis.covariance) {
		const { se } = rows.get(objectiveId)!;
		worstOff = Math.max(worstOff, Math.abs(Math.sqrt(independentVariance) - se) / Math.max(se, 1e-300));
	}
	assert.ok(worstOff < 1e-6, `standard errors differ by ${worstOff}`);
	/* What each objective came to, to hold the seeds against each other. */
	for (const [index, objective] of capture.targets.objectives.entries()) {
		if (objective.kind === 'peak') continue;
		const cells = objective.leaves.map((leaf) => capture.leafIds![leaf]!).sort().join();
		const slots = capture.techniques.flatMap((technique) => technique.slots.filter((slot) => slot.objectiveId === objective.objectiveId));
		const key = `${objective.kind}|${objective.regionKind}|${objective.channel}|${cells}`;
		const list = estimates.get(key) ?? [];
		estimates.set(key, list);
		list.push({ mean: slots.reduce((t, { values }) => t + mean(values), 0), variance: analysis.covariance[index]!.jointVariance });
	}
	const shares: Record<string, number> = {};
	for (const { contributors } of analysis.survivors) {
		const [most] = [...contributors].sort((a, b) => b.variance - a.variance);
		const name = `${most!.sourceId}:${most!.technique}`;
		shares[name] = (shares[name] ?? 0) + 1;
	}
	const crossed = analysis.covariance.filter(({ independentVariance }) => independentVariance > 0).map(({ covarianceContribution, independentVariance }) => covarianceContribution / independentVariance);
	const row = {
		seed,
		ms: Math.round(ms),
		roots: report.roots,
		routed: [...new Set(capture.techniques.filter(({ slots }) => slots.some(({ values }) => values.some(Boolean))).map(({ sourceId, technique }) => `${sourceId}:${technique}`))].sort(),
		accuracy: report.accuracy,
		fieldNoise: report.terminal!.fieldNoise ?? null,
		families: inventory.families.map(({ family, objectives, met, missed, unsupported, limited }) => ({ family, objectives, met, missed, unsupported, limited })),
		reproduced: { worstRelativeSe: worstOff },
		arms: analysis.arms.map(({ label, method, missed, unsupported }) => ({ label, method, missed, unsupported })),
		/** Cross terms within a stream, over the variance that adding the streams up would give. */
		covariance: { median: middle(crossed), least: Math.min(...crossed), most: Math.max(...crossed) },
		/** Which part has the most of the spread of each missed goal. */
		missedCarriedBy: shares,
	};
	seeds.push(row);
	console.error(`${kind} ${seed} ${row.ms} ms`, JSON.stringify(row.arms.map(({ label, missed, unsupported }) => [label, missed, unsupported])));
}

/** Goals over the same cells in every seed: the spread between seeds over what eight replicates say of it. */
const shared = [...estimates.entries()].filter(([, list]) => list.length === SEEDS.length && list.some(({ variance }) => variance > 0));
const calibration = shared.map(([key, list]) => {
	const centre = mean(list.map((own) => own.mean));
	return { kind: key.split('|').slice(0, 2).join(':'), ratio: list.reduce((t, own) => t + (own.mean - centre) ** 2, 0) / (list.length - 1) / mean(list.map(({ variance }) => variance)) };
});
const result = {
	contract: 'c2-seeds/v1',
	source: kind,
	command: `vite-node synthesis/c2-seeds.ts ${kind}`,
	rootsPerReplicate: ROOTS,
	seeds,
	betweenSeeds: Object.fromEntries(
		[...new Set(calibration.map((own) => own.kind))].map((name) => {
			const ratios = calibration.filter((own) => own.kind === name).map(({ ratio }) => ratio);
			return [name, { goals: ratios.length, meanVarianceRatio: mean(ratios), median: middle(ratios), most: Math.max(...ratios) }];
		}),
	),
};
writeFileSync(process.env.OUT ?? new URL(`./c2-seeds-${kind}.json`, import.meta.url), `${JSON.stringify(result, null, '\t')}\n`);
console.log(JSON.stringify(result, null, 1));
