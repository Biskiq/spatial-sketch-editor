/**
 * ML10 — the void operation set.
 *
 * One `DomainPlanner` per writable void fact, each delegating to a retained
 * planner in `@portfolio/layout-core/room`. Nothing here mutates a document by
 * hand: the document gate, the stage's material evaluation and the void
 * planners decide, so an accepted candidate is a real current-format Layout.
 *
 * **Addressing.** A void is a first-class F.1 Layout subject on its owning Level.
 * Every edit addresses that `void` subject and reports the exact `voids` field the
 * operation changed; a birth addresses no existing subject.
 */
import {
	allocateCapturedId,
	layoutIdCaptureInput,
	layoutWorkingLevelInput,
	readLayoutIdCapture,
	readLayoutWorkingLevel,
	type LayoutIdCapture,
} from '@portfolio/layout-core/plan';
import {
	planCreateVoid,
	planMoveVoid,
	planRemoveVoid,
	planRenameVoid,
	planRotateVoid,
	planSetVoidCuts,
	planSetVoidSize,
	planSetVoidSpan,
	type VoidPlan,
} from '@portfolio/layout-core/room';
import type { LayoutDocumentWallFirst, LayoutVoid } from '@portfolio/layout-core/wall';
import type { LayoutVec2 } from '@portfolio/layout-core/geometry';
import type {
	AuthoringIntent,
	DomainPlanner,
	PlannerOutcome,
	PlannerRequest,
} from '@portfolio/project-model/f4';
import type { ProjectEnvelope } from '@portfolio/project-model/units';

import { stageLayout, type StageAdapterServices } from '$lib/authoring/stage/stage-adapter-host';

import { layoutPlanner, layoutSubjectReference, preparedLayoutCandidate } from './precision';

export const LAYOUT_VOID_CREATE_KIND = 'layout-void-create';
export const LAYOUT_VOID_MOVE_KIND = 'layout-void-move';
export const LAYOUT_VOID_SIZE_KIND = 'layout-void-size';
export const LAYOUT_VOID_ROTATE_KIND = 'layout-void-rotate';
export const LAYOUT_VOID_SPAN_KIND = 'layout-void-span';
export const LAYOUT_VOID_CUTS_KIND = 'layout-void-cuts';
export const LAYOUT_VOID_NAME_KIND = 'layout-void-name';
export const LAYOUT_VOID_REMOVE_KIND = 'layout-void-remove';

type Payload = Readonly<Record<string, unknown>>;

const PAYLOAD_KEYS: Readonly<Record<string, readonly string[]>> = {
	[LAYOUT_VOID_CREATE_KIND]: [
		'voidId',
		'levelId',
		'center',
		'width',
		'depth',
		'rotation',
		'cuts',
		'bottom',
		'top',
		'name',
	],
	[LAYOUT_VOID_MOVE_KIND]: ['voidId', 'deltaX', 'deltaZ'],
	[LAYOUT_VOID_SIZE_KIND]: ['voidId', 'width', 'depth'],
	[LAYOUT_VOID_ROTATE_KIND]: ['voidId', 'rotation'],
	[LAYOUT_VOID_SPAN_KIND]: ['voidId', 'bottom', 'top'],
	[LAYOUT_VOID_CUTS_KIND]: ['voidId', 'cuts'],
	[LAYOUT_VOID_NAME_KIND]: ['voidId', 'name'],
	[LAYOUT_VOID_REMOVE_KIND]: ['voidId'],
};

const OPTIONAL_PAYLOAD_KEYS: Readonly<Record<string, readonly string[]>> = {
	[LAYOUT_VOID_CREATE_KIND]: ['name'],
	[LAYOUT_VOID_NAME_KIND]: ['name'],
};

function rejected(code: string, message: string): PlannerOutcome<ProjectEnvelope> {
	return { kind: 'rejected', code, message, diagnostics: [] };
}

function opaqueId(value: unknown): value is string {
	return typeof value === 'string' && value.length > 0;
}

