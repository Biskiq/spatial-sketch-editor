import { createEmptyWallFirstLayoutDocument } from '@portfolio/layout-core/wall';
import {
	freezeF4Data,
	immutableF4Data,
	sameRevision,
	type AcceptedSnapshot,
	type AdmissionIssue,
	type AdmittedSource,
	type AuthoringIntent,
	type CapturedInput,
	type DomainPlanner,
	type OperationChange
} from '@portfolio/project-model/f4';
import { validateAcceptedRevision, type AcceptedRevision } from '@portfolio/project-model/references';
import type { SceneDocument } from '@portfolio/project-model/scene';
import {
	CAMERA_UNIT_FORMAT_VERSION,
	SCENE_UNIT_FORMAT_VERSION,
	UNIT_SOURCE_KIND,
	UNIT_SOURCE_VERSION,
	computeEnvelopeSourceContentId,
	createEmptyCameraPayload,
	createEmptyExperiencePayload,
	createEmptyResourcePayload,
	createEmptyUnitSceneDocument,
	createProjectEnvelope,
	createUnitAcceptanceAdapter,
	createUnitAcceptancePreparation,
	createUnitPlannerRegistry,
	prepareUnitRuntime,
	serializeProjectEnvelope,
	type CameraFreeSceneDocument,
	type CameraUnitPayload,
	type CameraView,
	type ExperienceUnitPayload,
	type LayoutUnitPayload,
	type ProjectEnvelope,
	type ResourceUnitPayload
} from '@portfolio/project-model/units';

export function unitRevision(projectId: string, revisionId = 'revision-1'): AcceptedRevision {
	return { projectId, revisionId };
}

/** Build a Camera unit from a fixture's navigation graph. */
export function cameraOfScene(scene: SceneDocument): CameraUnitPayload {
	const views: CameraView[] = scene.navigationNodes.map((node) => ({
		id: node.id,
		label: node.label,
		eye: [...node.position] as [number, number, number],
		target: [...node.cameraTarget] as [number, number, number],
		fov: node.fov,
		connectedViewIds: [...node.connectedNodeIds]
	}));
	return { formatVersion: CAMERA_UNIT_FORMAT_VERSION, views, connections: scene.connections };
}

/** Build the Camera-free Scene unit from a combined fixture. */
export function cameraFreeScene(scene: SceneDocument): CameraFreeSceneDocument {
	return {
		formatVersion: SCENE_UNIT_FORMAT_VERSION,
		textures: scene.textures,
		materials: scene.materials,
		entities: scene.entities,
		...(scene.clusters === undefined ? {} : { clusters: scene.clusters })
	};
}

export type UnitProjectInput = {
	readonly id: string;
	readonly name: string;
	readonly acceptedRevision?: AcceptedRevision;
	readonly layout?: LayoutUnitPayload;
	/** A combined fixture supplies separate Scene and Camera units. */
	readonly scene?: SceneDocument | CameraFreeSceneDocument;
	readonly camera?: CameraUnitPayload;
	readonly experience?: ExperienceUnitPayload;
	readonly resources?: ResourceUnitPayload;
	/** A pinned resource's lock entries, when the fixture has one. */
	readonly dependencyLock?: ProjectEnvelope['dependencyLock'];
};

function isLegacyScene(value: SceneDocument | CameraFreeSceneDocument): value is SceneDocument {
	return 'navigationNodes' in value;
}

/**
 * Build one admitted-shape envelope. Unit revisions are computed by the
 * provider, so the result is what `validateProjectEnvelope` and
 * `verifyUnitContentRevisions` accept rather than a hand-written object.
 */
export async function createUnitProject(input: UnitProjectInput): Promise<ProjectEnvelope> {
	const acceptedRevision = input.acceptedRevision ?? unitRevision(input.id);
	const legacy = input.scene !== undefined && isLegacyScene(input.scene) ? input.scene : null;
	const sceneData =
		input.scene === undefined
			? createEmptyUnitSceneDocument()
			: legacy === null
				? (input.scene as CameraFreeSceneDocument)
				: cameraFreeScene(legacy);
	const cameraData =
		input.camera ?? (legacy === null ? createEmptyCameraPayload() : cameraOfScene(legacy));
	return createProjectEnvelope({
		id: input.id,
		name: input.name,
		acceptedRevision,
		dependencyLock: input.dependencyLock ?? { formatVersion: 1, entries: [] },
		layout: { unitId: `${input.id}:layout`, data: input.layout ?? createEmptyWallFirstLayoutDocument() },
		scene: { unitId: `${input.id}:scene`, data: sceneData },
		camera: { unitId: `${input.id}:camera`, data: cameraData },
		experience: {
			unitId: `${input.id}:experience`,
			data: input.experience ?? createEmptyExperiencePayload()
		},
		resources: {
			unitId: `${input.id}:resources`,
			data: input.resources ?? createEmptyResourcePayload()
		}
	});
}

