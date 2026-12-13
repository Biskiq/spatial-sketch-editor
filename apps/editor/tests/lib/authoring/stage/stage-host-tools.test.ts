/**
 * R217.S10 — the dock's two host tools through the live F4 boundary.
 *
 * The suite mounts the **real** facade, acceptance host, Layout adapter and Scene
 * adapter over one project with Walls, an Opening, a plinth, a primitive, a
 * catalogue model and a native form. What it pins:
 *
 * 1. Measure resolves each endpoint through the host-tool resolver, across
 *    domains, to 1 mm — and writes nothing: no F4 entry, no proposal, no dirty
 *    source, and Undo stays available while it runs;
 * 2. the Eraser dispatches to the **winning** domain's own delete action, one F4
 *    entry per subject, Undo restores the same ids, and refusals are the domain's
 *    words with no entry;
 * 3. a coarse press shows the winner, release erases, and sliding off erases
 *    nothing.
 */
import { describe, expect, it, vi } from 'vitest';
import { BoxGeometry, Group, Mesh, MeshBasicMaterial, Texture, type Object3D } from 'three';
import { readFile } from 'node:fs/promises';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { getAssetById } from '$lib/content/assets';
import { createEmptyWallFirstLayoutDocument, planCommitLayoutObjectPreset, planCreateWallFirstOpening, planWallChain, type LayoutDocumentFields } from '@portfolio/layout-core/wall';
import { nextLayoutPresetObjectId } from '@portfolio/layout-core/plan';
import { creatorModelResourceEntry } from '@portfolio/project-model/scene-planning';
import type { SceneEntity } from '@portfolio/project-model/scene';
import type { Vec3 } from '@portfolio/camera-core/camera';
import { admitSource } from '$lib/authoring/stage/source-admission';
import { createStageSession } from '$lib/authoring/stage/stage-session';
import { createStageFacade, type StageFacade } from '$lib/authoring/stage/stage-facade';
import { createStageAcceptanceHost, type StageAcceptanceHost } from '$lib/authoring/stage/host-acceptance';
import { mountStageAdapter } from '$lib/authoring/stage/stage-adapter-host';
import { createScenePickSource } from '$lib/authoring/scene/scene-pick-source';
import { evaluateFormMesh } from '$lib/content/form-evaluation';
import { buildFormGeometry } from '$lib/render/entities/form-geometry';
import { createAdapter as createLayoutAdapter } from '$lib/authoring/adapters/layout.adapter';
import { createAdapter as createSceneAdapter } from '$lib/authoring/adapters/scene.adapter';
import { createAdapter as createLightAdapter } from '$lib/authoring/adapters/light.adapter';
import { stageEnvelope } from '$lib/authoring/stage/unit-stage-source';
import { createStageMeasure, resolveMeasureEndpoint } from '$lib/authoring/stage/stage-measure';
import { createStageEraser } from '$lib/authoring/stage/stage-eraser';
import { createStagePainter, LONG_PRESS_MS, STAGE_PAINT_TASK, type StagePaintOptions } from '$lib/authoring/stage/stage-painter';
import { createUnitProject } from '../__fixtures__/unit-envelope-fixtures';
import { freshCapture } from '../../../../../../packages/layout-core/tests/__fixtures__/layout-id-capture';

const RECT = { left: 0, top: 0, width: 1280, height: 720, devicePixelRatio: 1 };
const PROJECT_ID = 'project-s10-host-tools';

const PRIMITIVE: SceneEntity = {
	kind: 'primitive', primitive: 'box', id: 'entity-block', name: 'Block',
	dimensions: { width: 1, height: 1, depth: 1 }, materialId: 'plaster-warm',
	castShadow: true, receiveShadow: true, position: [2, 0.5, 2], rotation: [0, 0, 0]
};
const MODEL: SceneEntity = {
	kind: 'model', id: 'entity-piano', name: 'Piano', assetId: 'paris-grand-piano', fallback: 'piano',
	position: [5, 0, 4.5], rotation: [0, 0, 0]
};
const LIGHT: SceneEntity = {
	kind: 'light', light: 'point', id: 'entity-light', name: 'Fill light', color: '#ffffff',
	intensity: 1, castShadow: false, position: [8, 2.4, 3], rotation: [0, 0, 0]
};
const FORM: SceneEntity = {
	kind: 'form', id: 'entity-form', name: 'Form', position: [5, 0, 2], rotation: [0, 0, 0],
	materialId: 'plaster-warm', castShadow: true, receiveShadow: true,
	form: { generator: { kind: 'extrude', plane: 'plan', extent: 1, outline: [
		{ key: 1, u: -0.5, v: 0, smooth: false }, { key: 2, u: 0.5, v: 0, smooth: false },
		{ key: 3, u: 0.5, v: 1, smooth: false }, { key: 4, u: -0.5, v: 1, smooth: false }
	],
	holes: []
	}, scale: [1, 1, 1], nextKey: 5 }
};

type Mounted = {
	readonly facade: StageFacade;
	readonly host: StageAcceptanceHost;
	readonly document: LayoutDocumentFields;
	readonly wallId: string;
	readonly openingId: string;
	readonly plinthId: string;
};

function layoutDocument(): { document: LayoutDocumentFields; wallId: string; openingId: string; plinthId: string } {
	const base = createEmptyWallFirstLayoutDocument();
	const chained = planWallChain({
		baseline: base,
		points: [[0, 0], [7, 0], [7, 6], [0, 6]],
		close: true,
		capture: freshCapture(),
		levelId: base.levels[0]!.id
	});
	if (chained.kind !== 'success') throw new Error('the enclosure fixture was refused');
	const wallId = chained.document.walls[0]!.id;
	const opening = planCreateWallFirstOpening(
		chained.document,
		{ wallId, kind: 'door', offset: 1, width: 0.9, height: 2.1, sillHeight: 0 },
		freshCapture(),
		chained.document.levels[0]!.id
	);
	if (opening.kind === 'rejected') throw new Error(opening.rejection.message);
	const capture = freshCapture();
	const plinth = planCommitLayoutObjectPreset(
		opening.document, 'plinth', [2, 4.5], 0, nextLayoutPresetObjectId(opening.document, capture), opening.document.levels[0]!.id
	);
	if (plinth.kind !== 'success' || plinth.createdObjectId === undefined) throw new Error('the plinth fixture was refused');
	return { document: plinth.document, wallId, openingId: opening.changedOpeningIds[0]!, plinthId: plinth.createdObjectId };
}

