import { writeFileSync, mkdirSync } from 'node:fs';
import { DirectionalLight, PointLight } from 'three';
import { expect, it } from 'vitest';
import { referencePatches } from '../../../e2e/lf6-qualification/reference';
import { depthOnePatch, depthOnePoint } from '../../../e2e/d1-qualification/depth-one';
import { INITIAL, lf6Specimen, type State } from '../../../e2e/d1-qualification/lf6-specimen';
import { opticalWorld } from '../../../e2e/d1-qualification/world';

const SCENARIOS: [string, Partial<State>][] = [
	['west-open', {}],
	['east-open', { opening: 'east' }],
	['sealed', { opening: 'sealed' }],
	['vivid', { vivid: true }],
	['practical-night', { night: true, practical: true }],
	['occluder-near', { occluder: 'near' }],
	['remote-moved', { remote: 1 }],
];
const SEEDS = [1, 2, 3, 4];

/**
 * Long synchronous reference and solver work starves the vitest worker's RPC
 * ("Timeout calling onTaskUpdate") on slow runners; yield between scenarios.
 */
function yieldToWorker(): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, 0));
}

it('matches the LF6 one-bounce reference at depth one', { timeout: 1_800_000 }, async () => {
	const specimen = lf6Specimen();
	const world = opticalWorld([specimen.root]);
	const report: Record<string, unknown> = {};
	for (const [name, partial] of SCENARIOS) {
		await yieldToWorker();
		specimen.apply({ ...INITIAL, ...partial });
		await world.install();
		await yieldToWorker();
		world.take();
		const sources = specimen.sources();
		const reflectance = world.reflectance();
		const t0 = performance.now();
		const reference = referencePatches(
			specimen.specimen as never,
			specimen.lights,
			specimen.sky(),
		)!;
		const referenceMs = performance.now() - t0;
		const seeds = await Promise.all(
			SEEDS.map((seed) =>
				depthOnePatch(world.scene, specimen.patches, reflectance, sources, { seed }, 1024),
			),
		);
		const point =
			name === 'west-open' || name === 'vivid' || name === 'practical-night'
				? depthOnePoint(world.scene, specimen.patches, reflectance, sources)
				: null;
		const scale = partial.night
			? Math.max(...Object.values(reference.patches).map((p) => p.mean))
			: reference.patches.exposed!.mean;
		const rows = specimen.patches.map(({ name: card }) => {
			const ref = reference.patches[card]!;
			const values = seeds.map((s) => s.readings[card]!.luminance);
			const mean = values.reduce((a, b) => a + b, 0) / values.length;
			const sd = Math.sqrt(values.reduce((a, b) => a + (b - mean) ** 2, 0) / (values.length - 1));
			const half = (3.182 * sd) / Math.sqrt(values.length);
			return {
				card,
				reference: ref.mean,
				referenceRepeat: ref.repeatRange,
				patch: mean,
				patchError: (mean - ref.mean) / scale,
				patchHalfWidth: half / scale,
				point: point?.readings[card]?.luminance ?? null,
				pointError: point ? (point.readings[card]!.luminance - ref.mean) / scale : null,
				rgRatio: {
					reference: ref.rgb[0] / ref.rgb[1],
					patch: seeds[0]!.readings[card]!.rgb[0]! / seeds[0]!.readings[card]!.rgb[1]!,
				},
			};
		});
		const work = seeds[0]!.result.work;
		report[name] = {
			scale,
			referenceMs,
			rows,
			patches: work.patches,
			exchangeRays: work.exchange.rays,
			refinedRows: work.refinedRows,
			ms: work.milliseconds,
			labels: seeds[0]!.result.labels,
			operator: seeds[0]!.result.operator,
			solve: seeds[0]!.result.solve,
		};
		console.log(
			name,
			JSON.stringify(
				rows.map((r) => [
					r.card,
					r.reference.toFixed(1),
					r.patch.toFixed(1),
					(100 * r.patchError).toFixed(2) + '%',
					'±' + (100 * r.patchHalfWidth).toFixed(2),
					r.pointError === null ? '' : (100 * r.pointError).toFixed(2) + '%',
				]),
			),
		);
		for (const row of rows)
			expect(Math.abs(row.patchError), `${name} ${row.card}`).toBeLessThan(0.1);
	}
	mkdirSync('tests/e2e/d1-qualification/evidence', { recursive: true });
	writeFileSync(
		'tests/e2e/d1-qualification/evidence/depth-one.json',
		JSON.stringify(report, null, 1),
	);
	void DirectionalLight;
	void PointLight;
});
