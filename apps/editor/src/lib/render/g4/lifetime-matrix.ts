/**
 * G4 · executable lifetime and invalidation matrix.
 *
 * Every change class gives each artifact one explicit decision:
 *  - reuse-unconditional: the artifact is independent of the change;
 *  - reuse-conditional: reuse only with a verified dependency proof matching
 *    this change, artifact, dependency and the current artifact key;
 *  - invalidate: the G4 owner drops the artifact;
 *  - delegate: G4 does not own invalidation; the incumbent ordinary render,
 *    shadow or transport owner must apply its own required invalidation.
 *
 * Material changes (roughness, IOR, absorption, lobe composition) can alter
 * accumulated incident fields, including remote receivers and earlier misses.
 * Unchanged receiver coverage never proves those fields valid.
 */
import type {
	ArtifactDecision,
	ArtifactKind,
	ChangeClass,
	IncumbentOwner,
	LifetimeRow,
} from './lifetime-types';

const ORDINARY_ARTIFACTS: readonly ArtifactKind[] = [
	'ordinary-render',
	'ordinary-shadow',
	'ordinary-cache',
];

function reuse(artifact: ArtifactKind, reason: string): ArtifactDecision {
	return { artifact, action: 'reuse-unconditional', reason };
}
function conditional(artifact: ArtifactKind, dependency: string, reason: string): ArtifactDecision {
	return { artifact, action: 'reuse-conditional', dependency, reason };
}
function invalidate(artifact: ArtifactKind, reason: string): ArtifactDecision {
	return { artifact, action: 'invalidate', reason };
}
function delegate(artifact: ArtifactKind, reason: string): ArtifactDecision {
	const delegateTo: IncumbentOwner =
		artifact === 'ordinary-shadow'
			? 'shadow-owner'
			: artifact === 'ordinary-render'
				? 'render-owner'
				: 'transport-owner';
	return { artifact, action: 'delegate', delegateTo, reason };
}

function delegateOrdinary(reason: string): ArtifactDecision[] {
	return ORDINARY_ARTIFACTS.map((artifact) => delegate(artifact, reason));
}

function row(
	change: ChangeClass,
	retrace: LifetimeRow['retrace'],
	note: string,
	decisions: readonly ArtifactDecision[],
): LifetimeRow {
	return { change, retrace, note, decisions };
}

