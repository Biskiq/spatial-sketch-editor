/**
 * G4 Stage 2a · Deterministic coordinate-keyed PRNG stream.
 *
 * Every random draw is derived directly from `SamplingPlan.deriveCoordinate`
 * and its collision-free `randomCoordinateKey`, using fixed launch and bounce
 * dimension slots (`DIMENSION_MAP`). Job chunking, worker scheduling and
 * execution order never alter a draw.
 */
import { G4_IDENTITY_VERSION } from './contract';
import { RANDOM_ROLES } from './random-coordinates';
import {
	PLAN_KEY_STEP,
	bounceDimension,
	launchDimension,
	type BounceDimensionSlot,
	type LaunchDimensionSlot,
	type RandomRole,
	type ResolvedDraw,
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

/** Streaming state of `uniformFromCoordinateKey`'s two lanes over a key prefix. */
type KeyHashState = { h1: number; h2: number; length: number };

const initialKeyHash = (): KeyHashState => ({
	h1: 0x811c9dc5 >>> 0,
	h2: 0x9e3779b9 >>> 0,
	length: 0,
});

/** Continue both lanes over `text`, exactly as if it followed the hashed prefix. */
function feedKeyHash(state: KeyHashState, text: string): KeyHashState {
	let { h1, h2 } = state;
	const offset = state.length;
	for (let j = 0; j < text.length; j += 1) {
		const code = text.charCodeAt(j);
		const i = offset + j;
		h1 = Math.imul(h1 ^ (code & 0xff), 0x01000193) >>> 0;
		h1 = Math.imul(h1 ^ (code >>> 8), 0x01000193) >>> 0;
		h2 = Math.imul(h2 ^ ((code + i * 31) & 0xffff), 0x85ebca6b) >>> 0;
		h2 = ((h2 << 13) | (h2 >>> 19)) >>> 0;
	}
	return { h1, h2, length: offset + text.length };
}

function finishKeyHash(state: KeyHashState): number {
	const a = fmix32(state.h1 ^ (state.length * 0x27d4eb2d));
	const b = fmix32(state.h2 ^ (a * 0x165667b1));
	const hi21 = a & 0x1fffff;
	const lo32 = b >>> 0;
	return (hi21 * 4294967296 + lo32) * INV_2_POW_53;
}

/**
 * Deterministic 53-bit uniform in `[0, 1)` from an arbitrary canonical string
 * key, using two independent avalanche lanes.
 */
export function uniformFromCoordinateKey(key: string): number {
	return finishKeyHash(feedKeyHash(initialKeyHash(), key));
}

/**
 * Key suffixes of plain draws (lane 0, no split, first attempt) by event dimension, which
 * fixes the bounce as well (`launchDimension`, `bounceDimension`).
 */
const PLAIN_SUFFIX_LIMIT = 2_048;
const PLAIN_SUFFIXES: (string | undefined)[] = [];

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
	const draw = drawCheck.value;
	// Stage 6a · byte-identical fast path. A draw's key is the canonical tuple
	// encoding of its `RandomCoordinate` (`randomCoordinateKey`); every field up
	// to the ordinal is fixed for this root and role, so both hash lanes are
	// carried over that prefix once and continued over the per-draw suffix.
	// `drawChecked` remains the reference this path is differentially tested on.
	const rootPrefix = (role: RandomRole): KeyHashState => {
		return feedKeyHash(sequencePrefix(plan, draw, role), `${num(draw.ordinal)},`);
	};
	const prefixes = new Map<RandomRole, KeyHashState>();
	const fast = (
		role: RandomRole,
		lane: number,
		splitAncestry: readonly number[],
		bounce: number,
		eventDimension: number,
		rejectionAttempt: number,
	): number => {
		const plain =
			lane === 0 &&
			rejectionAttempt === 0 &&
			splitAncestry.length === 0 &&
			eventDimension < PLAIN_SUFFIX_LIMIT;
		let suffix = plain ? PLAIN_SUFFIXES[eventDimension] : undefined;
		if (suffix === undefined || !RANDOM_ROLES.includes(role)) {
			if (
				!RANDOM_ROLES.includes(role) ||
				!isCount(lane) ||
				!isCount(bounce) ||
				!isCount(eventDimension) ||
				!isCount(rejectionAttempt) ||
				!Array.isArray(splitAncestry) ||
				!splitAncestry.every(isCount)
			)
				return drawChecked(plan, {
					replicateId,
					ordinal,
					role,
					lane,
					splitAncestry,
					bounce,
					eventDimension,
					rejectionAttempt,
				});
			let ancestry = '';
			for (let k = 0; k < splitAncestry.length; k++)
				ancestry += (k ? ',' : '') + num(splitAncestry[k]!);
			suffix =
				`${num(lane)},["arr",[${ancestry}]],${num(bounce)},${num(eventDimension)},` +
				`${num(rejectionAttempt)}]]`;
			if (plain) PLAIN_SUFFIXES[eventDimension] = suffix;
		}
		let prefix = prefixes.get(role);
		if (!prefix) {
			prefix = rootPrefix(role);
			prefixes.set(role, prefix);
		}
		return finishKeyHash(feedKeyHash(prefix, suffix));
	};
	return Object.freeze({
		replicateId,
		ordinal,
		launch(slot: LaunchDimensionSlot, lane = 0, rejectionAttempt = 0): number {
			return fast(
				slot === 'proposal-choice' ? 'proposal' : 'source-sample',
				lane,
				[],
				0,
				launchDimension(slot),
				rejectionAttempt,
			);
		},
		bounce(bounceIndex: number, slot: BounceDimensionSlot, options = {}): number {
			const role: RandomRole =
				options.role ??
				(slot === 'roulette' ? 'roulette' : slot === 'split-branch' ? 'split' : 'bounce');
			return fast(
				role,
				options.lane ?? 0,
				options.splitAncestry ?? [],
				bounceIndex,
				bounceDimension(bounceIndex, slot),
				options.rejectionAttempt ?? 0,
			);
		},
	});
}

