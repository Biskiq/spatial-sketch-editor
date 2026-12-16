import {
	readFileSync, writeFileSync } from 'node:fs';
import { tagRenderIdentity } from '$lib/render/render-identity';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BoxGeometry, Group, Mesh, MeshBasicMaterial, Shape, ShapeGeometry } from 'three';
import { createWallRepresentation } from '$lib/render/layout-wall-representation';
import { createObjectRepresentation } from '$lib/render/layout-object-representation';
import { createMaterialStore } from '$lib/render/resources/material-store';
import { createGeometryStore } from '$lib/render/resources/geometry-store';
import { createEmptyWallFirstLayoutDocument, planWallChain } from '@portfolio/layout-core/wall';
import type { SceneEntity } from '@portfolio/project-model/scene';
import { createUnitProject } from '../__fixtures__/unit-envelope-fixtures';
import { captureFor } from '../../../../../../packages/layout-core/tests/__fixtures__/layout-id-capture';
import { STARTER_ENCLOSURE_POINTS } from '$lib/authoring/stage/starter-gallery';
import { admitSource } from '$lib/authoring/stage/source-admission';
import { createStageSession } from '$lib/authoring/stage/stage-session';
import { createStageFacade } from '$lib/authoring/stage/stage-facade';
import { createStageAcceptanceHost } from '$lib/authoring/stage/host-acceptance';
import { mountStageAdapter } from '$lib/authoring/stage/stage-adapter-host';
import { createAdapter as layoutAdapter } from '$lib/authoring/adapters/layout.adapter';
import { createAdapter as sceneAdapter } from '$lib/authoring/adapters/scene.adapter';
import { createScenePickSource } from '$lib/authoring/scene/scene-pick-source';
import { evaluateFormMesh } from '$lib/content/form-evaluation';
import { buildFormGeometry } from '$lib/render/entities/form-geometry';

const rect = { left: 0, top: 0, width: 1280, height: 720, devicePixelRatio: 1 };
// Captured against trusted main 8c2c86e6 with this fixture and the real Layout
// renderers. Plan was re-recorded for R217.S12 (O3 Camera basis). ML9 re-recorded
// the 3D half for whole-building nearest-surface picking (§6.12): six 3D winners
// move from a Plan-cut base-line proxy to the visible top of wall-chain-3 (one old
// point was below the datum, at y = -0.27), and 92 subRef/worldPoint values follow
// the surface each ray actually meets. Plan is byte-identical; see the note below.
const baselinePath = resolve('tests/lib/authoring/__fixtures__/stage-pick-baseline.json');
const entities: SceneEntity[] = [
	{ kind: 'model', id: 'catalogue', name: 'Catalogue', assetId: 'paris-grand-piano', fallback: 'piano', position: [2, 1, 4], rotation: [0, 0, 0], scale: 2 },
	{ kind: 'primitive', primitive: 'box', id: 'primitive', name: 'Primitive', dimensions: { width: 1, height: 1, depth: 1 }, materialId: 'plaster-warm', castShadow: true, receiveShadow: true, position: [4, .5, 2], rotation: [0, 0, 0] },
	{ kind: 'form', id: 'form', name: 'Form', position: [5, 0, 3], rotation: [0, 0, 0], materialId: 'plaster-warm', castShadow: true, receiveShadow: true, form: { generator: { kind: 'extrude', plane: 'plan', extent: 1, outline: [ { key: 1, u: -.5, v: 0, smooth: false }, { key: 2, u: .5, v: 0, smooth: false }, { key: 3, u: .5, v: 1, smooth: false }, { key: 4, u: -.5, v: 1, smooth: false } ],
	holes: []
	}, scale: [1, 1, 1], nextKey: 5 } }
];
const fixtures = [
	{ name: 'starter', points: STARTER_ENCLOSURE_POINTS, entities: [] },
	{ name: 'l-layout', points: [[0, 0], [8, 0], [8, 3], [4, 3], [4, 7], [0, 7]] as const, entities: [] },
	{ name: 'scene', points: [[0, 0], [7, 0], [7, 6], [0, 6]] as const, entities }
];

