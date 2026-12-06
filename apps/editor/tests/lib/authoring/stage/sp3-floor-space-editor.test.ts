/**
 * SP3 · floor-backed Spaces through the production Layout adapter (§11).
 *
 * Terrace and Make a space are one history entry each and select the new
 * Space; the Space Card reads "Open space", its owned area, its floor and
 * "Follows a floor", and offers only what keeps the floor; the Region Card
 * offers Make a space while no Space follows it and names the Space its Delete
 * retires; the Index reads "Open space" and "Floor of *Space*".
 */
import { describe, expect, it } from 'vitest';
import { overheadSourcesOf } from '@portfolio/layout-core/geometry';
import { projectLevel, spliceLevel } from '@portfolio/layout-core/level';
import {
	createEmptyWallFirstLayoutDocument,
	type LayoutDocumentFields,
} from '@portfolio/layout-core/wall';
import { mintLayoutIdCapture } from '@portfolio/layout-core/plan';
import { planCreateRegion, planMakeFloorSpace } from '@portfolio/layout-core/room';
import { UNIT_SOURCE_KIND, UNIT_SOURCE_VERSION } from '@portfolio/project-model/units';
import type { ProjectEnvelope } from '@portfolio/project-model/units';

import type { StageReadSnapshot } from '$lib/authoring/stage/accepted-read';
import { admitSource } from '$lib/authoring/stage/source-admission';
import { createStageSession } from '$lib/authoring/stage/stage-session';
import { createStageFacade } from '$lib/authoring/stage/stage-facade';
import { createStageAcceptanceHost } from '$lib/authoring/stage/host-acceptance';
import { mountStageAdapter } from '$lib/authoring/stage/stage-adapter-host';
import { attachUnitStageSource, stageEnvelope } from '$lib/authoring/stage/unit-stage-source';
import { stageCardActions, stageCardFacts } from '$lib/authoring/stage/stage-contributions';
import { createStageSelectionView } from '$lib/authoring/stage/route/stage-selection-view';
import { createAdapter } from '$lib/authoring/adapters/layout.adapter';
import { voidColumnLabels } from '$lib/authoring/adapters/layout/layout-void-card-actions';
import {
	floorSpaceIdFromCapture,
	terraceCreateIntent,
} from '$lib/authoring/adapters/layout/floor-space-planners';
import { createUnitProject } from '../__fixtures__/unit-envelope-fixtures';
import { captureFor } from '../../../../../../packages/layout-core/tests/__fixtures__/layout-id-capture';

const RECT = { left: 0, top: 0, width: 1280, height: 720, devicePixelRatio: 1 };
const PROJECT_ID = 'project-sp3-floor-space-editor';
const SCENE = {
	formatVersion: 1 as const,
	textures: [],
	materials: [],
	entities: [],
	navigationNodes: [],
	connections: [],
};

function slabDocument(): { document: LayoutDocumentFields; slabId: string } {
	const base = createEmptyWallFirstLayoutDocument();
	const slab = planCreateRegion({
		baseline: base,
		capture: captureFor('sp3-editor-slab'),
		intent: {
			role: 'floor',
			footprint: [
				[0, 0],
				[4, 0],
				[4, 3],
				[0, 3],
			],
			elevation: 0.3,
			thickness: 0.1,
		},
	});
	if (slab.kind !== 'success') throw new Error(slab.rejection.message);
	return { document: slab.document, slabId: slab.regionId };
}

async function eventually(check: () => boolean): Promise<void> {
	for (let attempt = 0; attempt < 50 && !check(); attempt += 1)
		await new Promise((resolve) => setTimeout(resolve, 0));
	expect(check()).toBe(true);
}

