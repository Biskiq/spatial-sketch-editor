/**
 * The Layout selection reference for a picked Plan source (ML8).
 *
 * Kept apart from `semantic-selection` so that the facade's shared selection
 * helper stays free of source reads: naming a subject's Level reads the
 * accepted Layout document.
 */
import type { SemanticReference } from '@portfolio/project-model/references';
import type { PlanSourceRef } from '@portfolio/layout-core/world';
import type { UnitDomain } from '@portfolio/project-model/units';
import type { StageReadSnapshot } from './accepted-read';
import { stageLayout } from './unit-stage-source';
import { layoutOwnerLevel } from './layout-level-ownership';

const layoutUnitDomain: UnitDomain = 'layout';

/** Explicit Layout convenience conversion; no Scene identity is forced into a PlanSourceRef. */
export function layoutSelectionReference(
	ref: PlanSourceRef,
	snapshot: StageReadSnapshot,
): SemanticReference {
	return {
		version: 1,
		domain: 'layout',
		subject: { kind: ref.sourceKind === 'room-floor' ? 'room' : ref.sourceKind, id: ref.sourceId },
		revision: {
			kind: 'exact',
			contentRevision:
				(snapshot.domain.unitRevisions as Record<string, string>)[layoutUnitDomain] ??
				snapshot.sourceContentId,
		},
		instancePath: [],
		// The subject's own authored Level, not the compiled floor list or the first
		// Level: a Wall on an upper storey resolves only against that storey.
		location: {
			kind: 'layout-location',
			levelId: layoutSubjectLevel(ref, snapshot) ?? snapshot.domain.layoutLevelId,
			structureInstancePath: [],
		},
		componentId:
			ref.sourceKind !== 'region' && ref.subRef?.kind === 'component'
				? ref.subRef.componentId
				: null,
		capabilityId: null,
	};
}

/** The authored Level a picked Layout source lives on (§ ML8 ownership). */
function layoutSubjectLevel(ref: PlanSourceRef, snapshot: StageReadSnapshot): string | undefined {
	return layoutOwnerLevel(
		stageLayout(snapshot),
		ref.sourceKind === 'room-floor' ? 'room' : ref.sourceKind,
		ref.sourceId,
	);
}
