/**
 * S2 · the production consumers.
 *
 * The definition journey in `s2-qualification.test.ts` proves the contracts.
 * This file drives the actual owners:
 *
 * - the assembly draw roots (`createAssemblyDrawRoots`) build the retained
 *   Three meshes and register each root with the optical identity map;
 * - V1's own capture (`createOpticalCapture`) snapshots them, `OpticalScene`
 *   builds the one BLAS/TLAS, and `queryOpticalScene` answers a ray;
 * - the S2 hit reader names the definition member, role and intrinsic point
 *   from that optical hit, or refuses it;
 * - the material chain (`formSolidWoodContext` → `solidWoodPlanForInputs` →
 *   `resolveMaterialFrame`) builds a real turned stock frame;
 * - the definition transition resolves an anchored mark through the kernel map.
 *
 * The adversarial cases live here too: differing active ranges, a stale hit
 * after a geometry revision, conflicting member identities, and eviction
 * followed by reinterning.
 */
import { Group, Matrix4, Mesh, MeshBasicMaterial, Vector3 } from 'three';
import { formSurfacePoint } from '@portfolio/geometry-core';
import { DEFAULT_SOLID_WOOD_RECIPE } from '@portfolio/project-model/materials';
import { createOpticalCapture, type CaptureLease } from '$lib/render/optics/capture';
import {
	accelerationClaimOf,
	OPTICAL_ACCELERATION_LIMIT,
	OpticalAccelerationStore,
	opticalAccelerationOf,
	opticalAccelerationStore,
} from '$lib/render/optics/acceleration';
import { registerOpticalEntity } from '$lib/render/optics/identity';
import { queryOpticalScene } from '$lib/render/optics/query';
import { OpticalScene } from '$lib/render/optics/scene';
import { createAssemblyDrawRoots } from '$lib/render/scene-assembly-draw-roots';
import { buildFormGeometry } from '$lib/render/entities/form-geometry';
import { constructGeometry } from '$lib/render/resources/geometry-store';
import { ownedTracePrimitive } from '$lib/render/correspondence/trace-primitive';
import {
	definitionOccurrenceOf,
	definitionOccurrencePath,
	definitionSurfaceHit,
	type DefinitionOccurrenceBinding,
} from '$lib/render/correspondence/definition-hit';
import {
	constructionFrameHintsFromSurfaceAnswer,
	resolveSurfaceMaterialFrame,
	formSolidWoodContext,
	scanRevolveMesh,
} from '$lib/render/correspondence/material-frame';
import {
	definitionTransition,
	retainAuthoredTargets,
} from '$lib/render/correspondence/definition-correspondence';
import {
	definitionGeometryStats,
	evaluatedDefinition,
	memberAt,
	memberFrame,
	resetDefinitionGeometryCaches,
	sharedAcceleration,
	type EvaluatedDefinition,
	type EvaluatedMember,
} from '$lib/render/definition-geometry';
import { solidWoodPlanForInputs } from '$lib/render/materials/solid-wood-plan';
import { describe, expect, it } from 'vitest';
import {
	BAY_MEMBERS,
	BAY_REPEAT_ID,
	CABINET_COPY_ROOT_ID,
	CABINET_DEFINITION_ID,
	CABINET_ROOT_ID,
	CABINET_TWIN_ID,
	FINIAL_ID,
	REINSERTED_BAY_ID,
	independentCabinetCopy,
	cabinetJourney,
} from './cabinet';

const REVISION = 'rev-base';

type Placement = {
	readonly rootId: string;
	readonly world: Matrix4;
	readonly material?: MeshBasicMaterial | MeshBasicMaterial[];
};

type World = {
	readonly container: Group;
	readonly meshes: ReadonlyMap<string, Mesh>;
	readonly evaluated: EvaluatedDefinition;
};

function place(evaluated: EvaluatedDefinition, placements: readonly Placement[]): World {
	const container = new Group();
	const drawRoots = createAssemblyDrawRoots(container, (id, root) => {
		registerOpticalEntity(root, id);
	});
	const sharedMaterial = new MeshBasicMaterial({ color: 0xb08a63 });
	const meshes = new Map<string, Mesh>();
	for (const placement of placements) {
		for (const member of evaluated.members) {
			if (member.surface === null) continue;
			const geometry = constructGeometry({
				kind: 'form',
				evaluationKey: member.surface.surface.formKey,
				mesh: member.surface.surface.mesh,
				plane: memberFrame(member.surface.surface).plane,
			});
			const mesh = new Mesh(geometry, placement.material ?? sharedMaterial);
			const part = new Group();
			part.position.fromArray(member.frame.position as unknown as number[]);
			part.rotation.set(
				member.frame.rotation[0],
				member.frame.rotation[1],
				member.frame.rotation[2],
			);
			part.add(mesh);
			drawRoots.attach({ rootId: placement.rootId, id: member.memberId }, part, mesh);
			meshes.set(`${placement.rootId}/${member.path}`, mesh);
		}
		const root = drawRoots.objectOf(placement.rootId)!;
		root.matrix.copy(placement.world);
		root.matrixAutoUpdate = false;
	}
	container.updateMatrixWorld(true);
	return { container, meshes, evaluated };
}

