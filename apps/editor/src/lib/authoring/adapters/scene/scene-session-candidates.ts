import {
	evaluateObjectDefinition,
	type SceneSupportChoice,
} from '@portfolio/project-model/scene-planning';
import {
	nativePlacementContactMinY,
	type NativePlacementPrimitive,
} from '../../scene/object-definition-policy';
import type {
	ArmedAssemblyCopy,
	ArmedFormCopy,
	ArmedModelPlacement,
	SceneCandidate,
	SceneSessionOutcome,
} from './placement';
import { footprintOf } from './scene-session-reads';

/**
 * The session's candidate slots. Preview builders are pure about their inputs
 * but must clear the source they replace, so they write through this narrow
 * interface instead of owning the session's state.
 */
export interface CandidateSink {
	setCandidate(candidate: SceneCandidate | null): void;
	setModel(model: ArmedModelPlacement | null): void;
	setFormCopy(copy: ArmedFormCopy | null): void;
	setFormCopyChoice(choice: SceneSupportChoice | null): void;
	setAssemblyCopy(copy: ArmedAssemblyCopy | null): void;
	setAssemblyCopyChoice(choice: SceneSupportChoice | null): void;
	setPlaceChoice(choice: SceneSupportChoice | null): void;
}

const NON_FINITE = {
	kind: 'invalid',
	code: 'non-finite',
	message: 'X/Z and the support elevation must be finite meters.',
} as const;

/** One placement preview and commit path share this captured proposal. */
export function nativeCandidate(
	sink: CandidateSink,
	primitive: NativePlacementPrimitive,
	x: number,
	z: number,
	supportElevation: number,
	choice: SceneSupportChoice | undefined,
	snappedStep: number | null,
): SceneSessionOutcome {
	if (!Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(supportElevation)) {
		sink.setCandidate(null);
		return NON_FINITE;
	}
	// The caller already snapped and resolved floor support at this exact X/Z.
	// Re-rounding here would move a supported pose off the floor whose
	// elevation it displays, so the coordinates and the reported step are
	// authoritative inputs, not a second application of session state.
	const step = snappedStep !== null && snappedStep > 0 ? snappedStep : null;
	const worldXZ: [number, number] = [x, z];
	const contactMinY = nativePlacementContactMinY(primitive);
	sink.setFormCopy(null);
	sink.setFormCopyChoice(null);
	sink.setAssemblyCopy(null);
	sink.setAssemblyCopyChoice(null);
	sink.setPlaceChoice(choice ?? null);
	const next: SceneCandidate = {
		kind: 'place',
		entityId: null,
		primitive,
		position: [worldXZ[0], supportElevation - contactMinY, worldXZ[1]],
		rotation: [0, 0, 0],
		worldXZ,
		yaw: 0,
		scale: 1,
		snappedStep: step,
	};
	sink.setCandidate(next);
	return { kind: 'candidate', candidate: next };
}

/**
 * One My Objects preview: the ghost is the item's own source and the shown Y
 * is the item's evaluated contact over the resolved support. Commit re-runs
 * the retained `place-form-copy` planner with the same captured inputs.
 */
export function formCopyCandidate(
	sink: CandidateSink,
	copy: ArmedFormCopy,
	x: number,
	z: number,
	supportElevation: number,
	choice: SceneSupportChoice | undefined,
	snappedStep: number | null,
): SceneSessionOutcome {
	if (!Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(supportElevation)) {
		sink.setCandidate(null);
		sink.setFormCopy(null);
		sink.setFormCopyChoice(null);
		return NON_FINITE;
	}
	// One rounding layer: the caller's X/Z is the pose support was resolved
	// against, and the pinned floor choice belongs to it.
	const step = snappedStep !== null && snappedStep > 0 ? snappedStep : null;
	const worldXZ: [number, number] = [x, z];
	sink.setModel(null);
	sink.setFormCopy(copy);
	sink.setFormCopyChoice(choice ?? null);
	sink.setAssemblyCopy(null);
	sink.setAssemblyCopyChoice(null);
	const next: SceneCandidate = {
		kind: 'place',
		entityId: null,
		primitive: null,
		form: copy.item.form,
		position: [worldXZ[0], supportElevation - copy.contactMinY, worldXZ[1]],
		rotation: [0, 0, 0],
		worldXZ,
		yaw: 0,
		scale: 1,
		snappedStep: step,
	};
	sink.setCandidate(next);
	return { kind: 'candidate', candidate: next };
}

