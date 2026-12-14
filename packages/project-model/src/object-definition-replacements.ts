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
 * successors. Contention is refused for every claimant, so neither candidate is
 * picked silently and no record wins by its position in the list.
 */
export function resolveReplacementRecords(
	before: ReplacementFacts,
	after: ReplacementFacts,
	replacements: readonly ObjectDefinitionReplacement[] | undefined,
): ResolvedReplacements {
	const records = replacements ?? [];
	const fromCounts = new Map<string, number>();
	for (const replacement of records) {
		fromCounts.set(replacement.fromMemberId, (fromCounts.get(replacement.fromMemberId) ?? 0) + 1);
	}

	// First pass: every reason a single record can show alone. Contention for one
	// successor is decided afterwards, so an earlier record cannot claim it first.
	const voids = records.map((replacement): ObjectDefinitionReplacementRefusal | null => {
		const from = replacement.fromMemberId;
		const to = replacement.toMemberId;
		if (from === to) return 'self';
		if ((fromCounts.get(from) ?? 0) > 1) return 'duplicate-predecessor';
		const fromBefore = before.get(from);
		const fromAfter = after.get(from);
		const toBefore = before.get(to);
		const toAfter = after.get(to);
		if (fromBefore === undefined || fromBefore.suppressed) return 'predecessor-not-drawn';
		if (fromAfter !== undefined && !fromAfter.suppressed) return 'predecessor-still-drawn';
		if (toAfter === undefined || toAfter.suppressed || toBefore !== undefined) {
			return 'successor-not-new';
		}
		return null;
	});

	// Second pass: a successor claimed by more than one otherwise-valid record is
	// refused for all of them. A record that already failed above does not count
	// as a claim, so a broken record cannot veto a sound one.
	const claims = new Map<string, number>();
	for (const [index, replacement] of records.entries()) {
		if (voids[index] != null) continue;
		claims.set(replacement.toMemberId, (claims.get(replacement.toMemberId) ?? 0) + 1);
	}

	const byFrom = new Map<string, string>();
	const ignored: ObjectDefinitionIgnoredReplacement[] = [];
	for (const [index, replacement] of records.entries()) {
		const from = replacement.fromMemberId;
		const to = replacement.toMemberId;
		const reason = voids[index] ?? ((claims.get(to) ?? 0) > 1 ? 'successor-claimed' : null);
		if (reason !== null) {
			ignored.push({ fromMemberId: from, toMemberId: to, reason });
			continue;
		}
		byFrom.set(from, to);
	}
	return { byFrom, ignored };
}
