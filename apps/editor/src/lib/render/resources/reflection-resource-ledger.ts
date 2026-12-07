/**
 * The local-reflection resource ledger.
 *
 * Every GPU target in the LF3 path is registered exactly once and moves through
 * an explicit lifecycle. The ledger is the evidence surface for that lifecycle:
 * an active product, a staging capture/filter, a pooled reusable target, a
 * target waiting for the submitted queue, and a per-face scratch target are
 * counted separately, with a monotone peak of their total bytes.
 */
export type ReflectionResourceKind =
	| 'active'
	| 'staging'
	| 'pooled'
	| 'pending-retirement'
	| 'scratch';

export type ReflectionResourceToken = {
	readonly id: number;
	readonly bytes: number;
	readonly label: string;
	readonly kind: ReflectionResourceKind;
	transition(kind: ReflectionResourceKind): void;
	release(): void;
};

export type ReflectionResourceStats = {
	readonly activeBytes: number;
	readonly stagingBytes: number;
	readonly pooledBytes: number;
	readonly pendingRetirementBytes: number;
	readonly scratchBytes: number;
	readonly activeTargets: number;
	readonly stagingTargets: number;
	readonly pooledTargets: number;
	readonly pendingRetirementTargets: number;
	readonly scratchTargets: number;
	readonly totalBytes: number;
	readonly totalTargets: number;
	readonly peakTotalBytes: number;
	readonly peakTotalTargets: number;
	readonly peakStagingTargets: number;
};

type Entry = {
	readonly bytes: number;
	readonly label: string;
	kind: ReflectionResourceKind;
};

export type ReflectionResourceLedger = ReturnType<typeof createReflectionResourceLedger>;

export function createReflectionResourceLedger() {
	const entries = new Map<number, Entry>();
	let serial = 0;
	let peakTotalBytes = 0;
	let peakTotalTargets = 0;
	let peakStagingTargets = 0;

	function total(): number {
		let bytes = 0;
		for (const entry of entries.values()) bytes += entry.bytes;
		return bytes;
	}

	function stats(): ReflectionResourceStats {
		const byKind: Record<ReflectionResourceKind, { bytes: number; targets: number }> = {
			active: { bytes: 0, targets: 0 },
			staging: { bytes: 0, targets: 0 },
			pooled: { bytes: 0, targets: 0 },
			'pending-retirement': { bytes: 0, targets: 0 },
			scratch: { bytes: 0, targets: 0 },
		};
		for (const entry of entries.values()) {
			byKind[entry.kind].bytes += entry.bytes;
			byKind[entry.kind].targets += 1;
		}
		const totalBytes = total();
		const totalTargets = entries.size;
		const stagingTargets = byKind.staging.targets;
		peakTotalBytes = Math.max(peakTotalBytes, totalBytes);
		peakTotalTargets = Math.max(peakTotalTargets, totalTargets);
		peakStagingTargets = Math.max(peakStagingTargets, stagingTargets);
		return {
			activeBytes: byKind.active.bytes,
			stagingBytes: byKind.staging.bytes,
			pooledBytes: byKind.pooled.bytes,
			pendingRetirementBytes: byKind['pending-retirement'].bytes,
			scratchBytes: byKind.scratch.bytes,
			activeTargets: byKind.active.targets,
			stagingTargets,
			pooledTargets: byKind.pooled.targets,
			pendingRetirementTargets: byKind['pending-retirement'].targets,
			scratchTargets: byKind.scratch.targets,
			totalBytes,
			totalTargets,
			peakTotalBytes,
			peakTotalTargets,
			peakStagingTargets,
		};
	}

	function track(
		bytes: number,
		kind: ReflectionResourceKind,
		label: string,
	): ReflectionResourceToken {
		const id = (serial += 1);
		const entry: Entry = { bytes: Math.max(0, bytes), label, kind };
		entries.set(id, entry);
		let released = false;
		const token: ReflectionResourceToken = {
			id,
			bytes: entry.bytes,
			label,
			get kind() {
				return entry.kind;
			},
			transition(next) {
				if (released) return;
				entry.kind = next;
			},
			release() {
				if (released) return;
				released = true;
				entries.delete(id);
			},
		};
		// Keep the initial call's allocation in the peak even if the resource is
		// reclaimed in the same turn.
		stats();
		return token;
	}

	return { track, stats, total };
}
