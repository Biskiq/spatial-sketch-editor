/**
 * D3 · matched qualification evidence.
 *
 * Every regime is a real optical scene: an interior whose only sky path is one
 * or more genuine gaps between wall panels. Each arm is the same scene, source,
 * seed set, patch size and ray budget; only the proposal differs. Means and
 * standard errors are across independent
 * seeds, and the agreement test is the difference of the two means against
 * three standard errors of that difference. Preparation time, retained bytes
 * and the measured crossing table are recorded for every arm.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Group, Mesh } from 'three';
import { describe, expect, it } from 'vitest';
import { DiffuseEngine } from '$lib/render/diffuse/engine';
import type { DiffuseResult } from '$lib/render/diffuse/engine';
import type { DiffuseSources, Receiver } from '$lib/render/diffuse/types';
import type { OpticalAperture } from '$lib/render/optics/types';
import { uniformSky } from '../../../e2e/d1-qualification/fixtures';
import { opticalWorld } from '../../../e2e/d1-qualification/world';
import { matte, openingRecord, panel, roomWithOpenings } from '../../../e2e/d3-qualification/fixtures';

const HERE = dirname(fileURLToPath(import.meta.url));
const EVIDENCE = join(HERE, '../../../e2e/d3-qualification/evidence/d3.json');

type Mode = 'off' | 'area' | 'histogram';
type Regime = {
	name: string;
	root: Group;
	apertures: OpticalAperture[];
	receiver: Receiver;
};

function wallAt(
	parent: Group,
	z: number,
	hole: { x: number; sill: number; width: number; height: number },
	width: number,
	height: number,
	material: ReturnType<typeof matte>,
) {
	const left = hole.x - hole.width / 2;
	const right = hole.x + hole.width / 2;
	if (left > 0) parent.add(panel([left / 2, height / 2, z], [0, 0, 1], left, height, material));
	if (right < width)
		parent.add(
			panel([(right + width) / 2, height / 2, z], [0, 0, 1], width - right, height, material),
		);
	if (hole.sill > 0)
		parent.add(
			panel([hole.x, hole.sill / 2, z], [0, 0, 1], hole.width, hole.sill, material),
		);
	const top = hole.sill + hole.height;
	if (top < height)
		parent.add(
			panel([hole.x, (top + height) / 2, z], [0, 0, 1], hole.width, height - top, material),
		);
}

function successive(): Regime {
	const root = new Group();
	const room = new Group();
	root.add(room);
	const material = matte([0.5, 0.5, 0.5]);
	const width = 4;
	const height = 3;
	const depth = 8;
	room.add(panel([width / 2, 0, depth / 2], [0, 1, 0], width, depth, material));
	room.add(panel([width / 2, height, depth / 2], [0, -1, 0], width, depth, material));
	room.add(panel([0, height / 2, depth / 2], [1, 0, 0], depth, height, material));
	room.add(panel([width, height / 2, depth / 2], [-1, 0, 0], depth, height, material));
	room.add(panel([width / 2, height / 2, depth], [0, 0, -1], width, height, material));
	const hole = { x: 2, sill: 1, width: 0.5, height: 1 };
	wallAt(room, 0, hole, width, height, material);
	wallAt(room, 4, hole, width, height, material);
	const a = openingRecord('successive/a', 2, 1, 0.5, 1);
	const b: OpticalAperture = { ...openingRecord('successive/b', 2, 1, 0.5, 1), center: [2, 1.5, 4] };
	const carrier = room.children[room.children.length - 1] as Mesh;
	(carrier.geometry.userData as { opticalApertures?: readonly OpticalAperture[] }).opticalApertures = [
		a,
		b,
	];
	return {
		name: 'successive',
		root,
		apertures: [a, b],
		receiver: { position: [2, 1.5, 6.5], normal: [0, 0, -1] },
	};
}

function regimes(): Regime[] {
	const material = matte([0.5, 0.5, 0.5]);
	const wide = openingRecord('wide/window', 2, 1, 1, 1.2);
	const wideRoot = roomWithOpenings(
		[4, 3, 5],
		[{ x: 2, sill: 1, width: 1, height: 1.2 }],
		material,
		[wide],
	);
	const narrow = openingRecord('narrow/window', 2, 1.3, 0.2, 0.4);
	const narrowRoot = roomWithOpenings(
		[4, 3, 5],
		[{ x: 2, sill: 1.3, width: 0.2, height: 0.4 }],
		material,
		[narrow],
	);
	const screened = openingRecord('screened/window', 2, 1, 1, 1.2);
	const screenedRoot = roomWithOpenings(
		[4, 3, 5],
		[{ x: 2, sill: 1, width: 1, height: 1.2 }],
		material,
		[screened],
	);
	// An interior screen covers the right half of the opening: the left part is
	// visible, the right part is a real occluder, not a discarded sample.
	screenedRoot.add(panel([3.1, 1.5, 1.5], [0, 0, 1], 2.2, 3, material));
	return [
		{
			name: 'wide',
			root: wideRoot,
			apertures: [wide],
			receiver: { position: [2, 1.5, 3], normal: [0, 0, -1] },
		},
		{
			name: 'narrow',
			root: narrowRoot,
			apertures: [narrow],
			receiver: { position: [2, 1.5, 3], normal: [0, 0, -1] },
		},
		{
			name: 'screened',
			root: screenedRoot,
			apertures: [screened],
			receiver: { position: [2, 1.5, 3], normal: [0, 0, -1] },
		},
		successive(),
	];
}

const SOURCES: DiffuseSources = { sky: uniformSky(1), lights: [], key: 'uniform-d3-heavy' };
const SEEDS = 6;

function stats(values: readonly number[]) {
	const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
	const variance =
		values.length > 1
			? values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (values.length - 1)
			: 0;
	return { mean, variance, error: Math.sqrt(variance / Math.max(1, values.length)) };
}

/**
 * Two batches: the first measures (or not) a table, then a 1 cm move
 * invalidates every retained segment so the second batch samples that pinned
 * table on both exchange and receiver domains. All arms pay the same two
 * updates; only the proposal differs.
 */
