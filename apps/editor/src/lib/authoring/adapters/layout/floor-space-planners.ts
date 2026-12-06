/**
 * SP3 · the Layout operations that create a floor-backed Space (§8, §11).
 *
 * **Terrace** births a floor Region and the Space following it from one
 * capture; **Make a space** names an existing floor from its Card. Both
 * delegate to the layout-core planners, and the Region operations that retire
 * or copy a following Space report it through {@link withFloorSpaceCorrespondence},
 * so history, selection and the Scene lineage path see one candidate.
 */
import {
	layoutCapturedId,
	layoutIdCaptureInput,
	layoutWorkingLevelInput,
	readLayoutWorkingLevel,
	type LayoutIdCapture,
} from '@portfolio/layout-core/plan';
import {
	planCreateTerrace,
	planMakeFloorSpace,
	type RegionPlan,
} from '@portfolio/layout-core/room';
import type { LayoutVec2 } from '@portfolio/layout-core/geometry';
import type {
	AuthoringIntent,
	DomainPlanner,
	PlannerOutcome,
	PlannerRequest,
} from '@portfolio/project-model/f4';
import type { ProjectEnvelope } from '@portfolio/project-model/units';

import {
	layoutPlanner,
	layoutSubjectReference,
	preparedLayoutCandidate,
	readCapturedOperation,
	registerLayoutSurfaceLineage,
} from './precision';

export const LAYOUT_TERRACE_CREATE_KIND = 'layout-terrace-create';
export const LAYOUT_SPACE_MAKE_KIND = 'layout-space-make';

/** The Space id one capture derives; the same seed the layout-core planners use. */
export function floorSpaceIdFromCapture(capture: LayoutIdCapture): string {
	return layoutCapturedId(capture, 'room.floor');
}

type IntentEnvelope = {
	readonly capture: LayoutIdCapture;
	readonly operationId: string;
	readonly projectId: string;
	readonly revisionId: string;
	readonly contentRevision: string;
	readonly levelId: string;
};

function intent(
	kind: string,
	input: IntentEnvelope,
	targets: AuthoringIntent['targets'],
	payload: AuthoringIntent['payload'],
): AuthoringIntent {
	return {
		version: 1,
		kind,
		operationId: input.operationId,
		expectedRevision: { projectId: input.projectId, revisionId: input.revisionId },
		targets: [...targets],
		payload,
		capturedInputs: [layoutWorkingLevelInput(input.levelId), layoutIdCaptureInput(input.capture)],
		allocatedIds: [],
	};
}

export function terraceCreateIntent(
	input: IntentEnvelope & {
		readonly regionId: string;
		readonly roomId: string;
		readonly footprint: readonly LayoutVec2[];
		readonly elevation: number;
		readonly thickness: number;
	},
): AuthoringIntent {
	return intent(LAYOUT_TERRACE_CREATE_KIND, input, [], {
		regionId: input.regionId,
		roomId: input.roomId,
		footprint: input.footprint.map(([x, z]) => [x, z]),
		elevation: input.elevation,
		thickness: input.thickness,
	});
}

export function spaceMakeIntent(
	input: IntentEnvelope & { readonly regionId: string; readonly roomId: string },
): AuthoringIntent {
	return intent(
		LAYOUT_SPACE_MAKE_KIND,
		input,
		[
			layoutSubjectReference({
				kind: 'region',
				id: input.regionId,
				contentRevision: input.contentRevision,
				levelId: input.levelId,
			}),
		],
		{ regionId: input.regionId, roomId: input.roomId },
	);
}

function rejected(code: string, message: string): PlannerOutcome<ProjectEnvelope> {
	return { kind: 'rejected', code, message, diagnostics: [] };
}

function record(
	payload: AuthoringIntent['payload'],
	keys: readonly string[],
): Readonly<Record<string, unknown>> | null {
	if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return null;
	const value = payload as Readonly<Record<string, unknown>>;
	const present = Object.keys(value);
	return present.length === keys.length && keys.every((key) => key in value) ? value : null;
}

function finite(value: unknown): value is number {
	return typeof value === 'number' && Number.isFinite(value);
}

function readRing(value: unknown): LayoutVec2[] | null {
	if (!Array.isArray(value) || value.length < 3) return null;
	const ring: LayoutVec2[] = [];
	for (const point of value) {
		if (!Array.isArray(point) || point.length !== 2 || !finite(point[0]) || !finite(point[1]))
			return null;
		ring.push([point[0], point[1]]);
	}
	return ring;
}

/**
 * Report the floor-backed Space a Region plan created or retired beside the
 * Region's own correspondence, and carry the plan's Finish lineage. A plan
 * without a Space passes through unchanged.
 */