async function mount(document: LayoutDocumentFields) {
	const project: ProjectEnvelope = await createUnitProject({
		id: PROJECT_ID,
		name: 'SP3 floor spaces',
		layout: document,
		scene: SCENE,
	});
	const admitted = await admitSource(project, {
		sessionEpoch: 'session-sp3-floor-space-editor',
		acceptedRevision: { projectId: PROJECT_ID, revisionId: 'revision-boot' },
	});
	if (admitted.kind !== 'admitted') throw new Error(`not admitted: ${admitted.kind}`);
	const snapshot = admitted.snapshot;
	const session = createStageSession({ sessionEpoch: snapshot.sessionEpoch });
	session.replace(snapshot);
	const facade = createStageFacade({ snapshot, session });
	facade.acquireInspection('exclusive');
	facade.camera.evaluate(RECT, 1);
	const host = createStageAcceptanceHost({
		facade,
		sessionEpoch: snapshot.sessionEpoch,
		baseline: {
			revision: snapshot.acceptedRevision,
			source: project,
			canonicalJson: snapshot.canonicalJson,
			sourceContentId: snapshot.sourceContentId,
		},
	});
	let services: Parameters<typeof createAdapter>[0] | undefined;
	const registration = mountStageAdapter(facade, host, (port) => {
		services = port;
		return createAdapter(port);
	});
	if (registration.kind !== 'registered' || services === undefined)
		throw new Error('the Layout adapter did not mount');
	const layout = () => stageEnvelope(facade.snapshot()).units.layout.data;
	/** Select a subject the way a Plan pick does, so its Card actions are the live ones. */
	const select = (sourceKind: 'region' | 'room-floor', sourceId: string) => {
		const snapshot = facade.snapshot();
		const reference = {
			version: 1 as const,
			domain: 'layout' as const,
			revision: { kind: 'exact' as const, contentRevision: snapshot.domain.unitRevisions.layout },
			subject: { kind: sourceKind === 'region' ? 'region' : 'room', id: sourceId },
			instancePath: [],
			location: {
				kind: 'layout-location' as const,
				levelId: snapshot.domain.layoutLevelId,
				structureInstancePath: [],
			},
			componentId: null,
			capabilityId: null,
		};
		const representation = {
			sourceId,
			sourceKind,
			generationId: snapshot.compileGeneration,
			stream: 'projected' as const,
			subRef: null,
		};
		facade.camera.evaluate(RECT, 6);
		facade.overlays();
		facade.tasks();
		facade.setSelection({
			ordered: [{ reference, representation }],
			primary: reference,
		} as never);
	};
	const action = (sourceKind: string, sourceId: string, id: string) => {
		select(sourceKind as 'region' | 'room-floor', sourceId);
		const found = stageCardActions(facade, { sourceKind, sourceId } as never).find(
			(candidate) => candidate.id === id,
		);
		if (found === undefined)
			throw new Error(
				`no ${id} on ${sourceKind} ${sourceId}: ${stageCardActions(facade, { sourceKind, sourceId } as never).map((c) => c.id)}`,
			);
		return found;
	};
	const actionIds = (sourceKind: string, sourceId: string) => (
		select(sourceKind as 'region' | 'room-floor', sourceId),
		stageCardActions(facade, { sourceKind, sourceId } as never).map((candidate) => candidate.id)
	);
	const selectedId = () => facade.selectionState().primary?.subject.id ?? null;
	return { facade, host, services: services!, layout, select, action, actionIds, selectedId };
}