async function runArm(
	regime: Regime,
	mode: Mode,
	seed: number,
): Promise<{ cold: DiffuseResult; warm: DiffuseResult; warmMs: number }> {
	regime.root.position.x = 0;
	const world = opticalWorld([regime.root]);
	await world.install();
	const engine = new DiffuseEngine({
		patch: 0.75,
		rays: 128,
		maxRays: 128,
		seed,
		portals: mode,
		portalShare: 0.5,
		skyShare: 0,
		portalResolution: 'auto',
	});
	const request = () => ({
		reflectance: world.reflectance(),
		sources: SOURCES,
		receivers: [regime.receiver],
		changes: world.take(),
		gatherRays: 8192,
	});
	const cold = await engine.update(world.scene, request());
	if (cold === 'cancelled') throw new Error('cancelled');
	regime.root.position.x += 0.01;
	regime.root.updateMatrixWorld(true);
	await world.install();
	const started = performance.now();
	const warm = await engine.update(world.scene, request());
	const warmMs = performance.now() - started;
	if (warm === 'cancelled') throw new Error('cancelled');
	return { cold, warm, warmMs };
}

describe('D3 qualification', () => {
	it('agrees with fresh integration in every opening regime and records cost', { timeout: 600_000 }, async () => {
		const evidence: Record<string, unknown> = { seeds: SEEDS, arms: [] };
		for (const regime of regimes()) {
			const arms: Record<string, unknown> = { apertures: regime.apertures.length };
			const means: Record<Mode, ReturnType<typeof stats>> = {} as never;
			for (const mode of ['off', 'area', 'histogram'] as const) {
				const sky: number[] = [];
				const bounce: number[] = [];
				const updates: number[] = [];
				let result: DiffuseResult | null = null;
				let coldResult: DiffuseResult | null = null;
				for (let seed = 1; seed <= SEEDS; seed++) {
					const run = await runArm(regime, mode, seed);
					updates.push(run.warmMs);
					coldResult = run.cold;
					result = run.warm;
					sky.push(result.receivers.sky[0]!);
					bounce.push(result.receivers.bounceOne[0]!);
				}
				const skyStats = stats(sky);
				means[mode] = skyStats;
				arms[mode] = {
					sky: skyStats,
					skyValues: sky,
					bounceOne: stats(bounce),
					varianceRatio: null,
					updateMsMedian: [...updates].sort((a, b) => a - b)[Math.floor(updates.length / 2)],
					portal: result!.work.portal,
					coldPortal: coldResult!.work.portal,
					portalBytes: result!.work.portal.bytes,
					paired: result!.work.paired,
					labels: result!.labels,
					retainedBytes: result!.work.retainedBytes,
				};
			}
			evidence[regime.name] = arms;
			mkdirSync(dirname(EVIDENCE), { recursive: true });
			writeFileSync(EVIDENCE, JSON.stringify(evidence, null, 1));
			for (const mode of ['area', 'histogram'] as const) {
				const arm = arms[mode] as {
					varianceRatio: number | null;
					sky: ReturnType<typeof stats>;
					updateMsMedian: number;
				};
				const difference = Math.abs(arm.sky.mean - means.off.mean);
				const limit =
					3 * Math.sqrt(arm.sky.error ** 2 + means.off.error ** 2) + 1e-9;
				arm.varianceRatio = means.off.variance > 0 ? arm.sky.variance / means.off.variance : null;
				const offArm = arms.off as { updateMsMedian: number };
				// Variance-ratio × time-ratio extrapolation, not a directly measured
				// matched-error sweep.
				(arms[mode] as { extrapolatedEqualErrorCost: number | null }).extrapolatedEqualErrorCost =
					arm.varianceRatio === null
						? null
						: arm.varianceRatio * (arm.updateMsMedian / offArm.updateMsMedian);
				(arms[mode] as { agreement: unknown }).agreement = {
					difference,
					limit,
					within: difference < limit,
				};
				expect(difference).toBeLessThan(limit);
		}
		// Re-write after the ratios and agreement fields are filled; the write
		// above keeps a partial record if a later arm throws.
		writeFileSync(EVIDENCE, JSON.stringify(evidence, null, 1));
	}
	expect(evidence).toBeTruthy();
	});
});
