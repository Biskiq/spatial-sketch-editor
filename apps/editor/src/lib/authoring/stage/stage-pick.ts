import type {
	StageAdapterBinding,
	StageAdapterContext,
	StageDomainPick,
	StagePickQuery,
} from './facade/adapter-contract';

/** A binding supplies exactly one winner, after applying its own policy. */
export type StagePickProvider = {
	readonly adapterId: string;
	readonly binding: StageAdapterBinding;
};

export type StagePickWinner = { readonly adapterId: string; readonly pick: StageDomainPick };

/** Arbitrate only between domain winners; the mark host owns the mark tier. */
export function resolveStagePick(
	query: StagePickQuery,
	providers: readonly StagePickProvider[],
	context: StageAdapterContext,
	reading: 'plan' | '3d',
	toolOwner: string | null = null,
	/** A presented Section's opaque sheet depth; farther winners cannot win (B.9). */
	occluderDepthMeters: number | null = null,
): StagePickWinner | null {
	const winners: StagePickWinner[] = [];
	for (const { adapterId, binding } of providers) {
		if (query.purpose === 'tool') {
			if (query.tool === null) continue;
			if (query.tool.scope === 'domain' && adapterId !== toolOwner) continue;
			if (query.tool.scope === 'host' && !binding.hostTools?.includes(query.tool.kind)) continue;
		}
		const pick = binding.pick?.(query, context);
		// Object Studio's scope is applied by each domain to its own candidates, so
		// arbitration here sees only reachable winners and stays exactly as it was.
		if (pick != null) winners.push({ adapterId, pick });
	}
	if (winners.length === 0) return null;
	// The vellum is opaque: a press on it cannot reach a body behind it. Winners
	// on the sheet or in front have a finite depth at or below the sheet's.
	const visible =
		reading === '3d' && occluderDepthMeters !== null
			? winners.filter(
					({ pick }) =>
						pick.depthMeters === null ||
						!Number.isFinite(pick.depthMeters) ||
						pick.depthMeters <= occluderDepthMeters + 0.001,
				)
			: winners;
	// Determine the spatial front first, then apply the tie policy. This avoids
	// order-dependent comparisons when several 3D depths lie within one millimetre.
	const finiteDepth = (depth: number | null): depth is number =>
		depth !== null && Number.isFinite(depth) && depth >= 0;
	const depthWinners =
		reading === '3d' ? visible.filter(({ pick }) => finiteDepth(pick.depthMeters)) : visible;
	const ranked = depthWinners.length > 0 ? depthWinners : visible;
	const spatial =
		reading === 'plan'
			? Math.max(...ranked.map(({ pick }) => pick.planLayer ?? -Infinity))
			: Math.min(
					...ranked.map(({ pick }) =>
						finiteDepth(pick.depthMeters) ? pick.depthMeters : Infinity,
					),
				);
	const tied = ranked.filter(({ pick }) =>
		reading === 'plan'
			? (pick.planLayer ?? -Infinity) === spatial
			: spatial === Infinity ||
				(finiteDepth(pick.depthMeters) && pick.depthMeters <= spatial + 0.001),
	);
	tied.sort(
		(a, b) =>
			a.pick.cssDistance - b.pick.cssDistance ||
			(a.adapterId < b.adapterId ? -1 : a.adapterId > b.adapterId ? 1 : 0),
	);
	return tied[0] ?? null;
}
