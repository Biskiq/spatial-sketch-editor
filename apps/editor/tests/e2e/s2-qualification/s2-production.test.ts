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
 *   from that optical hit;
 * - the material chain (`formSolidWoodContext` → `solidWoodPlanForInputs` →
 *   `resolveMaterialFrame`) builds a real turned stock frame;
 * - the definition transition resolves an anchored mark through the kernel map.
 */
import { Group, Matrix4, Mesh, MeshBasicMaterial, Vector3 } from 'three';
import { formSurfacePoint } from '@portfolio/geometry-core';
import { componentForm } from '@portfolio/project-model/scene';
import { DEFAULT_SOLID_WOOD_RECIPE } from '@portfolio/project-model/materials';
import {
	createOpticalCapture,
	type CaptureLease,
} from '$lib/render/optics/capture';
import {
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
} from '$lib/render/correspondence/definition-hit';
import {
	constructionFrameHintsFromSurfaceAnswer,
	resolveSurfaceMaterialFrame,
	formSolidWoodContext,
	scanRevolveMesh,
} from '$lib/render/correspondence/material-frame';
import { definitionTransition, retainAuthoredTargets } from '$lib/render/correspondence/definition-correspondence';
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
	CABINET_COPY_DEFINITION_ID,
	CABINET_COPY_ROOT_ID,
	CABINET_DEFINITION_ID,
	CABINET_ROOT_ID,
	CABINET_TWIN_ID,
	FINIAL_ID,
	REINSERTED_BAY_ID,
	independentCabinetCopy,
	cabinetJourney,
	cabinetRoot,
} from './cabinet';

const REVISION = 'rev-base';

type Placement = {
	readonly rootId: string;
	readonly world: Matrix4;
	readonly material?: MeshBasicMaterial;
};

type World = {
	readonly container: Group;
	readonly meshes: ReadonlyMap<string, Mesh>;
	readonly evaluated: EvaluatedDefinition;
};

