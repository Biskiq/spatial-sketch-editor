/**
 * Surface lineage producers: Join, Round repack and Room reconciliation.
 *
 * These map authored identities across one topology operation. They live beside
 * the identity vocabulary rather than inside it so the identity module stays a
 * single lookup/refusal contract.
 */
import type {
	LayoutSourceChartShift,
	LayoutSurfaceLineage,
	LayoutSurfaceLineageEntry,
	LayoutSurfaceRef,
	LayoutWallSide,
	LayoutWallSideSurfaceRef,
} from './surface-reference';

function wallSideRef(wallId: string, side: LayoutWallSide): LayoutWallSideSurfaceRef {
	return { kind: 'wall-side', wallId, side };
}

function oppositeWallSide(side: LayoutWallSide): LayoutWallSide {
	return side === 'left' ? 'right' : 'left';
}

/**
 * Join lineage applies each source Wall's orientation mapping before ordering
 * the survivor's Finish ahead of the absorbed Wall's Finish.
 *
 * The joined Wall's chainage starts at the survivor's far end. A forward
 * survivor therefore keeps origin 0; a forward absorbed Wall starts at the
 * Junction, `survivorLengthMeters` along the target. Those are source-specific
 * relations, so one shared `chartShift` cannot represent a Join.
 */
export function joinWallSurfaceLineage(input: {
	readonly survivorWallId: string;
	readonly absorbedWallId: string;
	readonly survivorForward: boolean;
	readonly absorbedForward: boolean;
	/** Canonical arc length of the survivor's source Wall. */
	readonly survivorLengthMeters?: number;
}): LayoutSurfaceLineage {
	return (['left', 'right'] as const).map((side) => {
		const survivor = wallSideRef(
			input.survivorWallId,
			input.survivorForward ? side : oppositeWallSide(side),
		);
		const absorbed = wallSideRef(
			input.absorbedWallId,
			input.absorbedForward ? side : oppositeWallSide(side),
		);
		const reversedSources = [
			...(!input.survivorForward ? [survivor] : []),
			...(!input.absorbedForward ? [absorbed] : []),
		];
		const sourceChartShifts: LayoutSourceChartShift[] = [];
		if (input.survivorForward) {
			sourceChartShifts.push({ source: survivor, chartShift: [0, 0] });
		}
		if (
			input.absorbedForward &&
			input.survivorLengthMeters !== undefined &&
			Number.isFinite(input.survivorLengthMeters) &&
			input.survivorLengthMeters > 0
		) {
			sourceChartShifts.push({
				source: absorbed,
				chartShift: [-input.survivorLengthMeters, 0],
			});
		}
		return {
			to: wallSideRef(input.survivorWallId, side),
			from: [survivor, absorbed],
			...(sourceChartShifts.length === 0 ? {} : { sourceChartShifts }),
			...(reversedSources.length === 0 ? {} : { reversedSources }),
		};
	});
}

/**
 * Repack lineage maps every oriented arc of a Round ring onto the canonical
 * CCW closed Wall, keeping the seam-side survivor first (Q17) and flipping
 * `left`/`right` on any member traversed in `reverse`.
 */
export function repackWallSurfaceLineage(input: {
	readonly survivorWallId: string;
	readonly members: readonly {
		readonly wallId: string;
		readonly direction: 'forward' | 'reverse';
	}[];
}): LayoutSurfaceLineage {
	const ordered = [
		...input.members.filter((member) => member.wallId === input.survivorWallId),
		...input.members.filter((member) => member.wallId !== input.survivorWallId),
	];
	return (['left', 'right'] as const).map((side) => {
		const from = ordered.map((member) =>
			wallSideRef(member.wallId, member.direction === 'forward' ? side : oppositeWallSide(side)),
		);
		const reversedSources = ordered.flatMap((member, index) =>
			member.direction === 'reverse' ? [from[index]!] : [],
		);
		return {
			to: wallSideRef(input.survivorWallId, side),
			from,
			...(reversedSources.length === 0 ? {} : { reversedSources }),
		};
	});
}

/** Convert Room reconciliation correspondence into deterministic plane lineage. */
export function roomSurfaceLineage(
	records: readonly {
		readonly roomId: string;
		readonly predecessorRoomIds: readonly string[];
		readonly kind: 'preserved' | 'split-survivor' | 'merge-survivor' | 'created';
	}[],
): LayoutSurfaceLineage {
	const result: LayoutSurfaceLineageEntry[] = [];
	for (const record of records) {
		const sources =
			record.kind === 'merge-survivor'
				? [record.roomId, ...record.predecessorRoomIds.filter((id) => id !== record.roomId)]
				: (record.kind === 'created' || record.kind === 'split-survivor') &&
						record.predecessorRoomIds.length === 1
					? [...record.predecessorRoomIds]
					: [];
		if (sources.length === 0) continue;
		for (const makeRef of [
			(roomId: string): LayoutSurfaceRef => ({ kind: 'room-floor', roomId }),
			(roomId: string): LayoutSurfaceRef => ({ kind: 'room-lid', roomId }),
		]) {
			result.push({ to: makeRef(record.roomId), from: sources.map(makeRef) });
		}
	}
	return result;
}