function at(x: number, y = 0, z = 0): Matrix4 {
	return new Matrix4().makeTranslation(x, y, z);
}

async function install(
	world: World,
	acceptance = 1,
	previous: CaptureLease | null = null,
	scene = new OpticalScene(),
) {
	const capture = createOpticalCapture();
	const epoch = { project: 's2-production', source: 1, assets: 1, acceptance };
	const captured = await capture([world.container], epoch, previous);
	const result = scene.install(captured.update);
	if (result.status !== 'installed') throw new Error(result.reason);
	return { scene, update: captured.update, lease: captured.lease, work: result.work };
}

const bindingOf = (
	instancePath: string,
	memberId: string,
	revision: string,
	contentKey: string,
	meshRevision: string,
): DefinitionOccurrenceBinding => ({ instancePath, memberId, revision, contentKey, meshRevision });

function nearestHit(world: World, scene: OpticalScene, rootId: string, memberId: string) {
	const mesh = world.meshes.get(`${rootId}/component:${memberId}`)!;
	mesh.geometry.computeBoundingBox();
	const center = mesh.geometry.boundingBox!.getCenter(new Vector3()).applyMatrix4(mesh.matrixWorld);
	const reach = mesh.geometry.boundingBox!.getSize(new Vector3()).length() + 1;
	const result = queryOpticalScene(scene, {
		kind: 'nearest',
		ray: { origin: [center.x + reach, center.y, center.z], direction: [-1, 0, 0], mip: 0 },
	});
	if (result.status !== 'hit') throw new Error(result.status);
	return result.hit;
}