function place(
	evaluated: EvaluatedDefinition,
	placements: readonly Placement[],
): World {
	const container = new Group();
	const drawRoots = createAssemblyDrawRoots(container, (id, root) => {
		registerOpticalEntity(root, id);
	});
	const sharedMaterial = new MeshBasicMaterial({ color: 0xb08a63 });
	const meshes = new Map<string, Mesh>();
	for (const placement of placements) {
		for (const member of evaluated.members) {
			if (member.surface === null) continue;
			// The production geometry owner names the body, so the optical world and
			// S2 intern the same acceleration key.
			const geometry = constructGeometry({
				kind: 'form',
				evaluationKey: member.surface.surface.formKey,
				mesh: member.surface.surface.mesh,
				plane: memberFrame(member.surface.surface).plane,
			});
			const mesh = new Mesh(geometry, placement.material ?? sharedMaterial);
			const part = new Group();
			part.position.fromArray(member.frame.position as unknown as number[]);
			part.rotation.set(member.frame.rotation[0], member.frame.rotation[1], member.frame.rotation[2]);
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

async function install(world: World, acceptance = 1, previous: CaptureLease | null = null) {
	const capture = createOpticalCapture();
	const epoch = { project: 's2-production', source: 1, assets: 1, acceptance };
	const captured = await capture([world.container], epoch, previous);
	const scene = new OpticalScene();
	const result = scene.install(captured.update);
	if (result.status !== 'installed') throw new Error(result.reason);
	return { scene, update: captured.update, lease: captured.lease, work: result.work };
}

describe('S2 · production optical and material consumers', () => {
	const journey = cabinetJourney();
	const evaluated = () => {
		resetDefinitionGeometryCaches();
		return evaluatedDefinition(journey.base, REVISION)!;
	};

	it('answers a V1 optical hit with a definition member, role and intrinsic point', async () => {
		const definition = evaluated();
		// Two occurrences of one pin and its independent copy, each at its own
		// transform. One occurrence carries its own material.
		const twinMaterial = new MeshBasicMaterial({ color: 0x335577 });
		const world = place(definition, [
			{ rootId: CABINET_ROOT_ID, world: at(0) },
			{ rootId: CABINET_TWIN_ID, world: at(3.2, 0.4), material: twinMaterial },
		]);
		const { scene, update } = await install(world);
		expect(update.changed).toHaveLength(definition.members.length * 2);

		// A ray from the front of the finial back through it.
		const finial = world.meshes.get(`${CABINET_ROOT_ID}/component:${FINIAL_ID}`)!;
		finial.geometry.computeBoundingBox();
		const center = finial.geometry.boundingBox!.getCenter(new Vector3()).applyMatrix4(finial.matrixWorld);
		const reach = finial.geometry.boundingBox!.getSize(new Vector3()).length() + 1;
		const result = queryOpticalScene(scene, {
			kind: 'nearest',
			ray: {
				origin: [center.x + reach, center.y, center.z],
				direction: [-1, 0, 0],
				mip: 0,
			},
		});
		expect(result.status).toBe('hit');
		if (result.status !== 'hit') throw new Error(result.status);
		const hit = result.hit;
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
		});
		if ('kind' in answer) throw new Error(answer.code);
		expect(answer.memberPath).toBe(`component:${FINIAL_ID}`);
		expect(answer.answer.chartKind).toBe('meridian-angle');
		expect(answer.answer.roleKey.startsWith('meridian:')).toBe(true);
		// The optical world point is the definition point under the draw transform.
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

	it('counts one V1 tree per captured body, and no tree for an identical pin', async () => {
		opticalAccelerationStore.reset();
		const definition = evaluated();
		const world = place(definition, [
			{ rootId: CABINET_ROOT_ID, world: at(0) },
			{ rootId: CABINET_TWIN_ID, world: at(3.2) },
		]);
		const first = await install(world);
		// 4 distinct leaf bodies, one range each: one BLAS per body, named by the
		// definition's own content key.
		expect(opticalAccelerationStore.stats('s2:').builds).toBe(4);
		expect(opticalAccelerationStore.stats('s2:').triangles).toBeGreaterThan(0);
		expect(first.work.blasBuilds).toBe(4);

		// Re-capturing an unchanged world installs no new mesh, so no new tree.
		const second = await install(world, 2, first.lease);
		expect(second.update.meshes).toHaveLength(0);
		expect(opticalAccelerationStore.stats().builds).toBe(4);
		expect(opticalAccelerationStore.stats().resident).toBe(4);
	});

	it('shares one tree when S2 traces a body the optical world already owns', async () => {
		opticalAccelerationStore.reset();
		const definition = evaluated();
		const world = place(definition, [{ rootId: CABINET_ROOT_ID, world: at(0) }]);
		const { scene } = await install(world);
		const finial = memberAt(definition, `component:${FINIAL_ID}`)!;
		// V1 built the tree from the captured mesh; S2 asks for the same body and
		// must get that tree, not a second one.
		const shared = sharedAcceleration(finial.surface!.surface)!;
		const path = [...scene.occurrences.keys()].find((candidate) => gotMember(candidate, FINIAL_ID))!;
		const tree = scene.occurrences.get(path)!.mesh.ranges[0]!.tree;
		expect(shared.bvh).toBe(tree);
		expect(opticalAccelerationStore.stats('s2:').builds).toBe(4);
		// The three bays of one body are one intern and two reuses.
		expect(opticalAccelerationStore.stats('s2:').reuses).toBe(1);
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
					form: {
						scale: [1, 1, 1],
						generator: { kind: 'revolve', axis: 'y' },
					},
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
		// The surface really did change.
		expect(edited.surface!.surface.mesh.positions).not.toEqual(base.surface!.surface.mesh.positions);

		// A turned body has no single surface plane, and a pole has no azimuth, so
		// a fixed roll is not invented: it is reported for the caller to supply.
		const bare = planOf(contextOf(base, false));
		expect(bare.plan?.orientationStatus).toBe('ambiguous-roll');
		expect(bare.issues.length).toBeGreaterThan(0);

		// A meridian segment is not a whole-body axis on a turned surface: the
		// chart says so instead of inventing one.
		const segment = resolveSurfaceMaterialFrame(
			{
				kind: 'persistent',
				owner: 'form',
				roleKey: 'meridian:1',
				chartKind: 'meridian-angle',
				orientedSide: 'outward',
				intrinsic: [0, 0],
				position: [0, 0, 0],
				normal: [1, 0, 0],
				dPda: [0, 1, 0],
				dPdb: [0, 0, 1],
				chartParity: 1,
				hints: {
					turningAxis: [0, 1, 0],
					meridian: { key: 1, index: 0, interval: [0, 0.1] },
					anglePeriod: Math.PI * 2,
					defined: ['turning', 'meridian', 'angle'],
				},
			},
			DEFAULT_SOLID_WOOD_RECIPE,
			{ mode: 'construction-axis', axis: 'segment' },
		);
		expect(segment.frame.status).toBe('undefined-orientation');
		expect(segment.tangent).not.toBeNull();
		// The turning hints from that answer stay the same evidence.
		expect(constructionFrameHintsFromSurfaceAnswer({
			kind: 'persistent',
			owner: 'form',
			roleKey: 'meridian:1',
			chartKind: 'meridian-angle',
			orientedSide: 'outward',
			intrinsic: [0, 0],
			position: [0, 0, 0],
			normal: [1, 0, 0],
			dPda: [0, 1, 0],
			dPdb: [0, 0, 1],
			chartParity: 1,
			hints: {
				turningAxis: [0, 1, 0],
				meridian: { key: 1, index: 0, interval: [0, 0.1] },
				anglePeriod: Math.PI * 2,
				defined: ['turning', 'meridian', 'angle'],
			},
		}).turningAxis).toEqual([0, 1, 0]);
	});

	it('keeps an anchored mark only when the point maps, not just the role name', () => {
		const transition = definitionTransition(
			{ definitionId: CABINET_DEFINITION_ID, revision: 'r1', definition: journey.base },
			{ definitionId: CABINET_DEFINITION_ID, revision: 'r2', definition: journey.finialEdited },
		);
		const finial = transition.members.find((member) => member.afterPath === `component:${FINIAL_ID}`)!;
		// Pick a point that really lies on the edited chart, then ask where it
		// came from. The answer is the anchor the previous revision carried.
		const editedDefinition = evaluatedDefinition(journey.finialEdited, 'r2')!;
		const editedFinial = memberAt(editedDefinition, `component:${FINIAL_ID}`)!;
		let roleKey = '';
		let anchorPoint: { readonly memberPath: string; readonly roleKey: string; readonly intrinsic: readonly [number, number] } | null = null;
		for (const chart of editedFinial.surface!.charts!) {
			const [a, b, c] = chart.intrinsic;
			const probe: readonly [number, number] = [
				(a[0] + b[0] + c[0]) / 3,
				(a[1] + b[1] + c[1]) / 3,
			];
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
		// The anchored point moved with the surface: theta is preserved and the
		// map round-trips to the original anchor, not just to its role name.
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

		// A removed member retires its anchored mark.
		const removal = definitionTransition(
			{ definitionId: CABINET_DEFINITION_ID, revision: 'r5', definition: journey.reordered },
			{ definitionId: CABINET_DEFINITION_ID, revision: 'r6', definition: journey.memberRemoved },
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

		// A reinserted member is a birth: an old anchored mark is not moved to it.
		const reinsertion = definitionTransition(
			{ definitionId: CABINET_DEFINITION_ID, revision: 'r6', definition: journey.memberRemoved },
			{ definitionId: CABINET_DEFINITION_ID, revision: 'r7', definition: journey.memberReinserted },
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
		const touched = (evaluated: EvaluatedDefinition) =>
			evaluated.members.filter((member) => member.surface !== null);
		for (const member of touched(definition)) sharedAcceleration(member.surface!.surface);
		const first = opticalAccelerationStore.stats('s2:');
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
		expect(opticalAccelerationStore.stats('s2:').resident).toBe(5);

		// The store itself is bounded: more distinct bodies than the limit keeps
		// only the newest `limit` of them.
		const bounded = new OpticalAccelerationStore(3);
		const geometry = buildFormGeometry(definition.members[0]!.surface!.surface.mesh, 'plan');
		for (let index = 0; index < 5; index += 1) {
			const primitive = ownedTracePrimitive(geometry.getIndex()!.array as Uint32Array, [
				{ start: 0, count: 3, materialIndex: 0, groupIndex: 0 },
			]);
			bounded.intern(`test:${index}`, () => opticalAccelerationOf(`test:${index}`, geometry, primitive));
		}
		const stats = bounded.stats();
		expect(stats.resident).toBe(3);
		expect(stats.evictions).toBe(2);
		expect(stats.builds).toBe(5);
		expect(OPTICAL_ACCELERATION_LIMIT).toBeGreaterThanOrEqual(3);

		// The production world keeps one tree per captured body and reuses them.
		const world = place(definition, [{ rootId: CABINET_COPY_ROOT_ID, world: at(0) }]);
		const installed = await install(world);
		// The four base bodies are already resident from the trace path above, so
		// the install adds one tree (the edited finial) at most.
		expect(opticalAccelerationStore.stats('s2:').builds).toBe(5);
		expect(installed.update.meshes).toHaveLength(4);
	});

	it('places an independent copy under its own identity with the same captured bodies', async () => {
		opticalAccelerationStore.reset();
		const definition = evaluated();
		const copy = evaluatedDefinition(independentCabinetCopy(journey.memberReinserted, 'copy'), 'r-copy')!;
		const world = place(definition, [{ rootId: CABINET_ROOT_ID, world: at(0) }]);
		// The copy is the same content under another root: the draw roots keep a
		// separate identity, V1 keeps one captured mesh for both.
		const copied = place(copy, [{ rootId: CABINET_COPY_ROOT_ID, world: at(4.5) }]);
		world.container.add(copied.container);
		world.container.updateMatrixWorld(true);
		const { scene } = await install(world);
		const paths = [...scene.occurrences.keys()];
		const members = (root: string) =>
			paths.filter((path) => path.includes(root)).map((path) => JSON.parse(path)[2] as string);
		expect(members(CABINET_ROOT_ID)).toHaveLength(6);
		expect(members(CABINET_COPY_ROOT_ID)).toHaveLength(6);
		// Every member id differs; no identity crossed the copy.
		const original = new Set(members(CABINET_ROOT_ID));
		expect(members(CABINET_COPY_ROOT_ID).every((id) => !original.has(id))).toBe(true);
		// One tree per distinct body, never per occurrence: 12 members over two
		// roots produce 5 trees, because only the copy's bay differs in content.
		expect(opticalAccelerationStore.stats().builds).toBe(5);
	});

	it('reopens cold and answers the same production hit', async () => {
		// Save, validate, and read the definition back with every cache empty.
		const definition = evaluated();
		const envelope = {
			components: journey.base.components,
			repeats: journey.base.repeats,
		};
		const reopened = JSON.parse(
			JSON.stringify({ ...journey.base, ...envelope }),
		) as typeof journey.base;
		resetDefinitionGeometryCaches();
		opticalAccelerationStore.reset();
		const cold = evaluatedDefinition(reopened, REVISION)!;
		expect(cold.contentKey).toBe(
			evaluatedDefinition(journey.base, REVISION)!.contentKey,
		);
		const world = place(cold, [{ rootId: CABINET_ROOT_ID, world: at(0) }]);
		const { scene } = await install(world);
		const finial = world.meshes.get(`${CABINET_ROOT_ID}/component:${FINIAL_ID}`)!;
		finial.geometry.computeBoundingBox();
		const center = finial.geometry.boundingBox!.getCenter(new Vector3()).applyMatrix4(finial.matrixWorld);
		const reach = finial.geometry.boundingBox!.getSize(new Vector3()).length() + 1;
		const result = queryOpticalScene(scene, {
			kind: 'nearest',
			ray: { origin: [center.x + reach, center.y, center.z], direction: [-1, 0, 0], mip: 0 },
		});
		if (result.status !== 'hit') throw new Error(result.status);
		const answer = definitionSurfaceHit({
			instancePath: result.hit.instancePath,
			meshRevision: result.hit.meshRevision,
			sourceTriangle: result.hit.sourceTriangle,
			barycentric: result.hit.barycentric,
			worldPosition: result.hit.position as [number, number, number],
			windingParity: result.hit.windingParity,
			evaluated: cold,
		});
		if ('kind' in answer) throw new Error(answer.code);
		expect(answer.memberPath).toBe(`component:${FINIAL_ID}`);
		expect(answer.answer.chartKind).toBe('meridian-angle');
		// The body was built cold: four trees, none carried over.
		expect(opticalAccelerationStore.stats().builds).toBe(4);
	});

	it('refuses an anchored mark when the surface family changed', () => {
		// A generator change is fully ambiguous in the kernel. The mark is not
		// moved to a role that happens to share its name.
		const swapped = {
			...journey.base,
			components: journey.base.components.map((component) =>
				component.id === FINIAL_ID
					? {
							...component,
							leaf: {
								...component.leaf,
								form: {
									generator: {
										kind: 'extrude',
										plane: 'plan',
										extent: 0.2,
										holes: [],
										outline: [
											{ key: 1, u: -0.03, v: -0.03, smooth: false },
											{ key: 2, u: 0.03, v: -0.03, smooth: false },
											{ key: 3, u: 0.03, v: 0.03, smooth: false },
											{ key: 4, u: -0.03, v: 0.03, smooth: false },
										],
									},
									scale: [1, 1, 1],
									nextKey: 6,
								},
							},
						}
					: component,
			),
		} as unknown as typeof journey.base;
		const transition = definitionTransition(
			{ definitionId: CABINET_DEFINITION_ID, revision: 'r1', definition: journey.base },
			{ definitionId: CABINET_DEFINITION_ID, revision: 'r-swapped', definition: swapped },
		);
		const kept = retainAuthoredTargets(transition, [
			{
				id: 'mark-swapped',
				scope: 'definition',
				memberPath: `component:${FINIAL_ID}`,
				roleKeys: ['meridian:51'],
				cardinality: 'singular',
				anchor: { roleKey: 'meridian:51', intrinsic: [0.01, 0.5] },
			},
		]);
		expect(kept[0]!.kind).toBe('unresolved');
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
		const s2Cold = opticalAccelerationStore.stats('s2:');

		// 1000 nearest rays across both occurrences: alternate the root so both
		// placements are exercised.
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
		// 24 rays per occurrence are answered from one shared tree per body.
		console.log(
			`[s2-prod] cold=${coldMs.toFixed(2)}ms rays=${warmMs.toFixed(1)}ms ` +
				`perRay=${((warmMs / rays) * 1000).toFixed(1)}us ` +
				`bodies=${s2Cold.builds} triangles=${s2Cold.triangles} treeKB=${(s2Cold.treeBytes / 1024).toFixed(0)} ` +
				`s2Reuses=${s2Cold.reuses} resident=${opticalAccelerationStore.stats().resident}`,
		);

		// The cold world is bounded: four distinct bodies for the final revision,
		// one tree each, and the S2 trace path built nothing of its own.
		expect(s2Cold.builds).toBe(4);
		expect(s2Cold.triangles).toBeGreaterThan(0);
	});

	it('reads a pole and a pierced opening through the same optical answer', () => {
		const definition = evaluated();
		const finial = memberAt(definition, `component:${FINIAL_ID}`)!;
		const scan = scanRevolveMesh(finial.surface!.surface.mesh);
		expect(scan.kind).toBe('turned');
		if (scan.kind === 'turned') {
			expect(scan.turningAxis).toEqual([0, 1, 0]);
			// Both ends of the finial are poles: a legitimate degeneracy.
			expect(scan.poleTriangles).toBeGreaterThan(0);
		}

		// The pierced bay presents its hole through the same optical answer: the
		// cut's own loop is an oriented side, not an outer side.
		const pierced = evaluatedDefinition(journey.sidePierced, 'r3')!;
		const bayPath = `repeat:${BAY_REPEAT_ID}/member:${BAY_MEMBERS[0]}`;
		const bay = memberAt(pierced, bayPath)!;
		// Scan each triangle explicitly: the first hole side is a bounded opening.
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
		const holeAnswer = definitionSurfaceHit({
			instancePath: definitionOccurrencePath(CABINET_ROOT_ID, BAY_MEMBERS[0]!),
			meshRevision: 'r3',
			sourceTriangle: holeTriangle,
			barycentric: [1 / 3, 1 / 3, 1 / 3],
			worldPosition: [0, 0, 0],
			windingParity: 1,
			evaluated: pierced,
		});
		if ('kind' in holeAnswer) throw new Error(holeAnswer.code);
		expect(holeAnswer.answer.orientedSide).toBe('hole');
		expect(holeAnswer.memberPath).toBe(bayPath);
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