async function samples(fixture: typeof fixtures[number], registerLayout = true) {
	const empty = createEmptyWallFirstLayoutDocument();
	const plan = planWallChain({ baseline: empty, points: fixture.points.map(p => [p[0], p[1]]), close: true, capture: captureFor(`r217-${fixture.name}`), levelId: empty.levels[0]!.id });
	if (plan.kind !== 'success') throw new Error('fixture layout refused');
	const source = await createUnitProject({ id: `r217-${fixture.name}`, name: fixture.name, layout: plan.document,
		scene: { formatVersion: 1, textures: [], materials: [], entities: fixture.entities, navigationNodes: [], connections: [] } });
	const admitted = await admitSource(source, { sessionEpoch: `r217-${fixture.name}`, acceptedRevision: { projectId: source.id, revisionId: 'r217-baseline' } });
	if (admitted.kind !== 'admitted') throw new Error('fixture admission refused');
	const session = createStageSession({ sessionEpoch: admitted.snapshot.sessionEpoch });
	session.replace(admitted.snapshot);
	const rendered = createScenePickSource(); rendered.setSource(admitted.snapshot.domain.scene);
	const meshes: Mesh[] = [];
	// Match VisitorLayoutShell under StageCanvas's registerLayout group: the
	// canonical wall/object renderers and its floor and ceiling meshes. The Stage
	// turns the visitor ground plinth off (R217.S19): the mat is its ground.
	const root = new Group();
	const materials = createMaterialStore();
	const walls = createWallRepresentation(materials); walls.update(admitted.snapshot.domain.geometry); root.add(walls.object3d);
	const objects = createObjectRepresentation(materials, createGeometryStore()); objects.update(admitted.snapshot.domain.geometry); root.add(objects.object3d);
	for (const room of admitted.snapshot.domain.geometry.rooms) {
		for (const [name, points, height, rotation, invert] of [
			['floor', room.floorPolygon, room.floorElevation, -Math.PI / 2, true],
			['ceiling', room.ceilingPolygon, room.ceilingElevation, Math.PI / 2, false]
		] as const) {
			const shape = new Shape();
			points.forEach((point, i) => { const z = invert ? -point[1] : point[1]; if (i === 0) shape.moveTo(point[0], z); else shape.lineTo(point[0], z); });
			shape.closePath();
			const mesh = new Mesh(new ShapeGeometry(shape), new MeshBasicMaterial());
			mesh.name = name === 'floor' ? `VisitorFloor:${room.roomId}` : `VisitorCeiling:${room.roomId}`;
			if (name === 'floor') tagRenderIdentity(mesh, 'floor', room.roomId);
			mesh.position.y = height; mesh.rotation.x = rotation; root.add(mesh); meshes.push(mesh);
		}
	}
	if (registerLayout) rendered.registerLayout(root);
	for (const entity of fixture.entities) {
		const geometry = entity.kind === 'form' ? buildFormGeometry(evaluateFormMesh(entity.form)!, entity.form.generator.kind === "revolve" ? "plan" : entity.form.generator.plane) : new BoxGeometry(1, 1, 1);
		const mesh = new Mesh(geometry, new MeshBasicMaterial()); mesh.position.fromArray(entity.position); mesh.rotation.set(...entity.rotation); if (entity.kind === 'model') mesh.scale.setScalar(entity.scale ?? 1);
		rendered.register(entity.id, mesh); meshes.push(mesh);
	}
	const facade = createStageFacade({ snapshot: admitted.snapshot, session, scenePick: rendered.pick });
	facade.camera.evaluate(rect, 1); facade.acquireInspection('exclusive');
	const host = createStageAcceptanceHost({ facade, sessionEpoch: admitted.snapshot.sessionEpoch, baseline: { revision: admitted.snapshot.acceptedRevision, source, canonicalJson: admitted.snapshot.canonicalJson, sourceContentId: admitted.snapshot.sourceContentId }, planners: [] });
	mountStageAdapter(facade, host, layoutAdapter); mountStageAdapter(facade, host, sceneAdapter);
	const outputs: Record<string, unknown[]> = {};
	for (const reading of ['3d', 'plan'] as const) {
		facade.camera.applyIntent({ kind: 'set-reading', reading }, 2); facade.camera.evaluate(rect, 4);
		const id = facade.evaluationId()!; const results: unknown[] = [];
		for (let y = 0; y < 20; y++) for (let x = 0; x < 20; x++) {
			const css = [(x + .5) * rect.width / 20, (y + .5) * rect.height / 20] as const;
			const hit = facade.resolveSourceHit({ css, evaluationId: id });
			const value = hit.kind === 'resolved' ? hit.hit : { kind: hit.kind };
			results.push(value);
			const hover = facade.resolvePick({ css, evaluationId: id, purpose: 'hover', tool: null });
			expect(hover).toEqual(hit);
		}
		outputs[reading] = results;
	}
	facade.dispose(); host.dispose(); walls.dispose(); objects.dispose(); meshes.forEach(mesh => { mesh.geometry.dispose(); (mesh.material as MeshBasicMaterial).dispose(); });
	return outputs;
}

