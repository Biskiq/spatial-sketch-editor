/**
 * G4 · CP3C.2 D5 what it takes to call a region dark.
 *
 * An objective without a target and without spread says only that no path was seen there. It is met
 * when every source that shines is proven to send nothing to its own leaves. Light seen elsewhere,
 * a small bound, or a proof for some of the sources leaves it `limited`. A source that is switched
 * off needs no proof.
 */
export type Ws6DarkProof = {
	readonly sourceId: string;
	/** The geometric or physical rule that shows it, never a count of paths. */
	readonly rule: string;
	/** Most light that the rule allows on the leaves of the objective. Only zero proves it dark. */
	readonly bound: number;
};

/** Proofs by stable objective ID. */
export type Ws6DarkProofs = ReadonlyMap<string, readonly Ws6DarkProof[]>;

export function ws6ProvenDark(
	objectiveId: string,
	sourceIds: readonly string[],
	gains: Readonly<Record<string, number>>,
	proofs?: Ws6DarkProofs,
): boolean {
	if (sourceIds.length === 0) return false;
	const own = proofs?.get(objectiveId) ?? [];
	return sourceIds.every(
		(sourceId) =>
			gains[sourceId] === 0 ||
			own.some((proof) => proof.sourceId === sourceId && proof.rule !== '' && proof.bound === 0),
	);
}