export const G4_LIFETIME_MATRIX: readonly LifetimeRow[] = [
	row(
		'camera-or-exposure',
		'none',
		'Projection, exposure and grading only; no field, transport or operator change.',
		[
			reuse('g4-response', 'Response parameters are camera/exposure independent.'),
			reuse('g4-field', 'Incident field is camera/exposure independent.'),
			invalidate(
				'g4-u',
				'U radiance is direction dependent; a view change must recompute cached directional results. Incident event evidence may be retained separately.',
			),
			reuse('g4-operator', 'Exchange operator is camera/exposure independent.'),
			reuse('g4-replay', 'Replay log is camera/exposure independent.'),
			invalidate('g4-publication', 'Projection, exposure or grading changed the publication.'),
			invalidate(
				'pending-publication',
				'Pending view results are incompatible with the new camera; independent world work may be retained.',
			),
			...delegateOrdinary('Ordinary render/shadow/transport owner decides camera invalidation.'),
		],
	),
	row(
		'gain-only',
		'none',
		'Existing positive channels recombine with g/baseGain; a never-positive or newly added source needs a fresh stratum.',
		[
			reuse('g4-response', 'Gain does not change local response.'),
			conditional(
				'g4-field',
				'existing-positive-gain-channel',
				'Existing positive field channels recombine without retracing; a never-positive or newly added source needs a fresh stratum.',
			),
			conditional(
				'g4-u',
				'existing-positive-u-channel',
				'Existing positive U contributions recombine per source only with proof the channel exists.',
			),
			conditional(
				'g4-operator',
				'existing-positive-operator-channel',
				'Linear operator recombines only when the source channel was already present.',
			),
			reuse('g4-replay', 'Replay log is unchanged by gain edits.'),
			invalidate('g4-publication', 'Publication values must recombine with the new gain.'),
			invalidate('pending-publication', 'Pending publication values used the old gain.'),
			...delegateOrdinary('Ordinary transport owner recombines its own gain-dependent caches.'),
		],
	),
	row(
		'final-response-only',
		'none',
		'A response change recombines or invalidates only with span/qualified-representation proofs; otherwise G4 withholds.',
		[
			invalidate('g4-response', 'Response descriptor changed.'),
			conditional(
				'g4-field',
				'response-span-covers-field',
				'Reuse field only when the new response span provably covers the stored field basis.',
			),
			conditional(
				'g4-u',
				'qualified-u-representation',
				'Reuse U only when its representation is qualified for the new response.',
			),
			conditional(
				'g4-operator',
				'operator-response-basis-unchanged',
				'Reuse operator only with proof its response basis is unchanged.',
			),
			conditional(
				'g4-replay',
				'replay-response-compatible',
				'Replay reuse requires a compatibility proof for the response generation.',
			),
			invalidate('g4-publication', 'Final response changed the publication.'),
			invalidate('pending-publication', 'Pending publication used the old response.'),
			...delegateOrdinary(
				'Ordinary owners decide whether final-response edits touch their caches.',
			),
		],
	),
	row(
		'source-shape',
		'full',
		'Source geometry/shape changes proposal measure and emitted distribution.',
		[
			invalidate('g4-response', 'Source shape changes coupling normalization.'),
			invalidate('g4-field', 'Proposal measure and emitted distribution changed.'),
			invalidate('g4-u', 'U contributions came from the old source proposal.'),
			invalidate('g4-operator', 'Operator coupling sees the old source distribution.'),
			invalidate('g4-replay', 'Replay events used the old source shape.'),
			invalidate('g4-publication', 'Publication is stale.'),
			invalidate('pending-publication', 'Pending publication is stale.'),
			...delegateOrdinary('Ordinary owners decide source-shape invalidation.'),
		],
	),
	row(
		'source-spectrum',
		'full',
		'Spectral model or source spectrum changes projection/operator basis; U reuse requires spectral-basis proof.',
		[
			invalidate('g4-response', 'Spectral response basis changed.'),
			invalidate('g4-field', 'Spectral field projection changed.'),
			conditional(
				'g4-u',
				'spectral-basis-carries-u',
				'Reuse U only with proof its spectral basis and event weights remain valid.',
			),
			invalidate('g4-operator', 'Operator spectral basis changed.'),
			invalidate('g4-replay', 'Replay events carry the old spectral model.'),
			invalidate('g4-publication', 'Publication is stale.'),
			invalidate('pending-publication', 'Pending publication is stale.'),
			...delegateOrdinary('Ordinary owners decide source-spectrum invalidation.'),
		],
	),
	row(
		'source-position',
		'full',
		'Source movement invalidates proposal strata and all dependent G4 products.',
		[
			invalidate('g4-response', 'Source exchange overlap changed.'),
			invalidate('g4-field', 'Source position changed emitted rays and misses.'),
			invalidate('g4-u', 'U events depend on source position.'),
			invalidate('g4-operator', 'Exchange overlap changed.'),
			invalidate('g4-replay', 'Replay events used the old source position.'),
			invalidate('g4-publication', 'Publication is stale.'),
			invalidate('pending-publication', 'Pending publication is stale.'),
			...delegateOrdinary('Ordinary owners decide source-move invalidation.'),
		],
	),
	row(
		'source-direction',
		'full',
		'Source orientation/profile changes emitted rays; no G4 product may be reused.',
		[
			invalidate('g4-response', 'Incident directions changed.'),
			invalidate('g4-field', 'Emitted rays changed.'),
			invalidate('g4-u', 'Incoming event directions changed.'),
			invalidate('g4-operator', 'Operator exchange changed.'),
			invalidate('g4-replay', 'Replay events used the old direction.'),
			invalidate('g4-publication', 'Publication is stale.'),
			invalidate('pending-publication', 'Pending publication is stale.'),
			...delegateOrdinary('Ordinary owners decide direction-change invalidation.'),
		],
	),
	row(
		'source-profile',
		'full',
		'Emission profile/IES/gobo geometry is part of the source stratum identity.',
		[
			invalidate('g4-response', 'Source profile changed normalization.'),
			invalidate('g4-field', 'Emission profile changed proposal distributions.'),
			invalidate('g4-u', 'U events depend on source profile.'),
			invalidate('g4-operator', 'Operator source coupling changed.'),
			invalidate('g4-replay', 'Replay events used the old profile.'),
			invalidate('g4-publication', 'Publication is stale.'),
			invalidate('pending-publication', 'Pending publication is stale.'),
			...delegateOrdinary('Ordinary owners decide profile-change invalidation.'),
		],
	),
	row(
		'geometry',
		'full',
		'Opaque geometry changes visibility, exchange overlap and receiver leaf support.',
		[
			invalidate('g4-response', 'Visibility and coupling changed.'),
			invalidate('g4-field', 'Visibility, leaves and misses changed.'),
			invalidate('g4-u', 'U event visibility and leaf support changed.'),
			invalidate('g4-operator', 'Exchange overlap changed.'),
			invalidate('g4-replay', 'Replay events used the old geometry.'),
			invalidate('g4-publication', 'Publication is stale.'),
			invalidate('pending-publication', 'Pending publication is stale.'),
			...delegateOrdinary('Ordinary owners decide geometry invalidation.'),
		],
	),
	row(
		'roughness',
		'partial',
		'Roughness changes local/coupled response, specular paths and accumulated incident fields, including remote receivers and earlier misses.',
		[
			invalidate('g4-response', 'Local and coupled response changed.'),
			conditional(
				'g4-field',
				'roughness-invariant-field-history',
				'Fields may depend on roughness via specular continuation and remote receivers; proof must establish invariance of all accumulated events and misses.',
			),
			invalidate('g4-u', 'U receiver response and admissible incoming events changed.'),
			conditional(
				'g4-operator',
				'roughness-invariant-operator',
				'Operator reuse requires proof its exchange basis is independent of roughness.',
			),
			conditional(
				'g4-replay',
				'roughness-invariant-replay',
				'Replay reuse requires proof the accepted event log is still valid; otherwise retrace.',
			),
			invalidate('g4-publication', 'Publication is stale.'),
			invalidate('pending-publication', 'Pending publication is stale.'),
			...delegateOrdinary(
				'G4 must not preserve ordinary caches; ordinary owners invalidate as needed.',
			),
		],
	),
	row(
		'ior',
		'partial',
		'IOR changes specular and coupled-dielectric transport and can invalidate fields, remote receivers and misses.',
		[
			invalidate('g4-response', 'Fresnel and coupled-dielectric response changed.'),
			conditional(
				'g4-field',
				'ior-invariant-field-history',
				'Fields may depend on IOR via refraction/Fresnel transport; proof must cover all receivers and misses.',
			),
			invalidate('g4-u', 'Incoming transport and U response changed.'),
			conditional(
				'g4-operator',
				'ior-invariant-operator',
				'Operator reuse requires proof its basis is independent of IOR.',
			),
			conditional(
				'g4-replay',
				'ior-invariant-replay',
				'Replay reuse requires proof the accepted event log is still valid.',
			),
			invalidate('g4-publication', 'Publication is stale.'),
			invalidate('pending-publication', 'Pending publication is stale.'),
			...delegateOrdinary('Ordinary optical owners invalidate their own IOR-dependent caches.'),
		],
	),
	row(
		'beer-absorption',
		'partial',
		'Solid-medium absorption changes attenuating transport; field, U, operator and replay reuse require proofs.',
		[
			invalidate('g4-response', 'Transmission and attenuation response changed.'),
			conditional(
				'g4-field',
				'absorption-invariant-field-history',
				'Fields may depend on absorption along any path segment; proof must cover accumulated events and misses.',
			),
			conditional(
				'g4-u',
				'absorption-invariant-u-events',
				'U reuse requires proof incoming events and weights are unaffected.',
			),
			conditional(
				'g4-operator',
				'absorption-invariant-operator',
				'Operator lease cannot cross absorption change without a verified proof.',
			),
			conditional(
				'g4-replay',
				'absorption-invariant-replay',
				'Replay reuse requires proof the accepted event log is still valid.',
			),
			invalidate('g4-publication', 'Publication is stale.'),
			invalidate('pending-publication', 'Pending publication is stale.'),
			...delegateOrdinary('Ordinary transport owners invalidate absorption-dependent caches.'),
		],
	),
	row(
		'coverage',
		'full',
		'Coverage/support edits change visibility and valid leaf domains; missing coverage is not sampled zero.',
		[
			invalidate('g4-response', 'Receiver leaf support changed.'),
			invalidate('g4-field', 'Valid leaf domain changed.'),
			invalidate('g4-u', 'Store support and query containment changed.'),
			invalidate('g4-operator', 'Exchange domain changed.'),
			invalidate('g4-replay', 'Replay events referenced the old coverage.'),
			invalidate('g4-publication', 'Publication is stale.'),
			invalidate('pending-publication', 'Pending publication is stale.'),
			...delegateOrdinary('Ordinary owners decide coverage-change invalidation.'),
		],
	),
	row(
		'participant-transform',
		'full',
		'A moved occurrence changes surface addresses, frames, exchange overlaps and source worlds.',
		[
			invalidate('g4-response', 'Occurrence frame and material binding changed.'),
			invalidate('g4-field', 'Exchange overlap changed.'),
			invalidate('g4-u', 'Store address and support changed.'),
			invalidate('g4-operator', 'Exchange overlap changed.'),
			invalidate('g4-replay', 'Replay referenced the old occurrence frame.'),
			invalidate('g4-publication', 'Publication is stale.'),
			invalidate('pending-publication', 'Pending publication is stale.'),
			...delegateOrdinary('Ordinary owners decide transform invalidation.'),
		],
	),
	row(
		'pinned-content',
		'full',
		'A pin digest mismatch changes the accepted snapshot key; content hits cannot bypass it.',
		[
			invalidate('g4-response', 'Pinned material content changed.'),
			invalidate('g4-field', 'Pinned geometry/content changed.'),
			invalidate('g4-u', 'Pinned receiver surface content changed.'),
			invalidate('g4-operator', 'Pinned scene content changed.'),
			invalidate('g4-replay', 'Replay referenced the old snapshot.'),
			invalidate('g4-publication', 'Publication is stale.'),
			invalidate('pending-publication', 'Pending publication is stale.'),
			...delegateOrdinary('Ordinary owners decide pinned-content invalidation.'),
		],
	),
	row(
		'lobe-composition',
		'partial',
		'Mixed-receiver lobe composition changes local evaluation and admissible specular continuation; fields can depend on those paths.',
		[
			invalidate('g4-response', 'Closure and sheen decomposition changed.'),
			conditional(
				'g4-field',
				'lobe-invariant-field-history',
				'Fields may depend on lobe selection and specular continuation; proof must cover all accumulated events and misses.',
			),
			invalidate('g4-u', 'Admissible U families, events and response changed.'),
			conditional(
				'g4-operator',
				'lobe-invariant-operator',
				'Operator reuse requires proof its coupling basis is unchanged.',
			),
			conditional(
				'g4-replay',
				'lobe-invariant-replay',
				'Replay reuse requires proof the accepted event log is still valid.',
			),
			invalidate('g4-publication', 'Publication is stale.'),
			invalidate('pending-publication', 'Pending publication is stale.'),
			...delegateOrdinary('Ordinary owners invalidate their own lobe-dependent caches.'),
		],
	),
	row(
		'weather-fog',
		'partial',
		'Weather/fog changes participating media and sky/environment transport.',
		[
			conditional(
				'g4-response',
				'weather-invariant-response',
				'Response reuse requires proof weather does not alter the receiver optical state.',
			),
			invalidate('g4-field', 'Participating media changed incident transport.'),
			invalidate('g4-u', 'Incoming events through participating media changed.'),
			conditional(
				'g4-operator',
				'weather-invariant-operator',
				'Operator reuse requires proof its medium coupling is unaffected.',
			),
			invalidate('g4-replay', 'Replay events used the old media.'),
			invalidate('g4-publication', 'Publication is stale.'),
			invalidate('pending-publication', 'Pending publication is stale.'),
			...delegateOrdinary('Ordinary owners decide weather/fog invalidation.'),
		],
	),
	row(
		'refinement',
		'none',
		'Fixed-domain bandwidth/reconstruction refinement preserves raw pages and factors only with proofs; rebinning or exchange replacement invalidates, and incompatible pending work is revoked.',
		[
			reuse('g4-response', 'Refinement does not change response.'),
			conditional(
				'g4-field',
				'refinement-same-domain-support',
				'Raw pages survive only a proven fixed-domain change; a new partition needs exact rebin or labelled replay.',
			),
			conditional(
				'g4-u',
				'refinement-same-u-support',
				'U store survives only when its support and representation are proven unchanged.',
			),
			conditional(
				'g4-operator',
				'refinement-unchanged-exchange',
				'Operator factors survive only a proven fixed-domain change; changed physical exchange needs a new operator.',
			),
			reuse('g4-replay', 'Replay log is preserved.'),
			invalidate('g4-publication', 'Reconstruction changed the publication.'),
			invalidate(
				'pending-publication',
				'Pending publication is incompatible with the refined reconstruction.',
			),
			...delegateOrdinary('Ordinary owners decide refinement invalidation.'),
		],
	),
	row(
		'storage-pressure',
		'partial',
		'Evicting retained logs or pages requires replay-aware rebuild; other reuse needs lease proofs.',
		[
			reuse('g4-response', 'Response cache is not evicted by storage pressure.'),
			reuse('g4-field', 'Accepted field pages survive storage pressure.'),
			conditional('g4-u', 'u-lease-valid', 'U reuse requires a valid store lease generation.'),
			conditional(
				'g4-operator',
				'operator-lease-valid',
				'Operator reuse requires a valid lease generation.',
			),
			invalidate('g4-replay', 'Retained logs or pages may be evicted.'),
			invalidate('g4-publication', 'Publication may need replay-aware rebuild.'),
			invalidate('pending-publication', 'Pending publication is discarded on pressure.'),
			...delegateOrdinary('Ordinary owners decide storage-pressure eviction.'),
		],
	),
	row(
		'gesture',
		'none',
		'Interactive camera/gesture state does not invalidate settled G4 evidence.',
		[
			reuse('g4-response', 'Gesture does not change response.'),
			reuse('g4-field', 'Settled field is preserved.'),
			reuse('g4-u', 'Settled U is preserved.'),
			reuse('g4-operator', 'Settled operator is preserved.'),
			reuse('g4-replay', 'Replay log is preserved.'),
			invalidate('g4-publication', 'Progressive publication may continue from gesture state.'),
			reuse('pending-publication', 'Pending publication is not accepted evidence.'),
			...delegateOrdinary('Ordinary owners decide gesture invalidation.'),
		],
	),
	row('escape', 'none', 'Escape cancels progressive/provisional work; settled components remain.', [
		reuse('g4-response', 'Settled response is preserved.'),
		reuse('g4-field', 'Settled field is preserved.'),
		reuse('g4-u', 'Settled U is preserved.'),
		reuse('g4-operator', 'Settled operator is preserved.'),
		reuse('g4-replay', 'Settled replay log is preserved.'),
		invalidate('g4-publication', 'Progressive publication is cancelled.'),
		invalidate('pending-publication', 'Pending provisional work is cancelled.'),
		...delegateOrdinary('Ordinary owners decide whether escape affects their caches.'),
	]),
	row(
		'save',
		'none',
		'Save persists accepted authored/source state only; derived G4 products are never written into the project.',
		[
			reuse('g4-response', 'Save does not alter derived response.'),
			reuse('g4-field', 'Save does not alter derived field.'),
			reuse('g4-u', 'Save does not alter derived U.'),
			reuse('g4-operator', 'Save does not alter derived operator.'),
			reuse('g4-replay', 'Save does not alter derived replay.'),
			reuse('g4-publication', 'Save does not alter derived publication.'),
			reuse('pending-publication', 'Save does not alter pending state.'),
			...delegateOrdinary('Ordinary owners own save-related cache decisions.'),
		],
	),
	row(
		'undo',
		'full',
		'Undo requires exact snapshot/content equality for reuse; a content-key collision does not qualify.',
		[
			invalidate('g4-response', 'Undo changes accepted authored state.'),
			invalidate('g4-field', 'Undo changes accepted authored state.'),
			invalidate('g4-u', 'Undo changes accepted authored state.'),
			invalidate('g4-operator', 'Undo changes accepted authored state.'),
			invalidate('g4-replay', 'Undo changes accepted authored state.'),
			invalidate('g4-publication', 'Undo changes accepted authored state.'),
			invalidate('pending-publication', 'Undo discards pending work.'),
			...delegateOrdinary('Ordinary owners decide undo invalidation.'),
		],
	),
	row(
		'asset-import',
		'full',
		'Imported asset bytes/materials change content digests and participant descriptors.',
		[
			invalidate('g4-response', 'Imported materials changed response.'),
			invalidate('g4-field', 'Imported assets changed scene transport.'),
			invalidate('g4-u', 'Imported assets changed receiver stores.'),
			invalidate('g4-operator', 'Imported assets changed exchange.'),
			invalidate('g4-replay', 'Replay references the old content digest.'),
			invalidate('g4-publication', 'Publication is stale.'),
			invalidate('pending-publication', 'Pending publication is stale.'),
			...delegateOrdinary('Ordinary owners decide asset-import invalidation.'),
		],
	),
	row('new-project', 'full', 'New project resets session identity and all project-scoped caches.', [
		invalidate('g4-response', 'Project session identity changed.'),
		invalidate('g4-field', 'Project session identity changed.'),
		invalidate('g4-u', 'Project session identity changed.'),
		invalidate('g4-operator', 'Project session identity changed.'),
		invalidate('g4-replay', 'Project session identity changed.'),
		invalidate('g4-publication', 'Project session identity changed.'),
		invalidate('pending-publication', 'Project session identity changed.'),
		...ORDINARY_ARTIFACTS.map((artifact) =>
			invalidate(artifact, 'New project resets all session-scoped ordinary caches.'),
		),
	]),
];