describe('S03 recorded pre-change selection differential', () => {
	it('records winners at 400 samples per fixture and reading', async () => {
		const actual: Record<string, unknown> = {};
		for (const fixture of fixtures) actual[fixture.name] = await samples(fixture);
		const scene = actual.scene as Record<string, Array<{ sourceId?: string; sourceKind?: string }>>;
		expect(scene['3d']![248]).toMatchObject({ sourceKind: 'wall', sourceId: 'wall-chain-3.r217-scene' });
		for (const reading of ['3d', 'plan']) {
			const ids = new Set(scene[reading]!.map((hit) => hit.sourceId));
			for (const id of ['catalogue', 'primitive', 'form']) expect(ids.has(id), `${reading} includes ${id}`).toBe(true);
		}
		{
			if (process.env.STAGE_PICK_BASELINE === 'write') {
				writeFileSync(baselinePath, JSON.stringify(actual));
			}
			const expected = JSON.parse(readFileSync(baselinePath, 'utf8'));
			// Plan was re-recorded for R217.S12: O3's basis fix is exactly Plan's 180°
			// screen roll. Before the
			// re-record, all 1,200 Plan samples matched the old basis at the mirrored
			// sample on every field except worldPoint, which differed by at most 1.8e-15.
			// Re-recorded for R217.S19: the display ground's clip range changes the 3D
			// projection's near and far, so 167 worldPoint coordinates moved by at most
			// 8.5e-15, and the Stage no longer draws the visitor plinth, which no sample
			// had hit. Every winner and every other field is unchanged.
			// R217.S27 updates only generation IDs because Experience 3 changes
			// the source hashes. All sampled geometry and winners stay pinned.
			// Experience review 1 updates only generation IDs and the Scene content
			// revision, because Scene moves to format 5. Winners stay pinned.
			// The guide-playback plan updates only generation IDs, because
			// Experience 4 changes the source hashes. Winners stay pinned.
			// C2 format 7 updates only generation IDs, because the canonical
			// document now serializes `formatVersion: 8`. Every winner, point and
			// pick field is unchanged (266 values, all generationId).
			// A1 Artwork updates only generation IDs and the Scene content
			// revision, because Scene moves to format 6 and the source hash covers
			// the header. Every winner, point and pick field is unchanged (266
			// values are generationId; 16 are the shared Scene contentRevision).
			// Directional light retirement updates only generation IDs and the Scene
			// content revision, because Scene moves to format 7 and the source hash
			// covers the header. Every winner, point and pick field is unchanged (266
			// generationId values; 16 shared Scene contentRevision values).
			// Scene 11 updates generation IDs and Scene content revisions because
			// the Scene unit format moves from 10 to 11. Every winner, point and
			// pick field is unchanged (266 generationId values; 16 shared Scene
			// contentRevision values).
			// Layout 11 (T1 V2a) updates only generation IDs because the canonical
			// Layout document now serializes `formatVersion: 11` and every Wall
			// `top`. Every winner, point and pick field is unchanged (266
			// generationId values; 0 non-generationId diffs across 2,400 samples).
			// Layout 12 (T1 V3a) updates only generation IDs because the canonical
			// Layout document now serializes `formatVersion: 12`; these samples carry
			// no Region form. Every winner, point and pick field is unchanged (266
			// generationId values; 0 non-generationId diffs across 2,400 samples).
			// T2 G1a Scene 13 updates generation IDs and the 16 shared Scene content
			// revisions because the Scene unit format moves from 12 to 13 and the
			// source hash covers the header. Every winner, point and pick field is
			// unchanged (266 generationId values; 16 contentRevision values; 0
			// other diffs across 2,400 samples).
			// ML1 Layout 13 updates only identifiers because the canonical Layout
			// document now serializes `formatVersion: 15`: 266 generationId values
			// plus 132 references derived from them (100 subRef, 16 componentId, 16
			// capabilityId). Every winner, point and pick field is unchanged (0
			// non-identifier diffs across 2,400 samples).
			// ML2 review 3 updates only generation IDs: the compile generation is now
			// a fixed-size `lg1-` digest instead of a concatenated cache key, so this
			// baseline returns from 2.18 MB to ~114 KB. Every winner, point and pick
			// field is unchanged (266 generationId values; 0 other diffs across 2,400
			// samples).
			// ML2 review 4 updates only generation IDs: per-record digest memoization
			// changes how each Level digest is composed. Every winner, point and pick
			// field is unchanged (266 generationId values; 0 other diffs across 2,400
			// samples).
			// P4 assignment-local Align moves the Scene unit format from 13 to 14,
			// so the 16 shared Scene content revisions change. Generation IDs are
			// derived from the compiled Layout, not the Scene unit, so they are
			// unchanged. Every winner, point and pick field is unchanged (16
			// contentRevision values; 0 other diffs across 2,400
			// samples).
			// ML9 re-records the 3D half for whole-building picking: the 3D provider
			// now offers every subject in the whole building by true nearest surface
			// instead of a Plan-cut proxy. Six 3D winners move from wall-chain-1/2
			// to the visible top of wall-chain-3 (one previous point sat at y = -0.27,
			// below the datum, so it was not on a visible surface), and 92
			// subRef/worldPoint values follow the surface the ray meets. The Plan
			// half is byte-identical (0 diffs across 1,200 Plan samples).
			// ML4 updates generation IDs, because the compile now carries the physical
			// surface revision, and adds the published `surfaceRef` to every pick
			// that already hit a Room floor. Every winner, point and other pick field
			// is unchanged (266 generationId values; 100 added room-floor surfaceRef
			// values; 0 other diffs across 2,400 samples).
			// Scene 18 updates 16 Scene content revisions because every form generator
			// now carries its holes array. All pick winners and points survive.
			// LF2 Scene 19 (environment reproduction) moves the same 16 content revisions again; no winner or point changes.
			// C1 Scene 22 (solid wood material frames) moves the same 16 content revisions again; no winner or point changes.
			// E1 Scene 23 (physical atmosphere) moves the same 16 content revisions again; no winner or point changes.
			// G1 Scene 24 (area emitters and pinned profiles) moves the same 16 content revisions again; no winner or point changes.
			// G1 Scene 25 (finite Area in-scatter with local fog) moves the same 16 content revisions again; no winner or point changes.
			// X2 Scene 27 (Living Maquette presentation) moves the same 16 content revisions again; no winner or point changes.
			expect(actual).toEqual(expected);
		}
	});
	it('still resolves the nearer Layout surface if its rendered registry is temporarily absent', async () => {
		// At the legacy base this transient state chose catalogue at this sample.
		const result = await samples(fixtures[2]!, false);
		expect(result['3d']![248]).toMatchObject({ sourceKind: 'wall', sourceId: 'wall-chain-3.r217-scene' });
	});

});
