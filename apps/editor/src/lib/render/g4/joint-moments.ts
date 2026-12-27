/**
 * G4 · the mean of a part of a light, and how sure it is, from what its replicates add up to.
 *
 * A replicate's light on all receivers is one number a channel, so cells and domains are added within
 * each replicate first. Their covariance is then in the spread of the replicates and needs no terms of
 * its own. Photons, gathered light and planar words draw apart from one another, so whole covariances
 * of these add; those of domains of one of them never do.
 */
export type JointMoment = {
	readonly flux: readonly [number, number, number];
	/** Of the mean; `null` with fewer than two replicates. */
	readonly covariance: number[][] | null;
};

/** `[replicate][channel]` of a light in three channels, each already over its roots. */
export function jointMomentOf(perReplicate: ArrayLike<number>, replicates: number): JointMoment {
	if (replicates < 1 || perReplicate.length !== replicates * 3)
		throw new Error('joint-moment-shape');
	const flux: [number, number, number] = [0, 0, 0];
	for (let r = 0; r < replicates; r++)
		for (let c = 0; c < 3; c++) flux[c]! += perReplicate[r * 3 + c]! / replicates;
	if (replicates < 2) return { flux, covariance: null };
	const covariance = flux.map((a, c) =>
		flux.map((b, d) => {
			let sum = 0;
			for (let r = 0; r < replicates; r++)
				sum += (perReplicate[r * 3 + c]! - a) * (perReplicate[r * 3 + d]! - b);
			return sum / (replicates * (replicates - 1));
		}),
	);
	return { flux, covariance };
}

/** The same of sums `[replicate][leaf][channel]` over all leaves. */
export function jointMomentOfLeaves(source: {
	readonly roots: readonly number[];
	readonly dimension: number;
	readonly sums: ArrayLike<number>;
}): JointMoment | null {
	const { roots, dimension, sums } = source;
	const replicates = roots.length;
	if (replicates === 0 || dimension !== 3 || roots.some((count) => !(count > 0))) return null;
	const stride = sums.length / replicates;
	const totals = new Float64Array(replicates * 3);
	for (let r = 0; r < replicates; r++) {
		for (let i = 0; i < stride; i++) totals[r * 3 + (i % 3)]! += sums[r * stride + i]!;
		for (let c = 0; c < 3; c++) totals[r * 3 + c]! /= roots[r]!;
	}
	return jointMomentOf(totals, replicates);
}
