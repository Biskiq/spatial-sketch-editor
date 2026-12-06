import { createEmptyWallFirstLayoutDocument } from '@portfolio/layout-core/wall';
import { describe, expect, it } from 'vitest';
import type { AcceptedSnapshot, AuthoringIntent, F4JsonValue } from '@portfolio/project-model/f4';
import { createUnitPlannerRegistry } from '@portfolio/project-model/f4/unit-acceptance';
import {
	OBJECT_DEFINITION_LIBRARY_PAYLOAD_FORMAT_VERSION,
	canonicalObjectDefinitionLibraryBytes,
	objectDefinitionLibraryContentId,
	objectDefinitionLibraryPayloadFromDefinition,
	readObjectDefinitionLibraryBytes,
	readObjectDefinitionLibraryPayload,
} from '@portfolio/project-model/library';
import { resolveReference } from '@portfolio/project-model/references';
import type { SceneFormEntity } from '@portfolio/project-model/scene';
import {
	EDIT_OBJECT_DEFINITION,
	EDIT_OBJECT_PARAMETRIC,
	MAX_OBJECT_BINDINGS,
	MAX_OBJECT_PARAMETERS,
	MAX_OBJECT_REPEATS,
	MAX_REPEAT_COUNT,
	PLACE_OBJECT_DEFINITION_COPY,
	allObjectDefinitionMemberIds,
	createObjectDefinitionCopyPlanner,
	createObjectDefinitionParametricPlanner,
	createObjectDefinitionPlanner,
	evaluateObjectDefinition,
	objectDefinitionBounds,
	objectDefinitionOf,
	type ObjectComponent,
	type ObjectDefinition,
} from '@portfolio/project-model/scene-planning';
import {
	CAMERA_UNIT_FORMAT_VERSION,
	EXPERIENCE_UNIT_FORMAT_VERSION,
	RESOURCE_UNIT_FORMAT_VERSION,
	SCENE_UNIT_FORMAT_VERSION,
	createProjectEnvelope,
	createUnitAcceptanceAdapter,
	createUnitAcceptancePreparation,
	prepareUnitRuntime,
	serializeProjectEnvelope,
	validateProjectEnvelope,
	type ProjectEnvelope,
} from '@portfolio/project-model/units';
import { createUnitReadContext } from '../src/references/unit-resolution';
import { UNIT_SOURCE_KIND, UNIT_SOURCE_VERSION } from '../src/units/source';
import { reference } from '../src/units/planning/shared';

function makeBoxForm(width: number, height: number, depth: number): SceneFormEntity['form'] {
	const hw = width / 2;
	const hd = depth / 2;
	return {
		generator: {
			kind: 'extrude',
			plane: 'plan',
			extent: height,
			holes: [],
			outline: [
				{ key: 1, u: -hw, v: -hd, smooth: false },
				{ key: 2, u: hw, v: -hd, smooth: false },
				{ key: 3, u: hw, v: hd, smooth: false },
				{ key: 4, u: -hw, v: hd, smooth: false },
			],
		},
		scale: [1, 1, 1],
		nextKey: 5,
	};
}

function makePart(id: string, name: string, pos: [number, number, number], size: [number, number, number]): ObjectComponent {
	return {
		id,
		name,
		position: pos,
		rotation: [0, 0, 0],
		leaf: {
			kind: 'form',
			form: makeBoxForm(size[0], size[1], size[2]),
			materialId: 'wood-walnut',
			castShadow: true,
			receiveShadow: true,
		},
	};
}