export const DEFAULT_SESSION_EPOCH = 'session-1';

export type AdmittedUnitProject = {
	readonly kind: 'admitted';
	readonly envelope: ProjectEnvelope;
	readonly project: ProjectEnvelope;
	readonly snapshot: AcceptedSnapshot<ProjectEnvelope>;
	readonly canonicalJson: string;
	readonly sourceContentId: string;
	readonly blockingIssues: readonly never[];
	readonly issues: readonly never[];
};

export type RefusedUnitProject = {
	readonly kind: 'rejected';
	readonly code: string;
	readonly message: string;
	readonly issues: readonly { path: string; code: string; message: string }[];
};

function snapshotOf(
	revision: AcceptedRevision,
	source: ProjectEnvelope,
	sourceContentId: string
): AcceptedSnapshot<ProjectEnvelope> {
	return freezeF4Data({
		acceptedRevision: revision,
		sourceContentId,
		sourceKind: UNIT_SOURCE_KIND,
		sourceVersion: UNIT_SOURCE_VERSION,
		domain: {
			identity: { acceptedRevision: revision, sourceContentId },
			source
		}
	});
}

/** The source-content half of admission, without a session snapshot. */
export async function admitUnitContent(input: unknown): Promise<
	| {
			readonly kind: 'admitted';
			readonly envelope: ProjectEnvelope;
			readonly project: ProjectEnvelope;
			readonly canonicalJson: string;
			readonly sourceContentId: string;
			readonly blockingIssues: readonly never[];
			readonly issues: readonly never[];
	  }
	| RefusedUnitProject
> {
	const prepared = prepareUnitRuntime(input);
	if (prepared.kind === 'rejected') {
		return {
			kind: 'rejected',
			code: prepared.reason,
			message: prepared.issues[0]?.message ?? 'The source was refused',
			issues: prepared.issues
		};
	}
	const envelope = prepared.envelope;
	const canonicalJson = serializeProjectEnvelope(envelope);
	const sourceContentId = await computeEnvelopeSourceContentId(envelope);
	return {
		kind: 'admitted',
		envelope,
		project: envelope,
		canonicalJson,
		sourceContentId,
		blockingIssues: [],
		issues: []
	};
}

/** Admit a fixture envelope through unit preparation and publish its snapshot. */
export async function admitUnitProject(
	input: unknown,
	revision: AcceptedRevision,
	_sessionEpoch: string = DEFAULT_SESSION_EPOCH
): Promise<AdmittedUnitProject | RefusedUnitProject> {
	const admitted = await admitUnitContent(input);
	if (admitted.kind !== 'admitted') return admitted;
	return {
		kind: 'admitted',
		envelope: admitted.envelope,
		project: admitted.project,
		snapshot: snapshotOf(revision, admitted.project, admitted.sourceContentId),
		canonicalJson: admitted.canonicalJson,
		sourceContentId: admitted.sourceContentId,
		blockingIssues: [],
		issues: []
	};
}

