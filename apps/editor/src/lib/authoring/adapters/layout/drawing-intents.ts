import type { LayoutVec2 } from '@portfolio/layout-core/geometry';
import {
	layoutIdCaptureInput,
	layoutWorkingLevelInput,
	type LayoutIdCapture,
} from '@portfolio/layout-core/plan';
import type { WallChainArc } from '@portfolio/layout-core/wall';
import type { AuthoringIntent } from '@portfolio/project-model/f4';

import { layoutSubjectReference } from './precision';

export const LAYOUT_WALL_CHAIN_COMMIT_KIND = 'layout-wall-chain-commit';
export const LAYOUT_WALL_DELETE_KIND = 'layout-wall-delete';

/** One draft vertex as the intent carries it: exact coordinates, no display units. */
export type WallChainCommitPoint = LayoutVec2;

export type WallChainCommitPayload = {
	readonly points: readonly WallChainCommitPoint[];
	readonly close: boolean;
	readonly junctionSnaps: readonly { readonly pointIndex: number; readonly junctionId: string }[];
	readonly hostSnaps: readonly { readonly pointIndex: number; readonly wallId: string }[];
	/** `null` when the chain uses the canonical authoring default. */
	readonly thickness: number | null;
	/** `null` when the chain resolves the birth height canonically. */
	readonly height: number | null;
	/** The working horizon at commit; absent on a pre-ML11b payload means base 0. */
	readonly baseOffset?: number;
	/** Headroom below the next Level, replayed only when `height` is null. */
	readonly maxHeight?: number;
	/**
	 * A3 — the one drawn Arc leg, or `null`/absent for a straight chain. The
	 * payload stays the same operation: one chain, one candidate, one history entry.
	 */
	readonly arc?: WallChainArc | null;
};

/** The F.4 intent for one chain commit, with its captured identity and level. */
export function wallChainCommitIntent(input: {
	readonly payload: WallChainCommitPayload;
	readonly capture: LayoutIdCapture;
	readonly operationId: string;
	readonly projectId: string;
	readonly revisionId: string;
	readonly contentRevision: string;
	readonly levelId: string;
}): AuthoringIntent {
	return {
		version: 1,
		kind: LAYOUT_WALL_CHAIN_COMMIT_KIND,
		operationId: input.operationId,
		expectedRevision: { projectId: input.projectId, revisionId: input.revisionId },
		targets: [],
		payload: {
			points: input.payload.points.map((point) => [point[0], point[1]]),
			close: input.payload.close,
			junctionSnaps: input.payload.junctionSnaps.map((snap) => ({
				pointIndex: snap.pointIndex,
				junctionId: snap.junctionId,
			})),
			hostSnaps: input.payload.hostSnaps.map((snap) => ({
				pointIndex: snap.pointIndex,
				wallId: snap.wallId,
			})),
			thickness: input.payload.thickness,
			height: input.payload.height,
			...(input.payload.baseOffset === undefined ? {} : { baseOffset: input.payload.baseOffset }),
			...(input.payload.maxHeight === undefined ? {} : { maxHeight: input.payload.maxHeight }),
			...(input.payload.arc === null || input.payload.arc === undefined
				? {}
				: {
						arc: {
							pointIndex: input.payload.arc.pointIndex,
							apex: [input.payload.arc.apex[0], input.payload.arc.apex[1]],
						},
					}),
		},
		// The capture and the working level are the **canonical** captured inputs, not a
		// phase-local encoding: the planner reads them through the same readers every
		// other Layout operation uses, so a replay reproduces the same ids.
		capturedInputs: [layoutWorkingLevelInput(input.levelId), layoutIdCaptureInput(input.capture)],
		allocatedIds: [],
	};
}

/** The F.4 intent for one Wall deletion, addressed at the Wall it deletes. */
export function wallDeleteIntent(input: {
	readonly wallId: string;
	readonly capture: LayoutIdCapture;
	readonly operationId: string;
	readonly projectId: string;
	readonly revisionId: string;
	readonly contentRevision: string;
	readonly levelId: string;
}): AuthoringIntent {
	return {
		version: 1,
		kind: LAYOUT_WALL_DELETE_KIND,
		operationId: input.operationId,
		expectedRevision: { projectId: input.projectId, revisionId: input.revisionId },
		targets: [
			layoutSubjectReference({
				kind: 'wall',
				id: input.wallId,
				contentRevision: input.contentRevision,
				levelId: input.levelId,
			}),
		],
		payload: { wallId: input.wallId },
		capturedInputs: [layoutWorkingLevelInput(input.levelId), layoutIdCaptureInput(input.capture)],
		allocatedIds: [],
	};
}
