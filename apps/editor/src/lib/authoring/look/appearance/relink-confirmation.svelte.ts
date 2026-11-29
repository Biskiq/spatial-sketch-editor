/**
 * Relink does not resolve an incident by acknowledging the byte swap. The
 * incident stays open until every affected target reports a current successful
 * terminal draw that actually samples the repaired pin. This ledger owns that
 * wait so a failed, budgeted or unrelated newer draw cannot silently turn a
 * Relink into a "Repaired" entry. A target whose binding changed or was removed
 * is dropped rather than confirmed by that newer look.
 */
import type { MapRole } from '@portfolio/project-model/materials';
import type { FinishKey } from '@portfolio/project-model/scene-planning';
import type { FinishTargetOutcomeState } from '$lib/render/resources/finish-outcome-sink';
import type { AppearanceIssueAssociation } from '../appearance-issues.svelte';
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
	readonly associations: readonly AppearanceIssueAssociation[];
};

type Pending = {
	readonly issue: RelinkIssue;
	readonly targets: Set<string>;
	readonly floor: number;
	confirmed: boolean;
	changed: boolean;
};

type Settlement = {
	readonly requestGeneration: number;
	readonly state: FinishTargetOutcomeState;
	readonly sampledPins: readonly string[];
	/** The target still names the incident's binding in the accepted Scene. */
	readonly stillBound: (issue: RelinkIssue) => boolean;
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

	function finish(id: string, entry: Pending, confirmed: RelinkIssue[]): void {
		pending.delete(id);
		setConfirming(id, false);
		// A target that was replaced or removed while the ledger waited means
		// this incident was not wholly repaired; never record a partial success.
		if (entry.confirmed && !entry.changed) confirmed.push(entry.issue);
	}

	return {
		/** Begin waiting after the repaired bytes have been acknowledged. */
		begin(issue: RelinkIssue, targets: Iterable<string>, floor: number): void {
			clearTimer(issue.id);
			pending.set(issue.id, {
				issue,
				targets: new Set(targets),
				floor,
				confirmed: false,
				changed: false,
			});
			setConfirming(issue.id, true);
		},
		/**
		 * Drop targets whose current binding no longer names the repaired pin.
		 * A removed or replaced target does not need a draw to stop waiting.
		 */
		reconcile(stillBound: (issue: RelinkIssue, targetKey: string) => boolean): void {
			for (const [id, entry] of pending) {
				for (const targetKey of [...entry.targets]) {
					if (stillBound(entry.issue, targetKey)) continue;
					entry.targets.delete(targetKey);
					entry.changed = true;
				}
				if (entry.targets.size === 0) finish(id, entry, []);
			}
		},
		/**
		 * One target's terminal outcome. Confirmation requires the repaired pin
		 * itself to have been sampled by a draw newer than the relink request.
		 * Returns the incidents whose every remaining affected target confirmed.
		 */
		settle(targetKey: string, outcome: Settlement): readonly RelinkIssue[] {
			const confirmed: RelinkIssue[] = [];
			for (const [id, entry] of pending) {
				if (!entry.targets.has(targetKey)) continue;
				if (!outcome.stillBound(entry.issue)) {
					entry.targets.delete(targetKey);
					entry.changed = true;
				} else if (outcome.state === 'ready') {
					if (outcome.requestGeneration <= entry.floor) continue;
					if (entry.issue.pin === null || !outcome.sampledPins.includes(entry.issue.pin)) continue;
					entry.targets.delete(targetKey);
					entry.confirmed = true;
				}
				if (entry.targets.size === 0) finish(id, entry, confirmed);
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