/**
 * One saved-assembly preview: every part is shown at its authored local pose,
 * and the shown Y is the item's evaluated contact over the resolved support.
 * Commit re-runs `place-object-definition-copy` with the same captured inputs.
 */
export function assemblyCopyCandidate(
	sink: CandidateSink,
	copy: ArmedAssemblyCopy,
	x: number,
	z: number,
	supportElevation: number,
	choice: SceneSupportChoice | undefined,
	snappedStep: number | null,
): SceneSessionOutcome {
	if (!Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(supportElevation)) {
		sink.setCandidate(null);
		sink.setAssemblyCopy(null);
		sink.setAssemblyCopyChoice(null);
		return NON_FINITE;
	}
	const step = snappedStep !== null && snappedStep > 0 ? snappedStep : null;
	const worldXZ: [number, number] = [x, z];
	sink.setModel(null);
	sink.setFormCopy(null);
	sink.setFormCopyChoice(null);
	sink.setAssemblyCopy(copy);
	sink.setAssemblyCopyChoice(choice ?? null);
	sink.setPlaceChoice(null);
	const evaluated = evaluateObjectDefinition({
		components: copy.item.components,
		...(copy.item.parameters !== undefined ? { parameters: copy.item.parameters } : {}),
		...(copy.item.bindings !== undefined ? { bindings: copy.item.bindings } : {}),
		...(copy.item.repeats !== undefined ? { repeats: copy.item.repeats } : {}),
	});
	const components =
		evaluated.kind === 'evaluated' ? evaluated.activeComponents : copy.item.components;
	const next: SceneCandidate = {
		kind: 'place',
		entityId: null,
		primitive: null,
		components,
		position: [worldXZ[0], supportElevation - copy.contactMinY, worldXZ[1]],
		rotation: [0, 0, 0],
		worldXZ,
		yaw: 0,
		scale: 1,
		snappedStep: step,
	};
	sink.setCandidate(next);
	return { kind: 'candidate', candidate: next };
}

/** One creator-model placement preview; the same candidate is committed. */
export function modelCandidate(
	sink: CandidateSink,
	model: ArmedModelPlacement,
	x: number,
	z: number,
	supportElevation: number,
	choice: SceneSupportChoice | undefined,
	snappedStep: number | null,
): SceneSessionOutcome {
	if (!Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(supportElevation)) {
		sink.setCandidate(null);
		sink.setModel(null);
		sink.setPlaceChoice(null);
		return NON_FINITE;
	}
	// One rounding layer: the caller's X/Z is the pose support was resolved
	// against, and the pinned floor choice belongs to it.
	const step = snappedStep !== null && snappedStep > 0 ? snappedStep : null;
	const worldXZ: [number, number] = [x, z];
	sink.setFormCopy(null);
	sink.setFormCopyChoice(null);
	sink.setAssemblyCopy(null);
	sink.setAssemblyCopyChoice(null);
	sink.setPlaceChoice(choice ?? null);
	const next: SceneCandidate = {
		kind: 'place',
		entityId: null,
		primitive: null,
		position: [worldXZ[0], supportElevation - model.definition.contactMinY, worldXZ[1]],
		rotation: [0, 0, 0],
		worldXZ,
		yaw: 0,
		scale: 1,
		snappedStep: step,
		footprint: footprintOf(model.definition),
		modelContactMinY: model.definition.contactMinY,
		...(model.definition.creationDefaults.kind === 'model'
			? { modelAssetId: model.definition.creationDefaults.assetId }
			: {}),
	};
	sink.setCandidate(next);
	sink.setModel(model);
	return { kind: 'candidate', candidate: next };
}