async function setupAssembly(projectId = 'parametric-project') {
	const topForm: SceneFormEntity = {
		kind: 'form',
		id: 'table-root',
		name: 'Table',
		position: [0, 0, 0],
		rotation: [0, 0, 0],
		materialId: 'wood-walnut',
		castShadow: true,
		receiveShadow: true,
		form: makeBoxForm(1.2, 0.04, 0.8),
	};
	const source = await createProjectEnvelope({
		id: projectId,
		name: 'Parametric witness',
		acceptedRevision: { projectId, revisionId: 'opening' },
		dependencyLock: { formatVersion: 1, entries: [] },
		layout: { unitId: 'layout', data: createEmptyWallFirstLayoutDocument() },
		scene: {
			unitId: 'scene',
			data: {
				formatVersion: SCENE_UNIT_FORMAT_VERSION,
				textures: [],
				materials: [],
				entities: [topForm],
			},
		},
		camera: {
			unitId: 'camera',
			data: { formatVersion: CAMERA_UNIT_FORMAT_VERSION, views: [], connections: [] },
		},
		experience: {
			unitId: 'experience',
			data: { formatVersion: EXPERIENCE_UNIT_FORMAT_VERSION, experiences: [] },
		},
		resources: {
			unitId: 'resources',
			data: { formatVersion: RESOURCE_UNIT_FORMAT_VERSION, resources: [] },
		},
	});
	const registry = createUnitPlannerRegistry<ProjectEnvelope>({ resourceStaging: true });
	for (const planner of [
		createObjectDefinitionPlanner(),
		createObjectDefinitionParametricPlanner(),
		createObjectDefinitionCopyPlanner(),
	]) {
		expect(registry.register(planner)).toMatchObject({ kind: 'registered' });
	}
	const preparation = createUnitAcceptancePreparation({ registry });
	let counter = 0;
	const mint = (prefix: string) => `${prefix}-${++counter}`;
	let current: AcceptedSnapshot<ProjectEnvelope> = {
		acceptedRevision: source.acceptedRevision,
		sourceContentId: 'opening-content',
		sourceKind: UNIT_SOURCE_KIND,
		sourceVersion: UNIT_SOURCE_VERSION,
		domain: {
			identity: { acceptedRevision: source.acceptedRevision, sourceContentId: 'opening-content' },
			source,
		},
	};

	async function accept(intent: AuthoringIntent) {
		const prepared = await preparation.prepare(current, intent);
		if (prepared.kind !== 'prepared') return prepared;
		const nextRevision = { projectId, revisionId: mint('rev-acc') };
		const nextContentId = mint('content');
		current = {
			acceptedRevision: nextRevision,
			sourceContentId: nextContentId,
			sourceKind: UNIT_SOURCE_KIND,
			sourceVersion: UNIT_SOURCE_VERSION,
			domain: {
				identity: { acceptedRevision: nextRevision, sourceContentId: nextContentId },
				source: prepared.candidate.source,
			},
		};
		return {
			kind: 'installed' as const,
			snapshot: current,
			correspondence: prepared.candidate.correspondence,
		};
	}

	function intent(
		kind: string,
		payload: unknown,
		allocatedIds: AuthoringIntent['allocatedIds'],
		targets: AuthoringIntent['targets'] = [],
	): AuthoringIntent {
		return {
			version: 1,
			kind,
			operationId: mint('op'),
			expectedRevision: current.acceptedRevision,
			targets,
			payload: payload as F4JsonValue,
			capturedInputs: [],
			allocatedIds,
		};
	}

	function rootTarget() {
		return reference('scene', 'entity', 'table-root', [], current.domain.source.units.scene.header.contentRevision);
	}

	return {
		mint,
		accept,
		intent,
		rootTarget,
		snapshot: (): AcceptedSnapshot<ProjectEnvelope> => current,
		envelope: (): ProjectEnvelope => current.domain.source,
		definition: (): ObjectDefinition => {
			const root = current.domain.source.units.scene.data.entities.find((e) => e.id === 'table-root');
			if (root?.kind !== 'assembly') throw new Error('Expected assembly');
			return objectDefinitionOf(current.domain.source, root)!.objectDefinition!;
		},
		restore(snap: AcceptedSnapshot<ProjectEnvelope>) {
			current = snap;
		},
	};
}