function finiteNumber(value: unknown): value is number {
	return typeof value === 'number' && Number.isFinite(value);
}

function readPayload(
	kind: string,
	payload: AuthoringIntent['payload'],
): { readonly value: Payload } | { readonly message: string } {
	if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
		return { message: 'The operation payload must be an object.' };
	}
	const record = payload as Payload;
	const expected = PAYLOAD_KEYS[kind]!;
	const allowed = [...expected, ...(OPTIONAL_PAYLOAD_KEYS[kind] ?? [])];
	const unknown = Object.keys(record).filter((key) => !allowed.includes(key));
	if (unknown.length > 0)
		return { message: `The ${kind} payload cannot carry ${unknown.join(', ')}.` };
	for (const key of expected) {
		if (!(key in record) && !(OPTIONAL_PAYLOAD_KEYS[kind] ?? []).includes(key)) {
			return { message: `The ${kind} payload is missing "${key}".` };
		}
	}
	return { value: record };
}

function readPoint(value: unknown): LayoutVec2 | null {
	return Array.isArray(value) &&
		value.length === 2 &&
		finiteNumber(value[0]) &&
		finiteNumber(value[1])
		? [value[0], value[1]]
		: null;
}

function readCutIds(value: unknown): string[] | null {
	if (!Array.isArray(value) || !value.every(opaqueId)) return null;
	return [...new Set(value)].sort();
}

function readName(value: unknown): string | null | undefined {
	// Absent and explicit null both mean "no name"; any other non-string is
	// malformed and refuses below.
	if (value === undefined || value === null) return null;
	if (typeof value !== 'string') return undefined;
	return value;
}

/** The void's owning Level, or the message that names the stale id. */
function levelOfVoid(document: LayoutDocumentWallFirst, voidId: string): string | null {
	return document.voids.find((voidRecord) => voidRecord.id === voidId)?.levelId ?? null;
}

/**
 * Address the opening itself. A stale document still refuses at F.1 exactly as
 * any other subject edit would: the void must exist at its owning Level.
 */
function addressedVoid(
	request: PlannerRequest<ProjectEnvelope>,
	voidId: string,
): { readonly ok: true } | { readonly ok: false; readonly message: string } {
	if (request.intent.targets.length !== 1) {
		return { ok: false, message: 'A void edit addresses exactly one opening.' };
	}
	const target = request.intent.targets[0]!;
	if (
		target.domain !== 'layout' ||
		target.subject.kind !== 'void' ||
		target.subject.id !== voidId
	) {
		return { ok: false, message: `The intent must address the opening "${voidId}" it edits.` };
	}
	return { ok: true };
}

function addressedBirth(
	request: PlannerRequest<ProjectEnvelope>,
): { readonly ok: true } | { readonly ok: false; readonly message: string } {
	return request.intent.targets.length === 0
		? { ok: true }
		: { ok: false, message: 'An opening birth addresses no existing subject.' };
}

function capturedIdentity(
	request: PlannerRequest<ProjectEnvelope>,
): { readonly capture: LayoutIdCapture; readonly levelId: string } | { readonly message: string } {
	const capture = readLayoutIdCapture(request.intent.capturedInputs);
	if (capture === null)
		return { message: 'The opening must capture its identity before evaluation.' };
	const levelId = readLayoutWorkingLevel(request.intent.capturedInputs);
	if (levelId === null)
		return { message: 'The intent must capture its working Layout level before evaluation.' };
	return { capture, levelId };
}

function documentIds(document: LayoutDocumentWallFirst): Set<string> {
	const ids = new Set<string>(document.levels.map((level) => level.id));
	for (const collection of [
		document.junctions,
		document.walls,
		document.rooms,
		document.openings,
		document.objects,
		document.regions,
		document.voids,
	]) {
		for (const entry of collection as readonly { id: string }[]) ids.add(entry.id);
	}
	return ids;
}

/** The id one birth capture derives; the same answer the planner allocates. */
export function voidIdFromCapture(
	document: LayoutDocumentWallFirst,
	capture: LayoutIdCapture,
): string {
	return allocateCapturedId(documentIds(document), 'void', capture);
}