async function mount(reading: 'plan' | '3d' = 'plan', entities: readonly SceneEntity[] = [PRIMITIVE, FORM], modelRoot?: Object3D, lockModel = false, withLight = false): Promise<Mounted> {
	const { document, wallId, openingId, plinthId } = layoutDocument();
	const modelAssetId = entities.find((entity) => entity.kind === 'model')?.assetId;
	const modelEntry = lockModel && modelAssetId !== undefined ? creatorModelResourceEntry(modelAssetId, {
		derivative: { hash: `sha256-${'a'.repeat(64)}`, mime: 'model/gltf-binary', size: 4096, locator: 'models/test.glb' },
		source: { manifestHash: `sha256-${'b'.repeat(64)}`, size: 8192, fileCount: 1 },
		recipe: { id: 'creator-import@1', version: 1 }, reportDigest: `sha256-${'c'.repeat(64)}`,
		placement: { metresPerSourceUnit: 1, pivot: [0, 0, 0], footprint: { width: 1.48, depth: 1.59 }, contactMinY: 0 }
	}) : null;
	let project = await createUnitProject({
		id: PROJECT_ID,
		name: 'S10 host tools',
		layout: document,
		...(modelEntry === null ? {} : { resources: { formatVersion: 11 as const, resources: [modelEntry.resource] } }),
		scene: { formatVersion: 1, textures: [], materials: [], entities: [...entities], navigationNodes: [], connections: [] }
	});
	if (modelEntry !== null) project = { ...project, dependencyLock: { ...project.dependencyLock, entries: [modelEntry.lock] } };
	const admitted = await admitSource(project, {
		sessionEpoch: 'session-s10-host-tools',
		acceptedRevision: { projectId: PROJECT_ID, revisionId: 'revision-boot' }
	});
	if (admitted.kind !== 'admitted') throw new Error(`fixture not admitted: ${admitted.kind}`);
	const snapshot = admitted.snapshot;
	const session = createStageSession({ sessionEpoch: snapshot.sessionEpoch });
	session.replace(snapshot);
	const rendered = createScenePickSource();
	rendered.setSource(snapshot.domain.scene);
	for (const entity of snapshot.domain.scene.entities) {
		if (entity.kind === 'model' && modelRoot !== undefined) { rendered.register(entity.id, modelRoot); continue; }
		const geometry = entity.kind === 'form'
			? buildFormGeometry(evaluateFormMesh(entity.form)!, entity.form.generator.kind === "revolve" ? "plan" : entity.form.generator.plane)
			: new BoxGeometry(1, 1, 1);
		const mesh = new Mesh(geometry, new MeshBasicMaterial());
		mesh.position.fromArray(entity.kind === 'model' ? [entity.position[0], 0.5, entity.position[2]] : entity.position);
		rendered.register(entity.id, mesh);
	}
	const facade = createStageFacade({ snapshot, session, scenePick: rendered.pick, sceneBounds: rendered.bounds });
	facade.acquireInspection('exclusive');
	facade.camera.applyIntent({ kind: 'set-reading', reading }, 0);
	facade.camera.evaluate(RECT, 10);
	const host = createStageAcceptanceHost({
		facade,
		sessionEpoch: snapshot.sessionEpoch,
		baseline: {
			revision: snapshot.acceptedRevision,
			source: project,
			canonicalJson: snapshot.canonicalJson,
			sourceContentId: snapshot.sourceContentId
		}
	});
	const factories = withLight
		? [createLayoutAdapter, createSceneAdapter, createLightAdapter]
		: [createLayoutAdapter, createSceneAdapter];
	for (const factory of factories) {
		const registration = mountStageAdapter(facade, host, factory);
		if (registration.kind !== 'registered') throw new Error('an adapter did not mount');
	}
	return { facade, host, document, wallId, openingId, plinthId };
}

let clock = 10;

/** An install rebinds the adapters against the next live evaluation. */
function settle(facade: StageFacade): void {
	facade.camera.evaluate(RECT, (clock += 1));
}

/** A world point in Stage-local CSS (the fixture rect has no offset). */
function css(facade: StageFacade, point: Vec3): readonly [number, number] {
	const projected = facade.projectWorld(point, facade.evaluationId()!);
	if (projected.kind !== 'projected') throw new Error('the fixture point did not project');
	return [projected.css[0], projected.css[1]];
}

/** Paint options with a spy write; these cases never need a real Finish install. */
function paintOptions() {
	const assign = vi.fn(async () => true);
	const assignSurface = vi.fn<StagePaintOptions['assignSurface']>(async () => true);
	return {
		assign,
		assignSurface,
		options: {
			hasActive: () => true,
			isAlready: () => false,
			assign,
			isSurfaceAlready: () => false,
			assignSurface,
			dropperArmed: () => false,
			copy: vi.fn(async () => true),
			copySurface: vi.fn(async () => true),
			activeLabel: () => 'Warm Plaster'
		}
	};
}

/** Erase through the controller with one click, exactly as the route drives it. */
async function click(eraser: ReturnType<typeof createStageEraser>, facade: StageFacade, point: Vec3, coarse = false) {
	const at = css(facade, point);
	const evaluationId = facade.evaluationId()!;
	const claimed = eraser.down({ css: at, evaluationId, coarse });
	await eraser.up({ css: at, evaluationId, coarse });
	return claimed;
}