describe('SP3 · Make a space and the floor-backed Space Card', () => {
	it('offers scoped Lift only for an authored roof above the Space', async () => {
		const { slabId, document } = slabDocument();
		const named = planMakeFloorSpace(document, slabId, captureFor('sp3-roof-vertical-space'));
		if (named.kind !== 'success') throw new Error(named.rejection.message);
		const spaceId = named.createdRoomId!;
		const lowerLevel = { id: 'lower', name: 'Ground', elevation: -4 };
		const upperLevel = named.document.levels[0]!;
		const footprint = named.document.regions[0]!.footprint.points;
		const base = { ...named.document, levels: [lowerLevel, upperLevel] };
		const roof = planCreateRegion({
			baseline: projectLevel(base, lowerLevel.id),
			capture: captureFor('sp3-roof-below'),
			intent: {
				role: 'overhead',
				name: 'Lower roof',
				footprint,
				elevation: 2.4,
				thickness: 0.2,
			},
		});
		if (roof.kind !== 'success') throw new Error(roof.rejection.message);
		const withLowerRoof = spliceLevel(base, lowerLevel.id, {
			...roof.document,
			projectionOf: lowerLevel.id,
		});
		const canopy = planCreateRegion({
			baseline: projectLevel(withLowerRoof, upperLevel.id),
			capture: captureFor('sp3-roof-above'),
			intent: {
				role: 'overhead',
				name: 'Gallery canopy',
				footprint,
				elevation: 2.4,
				thickness: 0.2,
			},
		});
		if (canopy.kind !== 'success') throw new Error(canopy.rejection.message);
		const withCanopy = spliceLevel(withLowerRoof, upperLevel.id, {
			...canopy.document,
			projectionOf: upperLevel.id,
		});

		for (const [source, expectedText, expectedLiftIds] of [
			[withLowerRoof, 'Open to sky', []],
			[withCanopy, 'Open to sky · under Gallery canopy', [canopy.regionId]],
		] as const) {
			const mounted = await mount(source);
			mounted.select('room-floor', spaceId);
			const facts = stageCardFacts(mounted.facade, {
				sourceKind: 'room-floor',
				sourceId: spaceId,
			} as never);
			expect(facts.find((fact) => fact.label === 'Overhead')?.value).toBe(expectedText);
			expect(mounted.actionIds('room-floor', spaceId).includes('layout-room-lift')).toBe(
				expectedLiftIds.length > 0,
			);
			const geometry = mounted.facade.snapshot().domain.geometry;
			expect(overheadSourcesOf(geometry, { kind: 'space', roomId: spaceId }).map((source) => source.subject.id))
				.toEqual(expectedLiftIds);
			expect(overheadSourcesOf(geometry, { kind: 'all' }).map((source) => source.subject.id))
				.toContain(roof.regionId);
		}
	});

	it('names the floor in one entry, selects the Space and swaps the Cards', async () => {
		const { slabId, document } = slabDocument();
		const mounted = await mount(document);
		expect(mounted.actionIds('region', slabId)).toContain('layout-region-make-space');
		const depth = mounted.host.history().depth;

		const made = await mounted.action('region', slabId, 'layout-region-make-space').run();
		expect(made.kind).toBe('accepted');
		expect(mounted.host.history().depth).toBe(depth + 1);
		const space = mounted.layout().rooms.find((room) => room.floorRegionId === slabId)!;
		expect(space).toMatchObject({ name: 'Open Space 1', boundary: [], virtualEdges: [] });
		expect(mounted.selectedId()).toBe(space.id);
		// The new selection carries the Space's floor representation, so its Card
		// reads the Space at once rather than after a reselect.
		expect(mounted.facade.selection()).toMatchObject({ sourceKind: 'room-floor', sourceId: space.id });

		// The Region no longer offers it, and its Delete names what it retires.
		expect(mounted.actionIds('region', slabId)).not.toContain('layout-region-make-space');
		expect(mounted.action('region', slabId, 'layout-region-delete').detail).toContain(
			`Removes ${space.name} and its floor.`,
		);

		// The Space Card: only what keeps the floor.
		const ids = mounted.actionIds('room-floor', space.id);
		expect(ids).toEqual(expect.arrayContaining(['layout-room-duplicate', 'layout-space-remove']));
		for (const absent of ['layout-room-overhead', 'layout-room-floor-above', 'layout-room-lift'])
			expect(ids).not.toContain(absent);
		expect(mounted.action('room-floor', space.id, 'layout-space-remove').detail).toContain(
			`Keeps the floor · ${space.name} stops being a space.`,
		);
		const facts = Object.fromEntries(
			stageCardFacts(mounted.facade, { sourceKind: 'room-floor', sourceId: space.id } as never).map(
				(fact) => [fact.label, fact.value],
			),
		);
		expect(facts).toMatchObject({
			Kind: 'Open space',
			Area: '12.00 m²',
			Overhead: 'Open to sky',
			Bounds: 'Follows a floor',
			Floor: `${space.name} floor · +0.30 m · 0.10 m thick`,
		});

		expect((await mounted.host.undo()).kind).toBe('installed');
		expect(mounted.layout().rooms).toEqual([]);
	});

	it('Remove space keeps the floor; Duplicate copies the floor and the Space', async () => {
		const { slabId, document } = slabDocument();
		const named = planMakeFloorSpace(document, slabId, captureFor('sp3-editor-named'));
		if (named.kind !== 'success') throw new Error(JSON.stringify(named));
		const mounted = await mount(named.document);
		const spaceId = named.createdRoomId!;

		const copied = await mounted.action('room-floor', spaceId, 'layout-room-duplicate').run();
		expect(copied.kind).toBe('accepted');
		const copy = mounted.layout().rooms.find((room) => room.id !== spaceId)!;
		expect(copy.name).toBe('Open Space 1 copy');
		expect(mounted.layout().regions).toHaveLength(2);
		expect(copy.floorRegionId).not.toBe(slabId);
		expect(mounted.selectedId()).toBe(copy.id);
		expect(mounted.facade.selection()).toMatchObject({ sourceKind: 'room-floor', sourceId: copy.id });

		const removed = await mounted.action('room-floor', spaceId, 'layout-space-remove').run();
		expect(removed.kind).toBe('accepted');
		expect(mounted.layout().rooms.map((room) => room.id)).toEqual([copy.id]);
		expect(mounted.layout().regions.some((region) => region.id === slabId)).toBe(true);
	});

	it("selecting the Space shows its floor's handles, not a Room position mark", async () => {
		const { slabId, document } = slabDocument();
		const named = planMakeFloorSpace(document, slabId, captureFor('sp3-editor-handles'));
		if (named.kind !== 'success') throw new Error(JSON.stringify(named));
		const mounted = await mount(named.document);
		mounted.select('room-floor', named.createdRoomId!);
		mounted.facade.camera.evaluate(RECT, 7);
		const ids = mounted.facade.marks().map((mark) => mark.id);
		for (const id of ['layout-region-corner:0', 'layout-region-height', 'layout-region-turn-mark'])
			expect(ids).toContain(id);
		expect(ids).not.toContain('layout-room-move-mark');

		// A body press moves the floor; the Space follows it and stays selected.
		const before = mounted.layout().regions[0]!.footprint.points[0]!;
		const pointer = (phase: 'down' | 'move' | 'up', css: readonly [number, number]) =>
			mounted.facade.pointerIntent({ phase, css, evaluationId: mounted.facade.evaluationId()! });
		expect(pointer('down', [640, 360]).claimed).toBe(true);
		pointer('move', [640, 360]);
		pointer('move', [720, 360]);
		pointer('up', [720, 360]);
		await eventually(() => mounted.layout().regions[0]!.footprint.points[0]![0] !== before[0]);
		expect(mounted.layout().rooms[0]!.floorRegionId).toBe(slabId);
		expect(mounted.selectedId()).toBe(named.createdRoomId);
	});

	it('Terrace births the floor and its Space in one entry', async () => {
		const mounted = await mount(createEmptyWallFirstLayoutDocument());
		const capture = mintLayoutIdCapture();
		const snapshot = mounted.facade.snapshot();
		const depth = mounted.host.history().depth;
		const outcome = await mounted.services.authoring.accept(
			terraceCreateIntent({
				regionId: `region.${capture.nonce}`,
				roomId: floorSpaceIdFromCapture(capture),
				footprint: [
					[0, 0],
					[3, 0],
					[3, 3],
					[0, 3],
				],
				elevation: 0.3,
				thickness: 0.1,
				capture,
				operationId: globalThis.crypto.randomUUID(),
				projectId: snapshot.acceptedRevision.projectId,
				revisionId: mounted.services.authoring.acceptedRevision().revisionId,
				contentRevision: snapshot.domain.unitRevisions.layout,
				levelId: mounted.layout().levels[0]!.id,
			}),
		);
		expect(outcome.kind).toBe('installed');
		expect(mounted.host.history().depth).toBe(depth + 1);
		expect(mounted.layout().rooms).toEqual([
			expect.objectContaining({ name: 'Terrace', floorRegionId: `region.${capture.nonce}` }),
		]);
	});
});

