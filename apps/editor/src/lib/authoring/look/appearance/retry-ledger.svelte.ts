/**
 * The Appearance issues drawer's Retry in flight: issue id → the targets still
 * awaiting a fresh terminal draw outcome. The recorded incident stays until
 * that outcome replaces it, so a Retry against still-absent bytes never clears
 * the ledger.
 */
export function createRetryLedger() {
	let retrying = $state.raw<ReadonlyMap<string, ReadonlySet<string>>>(new Map());
	return {
		begin(issueId: string, targets: Iterable<string>): void {
			retrying = new Map(retrying).set(issueId, new Set(targets));
		},
		/** One target reported a terminal outcome or was cleared. */
		settle(targetKey: string): void {
			if (![...retrying.values()].some((targets) => targets.has(targetKey))) return;
			const next = new Map<string, ReadonlySet<string>>();
			for (const [id, targets] of retrying) {
				const rest = new Set(targets);
				rest.delete(targetKey);
				if (rest.size > 0) next.set(id, rest);
			}
			retrying = next;
		},
		has: (issueId: string): boolean => retrying.has(issueId),
		clear(): void {
			retrying = new Map();
		},
	};
}