async function eventually(check: () => boolean, attempts = 80): Promise<void> {
	for (let attempt = 0; attempt < attempts; attempt += 1) {
		if (check()) return;
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
	throw new Error('condition never became true');
}

function entityIds(facade: StageFacade): string[] {
	return stageEnvelope(facade.snapshot()).units.scene.data.entities.map((entity) => entity.id).sort();
}

describe('Measure', () => {
	it('measures between two Wall ends to 1 mm and writes nothing', async () => {
		const { facade, host } = await mount();
		const baseline = facade.snapshot().canonicalJson;
		const measure = createStageMeasure(facade);
		const evaluationId = facade.evaluationId()!;
		// Press near one corner, release near the next: each end resolves to the
		// Junction, not to the raw pointer.
		expect(measure.down({ css: css(facade, [0.03, 0, 0.02]), evaluationId })).toBe(true);
		expect(facade.session.liveProposal()).toBeNull();
		measure.move({ css: css(facade, [6.98, 0, 0.02]), evaluationId });
		measure.up({ css: css(facade, [6.98, 0, 0.02]), evaluationId });
		const view = measure.view();
		expect(view?.live).toBe(false);
		expect(view?.meters).toBeCloseTo(7, 3);
		expect(view?.label).toBe('7 m');
		expect(view?.from.source?.adapterId).toBe('layout');
		expect(facade.snapshot().canonicalJson).toBe(baseline);
		expect(host.history()).toMatchObject({ depth: 1, position: 0 });
		expect(facade.session.liveProposal()).toBeNull();
		expect(measure.clear()).toBe(true);
		expect(measure.view()).toBeNull();
	});

	it('runs one measurement from a Wall end (Layout) to a bounds corner (Scene)', async () => {
		const { facade } = await mount('3d');
		const evaluationId = facade.evaluationId()!;
		const bounds = facade.sceneBounds?.(PRIMITIVE.id) ?? null;
		expect(bounds).not.toBeNull();
		const corner: Vec3 = [bounds!.max[0], bounds!.max[1], bounds!.max[2]];
		const from = resolveMeasureEndpoint(facade, { css: css(facade, [0, 0, 0]), evaluationId });
		const to = resolveMeasureEndpoint(facade, { css: css(facade, corner), evaluationId });
		expect(from?.source?.adapterId).toBe('layout');
		expect(to?.source?.adapterId).toBe('scene');
		const measure = createStageMeasure(facade);
		measure.down({ css: css(facade, [0, 0, 0]), evaluationId });
		measure.up({ css: css(facade, [0, 0, 0]), evaluationId });
		// The first tap waits for the second point and blocks nothing meanwhile.
		expect(measure.view()).toBeNull();
		expect(facade.session.liveProposal()).toBeNull();
		measure.down({ css: css(facade, corner), evaluationId });
		measure.up({ css: css(facade, corner), evaluationId });
		const expected = Math.hypot(corner[0] - from!.point[0], corner[1] - from!.point[1], corner[2] - from!.point[2]);
		expect(measure.view()?.meters).toBeCloseTo(expected, 3);
		expect(Math.abs(measure.view()!.to.point[0] - corner[0])).toBeLessThan(0.001);
	});
});

describe('Eraser', () => {
	it('erases a primitive, a form and a Wall, one entry each, through its owning domain', async () => {
		const mounted = await mount();
		const { facade, host } = mounted;
		const eraser = createStageEraser(facade);
		const sceneBefore = entityIds(facade);

		// A Scene subject: one click, one entry, Undo restores the same id.
		for (const entity of [PRIMITIVE, FORM]) {
			const point: Vec3 = [entity.position[0], 0, entity.position[2] + (entity.kind === 'form' ? 0.5 : 0)];
			const before = facade.snapshot().canonicalJson;
			expect(await click(eraser, facade, point)).toBe(true);
			await eventually(() => facade.snapshot().canonicalJson !== before);
			settle(facade);
			// One entry per erase; the Undo below leaves the redo slot the next erase replaces.
			expect(host.history()).toMatchObject({ depth: 2, position: 1 });
			expect(entityIds(facade)).not.toContain(entity.id);
			expect((await host.undo()).kind).toBe('installed');
			settle(facade);
			expect(entityIds(facade)).toEqual(sceneBefore);
		}

		const layout = () => stageEnvelope(facade.snapshot()).units.layout.data;
		let before = facade.snapshot().canonicalJson;
		// A Wall that bounds the Room: the domain asks for its disclosure first.
		const wallPoint: Vec3 = [6, 0, 0];
		await click(eraser, facade, wallPoint);
		expect(eraser.notice()?.kind).toBe('disclose');
		expect(eraser.notice()?.message).toMatch(/Click again to erase/);
		expect(facade.snapshot().canonicalJson).toBe(before);
		await click(eraser, facade, wallPoint);
		await eventually(() => facade.snapshot().canonicalJson !== before);
		settle(facade);
		expect(layout().walls.some((wall) => wall.id === mounted.wallId)).toBe(false);
		const wallDepth = host.history().depth;
		expect((await host.undo()).kind).toBe('installed');
			settle(facade);
		expect(layout().walls.some((wall) => wall.id === mounted.wallId)).toBe(true);
		expect(wallDepth).toBeGreaterThan(1);
	});

	it('erases an Opening through Layout’s own Opening delete, in one entry', async () => {
		const mounted = await mount();
		const { facade, host } = mounted;
		const eraser = createStageEraser(facade);
		const layout = () => stageEnvelope(facade.snapshot()).units.layout.data;
		// Layout ranks the host Wall first wherever both are in tolerance (S03), so the
		// press aims at a point of the Opening's own Plan symbol that only it names.
		const evaluationId = facade.evaluationId()!;
		let aim: Vec3 | null = null;
		for (const fragment of facade.eligibleFragments().filter((candidate) => candidate.ref.sourceKind === 'opening')) {
			const geometry = fragment.geometry;
			const points = geometry.kind === 'span' ? [geometry.start, geometry.end] : geometry.kind === 'polyline' ? geometry.polyline : geometry.polygon;
			for (const point of points) {
				const candidate: Vec3 = [point[0], fragment.elevationMeters, point[1]];
				const target = facade.hostToolTarget({ css: css(facade, candidate), evaluationId, tool: 'erase' });
				if (target.kind === 'hit' && target.hit.sourceKind === 'opening') aim = candidate;
			}
		}
		expect(aim).not.toBeNull();
		const before = facade.snapshot().canonicalJson;
		await click(eraser, facade, aim!);
		await eventually(() => facade.snapshot().canonicalJson !== before);
		expect(layout().openings.some((candidate) => candidate.id === mounted.openingId)).toBe(false);
		expect(layout().walls.some((wall) => wall.id === mounted.wallId)).toBe(true);
		expect(host.history()).toMatchObject({ depth: 2, position: 1 });
		expect((await host.undo()).kind).toBe('installed');
		expect(layout().openings.some((candidate) => candidate.id === mounted.openingId)).toBe(true);
	});

	it('ranks an Opening above its own Wall for Plan Select and Eraser', async () => {
		const { facade, wallId, openingId } = await mount();
		const query = { css: css(facade, [1.45, 0, 0]), evaluationId: facade.evaluationId()! };
		expect(facade.resolvePick({ ...query, purpose: 'select', tool: null })).toMatchObject({ kind: 'resolved', hit: { sourceId: openingId } });
		expect(facade.hostToolTarget({ ...query, tool: 'erase' })).toMatchObject({ kind: 'hit', adapterId: 'layout', hit: { sourceId: openingId } });
		// The host Wall remains an eligible Select winner on its solid body.
		const solid = { css: css(facade, [3.5, 0, 0]), evaluationId: query.evaluationId };
		expect(facade.resolvePick({ ...solid, purpose: 'select', tool: null })).toMatchObject({ kind: 'resolved', hit: { sourceId: wallId } });
	});

	it('dispatches a catalogue model to the same Scene delete action', async () => {
		// Its acceptance needs a resource lock this bare fixture does not carry, so the
		// dispatch is asserted at the owning binding; the primitive above proves the
		// same `scene-object-delete` action end to end.
		const { facade } = await mount('plan', [PRIMITIVE, MODEL, FORM]);
		const modelTarget = facade.hostToolTarget({ css: css(facade, [MODEL.position[0], 0, MODEL.position[2]]), evaluationId: facade.evaluationId()!, tool: 'erase' });
		expect(modelTarget).toMatchObject({ kind: 'hit', adapterId: 'scene', refusal: null, hit: { sourceId: MODEL.id } });
		if (modelTarget.kind !== 'hit') throw new Error('no model winner');
		expect(facade.eraseAnswer(modelTarget.adapterId, modelTarget.hit)).toMatchObject({ kind: 'action', confirm: false, action: { id: 'scene-object-delete' } });
	});

	it('refuses a Room floor and the plinth in Layout’s words, with no entry and no skip', async () => {
		const { facade, host } = await mount();
		const eraser = createStageEraser(facade);
		const baseline = facade.snapshot().canonicalJson;
		for (const [point, words] of [
			[[3.5, 0, 3] as Vec3, 'A Room floor cannot be erased.'],
			[[2, 0, 4.5] as Vec3, 'A plinth cannot be erased; Layout has no delete for its objects.']
		] as const) {
			await click(eraser, facade, point);
			expect(eraser.notice()).toMatchObject({ kind: 'refused', message: words });
		}
		expect(facade.snapshot().canonicalJson).toBe(baseline);
		expect(host.history()).toMatchObject({ depth: 1, position: 0 });
		expect(facade.session.liveProposal()).toBeNull();
	});

	it('shows the coarse winner on press, erases on release and nothing after a slide-off', async () => {
		const { facade } = await mount();
		const eraser = createStageEraser(facade);
		const evaluationId = facade.evaluationId()!;
		const block = css(facade, [PRIMITIVE.position[0], 0, PRIMITIVE.position[2]]);
		// A coarse pointer has no hover preview.
		eraser.hover({ css: block, evaluationId, coarse: true });
		expect(eraser.candidate()).toBeNull();
		expect(eraser.down({ css: block, evaluationId, coarse: true })).toBe(true);
		expect(eraser.candidate()?.hit.sourceId).toBe(PRIMITIVE.id);
		const away = css(facade, [3.5, 0, 3]);
		eraser.move({ css: away, evaluationId, coarse: true });
		expect(eraser.candidate()).toBeNull();
		const before = facade.snapshot().canonicalJson;
		await eraser.up({ css: away, evaluationId, coarse: true });
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(facade.snapshot().canonicalJson).toBe(before);
		expect(entityIds(facade)).toContain(PRIMITIVE.id);

		expect(await click(eraser, facade, [PRIMITIVE.position[0], 0, PRIMITIVE.position[2]], true)).toBe(true);
		await eventually(() => !entityIds(facade).includes(PRIMITIVE.id));
	});
});


describe('Paint', () => {
	it('paints one Wall face or every surface in its Space, and still refuses a Light', async () => {
		const { facade } = await mount('plan', [LIGHT], undefined, false, true);
		const { assign, assignSurface, options } = paintOptions();
		const painter = createStagePainter(facade, options);
		const evaluationId = facade.evaluationId()!;
		const before = facade.snapshot().canonicalJson;

		const wall = css(facade, [3, 0, 0.06]);
		expect(painter.down({ css: wall, evaluationId })).toBe(true);
		expect(painter.candidate()).toMatchObject({
			adapterId: 'layout',
			entityId: null,
			surface: { kind: 'wall-side', side: 'left' },
			assignmentSurfaces: [{ kind: 'wall-side', side: 'left' }],
			consequence: 'Warm Plaster on this Wall face'
		});
		const face = painter.candidate()?.surface;
		await painter.up({ css: wall, evaluationId });
		expect(assignSurface).toHaveBeenCalledTimes(1);
		expect(assignSurface.mock.calls[0]![0]).toEqual([face]);
		expect(painter.notice()).toMatchObject({ kind: 'accepted', message: 'Painted Warm Plaster · 1 surface' });

		assignSurface.mockClear();
		painter.setSurfaceScope('space');
		expect(painter.down({ css: wall, evaluationId })).toBe(true);
		const expanded = painter.candidate()?.assignmentSurfaces ?? [];
		expect(expanded).toHaveLength(6);
		expect(expanded.filter((surface) => surface.kind === 'wall-side')).toHaveLength(4);
		expect(expanded).toContainEqual(expect.objectContaining({ kind: 'room-floor' }));
		expect(expanded).toContainEqual(expect.objectContaining({ kind: 'room-lid' }));
		expect(painter.candidate()?.consequence).toBe('Warm Plaster on 6 surfaces in this Space');
		await painter.up({ css: wall, evaluationId });
		expect(assignSurface).toHaveBeenCalledTimes(1);
		expect(assignSurface.mock.calls[0]![0]).toHaveLength(6);
		expect(assignSurface.mock.calls[0]![0]).toEqual(expanded);

		const light = css(facade, LIGHT.position);
		expect(painter.down({ css: light, evaluationId })).toBe(true);
		expect(painter.candidate()).toMatchObject({
			adapterId: 'light',
			entityId: null,
			refusal: 'Lights have no Finish.'
		});
		await painter.up({ css: light, evaluationId });
		expect(painter.notice()).toMatchObject({ kind: 'refused', message: 'Lights have no Finish.' });

		expect(assign).not.toHaveBeenCalled();
		expect(assignSurface).toHaveBeenCalledTimes(1);
		expect(facade.snapshot().canonicalJson).toBe(before);
	});

	it('names the pick and what it replaces on the consequence line, and re-reads it on a new pick', () => {
		const snapshot = {};
		const facade = {
			snapshot: () => snapshot,
			hostToolTarget: () => ({
				kind: 'hit' as const,
				adapterId: 'layout',
				hit: {
					sourceId: 'room', sourceKind: 'room-floor', generationId: 'generation-1',
					stream: 'projected', subRef: null, worldPoint: [0, 0, 0]
				},
				refusal: null
			}),
			evaluation: () => ({ renderedReading: '3d' }),
			paintAnswer: () => ({
				kind: 'paintable-surface' as const,
				surface: { kind: 'room-floor' as const, roomId: 'room' },
				space: { kind: 'unique' as const, roomId: 'room', surfaces: [{ kind: 'room-floor' as const, roomId: 'room' }], excluded: [] }
			})
		} as unknown as StageFacade;
		let pick = 'Walnut Veneer';
		const worn = vi.fn(() => 'Painted Plaster');
		const painter = createStagePainter(facade, { ...paintOptions().options, activeLabel: () => pick, wornLabel: worn });
		painter.hover({ css: [0, 0], evaluationId: 'generation-1' });
		expect(painter.candidate()?.consequence).toBe('Walnut Veneer replaces Painted Plaster on this floor');
		expect(worn).toHaveBeenCalledWith({ surface: { kind: 'room-floor', roomId: 'room' } });
		pick = 'Terrazzo';
		painter.hover({ css: [0, 0], evaluationId: 'generation-1' });
		expect(painter.candidate()?.consequence).toBe('Terrazzo replaces Painted Plaster on this floor');
		worn.mockReturnValue(null as unknown as string);
		painter.hover({ css: [0, 0], evaluationId: 'generation-1' });
		expect(painter.candidate()?.consequence).toBe('Terrazzo on this floor');
	});

	it('reads a colour pick as a coat that keeps relief, and refuses a model\'s own materials in place (U3)', () => {
		const snapshot = {};
		let answer: unknown = {
			kind: 'paintable-surface' as const,
			surface: { kind: 'room-floor' as const, roomId: 'room' },
			space: { kind: 'unique' as const, roomId: 'room', surfaces: [{ kind: 'room-floor' as const, roomId: 'room' }], excluded: [] }
		};
		const facade = {
			snapshot: () => snapshot,
			hostToolTarget: () => ({
				kind: 'hit' as const,
				adapterId: 'layout',
				hit: {
					sourceId: 'room', sourceKind: 'room-floor', generationId: 'generation-1',
					stream: 'projected', subRef: null, worldPoint: [0, 0, 0]
				},
				refusal: null
			}),
			evaluation: () => ({ renderedReading: '3d' }),
			paintAnswer: () => answer
		} as unknown as StageFacade;
		let reading: import('$lib/authoring/look/colour-coat-port').CoatReading = { kind: 'coat', keeps: 'Walnut Wood' };
		const painter = createStagePainter(facade, {
			...paintOptions().options,
			activeLabel: () => 'Sage',
			wornLabel: () => 'Walnut Wood',
			coatReading: () => reading
		});
		painter.hover({ css: [0, 0], evaluationId: 'generation-1' });
		expect(painter.candidate()?.consequence).toBe('Sage on this floor · keeps Walnut Wood relief and sheen');
		reading = { kind: 'coat', keeps: null };
		painter.hover({ css: [1, 0], evaluationId: 'generation-1' });
		expect(painter.candidate()?.consequence).toBe('Sage on this floor');
		answer = { kind: 'paintable', entityId: 'chair' };
		reading = { kind: 'refused', message: "A model's own materials take no colour. Paint a material first." };
		painter.hover({ css: [2, 0], evaluationId: 'generation-1' });
		expect(painter.candidate()?.refusal).toBe("A model's own materials take no colour. Paint a material first.");
	});

	it('samples on a touch long-press and paints on a touch tap', async () => {
		const snapshot = {};
		const facade = {
			snapshot: () => snapshot,
			hostToolTarget: () => ({
				kind: 'hit' as const,
				adapterId: 'layout',
				hit: {
					sourceId: 'room', sourceKind: 'room-floor', generationId: 'generation-1',
					stream: 'projected', subRef: null, worldPoint: [0, 0, 0]
				},
				refusal: null
			}),
			evaluation: () => ({ renderedReading: '3d' }),
			paintAnswer: () => ({
				kind: 'paintable-surface' as const,
				surface: { kind: 'room-floor' as const, roomId: 'room' },
				space: { kind: 'unique' as const, roomId: 'room', surfaces: [{ kind: 'room-floor' as const, roomId: 'room' }], excluded: [] }
			}),
			acquireGesture: () => ({ kind: 'granted' as const, lease: { active: true, release: () => {} } })
		} as unknown as StageFacade;
		let clock = 0;
		const { options, assignSurface } = paintOptions();
		const painter = createStagePainter(facade, { ...options, now: () => clock });
		const at = { css: [0, 0] as const, evaluationId: 'generation-1', coarse: true };

		expect(painter.down(at)).toBe(true);
		clock = LONG_PRESS_MS;
		await painter.up(at);
		expect(options.copySurface).toHaveBeenCalledTimes(1);
		expect(assignSurface).not.toHaveBeenCalled();

		expect(painter.down(at)).toBe(true);
		clock += 120;
		await painter.up(at);
		expect(assignSurface).toHaveBeenCalledTimes(1);
		expect(options.copySurface).toHaveBeenCalledTimes(1);

		// Nothing picked: a touch press is still held, so a long-press can sample.
		const empty = createStagePainter(facade, { ...options, hasActive: () => false, now: () => clock });
		expect(empty.down(at)).toBe(true);
		clock += LONG_PRESS_MS;
		await empty.up(at);
		expect(options.copySurface).toHaveBeenCalledTimes(2);
	});

	it('names a straddling Region that Space scope skips', () => {
		// A controller seam: the Layout answer is the only input that matters here.
		const snapshot = {};
		const facade = {
			snapshot: () => snapshot,
			hostToolTarget: () => ({
				kind: 'hit' as const,
				adapterId: 'layout',
				hit: {
					sourceId: 'room', sourceKind: 'room-floor', generationId: 'generation-1',
					stream: 'projected', subRef: null, worldPoint: [0, 0, 0]
				},
				refusal: null
			}),
			evaluation: () => ({ renderedReading: '3d' }),
			paintAnswer: () => ({
				kind: 'paintable-surface' as const,
				surface: { kind: 'room-floor' as const, roomId: 'room' },
				space: {
					kind: 'unique' as const,
					roomId: 'room',
					surfaces: [{ kind: 'room-floor' as const, roomId: 'room' }],
					excluded: [{
						ref: { kind: 'region-face' as const, regionId: 'straddler', face: 'top' as const },
						reason: 'spans-spaces' as const
					}]
				}
			})
		} as unknown as StageFacade;
		const painter = createStagePainter(facade, paintOptions().options);
		const evaluationId = 'generation-1';
		painter.setSurfaceScope('space');
		painter.hover({ css: [0, 0], evaluationId });
		expect(painter.candidate()?.consequence).toBe(
			'Warm Plaster on 1 surface in this Space · 1 Region spans two Spaces, skipped'
		);
	});

	it('does not paint a Scene object through the Light in front of it', async () => {
		const hidden: SceneEntity = {
			...PRIMITIVE,
			id: 'entity-behind-light',
			name: 'Behind light',
			position: [8, 0.5, 3]
		};
		const { facade } = await mount('plan', [LIGHT, hidden], undefined, false, true);
		const { assign, options } = paintOptions();
		const painter = createStagePainter(facade, options);
		const evaluationId = facade.evaluationId()!;
		const at = css(facade, LIGHT.position);
		// The Light's glyph is in front of the box beneath it; Paint never skips the
		// refusing Light to assign the hidden object.
		expect(facade.hostToolTarget({ css: at, evaluationId, tool: 'paint' })).toMatchObject({
			kind: 'hit',
			adapterId: 'light'
		});
		const before = facade.snapshot().canonicalJson;

		expect(painter.down({ css: at, evaluationId })).toBe(true);
		expect(painter.candidate()).toMatchObject({
			adapterId: 'light',
			entityId: null,
			refusal: 'Lights have no Finish.'
		});
		await painter.up({ css: at, evaluationId });

		expect(assign).not.toHaveBeenCalled();
		expect(facade.snapshot().canonicalJson).toBe(before);
		expect(painter.notice()).toMatchObject({ kind: 'refused', message: 'Lights have no Finish.' });
	});

	it('cancels a press without writing and releases its gesture', async () => {
		const { facade } = await mount();
		const { assign, options } = paintOptions();
		const painter = createStagePainter(facade, options);
		const evaluationId = facade.evaluationId()!;
		const at = css(facade, [2, 0, 2]);

		expect(painter.down({ css: at, evaluationId })).toBe(true);
		expect(painter.pressing()).toBe(true);
		expect(facade.session.gesture()).toMatchObject({ owner: STAGE_PAINT_TASK });
		painter.cancel();

		expect(painter.pressing()).toBe(false);
		expect(painter.candidate()).toBeNull();
		expect(painter.notice()).toBeNull();
		expect(facade.session.gesture()).toBeNull();
		await painter.up({ css: at, evaluationId });
		expect(assign).not.toHaveBeenCalled();
	});

	it('writes once on release over the subject and nothing after a slide-off', async () => {
		const { facade } = await mount();
		const { assign, options } = paintOptions();
		const painter = createStagePainter(facade, options);
		const evaluationId = facade.evaluationId()!;
		const at = css(facade, [2, 0, 2]);

		expect(painter.down({ css: at, evaluationId })).toBe(true);
		expect(facade.session.gesture()).toMatchObject({ owner: STAGE_PAINT_TASK });
		await painter.up({ css: at, evaluationId });
		expect(assign).toHaveBeenCalledTimes(1);
		expect(assign).toHaveBeenCalledWith([PRIMITIVE.id]);
		expect(painter.notice()).toMatchObject({ kind: 'accepted', message: 'Painted Warm Plaster' });
		expect(facade.session.gesture()).toBeNull();

		assign.mockClear();
		const away = css(facade, [3.5, 0, 3]);
		expect(painter.down({ css: at, evaluationId })).toBe(true);
		painter.move({ css: away, evaluationId });
		await painter.up({ css: away, evaluationId });
		expect(assign).not.toHaveBeenCalled();
		expect(facade.session.gesture()).toBeNull();
	});
});

describe('T2.S8 U2 — Paint strokes', () => {
	const FORM_AT: Vec3 = [5, 0, 2.5];

	it('paints every object a drag crosses in one write, and shows the count while pressing', async () => {
		const { facade } = await mount();
		const { assign, options } = paintOptions();
		const painter = createStagePainter(facade, options);
		const evaluationId = facade.evaluationId()!;
		const first = css(facade, [2, 0, 2]);
		const second = css(facade, FORM_AT);

		expect(painter.down({ css: first, evaluationId })).toBe(true);
		expect(painter.stroke()).toEqual({ kind: 'object', count: 1 });
		painter.move({ css: second, evaluationId });
		expect(painter.stroke()).toEqual({ kind: 'object', count: 2 });
		await painter.up({ css: second, evaluationId });

		expect(assign).toHaveBeenCalledTimes(1);
		expect((assign.mock.calls as unknown as string[][][])[0]![0]).toEqual([PRIMITIVE.id, FORM.id]);
		expect(painter.notice()).toMatchObject({ kind: 'accepted', message: 'Painted Warm Plaster · 2 objects' });
		expect(painter.stroke()).toBeNull();
	});

	it('writes nothing when the stroke is cancelled, and a fresh stroke still paints', async () => {
		const { facade } = await mount();
		const { assign, options } = paintOptions();
		const painter = createStagePainter(facade, options);
		const evaluationId = facade.evaluationId()!;
		const at = css(facade, [2, 0, 2]);

		painter.down({ css: at, evaluationId });
		painter.move({ css: css(facade, FORM_AT), evaluationId });
		painter.cancel();
		await painter.up({ css: at, evaluationId });
		expect(assign).not.toHaveBeenCalled();
		expect(painter.stroke()).toBeNull();

		painter.down({ css: at, evaluationId });
		await painter.up({ css: at, evaluationId });
		expect(assign).toHaveBeenCalledTimes(1);
	});

	it('reports an object already wearing the pick and writes nothing', async () => {
		const { facade } = await mount();
		const { assign, options } = paintOptions();
		const painter = createStagePainter(facade, { ...options, isAlready: () => true });
		const evaluationId = facade.evaluationId()!;
		const at = css(facade, [2, 0, 2]);
		painter.down({ css: at, evaluationId });
		await painter.up({ css: at, evaluationId });
		expect(assign).not.toHaveBeenCalled();
		expect(painter.notice()).toMatchObject({ kind: 'already' });
	});

	it('Alt samples the pointed Finish instead of painting', async () => {
		const { facade } = await mount();
		const { assign, options } = paintOptions();
		const painter = createStagePainter(facade, options);
		const evaluationId = facade.evaluationId()!;
		const at = css(facade, [2, 0, 2]);
		expect(painter.down({ css: at, evaluationId, alt: true })).toBe(true);
		await painter.up({ css: at, evaluationId, alt: true });
		expect(options.copy).toHaveBeenCalledTimes(1);
		expect(assign).not.toHaveBeenCalled();
	});

	it('Shift paints the whole Space for this gesture only', async () => {
		const { facade } = await mount('plan', [LIGHT], undefined, false, true);
		const { assignSurface, options } = paintOptions();
		const painter = createStagePainter(facade, options);
		const evaluationId = facade.evaluationId()!;
		const wall = css(facade, [3, 0, 0.06]);

		expect(painter.surfaceScope()).toBe('surface');
		painter.down({ css: wall, evaluationId, shift: true });
		expect(painter.stroke()).toEqual({ kind: 'surface', count: 6 });
		await painter.up({ css: wall, evaluationId, shift: true });
		expect(assignSurface.mock.calls[0]![0]).toHaveLength(6);
		expect(painter.surfaceScope()).toBe('surface');

		assignSurface.mockClear();
		painter.down({ css: wall, evaluationId });
		await painter.up({ css: wall, evaluationId });
		expect(assignSurface.mock.calls[0]![0]).toHaveLength(1);
	});

	it('U4: a click that paints one subject hands it to the Card; a drag and a Space paint do not', async () => {
		const { facade } = await mount();
		const { options } = paintOptions();
		const painted: (string | null)[] = [];
		const painter = createStagePainter(facade, { ...options, onPaintedOne: (target) => painted.push(target.entityId) });
		const evaluationId = facade.evaluationId()!;
		const at = css(facade, [2, 0, 2]);
		painter.down({ css: at, evaluationId });
		await painter.up({ css: at, evaluationId });
		expect(painted).toEqual([PRIMITIVE.id]);

		painter.down({ css: at, evaluationId });
		painter.move({ css: css(facade, FORM_AT), evaluationId });
		await painter.up({ css: css(facade, FORM_AT), evaluationId });
		expect(painted).toEqual([PRIMITIVE.id]);
	});

	it('U4: a Space paint never moves the selection to the Card', async () => {
		const { facade } = await mount('plan', [LIGHT], undefined, false, true);
		const { options } = paintOptions();
		const painted: unknown[] = [];
		const painter = createStagePainter(facade, { ...options, onPaintedOne: (target) => painted.push(target.surface) });
		const evaluationId = facade.evaluationId()!;
		const wall = css(facade, [3, 0, 0.06]);
		painter.down({ css: wall, evaluationId, shift: true });
		await painter.up({ css: wall, evaluationId, shift: true });
		expect(painted).toEqual([]);
		painter.down({ css: wall, evaluationId });
		await painter.up({ css: wall, evaluationId });
		expect(painted).toHaveLength(1);
	});

	it('does not paint when Paint has no pick', async () => {
		const { facade } = await mount();
		const { assign, options } = paintOptions();
		const painter = createStagePainter(facade, { ...options, hasActive: () => false });
		const evaluationId = facade.evaluationId()!;
		const at = css(facade, [2, 0, 2]);
		painter.down({ css: at, evaluationId });
		await painter.up({ css: at, evaluationId });
		expect(assign).not.toHaveBeenCalled();
	});
});

describe('host-tool source and history contracts', () => {
	it('measures snapped datum points and leaves real Undo available during its press', async () => {
		const { facade, host } = await mount();
		const eraser = createStageEraser(facade);
		await click(eraser, facade, [2, 0, 2]);
		settle(facade);
		const canonical = facade.snapshot().canonicalJson;
		const history = host.history();
		// Snap is fixed at 0.5 m; no zoom or override can change it.
		const query = { css: css(facade, [15.14, 0, 12.17]), evaluationId: facade.evaluationId()! };
		expect(resolveMeasureEndpoint(facade, query)).toEqual({ point: [15, 0, 12], source: null });
		facade.setDrafting({ snap: false });
		const free = resolveMeasureEndpoint(facade, query)!;
		expect(free.point[0]).toBeCloseTo(15.14, 8);
		expect(free.point[2]).toBeCloseTo(12.17, 8);
		const measure = createStageMeasure(facade);
		expect(measure.down(query)).toBe(true);
		expect(facade.session.liveProposal()).toBeNull();
		expect(facade.snapshot().canonicalJson).toBe(canonical);
		expect(host.history()).toEqual(history);
		expect(await host.undo()).toMatchObject({ kind: 'installed' });
		expect(entityIds(facade)).toContain(PRIMITIVE.id);
		measure.cancel();
	});

	it('erases a model with its resource lock through F4 and restores the exact source with Undo', async () => {
		const creatorModel = { ...MODEL, assetId: 'creator-piano' } as SceneEntity;
		const { facade, host } = await mount('plan', [creatorModel], undefined, true);
		const eraser = createStageEraser(facade);
		const canonical = facade.snapshot().canonicalJson;
		await click(eraser, facade, [MODEL.position[0], 0, MODEL.position[2]]);
		expect(entityIds(facade)).not.toContain(MODEL.id);
		expect(host.history()).toMatchObject({ depth: 2, position: 1 });
		expect(await host.undo()).toMatchObject({ kind: 'installed' });
		expect(facade.snapshot().canonicalJson).toBe(canonical);
	});
});

describe('Eraser confirmation lifetime', () => {
	it('requires fresh disclosure after a source install and Undo, even with identical restored source', async () => {
		const { facade, host } = await mount();
		const eraser = createStageEraser(facade);
		const wall: Vec3 = [6, 0, 0];
		await click(eraser, facade, wall);
		expect(eraser.notice()?.kind).toBe('disclose');
		const other = createStageEraser(facade);
		await click(other, facade, [2, 0, 2]);
		expect((await host.undo()).kind).toBe('installed');
		settle(facade);
		const baseline = facade.snapshot().canonicalJson;
		await click(eraser, facade, wall);
		expect(eraser.notice()?.kind).toBe('disclose');
		expect(facade.snapshot().canonicalJson).toBe(baseline);
	});

	it('does not erase after a coarse pointer leaves and re-enters the pressed subject', async () => {
		const { facade } = await mount();
		const eraser = createStageEraser(facade);
		const evaluationId = facade.evaluationId()!;
		const block = { css: css(facade, [2, 0, 2]), evaluationId, coarse: true };
		const baseline = facade.snapshot().canonicalJson;
		eraser.down(block);
		eraser.move({ ...block, css: css(facade, [3.5, 0, 3]) });
		eraser.move(block);
		await eraser.up(block);
		expect(facade.snapshot().canonicalJson).toBe(baseline);
	});

	it('serializes async deletes and spends their UI completion on disarm', async () => {
		const { facade } = await mount();
		let finish!: () => void;
		const run = vi.fn(() => new Promise<{ kind: 'refused'; message: string }>((resolve) => {
			finish = () => resolve({ kind: 'refused', message: 'Old refusal' });
		}));
		vi.spyOn(facade, 'eraseAnswer').mockReturnValue({ kind: 'action', confirm: false, action: { id: 'delayed-delete', label: 'Delete', run } });
		const eraser = createStageEraser(facade);
		const pending = click(eraser, facade, [2, 0, 2]);
		const second = click(eraser, facade, [5, 0, 2.5]);
		expect(run).toHaveBeenCalledTimes(1);
		eraser.clear();
		finish();
		await Promise.all([pending, second]);
		expect(eraser.notice()).toBeNull();
	});
});


describe('Measure rendered model geometry', () => {
	it('uses the actual normalized catalogue mesh bounds in Paper and 3D', async () => {
		const asset = getAssetById('paris-grand-piano')!;
		const bytes = await readFile(new URL('../../../../static' + asset.productionFile, import.meta.url));
		const textures: Texture[] = [];
		const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
		loader.register(() => ({ name: 'EXT_texture_webp', loadTexture: () => {
			const texture = new Texture(); textures.push(texture); return Promise.resolve(texture);
		} }));
		const gltf = await loader.parseAsync(Uint8Array.from(bytes).buffer, '');
		const normalized = new Group();
		normalized.scale.setScalar(asset.defaultScale);
		if (asset.defaultRotation) normalized.rotation.set(...asset.defaultRotation);
		normalized.add(gltf.scene);
		const root = new Group();
		root.position.fromArray(MODEL.position);
		root.add(normalized);
		try {
			for (const reading of ['plan', '3d'] as const) {
				const { facade } = await mount(reading, [MODEL], root);
				const bounds = facade.sceneBounds(MODEL.id)!;
				expect(bounds.max[2] - bounds.min[2]).toBeGreaterThan(2.5);
				const outcomes = [];
				for (const x of [bounds.min[0], bounds.max[0]]) for (const y of [bounds.min[1], bounds.max[1]]) for (const z of [bounds.min[2], bounds.max[2]]) {
					const corner: Vec3 = [x, y, z];
					const endpoint = resolveMeasureEndpoint(facade, { css: css(facade, corner), evaluationId: facade.evaluationId()! });
					outcomes.push({ corner, endpoint });
				}
				expect(outcomes.some(({ corner, endpoint }) => endpoint?.source?.sourceId === MODEL.id && Math.hypot(...corner.map((n, i) => n - endpoint.point[i]!)) < 0.001)).toBe(true);
				// A hidden model must not contribute a bounds target through the floor.
				root.visible = false;
				const hidden = resolveMeasureEndpoint(facade, { css: css(facade, [bounds.max[0], bounds.max[1], bounds.max[2]]), evaluationId: facade.evaluationId()! });
				expect(hidden?.source?.sourceId).not.toBe(MODEL.id);
				root.visible = true;
				facade.dispose();
			}
		} finally {
			gltf.scene.traverse(node => { if (node instanceof Mesh) { node.geometry.dispose(); for (const material of Array.isArray(node.material) ? node.material : [node.material]) material.dispose(); } });
			textures.forEach(texture => texture.dispose());
		}
	});
});
