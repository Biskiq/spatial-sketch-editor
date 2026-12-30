/**
 * The photon kernel's count of the roots that lit each goal. Its table and its counts lie behind the
 * meta of the replicates, in the same buffer: the kernel has no binding left for one of its own.
 * `scored-counts.ts` makes the table and counts the same way on the CPU.
 */

/** A lit receiver in a root note: its cell, and above it the channels that the root brought it. */
export const NOTE_LEAF_BITS = 28;
export const NOTE_LEAF_MASK = 2 ** NOTE_LEAF_BITS - 1;

export const SCORED_COUNTS_WGSL = /* wgsl */ `
/** Distinct receivers of one root, and the channels that it brought each. */
var<private> litLeaf: array<u32, MAX_DEPS>;
var<private> litMask: array<u32, MAX_DEPS>;

/** Where the goals of one channel of a cell begin and end in the list. */
fn scoredSpan(leaf: u32, channel: u32) -> vec2u {
	let at = u.scoredAt + 3u * leaf + channel;
	return vec2u(atomicLoad(&metaOut[at]), atomicLoad(&metaOut[at + 1u]));
}
/** The goals of a span are in rising order. */
fn scoredHas(leaf: u32, channel: u32, goal: u32) -> bool {
	var span = scoredSpan(leaf, channel);
	while (span.x < span.y) {
		let mid = (span.x + span.y) >> 1u;
		let found = atomicLoad(&metaOut[u.scoredList + mid]);
		if (found == goal) { return true; }
		if (found < goal) { span.x = mid + 1u; } else { span.y = mid; }
	}
	return false;
}
/** Counts the root once for every goal that any of its \`n\` lit cells belongs to. */
fn countScoredRoot(n: u32) {
	for (var i = 0u; i < n; i++) {
		for (var c = 0u; c < 3u; c++) {
			if (((litMask[i] >> c) & 1u) == 0u) { continue; }
			let span = scoredSpan(litLeaf[i], c);
			for (var e = span.x; e < span.y; e++) {
				let goal = atomicLoad(&metaOut[u.scoredList + e]);
				var before = false;
				for (var j = 0u; j < i && !before; j++) {
					before = ((litMask[j] >> c) & 1u) != 0u && scoredHas(litLeaf[j], c, goal);
				}
				if (!before) {
					atomicAdd(&metaOut[u.scoredCounts + u.replicateIdx * u.scoredGoals + goal], 1u);
				}
			}
		}
	}
}
`;