describe('SP3 · the Index reads a floor-backed Space and its floor', () => {
	it('reads "Open space" and "Floor of *Space*", and labels the unnamed floor', async () => {
		const { slabId, document } = slabDocument();
		const named = planMakeFloorSpace(document, slabId, captureFor('sp3-index-space'));
		if (named.kind !== 'success') throw new Error(JSON.stringify(named));
		const spaceId = named.createdRoomId!;
		const envelope = await createUnitProject({
			id: PROJECT_ID,
			name: 'SP3 index',
			layout: named.document,
		});
		const snapshot = attachUnitStageSource(
			{
				acceptedRevision: { projectId: PROJECT_ID, revisionId: 'revision-1' },
				sourceContentId: 'content-sp3-index',
				canonicalJson: '{}',
				sessionEpoch: 'session-sp3-index',
				sourceKind: UNIT_SOURCE_KIND,
				sourceVersion: UNIT_SOURCE_VERSION,
				compileGeneration: 'generation-sp3-index',
				domain: { name: 'SP3 index' } as StageReadSnapshot['domain'],
			} as StageReadSnapshot,
			envelope,
		);
		const row = (sourceKind: string, sourceId: string) => ({
			sourceKind,
			sourceId,
			eligible: true,
			revealed: false,
			reason: 'included',
			depthBelowCutMeters: 0,
		});
		const view = createStageSelectionView().read({
			snapshot,
			envelope: null,
			sceneRooms: new Map(),
			selection: null,
			planView: { membership: [row('room-floor', spaceId), row('region', slabId)] } as never,
			subjects: [],
			scope: 'project',
		});
		const byId = new Map(view.entries.map((entry) => [entry.sourceId, entry]));
		expect(byId.get(`layout:room-floor:${spaceId}`)).toMatchObject({
			kindWord: 'Open space',
			name: 'Open Space 1',
		});
		expect(byId.get(`layout:region:${slabId}`)).toMatchObject({
			name: 'Open Space 1 floor',
			relation: 'Floor of Open Space 1',
		});
		expect(voidColumnLabels(named.document).region(slabId)).toBe('Open Space 1 floor');
	});
});
