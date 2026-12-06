// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { mount, tick, unmount } from 'svelte';
import { createEmptyWallFirstLayoutDocument } from '@portfolio/layout-core/wall';
import type { AcceptedSnapshot, AuthoringIntent } from '@portfolio/project-model/f4';
import type { SceneFormEntity } from '@portfolio/project-model/scene';
import {
	EDIT_OBJECT_DEFINITION,
	EDIT_OBJECT_PARAMETRIC,
	createObjectDefinitionParametricPlanner,
	createObjectDefinitionPlanner,
	objectDefinitionOf,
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
	createUnitPlannerRegistry,
	serializeProjectEnvelope,
	type ProjectEnvelope,
} from '@portfolio/project-model/units';
import { createAcceptanceCoordinator } from '$lib/authoring/f4';
import type { StageAdapterServices, StageReadSnapshot } from '$lib/authoring/stage/stage-adapter-host';
import { attachUnitStageSource } from '$lib/authoring/stage/unit-stage-source';
import SceneAssemblyCard from '$lib/authoring/adapters/scene/SceneAssemblyCard.svelte';
import SceneParametersInstrument from '$lib/authoring/adapters/scene/SceneParametersInstrument.svelte';
import SceneRepeatInstrument from '$lib/authoring/adapters/scene/SceneRepeatInstrument.svelte';
import {
	ParametricSessionController,
	publishParametricSession,
	requestParametricFocus,
} from '$lib/authoring/adapters/scene/parametric-session';
import { assemblyPartOf, changeAssemblyPart, objectPartReference } from '$lib/authoring/adapters/scene/assembly-commands';
import { ProfileRevisionSessionController } from '$lib/authoring/adapters/scene/profile-revision-session';
import { SCENE_PARAMETERS_TASK } from '$lib/authoring/adapters/scene/scene-task-ids';

let cleanup: (() => void) | undefined;

afterEach(() => {
	publishParametricSession(null);
	requestParametricFocus(null);
	cleanup?.();
	cleanup = undefined;
	document.body.replaceChildren();
});