function voidPlanOutcome(
	request: PlannerRequest<ProjectEnvelope>,
	kind: string,
	_levelId: string,
	plan: VoidPlan,
	fields: readonly string[],
	lifecycle: 'created' | 'retired' | 'preserved' = 'preserved',
): PlannerOutcome<ProjectEnvelope> {
	if (plan.kind === 'rejected') return rejected(plan.rejection.code, plan.rejection.message);
	// A void is its own F.1 subject. Every edit is one preserved subject; a birth
	// and a delete are explicit lifecycle entries against it.
	return preparedLayoutCandidate(
		request,
		kind,
		{ kind: 'void', id: plan.voidId },
		plan.document,
		fields,
		{
			surfaceLineage: [],
			...(lifecycle === 'created' ? { created: true } : {}),
			...(lifecycle === 'retired' ? { retired: true } : {}),
		},
	);
}

/* --- Intent builders --------------------------------------------------- */

function voidReference(
	voidId: string,
	levelId: string,
	contentRevision: string,
): AuthoringIntent['targets'][number] {
	return layoutSubjectReference({ kind: 'void', id: voidId, contentRevision, levelId });
}

function voidIntent(input: {
	readonly kind: string;
	readonly levelId: string;
	readonly targets: AuthoringIntent['targets'];
	readonly payload: AuthoringIntent['payload'];
	readonly operationId: string;
	readonly projectId: string;
	readonly revisionId: string;
	readonly contentRevision: string;
	readonly capture?: LayoutIdCapture;
}): AuthoringIntent {
	return {
		version: 1,
		kind: input.kind,
		operationId: input.operationId,
		expectedRevision: { projectId: input.projectId, revisionId: input.revisionId },
		targets: [...input.targets],
		payload: input.payload,
		capturedInputs: [
			layoutWorkingLevelInput(input.levelId),
			...(input.capture === undefined ? [] : [layoutIdCaptureInput(input.capture)]),
		],
		allocatedIds: [],
	};
}

export function voidCreateIntent(input: {
	readonly voidId: string;
	readonly levelId: string;
	readonly center: LayoutVec2;
	readonly width: number;
	readonly depth: number;
	readonly rotation: number;
	readonly cuts: readonly string[];
	readonly bottom: number;
	readonly top: number;
	readonly capture: LayoutIdCapture;
	readonly operationId: string;
	readonly projectId: string;
	readonly revisionId: string;
	readonly contentRevision: string;
}): AuthoringIntent {
	return voidIntent({
		kind: LAYOUT_VOID_CREATE_KIND,
		levelId: input.levelId,
		targets: [],
		payload: {
			voidId: input.voidId,
			levelId: input.levelId,
			center: [input.center[0], input.center[1]],
			width: input.width,
			depth: input.depth,
			rotation: input.rotation,
			cuts: [...input.cuts],
			bottom: input.bottom,
			top: input.top,
		},
		operationId: input.operationId,
		projectId: input.projectId,
		revisionId: input.revisionId,
		contentRevision: input.contentRevision,
		capture: input.capture,
	});
}

export function voidEditIntent(input: {
	readonly kind: string;
	readonly voidId: string;
	readonly levelId: string;
	readonly payload: Readonly<Record<string, unknown>>;
	readonly operationId: string;
	readonly projectId: string;
	readonly revisionId: string;
	readonly contentRevision: string;
}): AuthoringIntent {
	return voidIntent({
		kind: input.kind,
		levelId: input.levelId,
		targets: [voidReference(input.voidId, input.levelId, input.contentRevision)],
		payload: { voidId: input.voidId, ...input.payload } as AuthoringIntent['payload'],
		operationId: input.operationId,
		projectId: input.projectId,
		revisionId: input.revisionId,
		contentRevision: input.contentRevision,
	});
}

/* --- Planners ---------------------------------------------------------- */