/** The reference (validated, fully encoded) draw, kept for differential tests. */
export function referenceDraw(
	plan: SamplingPlan,
	input: Parameters<typeof drawChecked>[1],
): number {
	return drawChecked(plan, input);
}

const isCount = (value: number) => Number.isSafeInteger(value) && value >= 0;
const str = (value: string) => `["str",${JSON.stringify(value)}]`;
const num = (value: number) => `["num",${JSON.stringify(Object.is(value, -0) ? 0 : value)}]`;

/** Hash state over `["arr",[ version, identityVersion, planKey, sourceId, purpose, role,`. */
const ROLE_PREFIXES = new WeakMap<SamplingPlan, Map<string, KeyHashState>>();
function rolePrefix(
	plan: SamplingPlan,
	sourceId: string,
	purpose: string,
	role: RandomRole,
): KeyHashState {
	let byRole = ROLE_PREFIXES.get(plan);
	if (!byRole) {
		byRole = new Map();
		ROLE_PREFIXES.set(plan, byRole);
	}
	const key = `${sourceId}\u0000${purpose}\u0000${role}`;
	let state = byRole.get(key);
	if (!state) {
		// The plan key can be tens of thousands of characters; hash it once for every role.
		const sharedKey = `${sourceId}\u0000${purpose}`;
		let shared = byRole.get(sharedKey);
		if (!shared) {
			shared = feedKeyHash(initialKeyHash(), sharedPrefixText(plan, sourceId, purpose));
			byRole.set(sharedKey, shared);
		}
		state = feedKeyHash(shared, `${str(role)},`);
		byRole.set(key, state);
	}
	return state;
}

const sharedPrefixText = (plan: SamplingPlan, sourceId: string, purpose: string): string =>
	`["arr",[${str('g4-random-coord/v1')},${num(G4_IDENTITY_VERSION)},${str(plan.planKey)},` +
	`${str(sourceId)},${str(purpose)},`;

/** Hash a plan's shared prefix in small steps, so its first root does not pay for it at once. */
export function* primeRandomPrefixSteps(plan: SamplingPlan): Generator<void, void, void> {
	const { sourceId, purpose } = plan.getSpec();
	let byRole = ROLE_PREFIXES.get(plan);
	if (!byRole) {
		byRole = new Map();
		ROLE_PREFIXES.set(plan, byRole);
	}
	const sharedKey = `${sourceId}\u0000${purpose}`;
	if (byRole.has(sharedKey)) return;
	const text = sharedPrefixText(plan, sourceId, purpose);
	let state = initialKeyHash();
	for (let at = 0; at < text.length; at += PLAN_KEY_STEP) {
		yield;
		state = feedKeyHash(state, text.slice(at, at + PLAN_KEY_STEP));
	}
	byRole.set(sharedKey, state);
}

/** `rolePrefix` continued over every field that all ordinals of one sequence share. */
const SEQUENCE_PREFIXES = new WeakMap<SamplingPlan, Map<string, KeyHashState>>();
function sequencePrefix(plan: SamplingPlan, draw: ResolvedDraw, role: RandomRole): KeyHashState {
	let known = SEQUENCE_PREFIXES.get(plan);
	if (!known) {
		known = new Map();
		SEQUENCE_PREFIXES.set(plan, known);
	}
	// A plan fixes the source, purpose and epochs, and one replicate has one randomization.
	const key = `${role}\u0000${draw.replicateId}\u0000${draw.sequenceId}`;
	let state = known.get(key);
	if (!state) {
		state = feedKeyHash(
			rolePrefix(plan, draw.sourceId, draw.purpose, role),
			`${str(draw.designEpoch)},${str(draw.randomizationId)},${str(draw.proposalEpoch)},` +
				`${str(draw.replicateId)},${str(draw.sequenceId)},`,
		);
		known.set(key, state);
	}
	return state;
}