describe('S2 · production optical and material consumers', () => {
	const journey = cabinetJourney();
	const evaluated = () => {
		resetDefinitionGeometryCaches();
		return evaluatedDefinition(journey.base, REVISION)!;
	};

	it('answers a V1 optical hit with a definition member, role and intrinsic point', async () => {
		const definition = evaluated();
		const twinMaterial = new MeshBasicMaterial({ color: 0x335577 });
		const world = place(definition, [
			{ rootId: CABINET_ROOT_ID, world: at(0) },
			{ rootId: CABINET_TWIN_ID, world: at(3.2, 0.4), material: twinMaterial },
		]);
		const { scene, update } = await install(world);
		expect(update.changed).toHaveLength(definition.members.length * 2);

		const hit = nearestHit(world, scene, CABINET_ROOT_ID, FINIAL_ID);
		expect(hit.instancePath).toContain(CABINET_ROOT_ID);
		const occurrence = definitionOccurrenceOf(hit.instancePath);
		expect(occurrence).toEqual({ rootId: CABINET_ROOT_ID, memberId: FINIAL_ID });

		const answer = definitionSurfaceHit({
			instancePath: hit.instancePath,
			meshRevision: hit.meshRevision,
			sourceTriangle: hit.sourceTriangle,
			barycentric: hit.barycentric,
			worldPosition: hit.position as [number, number, number],
			windingParity: hit.windingParity,
			evaluated: definition,
			binding: bindingOf(
				hit.instancePath,
				FINIAL_ID,
				REVISION,
				definition.contentKey,
				hit.meshRevision,
			),
		});
		if ('kind' in answer) throw new Error(answer.code);
		expect(answer.memberPath).toBe(`component:${FINIAL_ID}`);
		expect(answer.answer.chartKind).toBe('meridian-angle');
		expect(answer.answer.roleKey.startsWith('meridian:')).toBe(true);
		const finial = world.meshes.get(`${CABINET_ROOT_ID}/component:${FINIAL_ID}`)!;
		const local = new Vector3(...answer.answer.position).applyMatrix4(finial.matrixWorld);
		expect(hit.position[0]).toBeCloseTo(local.x, 5);
		expect(hit.position[1]).toBeCloseTo(local.y, 5);
		expect(hit.position[2]).toBeCloseTo(local.z, 5);
		expect(hit.windingParity).toBe(1);

		// The twin shares the captured mesh but not its placement or its material.
		const twinPath = [...scene.occurrences.keys()].find(
			(path) => path.includes(CABINET_TWIN_ID) && gotMember(path, FINIAL_ID),
		)!;
		const basePath = [...scene.occurrences.keys()].find(
			(path) => path.includes(CABINET_ROOT_ID) && gotMember(path, FINIAL_ID),
		)!;
		const twin = scene.occurrences.get(twinPath)!;
		const base = scene.occurrences.get(basePath)!;
		expect(twin.mesh).toBe(base.mesh);
		expect(twin.record.world).not.toEqual(base.record.world);
		expect(twin.record.materials).not.toEqual(base.record.materials);
	});

	it('separates captured mesh installs from real tree builds and reuses', async () => {
		opticalAccelerationStore.reset();
		const definition = evaluated();
		const world = place(definition, [
			{ rootId: CABINET_ROOT_ID, world: at(0) },
			{ rootId: CABINET_TWIN_ID, world: at(3.2) },
		]);
		const first = await install(world);
		// Four distinct bodies, one range each: four meshes installed and four
		// trees built. The second root shares all four captured bodies.
		expect(first.update.meshes).toHaveLength(4);
		expect(first.work.meshInstalls).toBe(4);
		expect(first.work.blasBuilds).toBe(4);
		expect(first.work.blasReuses).toBe(0);
		expect(opticalAccelerationStore.stats('v1').builds).toBe(4);
		expect(opticalAccelerationStore.stats().resident).toBe(4);
		expect(opticalAccelerationStore.stats().triangles).toBeGreaterThan(0);

		// Re-capturing an unchanged world installs no mesh, so there is nothing
		// to build and nothing to reuse.
		const second = await install(world, 2, first.lease, first.scene);
		expect(second.update.meshes).toHaveLength(0);
		expect(second.work.meshInstalls).toBe(0);
		expect(second.work.blasBuilds).toBe(0);
		expect(second.work.blasReuses).toBe(0);
		expect(opticalAccelerationStore.stats().builds).toBe(4);
	});

	it('shares one tree when S2 traces a body the optical world already owns', async () => {
		opticalAccelerationStore.reset();
		const definition = evaluated();
		const world = place(definition, [{ rootId: CABINET_ROOT_ID, world: at(0) }]);
		const { scene } = await install(world);
		const finial = memberAt(definition, `component:${FINIAL_ID}`)!;
		const shared = sharedAcceleration(finial.surface!.surface)!;
		const path = [...scene.occurrences.keys()].find((candidate) => gotMember(candidate, FINIAL_ID))!;
		const tree = scene.occurrences.get(path)!.mesh.ranges[0]!.tree;
		expect(shared.bvh).toBe(tree);
		expect(shared.record.coverage).toContain('/');
		// V1 built all four trees; S2 installed one view and built nothing.
		expect(opticalAccelerationStore.stats('v1').builds).toBe(4);
		expect(opticalAccelerationStore.stats('s2').builds).toBe(0);
		expect(opticalAccelerationStore.stats('s2').installs).toBe(1);
		expect(opticalAccelerationStore.stats('s2').reuses).toBe(1);
		// The three bays are one form, so the view answers the next two.
		for (const bayId of BAY_MEMBERS) {
			const bay = memberAt(definition, `repeat:${BAY_REPEAT_ID}/member:${bayId}`);
			if (bay?.surface) sharedAcceleration(bay.surface.surface);
		}
		expect(opticalAccelerationStore.stats('s2').installs).toBe(2);
	});

	it('builds a turned stock frame that survives a radius revision', () => {
		const definition = evaluated();
		const base = memberAt(definition, `component:${FINIAL_ID}`)!;
		const editedDefinition = evaluatedDefinition(journey.finialEdited, 'r2')!;
		const edited = memberAt(editedDefinition, `component:${FINIAL_ID}`)!;

		const contextOf = (member: EvaluatedMember, binding: boolean) => {
			const form = { mesh: member.surface!.surface.mesh, plane: 'plan' as const };
			const lazy = formSolidWoodContext(
				{
					id: FINIAL_ID,
					form: { scale: [1, 1, 1], generator: { kind: 'revolve', axis: 'y' } },
					materialFrame: binding
						? { mode: 'construction-axis', axis: 'turning', rollRadians: 0.35 }
						: { mode: 'construction-axis', axis: 'turning' },
				},
				form,
			);
			return lazy.resolve();
		};

		const before = contextOf(base, true);
		const after = contextOf(edited, true);
		expect(before.refusal).toBeUndefined();
		expect(after.refusal).toBeUndefined();
		expect(before.hints!.defined).toEqual(['turning']);
		expect(before.hints!.turningAxis).toEqual([0, 1, 0]);
		// A radius edit changes the body, not the lathe axis or the stock datum.
		expect(after.hints!.turningAxis).toEqual(before.hints!.turningAxis);
		expect(after.hints!.originMeters).toEqual(before.hints!.originMeters);

		const planOf = (context: typeof before) => {
			const issues: unknown[] = [];
			const plan = solidWoodPlanForInputs(
				{
					profile: 'solid-wood/v1',
					solidWood: DEFAULT_SOLID_WOOD_RECIPE,
				} as never,
				undefined,
				context,
				issues as never,
			);
			return { plan, issues };
		};
		const first = planOf(before);
		const second = planOf(after);
		expect(first.plan?.orientationStatus).toBe('defined');
		expect(second.plan?.orientationStatus).toBe('defined');
		expect(second.plan?.fibreUnit).toEqual(first.plan?.fibreUnit);
		expect(second.plan?.originMeters).toEqual(first.plan?.originMeters);
		expect(first.plan?.invBasis).toEqual(second.plan?.invBasis);
		expect(edited.surface!.surface.mesh.positions).not.toEqual(base.surface!.surface.mesh.positions);

		// A turned body has no single surface plane, and a pole has no azimuth, so
		// a fixed roll is not invented: it is reported for the caller to supply.
		const bare = planOf(contextOf(base, false));
		expect(bare.plan?.orientationStatus).toBe('ambiguous-roll');
		expect(bare.issues.length).toBeGreaterThan(0);

		// A meridian segment is not a whole-body axis on a turned surface.
		const answerBase = {
			kind: 'persistent' as const,
			owner: 'form' as const,
			roleKey: 'meridian:1',
			chartKind: 'meridian-angle' as const,
			orientedSide: 'outward' as const,
			intrinsic: [0, 0] as const,
			position: [0, 0, 0] as const,
			normal: [1, 0, 0] as const,
			dPda: [0, 1, 0] as const,
			dPdb: [0, 0, 1] as const,
			chartParity: 1 as const,
			hints: {
				turningAxis: [0, 1, 0] as const,
				meridian: { key: 1, index: 0, interval: [0, 0.1] as const },
				anglePeriod: Math.PI * 2,
				defined: ['turning', 'meridian', 'angle'] as const,
			},
		};
		const segment = resolveSurfaceMaterialFrame(answerBase, DEFAULT_SOLID_WOOD_RECIPE, {
			mode: 'construction-axis',
			axis: 'segment',
		});
		expect(segment.frame.status).toBe('undefined-orientation');
		expect(segment.tangent).not.toBeNull();
		expect(constructionFrameHintsFromSurfaceAnswer(answerBase).turningAxis).toEqual([0, 1, 0]);
	});

	it('keeps an anchored mark only when the point maps, not just the role name', () => {
		const transition = definitionTransition(
			{ definitionId: CABINET_DEFINITION_ID, revision: 'r1', definition: journey.base },
			{
				definitionId: CABINET_DEFINITION_ID,
				revision: 'r2',
				definition: journey.finialEdited,
			},
		);
		const editedDefinition = evaluatedDefinition(journey.finialEdited, 'r2')!;
		const editedFinial = memberAt(editedDefinition, `component:${FINIAL_ID}`)!;
		let roleKey = '';
		let anchorPoint: {
			readonly memberPath: string;
			readonly roleKey: string;
			readonly intrinsic: readonly [number, number];
		} | null = null;
		for (const chart of editedFinial.surface!.charts!) {
			const [a, b, c] = chart.intrinsic;
			const probe: readonly [number, number] = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3];
			const old = transition.toOld(`component:${FINIAL_ID}`, chart.roleKey, probe);
			if (old !== null) {
				roleKey = chart.roleKey;
				anchorPoint = old;
				break;
			}
		}
		expect(roleKey).not.toBe('');
		expect(anchorPoint).not.toBeNull();
		const kept = retainAuthoredTargets(transition, [
			{
				id: 'mark-finial',
				scope: 'definition',
				memberPath: `component:${FINIAL_ID}`,
				roleKeys: [roleKey],
				cardinality: 'singular',
				anchor: { roleKey, intrinsic: anchorPoint!.intrinsic },
			},
		]);
		expect(kept[0]!.kind).toBe('kept');
		const anchor = kept[0]!.kind === 'kept' ? kept[0]!.anchor : undefined;
		expect(anchor).toBeDefined();
		expect(anchor!.intrinsic[1]).toBeCloseTo(anchorPoint!.intrinsic[1], 9);
		const back = transition.toOld(anchor!.memberPath, anchor!.roleKey, anchor!.intrinsic);
		expect(back).not.toBeNull();
		expect(Math.abs(back!.intrinsic[0] - anchorPoint!.intrinsic[0])).toBeLessThan(
			1e-6 * Math.max(1, anchorPoint!.intrinsic[0]),
		);
		expect(Math.abs(back!.intrinsic[1] - anchorPoint!.intrinsic[1])).toBeLessThan(1e-6);

		// A role that survives by name but whose point no longer maps is unresolved.
		const lost = retainAuthoredTargets(transition, [
			{
				id: 'mark-outside',
				scope: 'definition',
				memberPath: `component:${FINIAL_ID}`,
				roleKeys: [roleKey],
				cardinality: 'singular',
				anchor: { roleKey, intrinsic: [1e6, 0.5] },
			},
		]);
		expect(lost[0]!.kind).toBe('unresolved');
		if (lost[0]!.kind === 'unresolved') expect(lost[0]!.reason).toBe('anchor-lost');

		const removal = definitionTransition(
			{ definitionId: CABINET_DEFINITION_ID, revision: 'r5', definition: journey.reordered },
			{
				definitionId: CABINET_DEFINITION_ID,
				revision: 'r6',
				definition: journey.memberRemoved,
			},
		);
		const retired = retainAuthoredTargets(removal, [
			{
				id: 'mark-removed-bay',
				scope: 'definition',
				memberPath: `repeat:${BAY_REPEAT_ID}/member:${BAY_MEMBERS[2]}`,
				roleKeys: null,
				cardinality: 'set-valued',
			},
		]);
		expect(retired[0]!.kind).toBe('retired');

		const reinsertion = definitionTransition(
			{
				definitionId: CABINET_DEFINITION_ID,
				revision: 'r6',
				definition: journey.memberRemoved,
			},
			{
				definitionId: CABINET_DEFINITION_ID,
				revision: 'r7',
				definition: journey.memberReinserted,
			},
		);
		const born = retainAuthoredTargets(reinsertion, [
			{
				id: 'mark-reinserted-bay',
				scope: 'definition',
				memberPath: `repeat:${BAY_REPEAT_ID}/member:${REINSERTED_BAY_ID}`,
				roleKeys: null,
				cardinality: 'set-valued',
			},
		]);
		expect(['unresolved', 'retargeted']).toContain(born[0]!.kind);
	});

	it('bounds residency and rebuilds only what the revision changed', async () => {
		resetDefinitionGeometryCaches();
		opticalAccelerationStore.reset();
		const definition = evaluatedDefinition(journey.base, REVISION)!;
		const touched = (candidate: EvaluatedDefinition) =>
			candidate.members.filter((member) => member.surface !== null);
		for (const member of touched(definition)) sharedAcceleration(member.surface!.surface);
		const first = opticalAccelerationStore.stats('s2');
		expect(first.builds).toBe(4);
		expect(first.resident).toBe(4);
		expect(first.peak).toBe(4);
		expect(first.evictions).toBe(0);
		expect(definitionGeometryStats().accelerationsBuilt).toBe(4);

		// A radius edit changes exactly one body: one new evaluation, one new tree.
		const edited = evaluatedDefinition(journey.finialEdited, 'r2')!;
		const before = definitionGeometryStats();
		for (const member of touched(edited)) sharedAcceleration(member.surface!.surface);
		const after = definitionGeometryStats();
		expect(after.accelerationsBuilt).toBe(before.accelerationsBuilt + 1);
		expect(after.accelerationsReused).toBeGreaterThan(before.accelerationsReused);
		expect(opticalAccelerationStore.stats('s2').resident).toBe(5);

		// The store itself is bounded: more distinct coverage than the limit
		// keeps only the newest `limit` entries.
		const bounded = new OpticalAccelerationStore(3);
		const geometry = buildFormGeometry(definition.members[0]!.surface!.surface.mesh, 'plan');
		const position = geometry.getAttribute('position').array as Float32Array;
		const index = geometry.getIndex()!.array as Uint32Array;
		const intern = (groupIndex: number) => {
			const ranges = [{ start: 0, count: 3, materialIndex: 0, groupIndex }];
			const primitive = ownedTracePrimitive(index, ranges);
			const claim = accelerationClaimOf({ positions: position, index: primitive.indices, ranges }, primitive);
			return bounded.intern(
				() => opticalAccelerationOf(geometry, primitive, claim),
				claim,
				'test',
			);
		};
		const records = [0, 1, 2, 3, 4].map(intern);
		const stats = bounded.stats();
		expect(stats.resident).toBe(3);
		expect(stats.evictions).toBe(2);
		expect(stats.builds).toBe(5);
		expect(stats.installs).toBe(5);
		expect(OPTICAL_ACCELERATION_LIMIT).toBeGreaterThanOrEqual(3);
		// The two oldest entries are gone from the store itself.
		expect(bounded.get(records[0]!.coverage)).toBeNull();
		expect(bounded.holds(records[0]!)).toBe(false);
		expect(bounded.holds(records[4]!)).toBe(true);

		// The production world keeps one tree per captured body and reuses them.
		const world = place(definition, [{ rootId: CABINET_COPY_ROOT_ID, world: at(0) }]);
		const installed = await install(world);
		expect(installed.update.meshes).toHaveLength(4);
		// The four base bodies are already resident, so this install adds none.
		expect(installed.work.meshInstalls).toBe(4);
		expect(installed.work.blasBuilds).toBe(0);
		expect(installed.work.blasReuses).toBe(4);

		// A released coverage is rebuilt, not served from a stale secondary view.
		const stale = sharedAcceleration(definition.members[0]!.surface!.surface)!;
		const reinstalledBefore = opticalAccelerationStore.stats('s2');
		sharedAcceleration(definition.members[0]!.surface!.surface);
		expect(opticalAccelerationStore.stats('s2').installs).toBe(reinstalledBefore.installs);
		opticalAccelerationStore.releasePrefix('cov:');
		const rebuilt = sharedAcceleration(definition.members[0]!.surface!.surface)!;
		expect(rebuilt.bvh).not.toBe(stale.bvh);
		expect(opticalAccelerationStore.stats('s2').builds).toBe(reinstalledBefore.builds + 1);

	});

	it('places an independent copy under its own identity with the same captured bodies', async () => {
		opticalAccelerationStore.reset();
		const definition = evaluated();
		const copy = evaluatedDefinition(
			independentCabinetCopy(journey.memberReinserted, 'copy'),
			'r-copy',
		)!;
		const world = place(definition, [{ rootId: CABINET_ROOT_ID, world: at(0) }]);
		const copied = place(copy, [{ rootId: CABINET_COPY_ROOT_ID, world: at(4.5) }]);
		world.container.add(copied.container);
		world.container.updateMatrixWorld(true);
		const { scene } = await install(world);
		const paths = [...scene.occurrences.keys()];
		const members = (root: string) =>
			paths.filter((path) => path.includes(root)).map((path) => JSON.parse(path)[2] as string);
		expect(members(CABINET_ROOT_ID)).toHaveLength(6);
		expect(members(CABINET_COPY_ROOT_ID)).toHaveLength(6);
		const original = new Set(members(CABINET_ROOT_ID));
		expect(members(CABINET_COPY_ROOT_ID).every((id) => !original.has(id))).toBe(true);
		// One tree per distinct body, never per occurrence: 12 members over two
		// roots produce 5 trees, because only the copy's bay differs in content.
		expect(opticalAccelerationStore.stats().builds).toBe(5);
	});

	it('reopens cold and answers the same production hit', async () => {
		const definition = evaluated();
		const envelope = { components: journey.base.components, repeats: journey.base.repeats };
		const reopened = JSON.parse(
			JSON.stringify({ ...journey.base, ...envelope }),
		) as typeof journey.base;
		resetDefinitionGeometryCaches();
		opticalAccelerationStore.reset();
		const cold = evaluatedDefinition(reopened, REVISION)!;
		expect(cold.contentKey).toBe(definition.contentKey);
		const world = place(cold, [{ rootId: CABINET_ROOT_ID, world: at(0) }]);
		const { scene } = await install(world);
		const hit = nearestHit(world, scene, CABINET_ROOT_ID, FINIAL_ID);
		const answer = definitionSurfaceHit({
			instancePath: hit.instancePath,
			meshRevision: hit.meshRevision,
			sourceTriangle: hit.sourceTriangle,
			barycentric: hit.barycentric,
			worldPosition: hit.position as [number, number, number],
			windingParity: hit.windingParity,
			evaluated: cold,
			binding: bindingOf(hit.instancePath, FINIAL_ID, REVISION, cold.contentKey, hit.meshRevision),
		});
		if ('kind' in answer) throw new Error(answer.code);
		expect(answer.memberPath).toBe(`component:${FINIAL_ID}`);
		expect(answer.answer.chartKind).toBe('meridian-angle');
		// The body was built cold: four trees, none carried over.
		expect(opticalAccelerationStore.stats().builds).toBe(4);
	});

	it('refuses a hit whose capture, revision or content no longer match', async () => {
		const definition = evaluated();
		const world = place(definition, [{ rootId: CABINET_ROOT_ID, world: at(0) }]);
		const { scene } = await install(world);
		const hit = nearestHit(world, scene, CABINET_ROOT_ID, FINIAL_ID);
		const read = (
			binding: DefinitionOccurrenceBinding,
			meshRevision = hit.meshRevision,
			memberPath?: string,
			evaluated: EvaluatedDefinition = definition,
		) =>
			definitionSurfaceHit({
				instancePath: hit.instancePath,
				meshRevision,
				sourceTriangle: hit.sourceTriangle,
				barycentric: hit.barycentric,
				worldPosition: hit.position as [number, number, number],
				windingParity: hit.windingParity,
				evaluated,
				binding,
				...(memberPath === undefined ? {} : { memberPath }),
			});
		const codeOf = (result: ReturnType<typeof read>) =>
			'kind' in result ? result.code : 'accepted';

		// The same capture read against a newer evaluation is stale, even though
		// its triangle index still exists in the new mesh.
		const edited = evaluatedDefinition(journey.finialEdited, 'r2')!;
		expect(
			codeOf(
				read(bindingOf(hit.instancePath, FINIAL_ID, REVISION, definition.contentKey, hit.meshRevision), hit.meshRevision, undefined, edited),
			),
		).toBe('stale-revision');
		// A revision that claims to match, but a content that does not.
		expect(
			codeOf(
				read(bindingOf(hit.instancePath, FINIAL_ID, 'r2', 'other-content', hit.meshRevision), hit.meshRevision, undefined, edited),
			),
		).toBe('incompatible-definition');
		// The capture's own mesh key must be the one the binding recorded.
		expect(
			codeOf(
				read(bindingOf(hit.instancePath, FINIAL_ID, REVISION, definition.contentKey, 'old-mesh'), hit.meshRevision),
			),
		).toBe('stale-mesh');
		// A binding for a sibling placement cannot answer this path.
		const twinPath = definitionOccurrencePath(CABINET_TWIN_ID, FINIAL_ID);
		expect(
			codeOf(read(bindingOf(twinPath, FINIAL_ID, REVISION, definition.contentKey, hit.meshRevision))),
		).toBe('conflicting-occurrence');
		// A binding member that disagrees with the path is a conflict, not a hint.
		expect(
			codeOf(
				read(bindingOf(hit.instancePath, BAY_MEMBERS[0]!, REVISION, definition.contentKey, hit.meshRevision)),
			),
		).toBe('conflicting-occurrence');
		// An explicit path that contradicts the occurrence path is refused.
		expect(
			codeOf(
				read(
					bindingOf(hit.instancePath, FINIAL_ID, REVISION, definition.contentKey, hit.meshRevision),
					hit.meshRevision,
					`repeat:${BAY_REPEAT_ID}/member:${BAY_MEMBERS[0]}`,
				),
			),
		).toBe('conflicting-member');
		// A triangle past the current capture is never reinterpreted.
		const past = definitionSurfaceHit({
			instancePath: hit.instancePath,
			meshRevision: hit.meshRevision,
			sourceTriangle: 1e6,
			barycentric: hit.barycentric,
			worldPosition: hit.position as [number, number, number],
			windingParity: hit.windingParity,
			evaluated: definition,
			binding: bindingOf(hit.instancePath, FINIAL_ID, REVISION, definition.contentKey, hit.meshRevision),
		});
		expect(codeOf(past)).toBe('unknown-triangle');
	});

	it('gives bodies with equal content but different active ranges their own trees', async () => {
		opticalAccelerationStore.reset();
		const definition = evaluated();
		const finial = memberAt(definition, `component:${FINIAL_ID}`)!;
		const geometry = constructGeometry({
			kind: 'form',
			evaluationKey: finial.surface!.surface.formKey,
			mesh: finial.surface!.surface.mesh,
			plane: 'plan',
		});
		// Same position and index bytes, two active ranges: a second material
		// range must not satisfy a hit that the one-range tree never covered.
		const grouped = geometry.clone();
		const total = grouped.getIndex()!.count;
		grouped.clearGroups();
		grouped.addGroup(0, 6, 0);
		grouped.addGroup(6, total - 6, 1);
		const materials = [new MeshBasicMaterial({ color: 0x886644 }), new MeshBasicMaterial()];
		const world: World = {
			container: new Group(),
			meshes: new Map(),
			evaluated: definition,
		};
		const drawRoots = createAssemblyDrawRoots(world.container, (id, root) => {
			registerOpticalEntity(root, id);
		});
		for (const [rootId, source, material] of [
			[CABINET_ROOT_ID, geometry, new MeshBasicMaterial()],
			[CABINET_TWIN_ID, grouped, materials],
			// A second placement of the grouped body reuses its two trees.
			[CABINET_COPY_ROOT_ID, grouped, materials],
		] as const) {
			const mesh = new Mesh(source, material as never);
			const part = new Group();
			part.add(mesh);
			drawRoots.attach({ rootId, id: FINIAL_ID }, part, mesh);
			const root = drawRoots.objectOf(rootId)!;
			root.matrix.copy(at(0));
			root.matrixAutoUpdate = false;
		}
		world.container.updateMatrixWorld(true);
		const first = await install(world);
		// 2 captured meshes (the range list is part of the content key), 3 trees:
		// one for the single range, two for the grouped ranges.
		expect(first.update.meshes).toHaveLength(2);
		expect(first.update.meshes[0]!.key).not.toBe(first.update.meshes[1]!.key);
		expect(first.work.meshInstalls).toBe(2);
		// One tree for the single range and two for the grouped body's ranges.
		expect(first.work.blasBuilds).toBe(3);
		// V1's capture dedupes the grouped body by captured content, so both
		// placements install one mesh and no tree is reused.
		expect(first.work.blasReuses).toBe(0);
		expect(opticalAccelerationStore.stats().builds).toBe(3);
		const groupedOccurrence = [...first.scene.occurrences.values()].find(
			(occurrence) => occurrence.mesh.ranges.length === 2,
		)!;
		expect(groupedOccurrence.mesh.ranges[0]!.tree).not.toBe(groupedOccurrence.mesh.ranges[1]!.tree);
	});

	it('reads a pole and a pierced opening through the same optical answer', () => {
		const definition = evaluated();
		const finial = memberAt(definition, `component:${FINIAL_ID}`)!;
		const scan = scanRevolveMesh(finial.surface!.surface.mesh);
		expect(scan.kind).toBe('turned');
		if (scan.kind === 'turned') {
			expect(scan.turningAxis).toEqual([0, 1, 0]);
			expect(scan.poleTriangles).toBeGreaterThan(0);
		}

		const pierced = evaluatedDefinition(journey.sidePierced, 'r3')!;
		const bayPath = `repeat:${BAY_REPEAT_ID}/member:${BAY_MEMBERS[0]}`;
		const bay = memberAt(pierced, bayPath)!;
		let holeTriangle = -1;
		for (let triangle = 0; triangle < bay.surface!.charts!.length; triangle += 1) {
			const point = formSurfacePoint(
				bay.surface!.surface.mesh,
				memberFrame(bay.surface!.surface),
				triangle,
				[1 / 3, 1 / 3, 1 / 3],
			);
			if ('role' in point && point.role.kind === 'side' && point.role.loopKind === 'hole') {
				holeTriangle = triangle;
				break;
			}
		}
		expect(holeTriangle).toBeGreaterThanOrEqual(0);
		const instancePath = definitionOccurrencePath(CABINET_ROOT_ID, BAY_MEMBERS[0]!);
		const holeAnswer = definitionSurfaceHit({
			instancePath,
			meshRevision: 'r3',
			sourceTriangle: holeTriangle,
			barycentric: [1 / 3, 1 / 3, 1 / 3],
			worldPosition: [0, 0, 0],
			windingParity: 1,
			evaluated: pierced,
			binding: bindingOf(instancePath, BAY_MEMBERS[0]!, 'r3', pierced.contentKey, 'r3'),
		});
		if ('kind' in holeAnswer) throw new Error(holeAnswer.code);
		expect(holeAnswer.answer.orientedSide).toBe('hole');
		expect(holeAnswer.memberPath).toBe(bayPath);
	});

	it('measures the cold and warm production path', async () => {
		resetDefinitionGeometryCaches();
		opticalAccelerationStore.reset();
		const coldStart = performance.now();
		const definition = evaluatedDefinition(journey.memberReinserted, 'r7')!;
		const world = place(definition, [
			{ rootId: CABINET_ROOT_ID, world: at(0) },
			{ rootId: CABINET_TWIN_ID, world: at(3.2, 0.4) },
		]);
		const { scene } = await install(world);
		const coldMs = performance.now() - coldStart;
		const v1 = opticalAccelerationStore.stats('v1');

		const rays = 1000;
		let hits = 0;
		const warmStart = performance.now();
		for (let index = 0; index < rays; index += 1) {
			const root = index % 2 === 0 ? CABINET_ROOT_ID : CABINET_TWIN_ID;
			const mesh = world.meshes.get(`${root}/component:${FINIAL_ID}`)!;
			mesh.geometry.computeBoundingBox();
			const center = mesh.geometry.boundingBox!.getCenter(new Vector3()).applyMatrix4(mesh.matrixWorld);
			const result = queryOpticalScene(scene, {
				kind: 'nearest',
				ray: { origin: [center.x + 2, center.y, center.z], direction: [-1, 0, 0], mip: 0 },
			});
			if (result.status === 'hit') hits += 1;
		}
		const warmMs = performance.now() - warmStart;
		expect(hits).toBe(rays);
		expect(scene.occurrences.size).toBe(12);
		console.log(
			`[s2-prod] cold=${coldMs.toFixed(2)}ms rays=${warmMs.toFixed(1)}ms ` +
				`perRay=${((warmMs / rays) * 1000).toFixed(1)}us ` +
				`bodies=${v1.builds} triangles=${v1.triangles} treeKB=${(v1.treeBytes / 1024).toFixed(0)} ` +
				`resident=${opticalAccelerationStore.stats().resident}`,
		);
		expect(v1.builds).toBe(4);
		expect(v1.triangles).toBeGreaterThan(0);
		expect(opticalAccelerationStore.stats('s2').builds).toBe(0);
	});
});

function gotMember(path: string, memberId: string): boolean {
	try {
		const parsed = JSON.parse(path);
		return Array.isArray(parsed) && parsed[2] === memberId;
	} catch {
		return false;
	}
}