function voidCreatePlanner(): DomainPlanner<ProjectEnvelope> {
	return layoutPlanner(LAYOUT_VOID_CREATE_KIND, (request) => {
		const payload = readPayload(LAYOUT_VOID_CREATE_KIND, request.intent.payload);
		if ('message' in payload) return rejected('invalid-value', payload.message);
		const birth = addressedBirth(request);
		if (!birth.ok) return rejected('invalid-value', birth.message);
		const identity = capturedIdentity(request);
		if ('message' in identity) return rejected('invalid-value', identity.message);
		const record = payload.value;
		const center = readPoint(record.center);
		const cuts = readCutIds(record.cuts);
		const name = readName(record.name);
		if (
			!opaqueId(record.voidId) ||
			!opaqueId(record.levelId) ||
			center === null ||
			cuts === null ||
			!finiteNumber(record.width) ||
			!finiteNumber(record.depth) ||
			!finiteNumber(record.rotation) ||
			!finiteNumber(record.bottom) ||
			!finiteNumber(record.top) ||
			name === undefined
		) {
			return rejected(
				'invalid-value',
				'An opening needs its id, Level, contour, span and explicit targets.',
			);
		}
		const baseline = request.snapshot.domain.source.units.layout.data;
		const expected = voidIdFromCapture(baseline, identity.capture);
		if (record.voidId !== expected) {
			return rejected(
				'invalid-value',
				`The opening payload names '${record.voidId}', but this operation's nonce derives '${expected}'.`,
			);
		}
		const plan = planCreateVoid({
			baseline,
			capture: identity.capture,
			intent: {
				levelId: record.levelId,
				contour: {
					center,
					width: record.width,
					depth: record.depth,
					rotation: record.rotation,
				},
				cuts,
				span: { bottom: record.bottom, top: record.top },
				...(name === null ? {} : { name }),
			},
		});
		return voidPlanOutcome(
			request,
			LAYOUT_VOID_CREATE_KIND,
			record.levelId,
			plan,
			['voids'],
			'created',
		);
	});
}

function voidMovePlanner(): DomainPlanner<ProjectEnvelope> {
	return layoutPlanner(LAYOUT_VOID_MOVE_KIND, (request) => {
		const payload = readPayload(LAYOUT_VOID_MOVE_KIND, request.intent.payload);
		if ('message' in payload) return rejected('invalid-value', payload.message);
		const { voidId, deltaX, deltaZ } = payload.value;
		if (!opaqueId(voidId) || !finiteNumber(deltaX) || !finiteNumber(deltaZ)) {
			return rejected('invalid-value', 'An opening move needs one id and a finite X/Z delta.');
		}
		const baseline = request.snapshot.domain.source.units.layout.data;
		const levelId = levelOfVoid(baseline, voidId);
		if (levelId === null) return rejected('unknown-void', `Unknown opening '${voidId}'.`);
		const addressed = addressedVoid(request, voidId);
		if (!addressed.ok) return rejected('invalid-value', addressed.message);
		return voidPlanOutcome(
			request,
			LAYOUT_VOID_MOVE_KIND,
			levelId,
			planMoveVoid(baseline, voidId, [deltaX, deltaZ]),
			['voids'],
		);
	});
}

function voidSizePlanner(): DomainPlanner<ProjectEnvelope> {
	return layoutPlanner(LAYOUT_VOID_SIZE_KIND, (request) => {
		const payload = readPayload(LAYOUT_VOID_SIZE_KIND, request.intent.payload);
		if ('message' in payload) return rejected('invalid-value', payload.message);
		const { voidId, width, depth } = payload.value;
		if (!opaqueId(voidId) || !finiteNumber(width) || !finiteNumber(depth)) {
			return rejected(
				'invalid-value',
				'An opening size needs one id and a finite width and depth.',
			);
		}
		const baseline = request.snapshot.domain.source.units.layout.data;
		const levelId = levelOfVoid(baseline, voidId);
		if (levelId === null) return rejected('unknown-void', `Unknown opening '${voidId}'.`);
		const addressed = addressedVoid(request, voidId);
		if (!addressed.ok) return rejected('invalid-value', addressed.message);
		return voidPlanOutcome(
			request,
			LAYOUT_VOID_SIZE_KIND,
			levelId,
			planSetVoidSize(baseline, voidId, { width, depth }),
			['voids'],
		);
	});
}