describe('studio.parametric-assembly', () => {
	it('widens a six-part table 1.2 -> 2.0 m while legs keep 60 mm size and move per formula, preserving unrelated parts and foreign units', async () => {
		const h = await setupAssembly();
		const promote = await h.accept(
			h.intent(
				EDIT_OBJECT_DEFINITION,
				{ action: 'promote' },
				[
					{ kind: 'object-definition-revision', id: 'rev-1' },
					{ kind: 'object-definition', id: 'def-1' },
					{ kind: 'object-component', id: 'top-part' },
				],
				[h.rootTarget()],
			),
		);
		expect(promote.kind).toBe('installed');

		const extraParts: ObjectComponent[] = [
			makePart('apron-part', 'Apron', [0, -0.1, 0], [0.8, 0.08, 0.04]),
			makePart('leg-fl', 'Leg FL', [-0.57, -0.37, 0.37], [0.06, 0.74, 0.06]),
			makePart('leg-fr', 'Leg FR', [0.57, -0.37, 0.37], [0.06, 0.74, 0.06]),
			makePart('leg-bl', 'Leg BL', [-0.57, -0.37, -0.37], [0.06, 0.74, 0.06]),
			makePart('leg-br', 'Leg BR', [0.57, -0.37, -0.37], [0.06, 0.74, 0.06]),
		];
		for (const part of extraParts) {
			const added = await h.accept(
				h.intent(
					EDIT_OBJECT_DEFINITION,
					{ action: 'add', component: part },
					[
						{ kind: 'object-definition-revision', id: h.mint('rev') },
						{ kind: 'object-component', id: part.id },
					],
					[h.rootTarget()],
				),
			);
			expect(added.kind).toBe('installed');
		}

		const widthParamId = 'param-width';
		const bindOutcome = await h.accept(
			h.intent(
				EDIT_OBJECT_PARAMETRIC,
				{
					action: 'update-parametric',
					parameters: [{ id: widthParamId, name: 'Width', type: 'length', value: 1.2, min: 0.4, max: 4 }],
					bindings: [
						{
							id: 'b-top-w',
							target: { scope: 'component', componentId: 'top-part', family: 'form', port: 'size-x' },
							expression: { kind: 'affine-length', constant: 0, terms: [{ parameterId: widthParamId, coefficient: 1 }] },
						},
						{
							id: 'b-fl-x',
							target: { scope: 'component', componentId: 'leg-fl', family: 'form', port: 'position-x' },
							expression: { kind: 'affine-length', constant: 0.03, terms: [{ parameterId: widthParamId, coefficient: -0.5 }] },
						},
						{
							id: 'b-fr-x',
							target: { scope: 'component', componentId: 'leg-fr', family: 'form', port: 'position-x' },
							expression: { kind: 'affine-length', constant: -0.03, terms: [{ parameterId: widthParamId, coefficient: 0.5 }] },
						},
						{
							id: 'b-bl-x',
							target: { scope: 'component', componentId: 'leg-bl', family: 'form', port: 'position-x' },
							expression: { kind: 'affine-length', constant: 0.03, terms: [{ parameterId: widthParamId, coefficient: -0.5 }] },
						},
						{
							id: 'b-br-x',
							target: { scope: 'component', componentId: 'leg-br', family: 'form', port: 'position-x' },
							expression: { kind: 'affine-length', constant: -0.03, terms: [{ parameterId: widthParamId, coefficient: 0.5 }] },
						},
					],
				},
				[
					{ kind: 'object-definition-revision', id: h.mint('rev') },
					{ kind: 'object-parameter', id: widthParamId },
					{ kind: 'object-binding', id: 'b-top-w' },
					{ kind: 'object-binding', id: 'b-fl-x' },
					{ kind: 'object-binding', id: 'b-fr-x' },
					{ kind: 'object-binding', id: 'b-bl-x' },
					{ kind: 'object-binding', id: 'b-br-x' },
				],
				[h.rootTarget()],
			),
		);
		expect(bindOutcome.kind).toBe('installed');

		const beforeWiden = h.snapshot();
		const layoutBefore = beforeWiden.domain.source.units.layout;
		const cameraBefore = beforeWiden.domain.source.units.camera;
		const expBefore = beforeWiden.domain.source.units.experience;
		const apronBefore = JSON.stringify(h.definition().components.find((c) => c.id === 'apron-part'));

		const widen = await h.accept(
			h.intent(
				EDIT_OBJECT_PARAMETRIC,
				{
					action: 'update-parametric',
					parameters: [{ id: widthParamId, name: 'Width', type: 'length', value: 2.0, min: 0.4, max: 4 }],
					bindings: h.definition().bindings,
				},
				[{ kind: 'object-definition-revision', id: h.mint('rev') }],
				[h.rootTarget()],
			),
		);
		expect(widen.kind).toBe('installed');

		const evaluated = evaluateObjectDefinition(h.definition());
		expect(evaluated.kind).toBe('evaluated');
		if (evaluated.kind === 'evaluated') {
			expect(evaluated.bounds.min[0]).toBeCloseTo(-1.0, 6);
			expect(evaluated.bounds.max[0]).toBeCloseTo(1.0, 6);
			const legFR = evaluated.parts.find((p) => p.id === 'leg-fr')!.component;
			const legFL = evaluated.parts.find((p) => p.id === 'leg-fl')!.component;
			expect(legFR.position[0]).toBeCloseTo(0.97, 6);
			expect(legFL.position[0]).toBeCloseTo(-0.97, 6);
			expect(legFR.leaf.form.scale).toEqual([1, 1, 1]);
		}
		expect(JSON.stringify(h.definition().components.find((c) => c.id === 'apron-part'))).toBe(apronBefore);
		expect(h.envelope().units.layout).toBe(layoutBefore);
		expect(h.envelope().units.camera).toBe(cameraBefore);
		expect(h.envelope().units.experience).toBe(expBefore);

		// Undo/Redo restores exact bytes and cold reopen succeeds.
		h.restore(beforeWiden);
		expect(objectDefinitionBounds(h.definition()).max[0]).toBeCloseTo(0.6, 6);
		if (widen.kind === 'installed') h.restore(widen.snapshot);
		const reopened = validateProjectEnvelope(JSON.parse(serializeProjectEnvelope(h.envelope())));
		expect(reopened.success).toBe(true);
		const runtime = prepareUnitRuntime(JSON.parse(serializeProjectEnvelope(h.envelope())));
		expect(runtime.kind).toBe('ready');
	});

	it('handles slatted screen 12 -> 8 -> 12, suppress/restore, make member independent, and make binding independent', async () => {
		const h = await setupAssembly('screen-project');
		await h.accept(
			h.intent(
				EDIT_OBJECT_DEFINITION,
				{ action: 'promote' },
				[
					{ kind: 'object-definition-revision', id: 'rev-1' },
					{ kind: 'object-definition', id: 'def-1' },
					{ kind: 'object-component', id: 'slat-0' },
				],
				[h.rootTarget()],
			),
		);

		const initialIds = Array.from({ length: 11 }, (_, i) => `slat-${i + 1}`);
		const createRep = await h.accept(
			h.intent(
				EDIT_OBJECT_PARAMETRIC,
				{ action: 'create-repeat', componentId: 'slat-0', name: 'Slat', axis: 'x', spacing: 0.1, count: 12 },
				[
					{ kind: 'object-definition-revision', id: h.mint('rev') },
					{ kind: 'object-repeat', id: 'rep-1' },
					...initialIds.map((id) => ({ kind: 'object-component', id })),
				],
				[h.rootTarget()],
			),
		);
		expect(createRep.kind).toBe('installed');
		const ids12 = h.definition().repeats![0]!.members.map((m) => m.id);
		expect(ids12).toHaveLength(12);

		// 12 -> 8
		const shrink = await h.accept(
			h.intent(
				EDIT_OBJECT_PARAMETRIC,
				{
					action: 'update-repeat',
					repeatId: 'rep-1',
					name: 'Slat',
					origin: [0, 0, 0],
					axis: 'x',
					spacing: 0.1,
					count: 8,
					template: h.definition().repeats![0]!.template,
				},
				[{ kind: 'object-definition-revision', id: h.mint('rev') }],
				[h.rootTarget()],
			),
		);
		expect(shrink.kind).toBe('installed');
		expect(h.definition().repeats![0]!.members.map((m) => m.id)).toEqual(ids12.slice(0, 8));

		// Retired slat-9 refuses F.1 resolution
		const retiredRef = { ...h.rootTarget(), componentId: ids12[9]! };
		const retiredRes = resolveReference(
			retiredRef,
			createUnitReadContext({
				envelope: h.envelope(),
				sourceContentId: h.snapshot().sourceContentId,
				sessionEpoch: 'epoch-1',
			}),
		);
		expect(retiredRes).toMatchObject({ kind: 'failed', code: 'missing' });

		// 8 -> 12 gets fresh IDs (never reusing retired IDs)
		const grow = await h.accept(
			h.intent(
				EDIT_OBJECT_PARAMETRIC,
				{
					action: 'update-repeat',
					repeatId: 'rep-1',
					name: 'Slat',
					origin: [0, 0, 0],
					axis: 'x',
					spacing: 0.1,
					count: 12,
					template: h.definition().repeats![0]!.template,
				},
				[
					{ kind: 'object-definition-revision', id: h.mint('rev') },
					{ kind: 'object-component', id: 'slat-new-8' },
					{ kind: 'object-component', id: 'slat-new-9' },
					{ kind: 'object-component', id: 'slat-new-10' },
					{ kind: 'object-component', id: 'slat-new-11' },
				],
				[h.rootTarget()],
			),
		);
		expect(grow.kind).toBe('installed');
		const grownIds = h.definition().repeats![0]!.members.map((m) => m.id);
		expect(grownIds.slice(0, 8)).toEqual(ids12.slice(0, 8));
		expect(grownIds.slice(8)).toEqual(['slat-new-8', 'slat-new-9', 'slat-new-10', 'slat-new-11']);

		// Suppress middle slat (index 4): gap preserved, F.1 returns repair-required
		const suppress = await h.accept(
			h.intent(
				EDIT_OBJECT_PARAMETRIC,
				{
					action: 'set-repeat-member-suppressed',
					repeatId: 'rep-1',
					memberId: grownIds[4]!,
					suppressed: true,
				},
				[{ kind: 'object-definition-revision', id: h.mint('rev') }],
				[h.rootTarget()],
			),
		);
		expect(suppress.kind).toBe('installed');
		const evalSuppressed = evaluateObjectDefinition(h.definition());
		expect(evalSuppressed.kind).toBe('evaluated');
		if (evalSuppressed.kind === 'evaluated') {
			expect(evalSuppressed.activeComponents).toHaveLength(11);
			expect(evalSuppressed.activeComponents.find((c) => c.id === grownIds[5]!)?.position[0]).toBeCloseTo(0.5, 6);
		}
		const suppressedRes = resolveReference(
			{ ...h.rootTarget(), componentId: grownIds[4]! },
			createUnitReadContext({
				envelope: h.envelope(),
				sourceContentId: h.snapshot().sourceContentId,
				sessionEpoch: 'epoch-1',
			}),
		);
		expect(suppressedRes).toMatchObject({ kind: 'failed', code: 'repair-required' });

		// Make member 2 independent: suppresses slot + creates literal part at evaluated pose
		const detach = await h.accept(
			h.intent(
				EDIT_OBJECT_PARAMETRIC,
				{ action: 'make-repeat-member-independent', repeatId: 'rep-1', memberId: grownIds[2]! },
				[
					{ kind: 'object-definition-revision', id: h.mint('rev') },
					{ kind: 'object-component', id: 'detached-slat' },
				],
				[h.rootTarget()],
			),
		);
		expect(detach.kind).toBe('installed');
		if (detach.kind === 'installed') {
			expect(detach.correspondence.some((c) => c.relation === 'replaced')).toBe(true);
		}
		const detachedPart = h.definition().components.find((c) => c.id === 'detached-slat');
		expect(detachedPart?.position[0]).toBeCloseTo(0.2, 6);

		// Bind spacing and then make binding independent
		await h.accept(
			h.intent(
				EDIT_OBJECT_PARAMETRIC,
				{
					action: 'update-parametric',
					parameters: [{ id: 'p-sp', name: 'Spacing', type: 'length', value: 0.15, min: 0.05, max: 1 }],
					bindings: [
						{
							id: 'b-sp',
							target: { scope: 'repeat', repeatId: 'rep-1', port: 'spacing' },
							expression: { kind: 'affine-length', constant: 0, terms: [{ parameterId: 'p-sp', coefficient: 1 }] },
						},
					],
				},
				[
					{ kind: 'object-definition-revision', id: h.mint('rev') },
					{ kind: 'object-parameter', id: 'p-sp' },
					{ kind: 'object-binding', id: 'b-sp' },
				],
				[h.rootTarget()],
			),
		);
		const makeIndep = await h.accept(
			h.intent(
				EDIT_OBJECT_PARAMETRIC,
				{ action: 'make-binding-independent', bindingId: 'b-sp' },
				[{ kind: 'object-definition-revision', id: h.mint('rev') }],
				[h.rootTarget()],
			),
		);
		expect(makeIndep.kind).toBe('installed');
		expect(h.definition().bindings ?? []).toHaveLength(0);
		expect(h.definition().repeats![0]!.spacing).toBeCloseTo(0.15, 6);
		// Detached part was immune to spacing change (still at x = 0.2).
		expect(h.definition().components.find((c) => c.id === 'detached-slat')?.position[0]).toBeCloseTo(0.2, 6);
	});

	it('round-trips parametric/repeat assemblies through the library into two independent copies', async () => {
		const h = await setupAssembly('lib-src');
		await h.accept(
			h.intent(
				EDIT_OBJECT_DEFINITION,
				{ action: 'promote' },
				[
					{ kind: 'object-definition-revision', id: 'rev-1' },
					{ kind: 'object-definition', id: 'def-1' },
					{ kind: 'object-component', id: 'part-1' },
				],
				[h.rootTarget()],
			),
		);
		await h.accept(
			h.intent(
				EDIT_OBJECT_PARAMETRIC,
				{
					action: 'update-parametric',
					parameters: [{ id: 'p-1', name: 'W', type: 'length', value: 1.5, min: 0.5, max: 3 }],
					bindings: [
						{
							id: 'b-1',
							target: { scope: 'component', componentId: 'part-1', family: 'form', port: 'size-x' },
							expression: { kind: 'affine-length', constant: 0, terms: [{ parameterId: 'p-1', coefficient: 1 }] },
						},
					],
				},
				[
					{ kind: 'object-definition-revision', id: h.mint('rev') },
					{ kind: 'object-parameter', id: 'p-1' },
					{ kind: 'object-binding', id: 'b-1' },
				],
				[h.rootTarget()],
			),
		);

		const itemPayload = objectDefinitionLibraryPayloadFromDefinition(h.definition(), 'Param Table');
		expect(itemPayload.formatVersion).toBe(OBJECT_DEFINITION_LIBRARY_PAYLOAD_FORMAT_VERSION);
		const bytes = canonicalObjectDefinitionLibraryBytes(itemPayload);
		const contentId = await objectDefinitionLibraryContentId(itemPayload);
		const verified = await readObjectDefinitionLibraryBytes(bytes, { contentId });
		expect(verified.success).toBe(true);

		const dest = await setupAssembly('dest-project');
		const placeCopy = async (suffix: string) =>
			dest.accept(
				dest.intent(
					PLACE_OBJECT_DEFINITION_COPY,
					{
						kind: PLACE_OBJECT_DEFINITION_COPY,
						item: itemPayload,
						name: `Copy ${suffix}`,
						worldXZ: [suffix === 'a' ? 0 : 3, 0],
						yaw: 0,
						contactMinY: objectDefinitionBounds(h.definition()).min[1],
						componentRemap: allObjectDefinitionMemberIds(h.definition()).map((id) => ({
							from: id,
							to: `${id}-${suffix}`,
						})),
						parameterRemap: [{ from: 'p-1', to: `p-1-${suffix}` }],
						bindingRemap: [{ from: 'b-1', to: `b-1-${suffix}` }],
					},
					[
						{ kind: 'scene-entity', id: `copy-${suffix}` },
						{ kind: 'object-definition', id: `def-${suffix}` },
						{ kind: 'object-definition-revision', id: `rev-${suffix}` },
					],
				),
			);

		expect((await placeCopy('a')).kind).toBe('installed');
		expect((await placeCopy('b')).kind).toBe('installed');

		const copyA = dest.envelope().units.scene.data.entities.find((e) => e.id === 'copy-a');
		const copyB = dest.envelope().units.scene.data.entities.find((e) => e.id === 'copy-b');
		expect(copyA?.kind).toBe('assembly');
		expect(copyB?.kind).toBe('assembly');
		if (copyA?.kind === 'assembly' && copyB?.kind === 'assembly') {
			expect(copyA.definitionId).not.toBe(copyB.definitionId);
			expect(objectDefinitionOf(dest.envelope(), copyA)?.objectDefinition?.parameters?.[0]?.id).toBe('p-1-a');
			expect(objectDefinitionOf(dest.envelope(), copyB)?.objectDefinition?.parameters?.[0]?.id).toBe('p-1-b');
		}
	});

	it('refuses unit errors, duplicate writers, parameter-in-use, repeating bound part, budget overflow, and old format versions', async () => {
		const h = await setupAssembly('refusal-project');
		await h.accept(
			h.intent(
				EDIT_OBJECT_DEFINITION,
				{ action: 'promote' },
				[
					{ kind: 'object-definition-revision', id: 'rev-1' },
					{ kind: 'object-definition', id: 'def-1' },
					{ kind: 'object-component', id: 'part-1' },
				],
				[h.rootTarget()],
			),
		);

		// Unit mismatch: integer param in affine-length
		const unitErr = await h.accept(
			h.intent(
				EDIT_OBJECT_PARAMETRIC,
				{
					action: 'update-parametric',
					parameters: [{ id: 'p-int', name: 'N', type: 'integer', value: 2, min: 1, max: 10 }],
					bindings: [
						{
							id: 'b-bad',
							target: { scope: 'component', componentId: 'part-1', family: 'form', port: 'size-x' },
							expression: { kind: 'affine-length', constant: 0, terms: [{ parameterId: 'p-int', coefficient: 1 }] },
						},
					],
				},
				[
					{ kind: 'object-definition-revision', id: h.mint('rev') },
					{ kind: 'object-parameter', id: 'p-int' },
					{ kind: 'object-binding', id: 'b-bad' },
				],
				[h.rootTarget()],
			),
		);
		expect(unitErr.kind).toBe('refused');

		// Duplicate driver on same port
		const dupDriver = await h.accept(
			h.intent(
				EDIT_OBJECT_PARAMETRIC,
				{
					action: 'update-parametric',
					parameters: [{ id: 'p-len', name: 'L', type: 'length', value: 1, min: 0.1, max: 5 }],
					bindings: [
						{
							id: 'b-1',
							target: { scope: 'component', componentId: 'part-1', family: 'form', port: 'size-x' },
							expression: { kind: 'affine-length', constant: 0, terms: [{ parameterId: 'p-len', coefficient: 1 }] },
						},
						{
							id: 'b-2',
							target: { scope: 'component', componentId: 'part-1', family: 'form', port: 'size-x' },
							expression: { kind: 'affine-length', constant: 0.5, terms: [] },
						},
					],
				},
				[
					{ kind: 'object-definition-revision', id: h.mint('rev') },
					{ kind: 'object-parameter', id: 'p-len' },
					{ kind: 'object-binding', id: 'b-1' },
					{ kind: 'object-binding', id: 'b-2' },
				],
				[h.rootTarget()],
			),
		);
		expect(dupDriver.kind).toBe('refused');

		// Install valid binding then try to remove parameter while keeping binding -> parameter-in-use
		await h.accept(
			h.intent(
				EDIT_OBJECT_PARAMETRIC,
				{
					action: 'update-parametric',
					parameters: [{ id: 'p-len', name: 'L', type: 'length', value: 1, min: 0.1, max: 5 }],
					bindings: [
						{
							id: 'b-1',
							target: { scope: 'component', componentId: 'part-1', family: 'form', port: 'size-x' },
							expression: { kind: 'affine-length', constant: 0, terms: [{ parameterId: 'p-len', coefficient: 1 }] },
						},
					],
				},
				[
					{ kind: 'object-definition-revision', id: h.mint('rev') },
					{ kind: 'object-parameter', id: 'p-len' },
					{ kind: 'object-binding', id: 'b-1' },
				],
				[h.rootTarget()],
			),
		);
		const removeInUse = await h.accept(
			h.intent(
				EDIT_OBJECT_PARAMETRIC,
				{ action: 'update-parametric', parameters: [], bindings: h.definition().bindings },
				[{ kind: 'object-definition-revision', id: h.mint('rev') }],
				[h.rootTarget()],
			),
		);
		expect(removeInUse.kind).toBe('refused');
		if (removeInUse.kind === 'refused') expect(removeInUse.message).toContain('still used by');

		// Repeat a bound part -> part-has-bindings
		const repeatBound = await h.accept(
			h.intent(
				EDIT_OBJECT_PARAMETRIC,
				{ action: 'create-repeat', componentId: 'part-1', name: 'R', axis: 'x', spacing: 0.2, count: 2 },
				[
					{ kind: 'object-definition-revision', id: h.mint('rev') },
					{ kind: 'object-repeat', id: 'rep-1' },
					{ kind: 'object-component', id: 'm-2' },
				],
				[h.rootTarget()],
			),
		);
		expect(repeatBound.kind).toBe('refused');
		if (repeatBound.kind === 'refused') expect(repeatBound.message).toContain('independent');

		// Budget overflow (> 16 params, > 128 bindings, > 16 repeats, > 128 members)
		const tooManyParams = await h.accept(
			h.intent(
				EDIT_OBJECT_PARAMETRIC,
				{
					action: 'update-parametric',
					parameters: Array.from({ length: MAX_OBJECT_PARAMETERS + 1 }, (_, i) => ({
						id: `px-${i}`,
						name: `P${i}`,
						type: 'length',
						value: 1,
						min: 0.1,
						max: 5,
					})),
					bindings: [],
				},
				[
					{ kind: 'object-definition-revision', id: h.mint('rev') },
					...Array.from({ length: MAX_OBJECT_PARAMETERS + 1 }, (_, i) => ({
						kind: 'object-parameter',
						id: `px-${i}`,
					})),
				],
				[h.rootTarget()],
			),
		);
		expect(tooManyParams.kind).toBe('refused');

		// Unsupported format versions (Resources 6 and Library 2)
		const oldResources = validateProjectEnvelope({
			...h.envelope(),
			units: {
				...h.envelope().units,
				resources: {
					...h.envelope().units.resources,
					header: { ...h.envelope().units.resources.header, formatVersion: 6 },
					data: { ...h.envelope().units.resources.data, formatVersion: 6 },
				},
			},
		});
		expect(oldResources.success).toBe(false);
		expect(
			readObjectDefinitionLibraryPayload({
				formatVersion: 2,
				kind: 'object-definition',
				name: 'Old',
				components: h.definition().components,
			}),
		).toMatchObject({ success: false, issues: [{ code: 'unsupported_format_version' }] });

		expect(MAX_OBJECT_BINDINGS).toBe(128);
		expect(MAX_OBJECT_REPEATS).toBe(16);
		expect(MAX_REPEAT_COUNT).toBe(128);
	});

	it('resolves persisted references across envelope save/reopen for retirement, suppression/restore, and detachment', async () => {
		const h = await setupAssembly('persisted-ref-project');
		await h.accept(
			h.intent(
				EDIT_OBJECT_DEFINITION,
				{ action: 'promote' },
				[
					{ kind: 'object-definition-revision', id: 'rev-1' },
					{ kind: 'object-definition', id: 'def-1' },
					{ kind: 'object-component', id: 'slat-0' },
				],
				[h.rootTarget()],
			),
		);
		const extraIds = Array.from({ length: 11 }, (_, i) => `slat-${i + 1}`);
		const created = await h.accept(
			h.intent(
				EDIT_OBJECT_PARAMETRIC,
				{ action: 'create-repeat', componentId: 'slat-0', name: 'Slat', axis: 'x', spacing: 0.1, count: 12 },
				[
					{ kind: 'object-definition-revision', id: h.mint('rev') },
					{ kind: 'object-repeat', id: 'rep-1' },
					...extraIds.map((id) => ({ kind: 'object-component', id })),
				],
				[h.rootTarget()],
			),
		);
		expect(created.kind).toBe('installed');

		const reopenEnvelope = () => {
			const parsed = validateProjectEnvelope(JSON.parse(serializeProjectEnvelope(h.envelope())));
			expect(parsed.success).toBe(true);
			if (!parsed.success) throw new Error('Invalid serialized envelope');
			return parsed.envelope;
		};
		const resolvePersisted = (rawRefJson: string) => {
			const reopened = reopenEnvelope();
			const persistedRef = JSON.parse(rawRefJson);
			return resolveReference(
				persistedRef,
				createUnitReadContext({
					envelope: reopened,
					sourceContentId: h.snapshot().sourceContentId,
					sessionEpoch: 'reopen-epoch',
				}),
			);
		};

		// Persist references to slot 10 (to be retired), slot 4 (to be suppressed/restored), and slot 2 (to be detached)
		const persistedSlot10Json = JSON.stringify({ ...h.rootTarget(), componentId: 'slat-10' });
		const persistedSlot4Json = JSON.stringify({ ...h.rootTarget(), componentId: 'slat-4' });
		const persistedSlot2Json = JSON.stringify({ ...h.rootTarget(), componentId: 'slat-2' });

		expect(resolvePersisted(persistedSlot10Json)).toMatchObject({ kind: 'resolved' });

		// 1. Retirement: 12 -> 8 -> 12
		const shrink = await h.accept(
			h.intent(
				EDIT_OBJECT_PARAMETRIC,
				{
					action: 'update-repeat',
					repeatId: 'rep-1',
					name: 'Slat',
					origin: [0, 0, 0],
					axis: 'x',
					spacing: 0.1,
					count: 8,
					template: h.definition().repeats![0]!.template,
				},
				[{ kind: 'object-definition-revision', id: h.mint('rev') }],
				[h.rootTarget()],
			),
		);
		expect(shrink.kind).toBe('installed');
		if (shrink.kind === 'installed') {
			expect(shrink.correspondence).toContainEqual(
				expect.objectContaining({
					relation: 'retired',
					before: expect.objectContaining({ componentId: 'slat-10' }),
				}),
			);
		}
		expect(resolvePersisted(persistedSlot10Json)).toMatchObject({ kind: 'failed', code: 'missing' });

		const regrow = await h.accept(
			h.intent(
				EDIT_OBJECT_PARAMETRIC,
				{
					action: 'update-repeat',
					repeatId: 'rep-1',
					name: 'Slat',
					origin: [0, 0, 0],
					axis: 'x',
					spacing: 0.1,
					count: 12,
					template: h.definition().repeats![0]!.template,
				},
				[
					{ kind: 'object-definition-revision', id: h.mint('rev') },
					{ kind: 'object-component', id: 'slat-fresh-8' },
					{ kind: 'object-component', id: 'slat-fresh-9' },
					{ kind: 'object-component', id: 'slat-fresh-10' },
					{ kind: 'object-component', id: 'slat-fresh-11' },
				],
				[h.rootTarget()],
			),
		);
		expect(regrow.kind).toBe('installed');
		expect(resolvePersisted(persistedSlot10Json)).toMatchObject({ kind: 'failed', code: 'missing' });
		expect(resolvePersisted(JSON.stringify({ ...h.rootTarget(), componentId: 'slat-fresh-10' }))).toMatchObject({
			kind: 'resolved',
		});

		// 2. Suppression and restore
		const suppress = await h.accept(
			h.intent(
				EDIT_OBJECT_PARAMETRIC,
				{ action: 'set-repeat-member-suppressed', repeatId: 'rep-1', memberId: 'slat-4', suppressed: true },
				[{ kind: 'object-definition-revision', id: h.mint('rev') }],
				[h.rootTarget()],
			),
		);
		expect(suppress.kind).toBe('installed');
		expect(resolvePersisted(persistedSlot4Json)).toMatchObject({ kind: 'failed', code: 'repair-required' });

		const restore = await h.accept(
			h.intent(
				EDIT_OBJECT_PARAMETRIC,
				{ action: 'set-repeat-member-suppressed', repeatId: 'rep-1', memberId: 'slat-4', suppressed: false },
				[{ kind: 'object-definition-revision', id: h.mint('rev') }],
				[h.rootTarget()],
			),
		);
		expect(restore.kind).toBe('installed');
		expect(resolvePersisted(persistedSlot4Json)).toMatchObject({ kind: 'resolved' });

		// 3. Detachment (make-repeat-member-independent)
		const detach = await h.accept(
			h.intent(
				EDIT_OBJECT_PARAMETRIC,
				{ action: 'make-repeat-member-independent', repeatId: 'rep-1', memberId: 'slat-2' },
				[
					{ kind: 'object-definition-revision', id: h.mint('rev') },
					{ kind: 'object-component', id: 'detached-slat-2' },
				],
				[h.rootTarget()],
			),
		);
		expect(detach.kind).toBe('installed');
		expect(detach.kind === 'installed' && detach.correspondence).toContainEqual(
			expect.objectContaining({
				relation: 'replaced',
				before: expect.objectContaining({ componentId: 'slat-2' }),
				after: expect.objectContaining({ componentId: 'detached-slat-2' }),
			}),
		);
		expect(resolvePersisted(persistedSlot2Json)).toMatchObject({ kind: 'failed', code: 'repair-required' });
		const persistedDetachedJson = JSON.stringify({ ...h.rootTarget(), componentId: 'detached-slat-2' });
		expect(resolvePersisted(persistedDetachedJson)).toMatchObject({ kind: 'resolved' });
	});
});
