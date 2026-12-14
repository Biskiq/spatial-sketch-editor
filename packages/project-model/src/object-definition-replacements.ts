/**
 * S2 · explicit make-independent replacement records.
 *
 * An owner may record that a fresh member carries an old member's content
 * forward. The record is a witness, never an inference: both sides must agree
 * with it, and an ambiguous record is refused and reported, never silently
 * resolved to one of its candidates.
 *
 * The relation itself lives in `object-definition-correspondence.ts`; this
 * module only decides which records apply, so the relation stays one screen.
 */

export type ObjectDefinitionReplacement = {
	/** The member that stopped being drawn. */
	readonly fromMemberId: string;
	/** The fresh member that carries its content forward. */
	readonly toMemberId: string;
};

export type ObjectDefinitionReplacementRefusal =
	| 'self'
	| 'duplicate-predecessor'
	| 'successor-claimed'
	| 'predecessor-not-drawn'
	| 'predecessor-still-drawn'
	| 'successor-not-new';

/** An explicit replacement record the relation refused, and why. */
export type ObjectDefinitionIgnoredReplacement = {
	readonly fromMemberId: string;
	readonly toMemberId: string;
	readonly reason: ObjectDefinitionReplacementRefusal;
};

/** The member facts a replacement record must agree with. */
type ReplacementFacts = ReadonlyMap<string, { readonly suppressed: boolean }>;

export type ResolvedReplacements = {
	/** The accepted predecessor → successor pairs. */
	readonly byFrom: ReadonlyMap<string, string>;
	/** Every refused record, with its reason. */
	readonly ignored: readonly ObjectDefinitionIgnoredReplacement[];
};

/**
 * Accept only one-to-one births: the predecessor was drawn before and is
 * suppressed or gone now, the successor is newly created and drawn now, no two
 * predecessors claim one successor, and one predecessor never names two
 * successors. A one-to-many claim refuses every record for that predecessor, so
 * neither candidate is picked silently.
 */
export function resolveReplacementRecords(
	before: ReplacementFacts,
	after: ReplacementFacts,
	replacements: readonly ObjectDefinitionReplacement[] | undefined,
): ResolvedReplacements {
	const fromCounts = new Map<string, number>();
	for (const replacement of replacements ?? []) {
		fromCounts.set(replacement.fromMemberId, (fromCounts.get(replacement.fromMemberId) ?? 0) + 1);
	}
	const byFrom = new Map<string, string>();
	const claimedSuccessors = new Set<string>();
	const ignored: ObjectDefinitionIgnoredReplacement[] = [];
	for (const replacement of replacements ?? []) {
		const from = replacement.fromMemberId;
		const to = replacement.toMemberId;
		const refuse = (reason: ObjectDefinitionReplacementRefusal) => {
			ignored.push({ fromMemberId: from, toMemberId: to, reason });
		};
		if (from === to) {
			refuse('self');
			continue;
		}
		if ((fromCounts.get(from) ?? 0) > 1) {
			refuse('duplicate-predecessor');
			continue;
		}
		if (claimedSuccessors.has(to)) {
			refuse('successor-claimed');
			continue;
		}
		const fromBefore = before.get(from);
		const fromAfter = after.get(from);
		const toBefore = before.get(to);
		const toAfter = after.get(to);
		if (fromBefore === undefined || fromBefore.suppressed) {
			refuse('predecessor-not-drawn');
			continue;
		}
		if (fromAfter !== undefined && !fromAfter.suppressed) {
			refuse('predecessor-still-drawn');
			continue;
		}
		if (toAfter === undefined || toAfter.suppressed || toBefore !== undefined) {
			refuse('successor-not-new');
			continue;
		}
		byFrom.set(from, to);
		claimedSuccessors.add(to);
	}
	return { byFrom, ignored };
}