function voidRotatePlanner(): DomainPlanner<ProjectEnvelope> {
	return layoutPlanner(LAYOUT_VOID_ROTATE_KIND, (request) => {
		const payload = readPayload(LAYOUT_VOID_ROTATE_KIND, request.intent.payload);
		if ('message' in payload) return rejected('invalid-value', payload.message);
		const { voidId, rotation } = payload.value;
		if (!opaqueId(voidId) || !finiteNumber(rotation)) {
			return rejected('invalid-value', 'An opening rotation needs one id and a finite angle.');
		}
		const baseline = request.snapshot.domain.source.units.layout.data;
		const levelId = levelOfVoid(baseline, voidId);
		if (levelId === null) return rejected('unknown-void', `Unknown opening '${voidId}'.`);
		const addressed = addressedVoid(request, voidId);
		if (!addressed.ok) return rejected('invalid-value', addressed.message);
		return voidPlanOutcome(
			request,
			LAYOUT_VOID_ROTATE_KIND,
			levelId,
			planRotateVoid(baseline, voidId, rotation),
			['voids'],
		);
	});
}

function voidSpanPlanner(): DomainPlanner<ProjectEnvelope> {
	return layoutPlanner(LAYOUT_VOID_SPAN_KIND, (request) => {
		const payload = readPayload(LAYOUT_VOID_SPAN_KIND, request.intent.payload);
		if ('message' in payload) return rejected('invalid-value', payload.message);
		const { voidId, bottom, top } = payload.value;
		if (!opaqueId(voidId) || !finiteNumber(bottom) || !finiteNumber(top)) {
			return rejected('invalid-value', 'An opening span needs one id and a finite bottom and top.');
		}
		const baseline = request.snapshot.domain.source.units.layout.data;
		const levelId = levelOfVoid(baseline, voidId);
		if (levelId === null) return rejected('unknown-void', `Unknown opening '${voidId}'.`);
		const addressed = addressedVoid(request, voidId);
		if (!addressed.ok) return rejected('invalid-value', addressed.message);
		return voidPlanOutcome(
			request,
			LAYOUT_VOID_SPAN_KIND,
			levelId,
			planSetVoidSpan(baseline, voidId, { bottom, top }),
			['voids'],
		);
	});
}

function voidCutsPlanner(): DomainPlanner<ProjectEnvelope> {
	return layoutPlanner(LAYOUT_VOID_CUTS_KIND, (request) => {
		const payload = readPayload(LAYOUT_VOID_CUTS_KIND, request.intent.payload);
		if ('message' in payload) return rejected('invalid-value', payload.message);
		const voidId = payload.value.voidId;
		const cuts = readCutIds(payload.value.cuts);
		if (!opaqueId(voidId) || cuts === null) {
			return rejected(
				'invalid-value',
				'An opening target edit needs one id and a list of Region ids.',
			);
		}
		const baseline = request.snapshot.domain.source.units.layout.data;
		const levelId = levelOfVoid(baseline, voidId);
		if (levelId === null) return rejected('unknown-void', `Unknown opening '${voidId}'.`);
		const addressed = addressedVoid(request, voidId);
		if (!addressed.ok) return rejected('invalid-value', addressed.message);
		return voidPlanOutcome(
			request,
			LAYOUT_VOID_CUTS_KIND,
			levelId,
			planSetVoidCuts(baseline, voidId, cuts),
			['voids'],
		);
	});
}

