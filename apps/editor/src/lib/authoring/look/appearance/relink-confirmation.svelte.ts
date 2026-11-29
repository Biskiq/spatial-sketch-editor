/**
 * Relink does not resolve an incident by acknowledging the byte swap. The
 * incident stays open until every affected target reports a current successful
 * terminal draw for the repaired pin. This ledger owns that wait so a failed
 * or budgeted draw cannot silently turn a relink into a "Repaired" entry.
 */
import type { MapRole } from '@portfolio/project-model/materials';
import type { FinishKey } from '@portfolio/project-model/scene-planning';
import type { AppearanceIssueCode } from './issue-copy';

export type RelinkIssue = {
	readonly id: string;
	readonly finishKey: FinishKey;
	readonly finishName: string;
	readonly finishKeys: readonly FinishKey[];
	readonly finishNames: readonly string[];
	readonly code: AppearanceIssueCode;
	readonly role: MapRole | null;
	readonly roles: readonly MapRole[];
	readonly assetId: string | null;
	readonly pin: string | null;
};

type Pending = {
	readonly issue: RelinkIssue;
	readonly targets: Set<string>;
	readonly floor: number;
};

export function createRelinkConfirmation(options: { readonly windowMs?: number } = {}) {
	const windowMs = Math.max(1, options.windowMs ?? 8_000);
	const pending = new Map<string, Pending>();
	let confirming = $state.raw<ReadonlySet<string>>(new Set());
	const timers = new Map<string, ReturnType<typeof setTimeout>>();

	function clearTimer(id: string): void {
		const timer = timers.get(id);
		if (timer === undefined) return;
		clearTimeout(timer);
		timers.delete(id);
	}

	function setConfirming(id: string, on: boolean): void {
		clearTimer(id);
		if (on) {
			confirming = new Set(confirming).add(id);
			timers.set(
				id,
				setTimeout(() => {
					const next = new Set(confirming);
					next.delete(id);
					confirming = next;
					timers.delete(id);
				}, windowMs),
			);
			return;
		}
		if (!confirming.has(id)) return;
		const next = new Set(confirming);
		next.delete(id);
		confirming = next;
	}

	return {
		/** Begin waiting after the repaired bytes have been acknowledged. */
		begin(issue: RelinkIssue, targets: Iterable<string>, floor: number): void {
			clearTimer(issue.id);
			pending.set(issue.id, { issue, targets: new Set(targets), floor });
			setConfirming(issue.id, true);
		},
		/**
		 * A target reported a current successful draw. Returns the incidents
		 * whose every affected target has now confirmed, so the caller can add
		 * the single Repaired entry.
		 */
		settle(targetKey: string, requestGeneration: number): readonly RelinkIssue[] {
			const confirmed: RelinkIssue[] = [];
			for (const [id, entry] of pending) {
				if (requestGeneration <= entry.floor) continue;
				if (!entry.targets.delete(targetKey)) continue;
				if (entry.targets.size > 0) continue;
				pending.delete(id);
				setConfirming(id, false);
				confirmed.push(entry.issue);
			}
			return confirmed;
		},
		/** A failed or budgeted draw is not confirmation; release the busy label. */
		pause(targetKey: string): void {
			for (const [id, entry] of pending) {
				if (entry.targets.has(targetKey)) setConfirming(id, false);
			}
		},
		has: (id: string): boolean => confirming.has(id),
		clear(): void {
			for (const id of [...timers.keys()]) clearTimer(id);
			pending.clear();
			confirming = new Set();
		},
	};
}
