/**
 * The Appearance issues drawer's Retry in flight: issue id → the targets still
 * awaiting a fresh terminal draw outcome. The recorded incident stays until
 * that outcome replaces it, so a Retry against still-absent bytes never clears
 * the ledger.
 *
 * An offscreen target may never draw, so progress is bounded: after `windowMs`
 * the Retry action returns and the incident keeps its hatch and its Retry.
 * That is deliberately not an indefinite busy state.
 */
export function createRetryLedger(options: { readonly windowMs?: number } = {}) {
	const windowMs = Math.max(1, options.windowMs ?? 8_000);
	let retrying = $state.raw<ReadonlyMap<string, ReadonlySet<string>>>(new Map());
	const timers = new Map<string, ReturnType<typeof setTimeout>>();
	function clearTimer(issueId: string): void {
		const timer = timers.get(issueId);
		if (timer === undefined) return;
		clearTimeout(timer);
		timers.delete(issueId);
	}
	function drop(issueId: string): void {
		clearTimer(issueId);
		if (!retrying.has(issueId)) return;
		const next = new Map(retrying);
		next.delete(issueId);
		retrying = next;
	}
	return {
		begin(issueId: string, targets: Iterable<string>): void {
			clearTimer(issueId);
			retrying = new Map(retrying).set(issueId, new Set(targets));
			timers.set(
				issueId,
				setTimeout(() => {
					drop(issueId);
				}, windowMs),
			);
		},
		/** One target reported a terminal outcome or was cleared. */
		settle(targetKey: string): void {
			if (![...retrying.values()].some((targets) => targets.has(targetKey))) return;
			const next = new Map<string, ReadonlySet<string>>();
			for (const [id, targets] of retrying) {
				const rest = new Set(targets);
				rest.delete(targetKey);
				if (rest.size > 0) next.set(id, rest);
				else clearTimer(id);
			}
			retrying = next;
		},
		has: (issueId: string): boolean => retrying.has(issueId),
		clear(): void {
			for (const id of [...timers.keys()]) clearTimer(id);
			retrying = new Map();
		},
	};
}
