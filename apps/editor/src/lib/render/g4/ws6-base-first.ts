/**
 * A base that is traced and shown while the whole plan is still being made, and what may follow it.
 *
 * The base is the first roots of every source: they are the same whatever the plan allocates after
 * them. It is committed before the first root is drawn, and it is given nothing of what it sees. The
 * whole plan is taken as its extension only where it says all that the base committed to, and appends
 * whole turns of roots. Whatever cannot be shown to hold keeps the sealed route, where the whole plan
 * stands before the first root.
 *
 * The gathered light is no part of the commitment: the base gathers all of it, and nothing is ever
 * added to it or taken from it.
 */
import type { Ws6ProductionPlan } from './ws6-allocation';
import {
	commitWs6Base,
	extendWs6Base,
	ws6ExtensionIssues,
	type Ws6BaseCommitment,
	type Ws6DesignInput,
} from './ws6-plan-commitment';

export type Ws6BaseTerms = {
	/** Names the cells that the light is counted on. */
	readonly support: string;
	/** Names the pilots that the design was made from; production never draws from their streams. */
	readonly pilots: string;
	/** Of the production, where the plan aims no source. */
	readonly stream: string;
	/** Most roots that a source may have over all replicates. */
	readonly mostRoots: number;
};

const streamOf = (plan: Ws6ProductionPlan, terms: Ws6BaseTerms): string =>
	plan.sources.find((source) => source.aims)?.aims?.stream ?? terms.stream;
const designedFrom = (terms: Ws6BaseTerms): Ws6DesignInput[] => [
	{ role: 'pilot', name: terms.pilots },
	{ role: 'budget', name: `most-roots:${terms.mostRoots}` },
];

export type Ws6CommittedBase =
	| {
			readonly ok: true;
			readonly base: Ws6BaseCommitment;
			/** Why a whole plan may not follow this base; none where it may. */
			extensionIssues(plan: Ws6ProductionPlan): string[];
	  }
	| { readonly ok: false; readonly issues: string[] };

/** Commits the base that `look` traces. */
export function commitWs6BaseOfLook(
	look: Ws6ProductionPlan,
	terms: Ws6BaseTerms,
): Ws6CommittedBase {
	const committed = commitWs6Base({
		look,
		stream: streamOf(look, terms),
		census: look.sources.map(({ sourceId }) => sourceId),
		mostRoots: () => terms.mostRoots,
		support: terms.support,
		gather: null,
		designedFrom: designedFrom(terms),
	});
	if (!committed.ok) return committed;
	const { base } = committed;
	return {
		ok: true,
		base,
		extensionIssues(plan) {
			const extended = extendWs6Base(base, {
				plan,
				stream: streamOf(plan, terms),
				support: terms.support,
				gather: null,
				designedFrom: designedFrom(terms),
			});
			return extended.ok ? ws6ExtensionIssues(base, extended.extension) : extended.issues;
		},
	};
}
