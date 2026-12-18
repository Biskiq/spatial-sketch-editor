/**
 * G4 Stage 2a · Deterministic coordinate-keyed PRNG stream.
 *
 * Every random draw is derived directly from `SamplingPlan.deriveCoordinate`
 * and its collision-free `randomCoordinateKey`, using fixed launch and bounce
 * dimension slots (`DIMENSION_MAP`). Job chunking, worker scheduling and
 * execution order never alter a draw.
 */
import {
	bounceDimension,
	launchDimension,
	type BounceDimensionSlot,
	type LaunchDimensionSlot,
	type RandomRole,
	type SamplingPlan,
} from './sampling-plan';
import { createRqmcRootStream } from './sampling-rqmc';

const INV_2_POW_53 = 1 / 9007199254740992;

function fmix32(h: number): number {
	let x = h >>> 0;
	x ^= x >>> 16;
	x = Math.imul(x, 0x85ebca6b) >>> 0;
	x ^= x >>> 13;
	x = Math.imul(x, 0xc2b2ae35) >>> 0;
	x ^= x >>> 16;
	return x >>> 0;
}

/**
 * Deterministic 53-bit uniform in `[0, 1)` from an arbitrary canonical string
 * key, using two independent avalanche lanes.
 */
export function uniformFromCoordinateKey(key: string): number {
	let h1 = 0x811c9dc5 >>> 0;
	let h2 = 0x9e3779b9 >>> 0;
	for (let i = 0; i < key.length; i += 1) {
		const code = key.charCodeAt(i);
		h1 = Math.imul(h1 ^ (code & 0xff), 0x01000193) >>> 0;
		h1 = Math.imul(h1 ^ (code >>> 8), 0x01000193) >>> 0;
		h2 = Math.imul(h2 ^ ((code + i * 31) & 0xffff), 0x85ebca6b) >>> 0;
		h2 = ((h2 << 13) | (h2 >>> 19)) >>> 0;
	}
	const a = fmix32(h1 ^ (key.length * 0x27d4eb2d));
	const b = fmix32(h2 ^ (a * 0x165667b1));
	const hi21 = a & 0x1fffff;
	const lo32 = b >>> 0;
	return (hi21 * 4294967296 + lo32) * INV_2_POW_53;
}

export type RootRandomStream = {
	readonly replicateId: string;
	readonly ordinal: number;
	/** Draw a launch-slot uniform in `[0, 1)`. */
	launch(slot: LaunchDimensionSlot, lane?: number, rejectionAttempt?: number): number;
	/** Draw a bounce-slot uniform in `[0, 1)`. */
	bounce(
		bounceIndex: number,
		slot: BounceDimensionSlot,
		options?: {
			readonly role?: RandomRole;
			readonly lane?: number;
			readonly splitAncestry?: readonly number[];
			readonly rejectionAttempt?: number;
		},
	): number;
};

function drawChecked(
	plan: SamplingPlan,
	input: {
		readonly replicateId: string;
		readonly ordinal: number;
		readonly role: RandomRole;
		readonly lane?: number;
		readonly splitAncestry?: readonly number[];
		readonly bounce?: number;
		readonly eventDimension: number;
		readonly rejectionAttempt?: number;
	},
): number {
	const coord = plan.deriveCoordinate(input);
	if (!coord.ok) {
		const detail = coord.issues.map((item) => `${item.code}:${item.message}`).join('; ');
		throw new Error(`Failed to derive random coordinate: ${detail}`);
	}
	return uniformFromCoordinateKey(coord.value.key);
}

/**
 * Create a deterministic coordinate-keyed random stream for one planned root
 * `(replicateId, ordinal)`. Every coordinate is validated by `SamplingPlan`.
 */
export function createRootRandomStream(
	plan: SamplingPlan,
	replicateId: string,
	ordinal: number,
): RootRandomStream {
	const drawCheck = plan.resolveDraw(replicateId, ordinal);
	if (!drawCheck.ok) {
		const detail = drawCheck.issues.map((item) => `${item.code}:${item.message}`).join('; ');
		throw new Error(`Cannot create random stream for unplanned root: ${detail}`);
	}
	if (drawCheck.value.samplingLaw.kind === 'rqmc-prefix') {
		return createRqmcRootStream(plan, replicateId, ordinal);
	}
	return Object.freeze({
		replicateId,
		ordinal,
		launch(slot: LaunchDimensionSlot, lane = 0, rejectionAttempt = 0): number {
			return drawChecked(plan, {
				replicateId,
				ordinal,
				role: slot === 'proposal-choice' ? 'proposal' : 'source-sample',
				lane,
				bounce: 0,
				eventDimension: launchDimension(slot),
				rejectionAttempt,
			});
		},
		bounce(bounceIndex: number, slot: BounceDimensionSlot, options = {}): number {
			const role: RandomRole =
				options.role ??
				(slot === 'roulette' ? 'roulette' : slot === 'split-branch' ? 'split' : 'bounce');
			return drawChecked(plan, {
				replicateId,
				ordinal,
				role,
				lane: options.lane ?? 0,
				splitAncestry: options.splitAncestry ?? [],
				bounce: bounceIndex,
				eventDimension: bounceDimension(bounceIndex, slot),
				rejectionAttempt: options.rejectionAttempt ?? 0,
			});
		},
	});
}