/** Minimal package-owned acceptance coordinator for planner tests. */
export async function createUnitCoordinator(input: {
	readonly baseline:
		| ProjectEnvelope
		| {
				readonly revision: AcceptedRevision;
				readonly source: ProjectEnvelope;
				readonly canonicalJson?: string;
				readonly sourceContentId?: string;
				readonly blockingIssues?: readonly never[];
		  };
	readonly planners?: readonly DomainPlanner<ProjectEnvelope>[];
	readonly sessionEpoch?: string;
	readonly mintRevisionId?: (ordinal: number) => string;
	readonly resourceStaging?: boolean;
}) {
	const sessionEpoch = input.sessionEpoch ?? DEFAULT_SESSION_EPOCH;
	const source = 'source' in input.baseline ? input.baseline.source : input.baseline;
	const revision =
		'source' in input.baseline ? input.baseline.revision : input.baseline.acceptedRevision;
	const canonicalJson =
		'source' in input.baseline && input.baseline.canonicalJson !== undefined
			? input.baseline.canonicalJson
			: serializeProjectEnvelope(source);
	const sourceContentId =
		'source' in input.baseline && input.baseline.sourceContentId !== undefined
			? input.baseline.sourceContentId
			: await computeEnvelopeSourceContentId(source);
	const resourceStaging = input.resourceStaging !== false;
	const registry = createUnitPlannerRegistry<ProjectEnvelope>({ resourceStaging });
	const preparation = createUnitAcceptancePreparation({
		registry,
		sessionEpoch,
		resourceStaging
	});
	const adapter = createUnitAcceptanceAdapter({ compound: true, resourceStaging });
	for (const planner of input.planners ?? []) {
		const outcome = registry.register(planner);
		if (outcome.kind === 'refused') throw new Error(outcome.message);
	}
	const mint = input.mintRevisionId ?? ((ordinal: number) => `revision-${ordinal + 1}`);
	let ordinal = 0;
	type State = {
		readonly revision: AcceptedRevision;
		readonly source: ProjectEnvelope;
		readonly canonicalJson: string;
		readonly sourceContentId: string;
		readonly blockingIssues: readonly AdmissionIssue[];
	};
	let states: State[] = [
		{
			revision,
			source: immutableF4Data(source),
			canonicalJson,
			sourceContentId,
			blockingIssues: []
		}
	];
	let cursor = 0;
	const state = () => states[cursor]!;
	const admitted = (): AdmittedSource<ProjectEnvelope> => {
		const current = state();
		return freezeF4Data({
			...current,
			operationId: 'session-boot',
			correspondence: []
		}) as unknown as AdmittedSource<ProjectEnvelope>;
	};
	const reject = (
		intent: AuthoringIntent,
		code: string,
		reason: string | null,
		message: string,
		diagnostics: readonly { path: string; code: string; message: string }[] = []
	) =>
		freezeF4Data({
			kind: 'rejected' as const,
			operationId: intent.operationId,
			code,
			reason,
			message,
			expectedRevision: intent.expectedRevision,
			actualRevision: state().revision,
			diagnostics
		});
	const nextRevision = (): AcceptedRevision => {
		const next = { projectId: state().revision.projectId, revisionId: mint(++ordinal) };
		if (!validateAcceptedRevision(next).success) throw new Error('invalid revision mint');
		return freezeF4Data(next);
	};
	const restore = async (direction: 'undo' | 'redo') => {
		const target = cursor + (direction === 'undo' ? -1 : 1);
		if (target < 0 || target >= states.length) {
			return freezeF4Data({ kind: 'unavailable' as const, direction, revision: state().revision });
		}
		const destination = states[target]!;
		const revision = nextRevision();
		states[target] = { ...destination, revision };
		cursor = target;
		const after = state();
		return freezeF4Data({
			kind: 'restored' as const,
			direction,
			beforeRevision: destination.revision,
			afterRevision: after.revision,
			snapshot: snapshotOf(after.revision, after.source, after.sourceContentId),
			restoredContentId: after.sourceContentId,
			correspondence: []
		});
	};
	return {
		acceptedRevision: () => state().revision,
		acceptedSnapshot: () => snapshotOf(state().revision, state().source, state().sourceContentId),
		current: admitted,
		async accept(intent: AuthoringIntent, capturedInputs?: readonly CapturedInput[]) {
			const before = state();
			if (!registry.plannerFor(intent.kind)) {
				return reject(intent, 'unsupported-operation', null, 'The operation has no registered planner');
			}
			if (!sameRevision(before.revision, intent.expectedRevision)) {
				return reject(intent, 'stale-revision', null, 'The expected accepted revision is stale');
			}
			let prepared: { kind: string; [key: string]: unknown };
			try {
				prepared = preparation.prepare(
					snapshotOf(before.revision, before.source, before.sourceContentId),
					intent,
					capturedInputs ?? intent.capturedInputs
				) as unknown as { kind: string; [key: string]: unknown };
			} catch (error) {
				return reject(
					intent,
					'planner-rejected',
					'planner-failed',
					error instanceof Error ? error.message : 'Planner failed'
				);
			}
			if (prepared.kind === 'refused') {
				const refused = prepared as unknown as {
					code: string;
					reason: string;
					message: string;
					diagnostics: readonly { path: string; code: string; message: string }[];
				};
				if (refused.reason === 'no_op') {
					return { kind: 'no-op' as const, operationId: intent.operationId, revision: state().revision };
				}
				return reject(intent, refused.code, refused.reason, refused.message, refused.diagnostics);
			}
			const candidate = immutableF4Data(
				(prepared as unknown as {
					candidate: { source: ProjectEnvelope; changes: readonly OperationChange[] };
				}).candidate
			);
			const admission = await adapter.admit(candidate.source, before.blockingIssues);
			if (admission.kind === 'rejected') {
				return reject(intent, 'admission-refused', admission.code, admission.message, admission.issues);
			}
			const revision = nextRevision();
			const next: State = {
				revision,
				source: admission.source,
				canonicalJson: admission.canonicalJson,
				sourceContentId: admission.sourceContentId,
				blockingIssues: admission.blockingIssues ?? []
			};
			states = [...states.slice(0, cursor + 1), next];
			cursor = states.length - 1;
			return freezeF4Data({
				kind: 'accepted' as const,
				operationId: intent.operationId,
				beforeRevision: before.revision,
				afterRevision: revision,
				snapshot: snapshotOf(revision, next.source, next.sourceContentId),
				changes: candidate.changes,
				correspondence: [],
				undoResult: { kind: 'undoable' as const, beforeRevision: before.revision, inverseOperationId: `${intent.operationId}:undo` }
			});
		},
		undo: () => restore('undo'),
		redo: () => restore('redo')
	};
}
