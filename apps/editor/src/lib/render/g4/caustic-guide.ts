/**
 * G4 Stage 6b WS8 · where a broad bounce of the caustic walk should look.
 *
 * Caustic light lies elsewhere than ordinary light, so its walk aims by its own guide. The light
 * each patch sends out is read from the caustic itself, at a few points of the patch. Those
 * readings only choose directions: one that misses a small bright spot costs noise, never light.
 */
import type { TraceContext } from '../transport/context';
import { newStats } from '../transport/context';
import { createBroadGuide, type BroadGuide, type GuideTargets } from '../transport/broad-guide';
import { sampler } from '../transport/random';
import type { Vec3 } from '../atmosphere/types';
import { traceEyePathSample, type EyeTransportInput } from './eye-transport';

/** Points read on each patch, and how far above it the reading ray starts. */
const READINGS = 4;
const READING_LIFT_M = 0.02;
const GUIDE_STREAM = 0x57533847;

export type CausticGuideSource = Pick<
	EyeTransportInput,
	'qProvider' | 'uStore' | 'uPointResolver' | 'uExpectedIdentity' | 'dispersiveReplay'
>;

/** One patch a step. */
export function* causticGuideSteps(
	context: TraceContext,
	source: CausticGuideSource,
	targets: GuideTargets,
): Generator<void, BroadGuide, void> {
	const ctx: TraceContext = { ...context, guide: null, stats: newStats() };
	const powers = new Float64Array(targets.count);
	for (let i = 0; i < targets.count; i++) {
		const n = targets.normals.subarray(i * 3, i * 3 + 3);
		let sum = 0;
		for (let k = 0; k < READINGS; k++) {
			const rng = sampler(GUIDE_STREAM, i, k);
			const y = targets.point(i, (k + rng.next()) / READINGS, rng.next(), rng.next());
			const { radiance } = traceEyePathSample({
				...source,
				ctx,
				origin: [0, 1, 2].map((c) => y[c]! + READING_LIFT_M * n[c]!) as unknown as Vec3,
				direction: [-n[0]!, -n[1]!, -n[2]!],
				sampler: rng,
				pixelOwner: 'caustic-guide',
				stratum: k,
				transient: true,
				maxDepth: 1,
			});
			sum += 0.2126 * radiance[0] + 0.7152 * radiance[1] + 0.0722 * radiance[2];
		}
		powers[i] = (targets.areas[i]! * Math.max(0, sum)) / READINGS;
		yield;
	}
	return createBroadGuide({ ...targets, powers }, context.scene);
}