export function withFloorSpaceCorrespondence(
	request: PlannerRequest<ProjectEnvelope>,
	outcome: PlannerOutcome<ProjectEnvelope>,
	plan: RegionPlan,
): PlannerOutcome<ProjectEnvelope> {
	if (outcome.kind !== 'prepared' || plan.kind !== 'success') return outcome;
	const levelId = readLayoutWorkingLevel(request.intent.capturedInputs) ?? '';
	const contentRevision = request.snapshot.domain.source.units.layout.header.contentRevision;
	const reference = (id: string) =>
		layoutSubjectReference({ kind: 'room', id, contentRevision, levelId });
	const created = plan.createdRoomId === undefined ? [] : [reference(plan.createdRoomId)];
	const retired = (plan.retiredRoomIds ?? []).map(reference);
	if (created.length === 0 && retired.length === 0) return outcome;
	const candidate = {
		...outcome.candidate,
		changes: outcome.candidate.changes.map((change) => ({
			...change,
			subjectIds: [...change.subjectIds, ...[...created, ...retired].map((r) => r.subject.id)],
			fields: [
				...new Set([...change.fields, 'rooms', ...(retired.length ? ['objects', 'openings'] : [])]),
			],
		})),
		correspondence: [
			...outcome.candidate.correspondence,
			...created.map((after) => ({ relation: 'created' as const, before: null, after })),
			...retired.map((before) => ({ relation: 'retired' as const, before, after: null })),
		],
	};
	registerLayoutSurfaceLineage(candidate, plan.surfaceLineage ?? []);
	return { kind: 'prepared', candidate };
}

function terraceCreatePlanner(): DomainPlanner<ProjectEnvelope> {
	return layoutPlanner(LAYOUT_TERRACE_CREATE_KIND, (request) => {
		const value = record(request.intent.payload, [
			'regionId',
			'roomId',
			'footprint',
			'elevation',
			'thickness',
		]);
		const footprint = readRing(value?.footprint);
		if (
			value === null ||
			footprint === null ||
			!finite(value.elevation) ||
			!finite(value.thickness)
		)
			return rejected(
				'invalid-value',
				'A Terrace needs its ids, a footprint, an elevation and a thickness.',
			);
		if (request.intent.targets.length !== 0)
			return rejected('invalid-value', 'A Terrace birth addresses no existing subject.');
		const captured = readCapturedOperation(request);
		if ('kind' in captured) return captured;
		const roomId = floorSpaceIdFromCapture(captured.capture);
		const regionId = layoutCapturedId(captured.capture, 'region');
		if (value.roomId !== roomId || value.regionId !== regionId) {
			return rejected('invalid-value', "The Terrace payload does not name this operation's ids.");
		}
		const plan = planCreateTerrace({
			baseline: request.snapshot.domain.source.units.layout.data,
			capture: captured.capture,
			intent: { footprint, elevation: value.elevation, thickness: value.thickness },
		});
		if (plan.kind === 'rejected') return rejected(plan.rejection.code, plan.rejection.message);
		const outcome = preparedLayoutCandidate(
			request,
			LAYOUT_TERRACE_CREATE_KIND,
			{ kind: 'region', id: regionId },
			plan.document,
			['regions'],
			{ created: true, surfaceLineage: [] },
		);
		return withFloorSpaceCorrespondence(request, outcome, plan);
	});
}

function spaceMakePlanner(): DomainPlanner<ProjectEnvelope> {
	return layoutPlanner(LAYOUT_SPACE_MAKE_KIND, (request) => {
		const value = record(request.intent.payload, ['regionId', 'roomId']);
		const regionId = value?.regionId;
		if (typeof regionId !== 'string' || regionId.length === 0)
			return rejected('invalid-value', 'Make a space needs one floor Region.');
		const target = request.intent.targets[0];
		if (
			request.intent.targets.length !== 1 ||
			target?.subject.kind !== 'region' ||
			target.subject.id !== regionId
		) {
			return rejected('invalid-value', `The intent must address the floor "${regionId}".`);
		}
		const captured = readCapturedOperation(request);
		if ('kind' in captured) return captured;
		if (value?.roomId !== floorSpaceIdFromCapture(captured.capture)) {
			return rejected(
				'invalid-value',
				"The Make a space payload does not name this operation's id.",
			);
		}
		const plan = planMakeFloorSpace(
			request.snapshot.domain.source.units.layout.data,
			regionId,
			captured.capture,
		);
		if (plan.kind === 'rejected') return rejected(plan.rejection.code, plan.rejection.message);
		const outcome = preparedLayoutCandidate(
			request,
			LAYOUT_SPACE_MAKE_KIND,
			{ kind: 'region', id: regionId },
			plan.document,
			[],
			{ surfaceLineage: plan.surfaceLineage ?? [] },
		);
		return withFloorSpaceCorrespondence(request, outcome, plan);
	});
}

/** Terrace and Make a space, one operation kind each. */
export function createFloorSpacePlanners(): readonly DomainPlanner<ProjectEnvelope>[] {
	return [terraceCreatePlanner(), spaceMakePlanner()];
}