function boxForm(width: number, height: number, depth: number): SceneFormEntity['form'] {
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

function createStageReadSnapshot(accepted: AcceptedSnapshot<ProjectEnvelope>): StageReadSnapshot {
	const env = accepted.domain.source;
	const base = {
		acceptedRevision: accepted.acceptedRevision,
		sourceContentId: accepted.sourceContentId,
		sourceKind: accepted.sourceKind,
		sourceVersion: accepted.sourceVersion,
		domain: {
			identity: accepted.domain.identity,
			unitRevisions: {
				layout: env.units.layout.header.contentRevision,
				scene: env.units.scene.header.contentRevision,
				camera: env.units.camera.header.contentRevision,
				experience: env.units.experience.header.contentRevision,
				resources: env.units.resources.header.contentRevision,
			},
			layout: env.units.layout.data,
			scene: env.units.scene.data,
			camera: env.units.camera.data,
			experience: env.units.experience.data,
		},
	} as unknown as StageReadSnapshot;
	return attachUnitStageSource(base, env);
}

async function createParametricHarness() {
	const definition: ObjectDefinition = {
		components: [
			{
				id: 'top',
				name: 'Top',
				position: [0, 0.7, 0],
				rotation: [0, 0, 0],
				leaf: {
					kind: 'form',
					form: boxForm(1, 0.05, 0.6),
					materialId: 'wood-walnut',
					castShadow: true,
					receiveShadow: true,
				},
			},
		],
		parameters: [
			{ id: 'p-w', name: 'Width', type: 'length', value: 1.8, min: 0.4, max: 4 },
			{ id: 'p-x', name: 'Offset', type: 'length', value: 0.45, min: -2, max: 2 },
			{ id: 'p-sp', name: 'Spacing', type: 'length', value: 0.25, min: 0.05, max: 2 },
		],
		bindings: [
			{
				id: 'b-w',
				target: { scope: 'component', componentId: 'top', family: 'form', port: 'size-x' },
				expression: { kind: 'affine-length', constant: 0, terms: [{ parameterId: 'p-w', coefficient: 1 }] },
			},
			{
				id: 'b-x',
				target: { scope: 'component', componentId: 'top', family: 'form', port: 'position-x' },
				expression: { kind: 'affine-length', constant: 0, terms: [{ parameterId: 'p-x', coefficient: 1 }] },
			},
			{
				id: 'b-sp',
				target: { scope: 'repeat', repeatId: 'rep-1', port: 'spacing' },
				expression: { kind: 'affine-length', constant: 0, terms: [{ parameterId: 'p-sp', coefficient: 1 }] },
			},
		],
		repeats: [
			{
				id: 'rep-1',
				name: 'Slat',
				template: {
					rotation: [0, 0, 0],
					leaf: {
						kind: 'form',
						form: boxForm(0.05, 0.2, 0.05),
						materialId: 'wood-walnut',
						castShadow: true,
						receiveShadow: true,
					},
				},
				origin: [0, 0, 0],
				axis: 'x',
				spacing: 0.25,
				members: [
					{ id: 'slat-0', suppressed: false },
					{ id: 'slat-1', suppressed: false },
				],
			},
		],
	};

	const initialEnvelope = await createProjectEnvelope({
		id: 'project-ui',
		name: 'Parametric UI',
		acceptedRevision: { projectId: 'project-ui', revisionId: 'rev-boot' },
		dependencyLock: { formatVersion: 1, entries: [] },
		layout: { unitId: 'layout', data: createEmptyWallFirstLayoutDocument() },
		scene: {
			unitId: 'scene',
			data: {
				formatVersion: SCENE_UNIT_FORMAT_VERSION,
				textures: [],
				materials: [],
				entities: [
					{
						kind: 'form',
						id: 'asm-1',
						name: 'Bench',
						position: [0, 0.7, 0],
						rotation: [0, 0, 0],
						materialId: 'wood-walnut',
						castShadow: true,
						receiveShadow: true,
						form: boxForm(1, 0.05, 0.6),
					},
				],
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
	const preparation = createUnitAcceptancePreparation({
		registry,
		sessionEpoch: 'epoch-1',
		resourceStaging: true,
	});
	const canonicalJson = serializeProjectEnvelope(initialEnvelope);
	const coordinator = createAcceptanceCoordinator<ProjectEnvelope>({
		adapter: createUnitAcceptanceAdapter({ compound: true, resourceStaging: true }),
		preparation,
		sessionEpoch: 'epoch-1',
		baseline: {
			revision: { projectId: 'project-ui', revisionId: 'rev-boot' },
			source: initialEnvelope,
			canonicalJson,
			sourceContentId: 'content-1',
		},
		planners: [createObjectDefinitionPlanner(), createObjectDefinitionParametricPlanner()],
	});

	const acceptInit = async (
		kind: string,
		payload: unknown,
		allocatedIds: AuthoringIntent['allocatedIds'],
	) => {
		const snap = coordinator.acceptedSnapshot();
		const stageSnap = createStageReadSnapshot(snap);
		const res = await coordinator.accept({
			version: 1,
			kind,
			operationId: crypto.randomUUID(),
			expectedRevision: snap.acceptedRevision,
			targets: [objectPartReference(stageSnap, 'asm-1', null)],
			payload: payload as AuthoringIntent['payload'],
			capturedInputs: [],
			allocatedIds,
		});
		if (res.kind !== 'accepted') {
			throw new Error(
				`Setup failed: ${res.kind} ${'message' in res ? res.message : ''} ${'diagnostics' in res ? JSON.stringify(res.diagnostics) : ''}`,
			);
		}
	};

	await acceptInit(EDIT_OBJECT_DEFINITION, { action: 'promote' }, [
		{ kind: 'object-definition-revision', id: 'rev-1' },
		{ kind: 'object-definition', id: 'def-1' },
		{ kind: 'object-component', id: 'top' },
	]);
	await acceptInit(
		EDIT_OBJECT_DEFINITION,
		{
			action: 'add',
			component: {
				id: 'slat-0',
				name: 'Slat',
				position: [0, 0, 0],
				rotation: [0, 0, 0],
				leaf: { kind: 'form', form: boxForm(0.05, 0.2, 0.05), materialId: 'wood-walnut', castShadow: true, receiveShadow: true },
			},
		},
		[
			{ kind: 'object-definition-revision', id: 'rev-2' },
			{ kind: 'object-component', id: 'slat-0' },
		],
	);
	await acceptInit(
		EDIT_OBJECT_PARAMETRIC,
		{ action: 'create-repeat', componentId: 'slat-0', name: 'Slat', axis: 'x', spacing: 0.25, count: 2 },
		[
			{ kind: 'object-definition-revision', id: 'rev-3' },
			{ kind: 'object-repeat', id: 'rep-1' },
			{ kind: 'object-component', id: 'slat-1' },
		],
	);
	await acceptInit(
		EDIT_OBJECT_PARAMETRIC,
		{
			action: 'update-parametric',
			parameters: definition.parameters,
			bindings: definition.bindings,
		},
		[
			{ kind: 'object-definition-revision', id: 'rev-4' },
			{ kind: 'object-parameter', id: 'p-w' },
			{ kind: 'object-parameter', id: 'p-x' },
			{ kind: 'object-parameter', id: 'p-sp' },
			{ kind: 'object-binding', id: 'b-w' },
			{ kind: 'object-binding', id: 'b-x' },
			{ kind: 'object-binding', id: 'b-sp' },
		],
	);

	let snapshot = createStageReadSnapshot(coordinator.acceptedSnapshot());
	const adapterListeners = new Set<() => void>();
	const openedTasks: Array<{ id: string; adapterId?: string }> = [];
	let taskClosedCount = 0;
	const inFlight = new Set<Promise<unknown>>();

	const services = {
		stage: {
			snapshot: () => snapshot,
			onAdaptersChanged: (fn: () => void) => {
				adapterListeners.add(fn);
				return () => adapterListeners.delete(fn);
			},
			notifySurfaceChange: () => {
				for (const fn of adapterListeners) fn();
			},
			selectionState: () => ({
				primary: {
					domain: 'scene' as const,
					subject: { kind: 'entity' as const, id: 'asm-1' },
					componentId: 'top',
				},
				ordered: [],
			}),
			postureScoped: () => true,
			openContributedTask: (id: string, adapterId?: string) => {
				openedTasks.push({ id, adapterId });
				return { kind: 'opened' as const, taskId: id };
			},
			closeTask: () => {
				taskClosedCount += 1;
				return true;
			},
			session: {
				registerProposal: () => ({ active: true, release() {} }),
			},
		},
		authoring: {
			accept: async (intent: AuthoringIntent) => {
				const task = coordinator.accept(intent).then((outcome) => {
					if (outcome.kind === 'accepted') {
						snapshot = createStageReadSnapshot(coordinator.acceptedSnapshot());
						for (const fn of adapterListeners) fn();
						return { kind: 'installed' as const };
					}
					if (outcome.kind === 'no-op') return { kind: 'no-op' as const };
					return { kind: 'refused' as const, message: outcome.message };
				});
				inFlight.add(task);
				try {
					return await task;
				} finally {
					inFlight.delete(task);
				}
			},
		},
	} as unknown as StageAdapterServices;

	/** Await every acceptance this surface started, then let the mounted UI settle. */
	const settle = async () => {
		while (inFlight.size > 0) await Promise.allSettled([...inFlight]);
		await new Promise((resolve) => setTimeout(resolve, 0));
		await tick();
	};

	const readDefinition = (): ObjectDefinition => {
		const env = coordinator.acceptedSnapshot().domain.source;
		const root = env.units.scene.data.entities.find((e) => e.id === 'asm-1');
		if (root?.kind !== 'assembly') throw new Error('Expected assembly');
		return objectDefinitionOf(env, root)!.objectDefinition!;
	};

	return {
		services,
		settle,
		snapshot: () => snapshot,
		readDefinition,
		openedTasks,
		taskClosedCount: () => taskClosedCount,
	};
}

function submitNumberInput(input: HTMLInputElement, value: string) {
	input.value = value;
	input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
}

function findInputByLabel(container: HTMLElement, labelText: string): HTMLInputElement | null {
	const labels = Array.from(container.querySelectorAll('label'));
	const match = labels.find((el) => el.textContent?.includes(labelText));
	return match?.querySelector('input') ?? null;
}

describe('parametric assembly mounted UI and ordinary-edit regressions', () => {
	it('edits unbound position, rotation, depth, name, and profile on a parameter-driven part without baking bound values', async () => {
		const h = await createParametricHarness();
		const target = document.createElement('div');
		document.body.appendChild(target);
		const mounted = mount(SceneAssemblyCard, { target, props: { services: h.services } });
		cleanup = () => void unmount(mounted);
		await tick();

		// Evaluated readouts show bound values (0.45 m, 1.8 m)
		expect(target.textContent).toContain('0.45 m');
		expect(target.textContent).toContain('1.8 m');

		// Edit unbound Local Y (m), Yaw (°), and Depth (m)
		const yInput = findInputByLabel(target, 'Local Y (m)');
		const yawInput = findInputByLabel(target, 'Yaw (°)');
		const depthInput = findInputByLabel(target, 'Depth (m)');
		expect(yInput).not.toBeNull();
		expect(yawInput).not.toBeNull();
		expect(depthInput).not.toBeNull();

		submitNumberInput(yInput!, '0.85');
		await h.settle();
		submitNumberInput(yawInput!, '45');
		await h.settle();
		submitNumberInput(depthInput!, '0.9');
		await h.settle();

		// No refusal message shown on either channel
		expect(target.querySelector('[role="alert"]')?.textContent ?? '').toBe('');
		expect(target.querySelector('[role="status"]')?.textContent ?? '').toBe('');

		// Literal source updated on unbound fields, bound ports untouched (position[0] === 0, scale[0] === 1)
		let literal = h.readDefinition().components.find((c) => c.id === 'top')!;
		expect(literal.position[0]).toBe(0);
		expect(literal.position[1]).toBeCloseTo(0.85, 6);
		expect(literal.rotation[1]).toBeCloseTo(Math.PI / 4, 6);
		expect(literal.leaf.form.scale[0]).toBe(1);
		expect(literal.leaf.form.scale[2]).toBeCloseTo(0.9 / 0.6, 6);

		// Rename via literal source (same path as cardName.commit)
		const sourceBeforeRename = assemblyPartOf(h.snapshot(), 'asm-1', 'top')!.source!;
		const renameOutcome = await changeAssemblyPart(h.services, h.snapshot(), 'asm-1', 'top', 'revise', {
			...sourceBeforeRename,
			name: 'Bench Top',
		});
		expect(renameOutcome.kind).toBe('installed');
		literal = h.readDefinition().components.find((c) => c.id === 'top')!;
		expect(literal.name).toBe('Bench Top');
		expect(literal.position[0]).toBe(0);
		expect(literal.leaf.form.scale[0]).toBe(1);

		// Profile revision on parameter-driven part preserves literal bound scale & position
		const profileSession = new ProfileRevisionSessionController(h.services);
		expect(profileSession.open('asm-1', 'top')).toBe(true);
		profileSession.setAnchor(0, { u: -0.6, v: -0.3 });
		const profileApply = await profileSession.apply();
		expect(profileApply.kind).toBe('installed');
		literal = h.readDefinition().components.find((c) => c.id === 'top')!;
		expect(literal.leaf.form.generator.outline[0]!.u).toBeCloseTo(-0.6, 6);
		expect(literal.position[0]).toBe(0);
		expect(literal.leaf.form.scale[0]).toBe(1);
	});

	it('exposes parameter min/max bounds and refuses invalid parameter drafts in preview before Apply', async () => {
		const h = await createParametricHarness();
		const session = new ParametricSessionController(h.services);
		expect(session.open('parameters', 'asm-1', null)).toBe(true);
		publishParametricSession(session);

		const target = document.createElement('div');
		document.body.appendChild(target);
		const mounted = mount(SceneParametersInstrument, { target, props: { services: h.services } });
		cleanup = () => void unmount(mounted);
		await tick();

		const minInput = target.querySelector('input[aria-label="Width min"]') as HTMLInputElement | null;
		const maxInput = target.querySelector('input[aria-label="Width max"]') as HTMLInputElement | null;
		const valInput = target.querySelector('input[aria-label="Width value"]') as HTMLInputElement | null;
		const applyBtn = Array.from(target.querySelectorAll('button')).find((b) => b.textContent === 'Apply')!;
		expect(minInput).not.toBeNull();
		expect(maxInput).not.toBeNull();
		expect(valInput).not.toBeNull();

		// Invalid bounds (min > max) refuse live in preview before Apply
		minInput!.value = '3';
		minInput!.dispatchEvent(new Event('change', { bubbles: true }));
		await tick();
		expect(applyBtn.disabled).toBe(true);
		expect(target.querySelector('[role="alert"]')?.textContent ?? '').not.toBe('');

		// Valid bounds update + value update persist on Apply
		minInput!.value = '0.5';
		minInput!.dispatchEvent(new Event('change', { bubbles: true }));
		maxInput!.value = '3.5';
		maxInput!.dispatchEvent(new Event('change', { bubbles: true }));
		valInput!.value = '2.2';
		valInput!.dispatchEvent(new Event('change', { bubbles: true }));
		await tick();
		expect(applyBtn.disabled).toBe(false);

		applyBtn.click();
		await h.settle();

		const updatedParam = h.readDefinition().parameters!.find((p) => p.id === 'p-w')!;
		expect(updatedParam.min).toBe(0.5);
		expect(updatedParam.max).toBe(3.5);
		expect(updatedParam.value).toBe(2.2);
	});

	it('preserves pending Repeat edits across Repeat-to-Parameters navigation and refuses invalid Repeat drafts before Apply', async () => {
		const h = await createParametricHarness();
		const session = new ParametricSessionController(h.services);
		expect(session.open('repeat', 'asm-1', 'slat-0')).toBe(true);
		publishParametricSession(session);

		const target = document.createElement('div');
		document.body.appendChild(target);
		const mounted = mount(SceneRepeatInstrument, { target, props: { services: h.services } });
		cleanup = () => void unmount(mounted);
		await tick();

		const nameInput = target.querySelector('input[type="text"]') as HTMLInputElement;
		const drivenBtn = Array.from(target.querySelectorAll('button')).find((b) =>
			b.textContent?.includes('Driven · Edit'),
		)!;
		const applyBtn = Array.from(target.querySelectorAll('button')).find((b) => b.textContent === 'Apply')!;

		// Make Repeat draft invalid (blank name) -> preview refuses before Apply
		nameInput.value = '   ';
		nameInput.dispatchEvent(new Event('input', { bubbles: true }));
		await tick();
		expect(applyBtn.disabled).toBe(true);
		expect(target.querySelector('[role="alert"]')?.textContent ?? '').not.toBe('');

		// Make Repeat draft valid & dirty, then click Driven · Edit
		nameInput.value = 'Custom Slat';
		nameInput.dispatchEvent(new Event('input', { bubbles: true }));
		await tick();
		expect(applyBtn.disabled).toBe(false);

		drivenBtn.click();
		await tick();

		// Task-exit prompt appears; Repeat is still open and draft is preserved
		const promptRegion = target.querySelector('[aria-label="Pending repeat changes"]');
		expect(promptRegion).not.toBeNull();
		expect(h.openedTasks).toHaveLength(0);
		expect(session.state()?.repeatDraft?.name).toBe('Custom Slat');

		// Continue editing keeps dirty draft
		const continueBtn = Array.from(target.querySelectorAll('button')).find(
			(b) => b.textContent === 'Continue editing',
		)!;
		continueBtn.click();
		await tick();
		expect(target.querySelector('[aria-label="Pending repeat changes"]')).toBeNull();
		expect(session.state()?.repeatDraft?.name).toBe('Custom Slat');

		// Click Driven · Edit again, then Apply and open Parameters
		drivenBtn.click();
		await tick();
		const applyAndNavBtn = Array.from(target.querySelectorAll('button')).find(
			(b) => b.textContent === 'Apply and open Parameters',
		)!;
		applyAndNavBtn.click();
		await h.settle();

		expect(h.readDefinition().repeats![0]!.name).toBe('Custom Slat');
		expect(h.openedTasks).toEqual([{ id: SCENE_PARAMETERS_TASK, adapterId: 'scene' }]);

		// Re-open Repeat, make dirty, and test Discard and open Parameters
		const session2 = new ParametricSessionController(h.services);
		expect(session2.open('repeat', 'asm-1', 'slat-0')).toBe(true);
		publishParametricSession(session2);
		const target2 = document.createElement('div');
		document.body.appendChild(target2);
		const mounted2 = mount(SceneRepeatInstrument, { target: target2, props: { services: h.services } });
		cleanup = () => void unmount(mounted2);
		await tick();

		const nameInput2 = target2.querySelector('input[type="text"]') as HTMLInputElement;
		nameInput2.value = 'Discarded Slat';
		nameInput2.dispatchEvent(new Event('input', { bubbles: true }));
		await tick();
		const drivenBtn2 = Array.from(target2.querySelectorAll('button')).find((b) =>
			b.textContent?.includes('Driven · Edit'),
		)!;
		drivenBtn2.click();
		await tick();
		const discardAndNavBtn = Array.from(target2.querySelectorAll('button')).find(
			(b) => b.textContent === 'Discard and open Parameters',
		)!;
		discardAndNavBtn.click();
		await tick();

		expect(h.readDefinition().repeats![0]!.name).toBe('Custom Slat');
		expect(h.openedTasks).toHaveLength(2);
	});
});