function voidNamePlanner(): DomainPlanner<ProjectEnvelope> {
	return layoutPlanner(LAYOUT_VOID_NAME_KIND, (request) => {
		const payload = readPayload(LAYOUT_VOID_NAME_KIND, request.intent.payload);
		if ('message' in payload) return rejected('invalid-value', payload.message);
		const voidId = payload.value.voidId;
		const name = readName(payload.value.name);
		if (!opaqueId(voidId) || name === undefined) {
			return rejected('invalid-value', 'An opening name needs one id and a string or null.');
		}
		const baseline = request.snapshot.domain.source.units.layout.data;
		const levelId = levelOfVoid(baseline, voidId);
		if (levelId === null) return rejected('unknown-void', `Unknown opening '${voidId}'.`);
		const addressed = addressedVoid(request, voidId);
		if (!addressed.ok) return rejected('invalid-value', addressed.message);
		return voidPlanOutcome(
			request,
			LAYOUT_VOID_NAME_KIND,
			levelId,
			planRenameVoid(baseline, voidId, { name }),
			['voids', 'name'],
		);
	});
}

function voidRemovePlanner(): DomainPlanner<ProjectEnvelope> {
	return layoutPlanner(LAYOUT_VOID_REMOVE_KIND, (request) => {
		const payload = readPayload(LAYOUT_VOID_REMOVE_KIND, request.intent.payload);
		if ('message' in payload) return rejected('invalid-value', payload.message);
		const voidId = payload.value.voidId;
		if (!opaqueId(voidId)) return rejected('invalid-value', 'Removing an opening needs its id.');
		const baseline = request.snapshot.domain.source.units.layout.data;
		const levelId = levelOfVoid(baseline, voidId);
		if (levelId === null) return rejected('unknown-void', `Unknown opening '${voidId}'.`);
		const addressed = addressedVoid(request, voidId);
		if (!addressed.ok) return rejected('invalid-value', addressed.message);
		return voidPlanOutcome(
			request,
			LAYOUT_VOID_REMOVE_KIND,
			levelId,
			planRemoveVoid(baseline, voidId),
			['voids'],
			'retired',
		);
	});
}

/** Every ML10 void planner, one operation kind each. */
export function createVoidPlanners(): readonly DomainPlanner<ProjectEnvelope>[] {
	return [
		voidCreatePlanner(),
		voidMovePlanner(),
		voidSizePlanner(),
		voidRotatePlanner(),
		voidSpanPlanner(),
		voidCutsPlanner(),
		voidNamePlanner(),
		voidRemovePlanner(),
	];
}

/**
 * The Card header's name writer for one opening. The value is the accepted
 * document's; the commit is the same `layout-void-name` operation every other
 * edit uses.
 */
export function layoutVoidNameTarget(
	services: StageAdapterServices,
	voidId: string,
): {
	readonly value: string;
	commit(
		name: string,
	): Promise<{ kind: 'accepted' } | { kind: 'refused'; code: string; message: string }>;
} {
	const document = stageLayout(services.stage.snapshot());
	const voidRecord: LayoutVoid | undefined = document.voids.find(({ id }) => id === voidId);
	return {
		value: voidRecord?.name ?? '',
		async commit(name: string) {
			const snapshot = services.stage.snapshot();
			const layout = stageLayout(snapshot);
			const levelId = layout.voids.find(({ id }) => id === voidId)?.levelId;
			if (levelId === undefined) {
				return { kind: 'refused', code: 'unknown-void', message: `Unknown opening '${voidId}'.` };
			}
			const outcome = await services.authoring.accept(
				voidEditIntent({
					kind: LAYOUT_VOID_NAME_KIND,
					voidId,
					levelId,
					payload: { voidId, name },
					operationId: globalThis.crypto.randomUUID(),
					projectId: snapshot.acceptedRevision.projectId,
					revisionId: services.authoring.acceptedRevision().revisionId,
					contentRevision: snapshot.domain.unitRevisions.layout,
				}),
			);
			if (outcome.kind === 'refused') {
				return { kind: 'refused', code: outcome.code, message: outcome.message };
			}
			return { kind: 'accepted' };
		},
	};
}

/** The accepted document's opening, or `undefined` for a stale selection. */
export function acceptedVoid(
	document: LayoutDocumentWallFirst,
	voidId: string,
): LayoutVoid | undefined {
	return document.voids.find(({ id }) => id === voidId);
}
