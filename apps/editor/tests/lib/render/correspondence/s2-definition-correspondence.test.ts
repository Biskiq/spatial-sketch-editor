/**
 * S2 · definition roles, repeats and revolved surfaces.
 *
 * The Collector's Cabinet fixture drives production definition evaluation,
 * revision correspondence, optical capture and definition-hit paths. Cases own
 * independent failure modes: revision ownership, exact/ambiguous replacement,
 * acceleration identity/residency, production hit/refusal, shared capture,
 * identity-preserving edits, material frames, saved bytes and cold reopen.
 */
import { BufferAttribute, BufferGeometry, Group, Matrix4, Mesh, MeshBasicMaterial, Vector3 } from 'three';
import { formMeshDigest, formSurfacePoint, REVOLVE_ANGLE_PERIOD } from '@portfolio/geometry-core';
import { createEmptyWallFirstLayoutDocument } from '@portfolio/layout-core/wall';
import { DEFAULT_SOLID_WOOD_RECIPE } from '@portfolio/project-model/materials';
import type { MaterialId, RuntimeScene, SceneEntity, SceneFormSource } from '@portfolio/project-model/scene';
import { evaluateObjectDefinition, remapObjectDefinition, resolveAuthoredMemberTargets, type ObjectComponent, type ObjectDefinition, type ObjectLinearRepeat, type ObjectRepeatMember, type SceneAssemblyEntity } from '@portfolio/project-model/scene-planning';
import { CAMERA_UNIT_FORMAT_VERSION, createProjectEnvelope, EXPERIENCE_UNIT_FORMAT_VERSION, RESOURCE_UNIT_FORMAT_VERSION, SCENE_UNIT_FORMAT_VERSION, serializeProjectEnvelope, validateProjectEnvelope } from '@portfolio/project-model/units';
import { clearDefinitionEvaluationCache, definitionEvaluationStats, evaluatedDefinitionOf } from '$lib/content/definition-evaluation';
import { clearFormEvaluationCache } from '$lib/content/form-evaluation';
import { accelerationClaimOf, accelerationCoverageKey, OPTICAL_ACCELERATION_LIMIT, OpticalAccelerationStore, opticalAccelerationOf, opticalAccelerationStore } from '$lib/render/optics/acceleration';
import { createOpticalCapture, type CaptureLease } from '$lib/render/optics/capture';
import { registerOpticalEntity } from '$lib/render/optics/identity';
import { queryOpticalScene } from '$lib/render/optics/query';
import { OpticalScene } from '$lib/render/optics/scene';
import { createAssemblyDrawRoots } from '$lib/render/scene-assembly-draw-roots';
import { sceneDrawSubjects } from '$lib/render/scene-draw-subjects';
import { buildFormGeometry } from '$lib/render/entities/form-geometry';
import { constructGeometry } from '$lib/render/resources/geometry-store';
import { ownedTracePrimitive } from '$lib/render/correspondence/trace-primitive';
import { definitionOccurrenceOf, definitionOccurrencePath, definitionSurfaceHit, type DefinitionOccurrenceBinding } from '$lib/render/correspondence/definition-hit';
import { authoredTargetReach, definitionTransition, retainAuthoredTargets, type AuthoredSurfaceTarget } from '$lib/render/correspondence/definition-correspondence';
import { constructionFrameHintsFromSurfaceAnswer, formSolidWoodContext, resolveSurfaceMaterialFrame, scanRevolveMesh } from '$lib/render/correspondence/material-frame';
import { formSurfaceAnswer } from '$lib/render/correspondence/trace-participants';
import { definitionGeometryStats, evaluatedDefinition, memberAt, memberFrame, resetDefinitionGeometryCaches, sharedAcceleration, type EvaluatedDefinition, type EvaluatedMember } from '$lib/render/definition-geometry';
import { solidWoodPlanForInputs } from '$lib/render/materials/solid-wood-plan';
import { beforeEach, describe, expect, it } from 'vitest';

// --- Collector's Cabinet fixture ------------------------------------------------

const CABINET_DEFINITION_ID = 'def-collectors-cabinet', CABINET_COPY_DEFINITION_ID = 'def-collectors-cabinet-copy';
const CABINET_ROOT_ID = 'cabinet-a', CABINET_TWIN_ID = 'cabinet-b', CABINET_COPY_ROOT_ID = 'cabinet-copy';
const CARCASE_ID = 'part-carcase', PLINTH_ID = 'part-plinth', FINIAL_ID = 'part-finial', BAY_REPEAT_ID = 'repeat-bays';
const BAY_MEMBERS = ['bay-1', 'bay-2', 'bay-3'] as const, REINSERTED_BAY_ID = 'bay-4', BASE_REVISION = 'rev-base';
const CARCASE_KEYS = [11, 12, 13, 14] as const, PLINTH_KEYS = [21, 22, 23, 24] as const, BAY_KEYS = [31, 32, 33, 34] as const;
const BAY_HOLE_KEY = 41, BAY_HOLE_KEYS = [42, 43, 44, 45] as const, FINIAL_KEYS = [51, 52, 53, 54, 55, 56, 57] as const;

const outlineOf = (hw: number, hh: number, keys: readonly number[]) =>
	[[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]].map(([u, v], i) => ({ key: keys[i]!, u, v, smooth: false }));

function boxForm(width: number, height: number, depth: number, keys: readonly number[]): SceneFormSource {
	return { generator: { kind: 'extrude', plane: 'plan', extent: height, holes: [], outline: outlineOf(width / 2, depth / 2, keys) }, scale: [1, 1, 1], nextKey: Math.max(...keys) + 1 };
}

function bayForm(width: number, height: number, depth: number, pierced: boolean, scale: readonly [number, number, number] = [1, 1, 1]): SceneFormSource {
	const hole = { key: BAY_HOLE_KEY, outline: outlineOf(width * 0.2, height * 0.18, BAY_HOLE_KEYS) };
	return {
		generator: { kind: 'extrude', plane: 'elevation', extent: depth, holes: pierced ? [hole] : [], outline: outlineOf(width / 2, height / 2, BAY_KEYS) },
		scale: [scale[0], scale[1], scale[2]], nextKey: BAY_HOLE_KEYS[BAY_HOLE_KEYS.length - 1]! + 1,
	};
}

function finialForm(radiusScale: number, seam = 0): SceneFormSource {
	const meridian: readonly (readonly [number, number])[] = [[0, 0], [0.06, 0], [0.086, 0.05], [0.1, 0.14], [0.072, 0.23], [0.034, 0.29], [0, 0.33]];
	return {
		generator: { kind: 'revolve', axis: 'y', seam, outline: meridian.map(([r, h], index) => ({ key: FINIAL_KEYS[index]!, u: r * radiusScale, v: h, smooth: false })) },
		scale: [1, 1, 1], nextKey: 60,
	};
}

const leaf = (form: SceneFormSource, materialId: MaterialId): ObjectComponent['leaf'] => ({ kind: 'form', form, materialId, castShadow: true, receiveShadow: true });
const literal = (id: string, name: string, position: readonly [number, number, number], form: SceneFormSource, materialId: MaterialId): ObjectComponent =>
	({ id, name, position: [position[0], position[1], position[2]], rotation: [0, 0, 0], leaf: leaf(form, materialId) });
const bayRepeat = (members: readonly ObjectRepeatMember[], form: SceneFormSource): ObjectLinearRepeat => ({
	id: BAY_REPEAT_ID, name: 'Glazed bay', template: { rotation: [0, 0, 0], leaf: leaf(form, 'wood-walnut-veneer') },
	origin: [-0.45, 0.08, 0], axis: 'x', spacing: 0.45, members,
});

type CabinetState = { readonly finialRadiusScale: number; readonly bayPierced: boolean; readonly bayScale: readonly [number, number, number]; readonly bayCount: number; readonly thirdBayId: string; readonly reorder: boolean };

function cabinetDefinition(state: CabinetState): ObjectDefinition {
	const components: ObjectComponent[] = [
		literal(CARCASE_ID, 'Carcase', [0, 0, 0], boxForm(1.4, 0.8, 0.42, CARCASE_KEYS), 'wood-walnut-veneer'),
		literal(PLINTH_ID, 'Plinth', [0, 0.8, 0], boxForm(1.46, 0.05, 0.46, PLINTH_KEYS), 'plaster-painted'),
		literal(FINIAL_ID, 'Turned finial', [0, 0.85, 0], finialForm(state.finialRadiusScale), 'metal-brass-satin'),
	];
	const members: ObjectRepeatMember[] = [{ id: BAY_MEMBERS[0], suppressed: false }, { id: BAY_MEMBERS[1], suppressed: false }, ...(state.bayCount >= 3 ? [{ id: state.thirdBayId, suppressed: false }] : [])].slice(0, state.bayCount);
	return { components: state.reorder ? [...components].reverse() : components, repeats: [bayRepeat(members, bayForm(0.38, 0.5, 0.06, state.bayPierced, state.bayScale))] };
}

function cabinetJourney() {
	const state: CabinetState = { finialRadiusScale: 1, bayPierced: false, bayScale: [1, 1, 1], bayCount: 3, thirdBayId: BAY_MEMBERS[2], reorder: false };
	const build = (patch: Partial<CabinetState>): ObjectDefinition => cabinetDefinition({ ...state, ...patch });
	return {
		base: build({}), finialEdited: build({ finialRadiusScale: 1.25 }), sidePierced: build({ bayPierced: true }),
		bayResized: build({ bayPierced: true, bayScale: [1.2, 1, 1] }), reordered: build({ bayPierced: true, bayScale: [1.2, 1, 1], reorder: true }),
		memberRemoved: build({ bayPierced: true, bayScale: [1.2, 1, 1], reorder: true, bayCount: 2 }),
		memberReinserted: build({ bayPierced: true, bayScale: [1.2, 1, 1], reorder: true, bayCount: 3, thirdBayId: REINSERTED_BAY_ID }),
	};
}

const cabinetRoot = (id: string, definitionId: string, revision: string, position: readonly [number, number, number]): SceneAssemblyEntity =>
	({ kind: 'assembly', id, name: id, position: [position[0], position[1], position[2]], rotation: [0, 0, 0], definitionId, definitionRevision: revision });

function independentCabinetCopy(definition: ObjectDefinition, suffix: string): ObjectDefinition {
	const ids = [...definition.components.map((component) => component.id), ...(definition.repeats ?? []).flatMap((repeat) => repeat.members.map((member) => member.id))];
	const remapped = remapObjectDefinition(definition, {
		components: ids.map((from) => ({ from, to: `${from}-${suffix}` })),
		repeats: (definition.repeats ?? []).map((repeat) => ({ from: repeat.id, to: `${repeat.id}-${suffix}` })),
	});
	if (remapped.kind === 'refused') throw new Error(remapped.message);
	return remapped.definition;
}

// --- Test helpers ---------------------------------------------------------------

function resetCaches(): void {
	resetDefinitionGeometryCaches(); clearDefinitionEvaluationCache(); clearFormEvaluationCache(); opticalAccelerationStore.reset();
}

const journey = cabinetJourney();
const copy = independentCabinetCopy(journey.memberReinserted, 'copy');
const REVISION = 'rev-base';

function safeFinialTriangle() {
	const finial = memberAt(evaluatedDefinition(journey.base, REVISION)!, `component:${FINIAL_ID}`)!;
	for (let triangle = 0; triangle < finial.surface!.charts!.length; triangle += 1) {
		const chart = finial.surface!.charts![triangle]!;
		if (chart.atPole?.some(Boolean) || !chart.seamCrossing) continue;
		const point = formSurfacePoint(finial.surface!.surface.mesh, memberFrame(finial.surface!.surface), triangle, [1 / 3, 1 / 3, 1 / 3]);
		if (!('kind' in point)) return { triangle, point };
	}
	throw new Error('no safe finial triangle');
}

type Placement = { readonly rootId: string; readonly world: Matrix4; readonly material?: MeshBasicMaterial | MeshBasicMaterial[] };
type World = { readonly container: Group; readonly meshes: ReadonlyMap<string, Mesh>; readonly evaluated: EvaluatedDefinition };

function place(evaluated: EvaluatedDefinition, placements: readonly Placement[]): World {
	const container = new Group();
	const drawRoots = createAssemblyDrawRoots(container, (id, root) => registerOpticalEntity(root, id));
	const sharedMaterial = new MeshBasicMaterial({ color: 0xb08a63 });
	const meshes = new Map<string, Mesh>();
	for (const placement of placements) {
		for (const member of evaluated.members) {
			if (member.surface === null) continue;
			const geometry = constructGeometry({ kind: 'form', evaluationKey: member.surface.surface.formKey, mesh: member.surface.surface.mesh, plane: memberFrame(member.surface.surface).plane });
			const mesh = new Mesh(geometry, placement.material ?? sharedMaterial);
			const part = new Group();
			part.position.fromArray(member.frame.position as unknown as number[]);
			part.rotation.set(member.frame.rotation[0], member.frame.rotation[1], member.frame.rotation[2]);
			part.add(mesh);
			drawRoots.attach({ rootId: placement.rootId, id: member.memberId }, part, mesh);
			meshes.set(`${placement.rootId}/${member.path}`, mesh);
		}
		const root = drawRoots.objectOf(placement.rootId)!;
		root.matrix.copy(placement.world); root.matrixAutoUpdate = false;
	}
	container.updateMatrixWorld(true);
	return { container, meshes, evaluated };
}

const at = (x: number, y = 0, z = 0): Matrix4 => new Matrix4().makeTranslation(x, y, z);

async function install(world: World, acceptance = 1, previous: CaptureLease | null = null, scene = new OpticalScene()) {
	const capture = createOpticalCapture();
	const captured = await capture([world.container], { project: 's2', source: 1, assets: 1, acceptance }, previous);
	const result = scene.install(captured.update);
	if (result.status !== 'installed') throw new Error(result.reason);
	return { scene, update: captured.update, lease: captured.lease, work: result.work };
}

const bindingOf = (instancePath: string, memberId: string, revision: string, contentKey: string, meshRevision: string): DefinitionOccurrenceBinding => ({
	instancePath, memberId, revision, contentKey, meshRevision,
});

function nearestHit(world: World, scene: OpticalScene, rootId: string, memberId: string) {
	const mesh = world.meshes.get(`${rootId}/component:${memberId}`)!;
	mesh.geometry.computeBoundingBox();
	const center = mesh.geometry.boundingBox!.getCenter(new Vector3()).applyMatrix4(mesh.matrixWorld);
	const reach = mesh.geometry.boundingBox!.getSize(new Vector3()).length() + 1;
	const result = queryOpticalScene(scene, { kind: 'nearest', ray: { origin: [center.x + reach, center.y, center.z], direction: [-1, 0, 0], mip: 0 } });
	if (result.status !== 'hit') throw new Error(result.status);
	return result.hit;
}

function gotMember(path: string, memberId: string): boolean {
	try { const parsed = JSON.parse(path); return Array.isArray(parsed) && parsed[2] === memberId; } catch { return false; }
}

function sceneOf(definition: ObjectDefinition, copyDefinition: ObjectDefinition): RuntimeScene {
	return {
		objectDefinitions: new Map([[CABINET_ROOT_ID, definition], [CABINET_TWIN_ID, definition], [CABINET_COPY_ROOT_ID, copyDefinition]]),
		textures: [], materials: [],
		entities: [
			cabinetRoot(CABINET_ROOT_ID, CABINET_DEFINITION_ID, BASE_REVISION, [0, 0, 0]),
			cabinetRoot(CABINET_TWIN_ID, CABINET_DEFINITION_ID, BASE_REVISION, [3, 0, 0]),
			cabinetRoot(CABINET_COPY_ROOT_ID, CABINET_COPY_DEFINITION_ID, 'rev-copy', [6, 0, 0]),
		],
	} as unknown as RuntimeScene;
}

const followTransition = (before: ObjectDefinition, after: ObjectDefinition, beforeRevision: string, afterRevision: string) =>
	definitionTransition(
		{ definitionId: CABINET_DEFINITION_ID, revision: beforeRevision, definition: before },
		{ definitionId: CABINET_DEFINITION_ID, revision: afterRevision, definition: after },
	);

beforeEach(() => resetCaches());

describe('S2 · definition correspondence', () => {
	it('keeps the accepted revision with the call and refuses stale capture and binding', () => {
		const before = evaluatedDefinition(journey.base, 'r1')!;
		const current = evaluatedDefinition(structuredClone(journey.base) as ObjectDefinition, 'r3')!;
		expect(current.revision).toBe('r3');
		expect(current).not.toBe(before);
		expect(current.contentKey).toBe(before.contentKey);
		expect(current.members).toBe(before.members);
		expect(evaluatedDefinition(structuredClone(journey.base) as ObjectDefinition)!.revision).toBeUndefined();
		expect(evaluatedDefinition(structuredClone(journey.base) as ObjectDefinition, 'r9')!.revision).toBe('r9');

		const path = definitionOccurrencePath('cabinet-a', FINIAL_ID, [0, 0]);
		const { triangle } = safeFinialTriangle();
		const read = (revision: string) => definitionSurfaceHit({
			instancePath: path, meshRevision: 'mesh-k', sourceTriangle: triangle,
			barycentric: [1 / 3, 1 / 3, 1 / 3], worldPosition: [0, 0, 0], windingParity: 1,
			evaluated: current,
			binding: { instancePath: path, memberId: FINIAL_ID, meshRevision: 'mesh-k', revision, contentKey: current.contentKey },
		});
		expect('kind' in read('r3')).toBe(false);
		const stale = read('r1');
		expect('kind' in stale && stale.code).toBe('stale-revision');
	});

	it('keeps seam anchors and maps exact replacements while refusing ambiguous records', () => {
		const evaluated = evaluatedDefinition(journey.base, REVISION)!;
		const finial = memberAt(evaluated, `component:${FINIAL_ID}`)!;
		const surface = finial.surface!.surface;
		let anchor: { roleKey: string; intrinsic: [number, number] } | null = null;
		for (const chart of finial.surface!.charts!) {
			if (!chart.seamCrossing || chart.atPole?.some(Boolean)) continue;
			const seam = [0, 1, 2].filter((corner) => chart.intrinsic[corner]![1] >= REVOLVE_ANGLE_PERIOD - 1e-12);
			if (seam.length !== 2) continue;
			const weights: [number, number, number] = [0, 0, 0];
			weights[seam[0]!] = 0.5;
			weights[seam[1]!] = 0.5;
			const point = formSurfacePoint(surface.mesh, memberFrame(surface), chart.triangle, weights);
			if ('kind' in point) continue;
			anchor = { roleKey: point.roleKey, intrinsic: [point.intrinsic[0], point.intrinsic[1]] };
			break;
		}
		expect(anchor).not.toBeNull();
		const unchanged = followTransition(journey.base, structuredClone(journey.base) as ObjectDefinition, 'r1', 'r2');
		const [outcome] = retainAuthoredTargets(unchanged, [{
			id: 'mark-seam', scope: 'definition', memberPath: `component:${FINIAL_ID}`,
			roleKeys: [anchor!.roleKey], cardinality: 'singular',
			anchor: { roleKey: anchor!.roleKey, intrinsic: anchor!.intrinsic },
		}]);
		expect(outcome!.kind).toBe('kept');
		const kept = outcome!.kind === 'kept' ? outcome!.anchor : undefined;
		const angular = Math.abs(kept!.intrinsic[1] - anchor!.intrinsic[1]);
		const wrapped = angular - Math.round(angular / REVOLVE_ANGLE_PERIOD) * REVOLVE_ANGLE_PERIOD;
		expect(Math.abs(wrapped)).toBeLessThan(1e-9);

		const evaluatedBase = evaluateObjectDefinition(journey.base);
		if (evaluatedBase.kind !== 'evaluated') throw new Error('eval');
		const repeat = journey.base.repeats![0]!;
		const fromId = repeat.members[1]!.id;
		const part = evaluatedBase.parts.find((entry) => entry.id === fromId)!;
		const after: ObjectDefinition = {
			...journey.base,
			components: [...journey.base.components, { ...part.component, id: 'part-indep', name: 'Independent bay' }],
			repeats: [{ ...repeat, members: repeat.members.map((member) => member.id === fromId ? { ...member, suppressed: true } : member) }],
		};
		const transition = definitionTransition(
			{ definitionId: 'd', revision: 'r1', definition: journey.base },
			{ definitionId: 'd', revision: 'r2', definition: after },
			{ replacements: [{ fromMemberId: fromId, toMemberId: 'part-indep' }] },
		);
		const entry = transition.relation.members.find((member) => member.memberId === fromId)!;
		expect(entry).toMatchObject({ outcome: 'replaced', replacedByMemberId: 'part-indep' });
		const before = evaluatedDefinition(journey.base, 'r1')!;
		const fromPath = `repeat:${BAY_REPEAT_ID}/member:${fromId}`;
		const memberSurface = memberAt(before, fromPath)!.surface!.surface;
		const point = formSurfacePoint(memberSurface.mesh, memberFrame(memberSurface), 0, [1 / 3, 1 / 3, 1 / 3]);
		if ('kind' in point) throw new Error(point.code);
		const mapped = transition.toNew(fromPath, point.roleKey, point.intrinsic);
		expect(mapped).not.toBeNull();
		expect(mapped!.memberPath).toBe('component:part-indep');
		expect(transition.toOld(mapped!.memberPath, mapped!.roleKey, mapped!.intrinsic)?.memberPath).toBe(fromPath);
		const [mappedOutcome] = retainAuthoredTargets(transition, [{ id: 'mark-indep', scope: 'definition', memberPath: fromPath, roleKeys: [point.roleKey], cardinality: 'singular', anchor: { roleKey: point.roleKey, intrinsic: point.intrinsic } }]);
		expect(['kept', 'retargeted']).toContain(mappedOutcome!.kind);

		const [firstId, secondId] = [repeat.members[0]!.id, repeat.members[1]!.id];
		const partSecond = evaluatedBase.parts.find((entry) => entry.id === secondId)!;
		const duplicateAfter: ObjectDefinition = {
			...journey.base,
			components: [...journey.base.components, { ...partSecond.component, id: 'part-a', name: 'Bay A' }, { ...partSecond.component, id: 'part-b', name: 'Bay B' }],
			repeats: [{ ...repeat, members: repeat.members.map((member) => member.id === secondId ? { ...member, suppressed: true } : member) }],
		};
		const duplicate = definitionTransition(
			{ definitionId: 'd', revision: 'r1', definition: journey.base },
			{ definitionId: 'd', revision: 'r2', definition: duplicateAfter },
			{ replacements: [{ fromMemberId: secondId, toMemberId: 'part-a' }, { fromMemberId: secondId, toMemberId: 'part-b' }] },
		);
		expect(duplicate.relation.ignoredReplacements).toEqual([
			{ fromMemberId: secondId, toMemberId: 'part-a', reason: 'duplicate-predecessor' },
			{ fromMemberId: secondId, toMemberId: 'part-b', reason: 'duplicate-predecessor' },
		]);
		expect(duplicate.relation.members.some((member) => member.outcome === 'replaced')).toBe(false);
		const secondPath = `repeat:${BAY_REPEAT_ID}/member:${secondId}`;
		const secondSurface = memberAt(before, secondPath)!.surface!.surface;
		const secondPoint = formSurfacePoint(secondSurface.mesh, memberFrame(secondSurface), 0, [1 / 3, 1 / 3, 1 / 3]);
		if ('kind' in secondPoint) throw new Error(secondPoint.code);
		expect(duplicate.toNew(secondPath, secondPoint.roleKey, secondPoint.intrinsic)).toBeNull();

		const partFirst = evaluatedBase.parts.find((entry) => entry.id === firstId)!;
		const sharedAfter: ObjectDefinition = {
			...journey.base,
			components: [...journey.base.components, { ...partFirst.component, id: 'part-shared', name: 'Shared' }],
			repeats: [{ ...repeat, members: repeat.members.map((member) => ({ ...member, suppressed: true })) }],
		};
		const transitionFor = (records: readonly { fromMemberId: string; toMemberId: string }[]) =>
			definitionTransition(
				{ definitionId: 'd', revision: 'r1', definition: journey.base },
				{ definitionId: 'd', revision: 'r2', definition: sharedAfter },
				{ replacements: records },
			);
		const forward = transitionFor([{ fromMemberId: firstId, toMemberId: 'part-shared' }, { fromMemberId: secondId, toMemberId: 'part-shared' }]);
		expect(forward.relation.ignoredReplacements).toHaveLength(2);
		for (const ignored of forward.relation.ignoredReplacements) {
			expect(ignored).toMatchObject({ toMemberId: 'part-shared', reason: 'successor-claimed' });
			expect([firstId, secondId]).toContain(ignored.fromMemberId);
		}
		expect(forward.relation.members.some((member) => member.outcome === 'replaced')).toBe(false);
		const alone = transitionFor([{ fromMemberId: firstId, toMemberId: 'part-shared' }]);
		expect(alone.relation.ignoredReplacements).toEqual([]);
		expect(alone.relation.members.find((member) => member.memberId === firstId)?.outcome).toBe('replaced');
	});

	it('serves acceleration trees only for exact bytes and ranges and bounds residency', () => {
		const primitiveOf = (positions: Float32Array, index: Uint32Array) => {
			const primitive = ownedTracePrimitive(index, [{ start: 0, count: index.length, materialIndex: 0, groupIndex: 0 }]);
			const geometry = new BufferGeometry();
			geometry.setAttribute('position', new BufferAttribute(positions, 3));
			geometry.setIndex(new BufferAttribute(primitive.indices, 1));
			return { primitive, geometry };
		};
		const store = new OpticalAccelerationStore();
		const a = primitiveOf(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), new Uint32Array([0, 1, 2]));
		const b = primitiveOf(new Float32Array([5, 5, 5, 6, 5, 5, 5, 6, 5]), new Uint32Array([0, 1, 2]));
		const positionsOf = (entry: typeof a) => entry.geometry.getAttribute('position').array as Float32Array;
		const claimA = accelerationClaimOf({ positions: positionsOf(a), index: a.primitive.indices, ranges: a.primitive.ranges }, a.primitive);
		const claimB = accelerationClaimOf({ positions: positionsOf(b), index: b.primitive.indices, ranges: b.primitive.ranges }, b.primitive);
		const tree = store.intern(() => opticalAccelerationOf(a.geometry, a.primitive, claimA), claimA);
		const collided = { ...claimA, positions: claimB.positions, index: claimB.index };
		const served = store.intern(() => opticalAccelerationOf(b.geometry, b.primitive, collided), collided);
		expect(served).not.toBe(tree);
		expect(served.geometry.getAttribute('position').array[0]).toBe(5);
		expect(store.stats().builds).toBe(2);

		const ranges = [{ start: 0, count: 3, materialIndex: 0, groupIndex: 0 }];
		const f64 = (value: number) => accelerationCoverageKey({
			positions: new Float64Array([value, 0, 0, 1, 0, 0, 0, 1, 0]), index: new Uint16Array([0, 1, 2]), ranges,
		});
		expect(f64(0.1)).not.toBe(f64(0.9));
		expect(() => accelerationCoverageKey({ positions: [0, 1, 2], index: null, ranges })).toThrow();
		const positions = positionsOf(a);
		expect(accelerationCoverageKey({ positions, index: a.primitive.indices, ranges }))
			.not.toBe(accelerationCoverageKey({ positions, index: a.primitive.indices, ranges: [...ranges, { start: 0, count: 3, materialIndex: 1, groupIndex: 1 }] }));

		const bounded = new OpticalAccelerationStore(3);
		const definition = evaluatedDefinition(journey.base, REVISION)!;
		const finial = memberAt(definition, `component:${FINIAL_ID}`)!;
		const geometry = buildFormGeometry(finial.surface!.surface.mesh, memberFrame(finial.surface!.surface).plane);
		const position = geometry.getAttribute('position').array as Float32Array;
		const index = geometry.getIndex()!.array as Uint32Array;
		const intern = (groupIndex: number) => {
			const groupRanges = [{ start: 0, count: 3, materialIndex: 0, groupIndex }];
			const primitive = ownedTracePrimitive(index, groupRanges);
			const claim = accelerationClaimOf({ positions: position, index: primitive.indices, ranges: groupRanges }, primitive);
			return bounded.intern(() => opticalAccelerationOf(geometry, primitive, claim), claim, 'test');
		};
		const records = [0, 1, 2, 3, 4].map(intern);
		expect(bounded.stats()).toMatchObject({ resident: 3, evictions: 2, builds: 5, installs: 5 });
		expect(OPTICAL_ACCELERATION_LIMIT).toBeGreaterThanOrEqual(3);
		expect(bounded.holds(records[0]!)).toBe(false);
		expect(bounded.holds(records[4]!)).toBe(true);
		const stale = sharedAcceleration(finial.surface!.surface)!;
		opticalAccelerationStore.reset();
		expect(sharedAcceleration(finial.surface!.surface)!.bvh).not.toBe(stale.bvh);
		expect(opticalAccelerationStore.stats('s2').builds).toBe(1);
	});

	it('answers a production hit with definition member, role and intrinsic point', async () => {
		const definition = evaluatedDefinition(journey.base, REVISION)!;
		const twinMaterial = new MeshBasicMaterial({ color: 0x335577 });
		const world = place(definition, [
			{ rootId: CABINET_ROOT_ID, world: at(0) },
			{ rootId: CABINET_TWIN_ID, world: at(3.2, 0.4), material: twinMaterial },
		]);
		const { scene, update } = await install(world);
		expect(update.changed).toHaveLength(definition.members.length * 2);
		const hit = nearestHit(world, scene, CABINET_ROOT_ID, FINIAL_ID);
		expect(definitionOccurrenceOf(hit.instancePath)).toEqual({ rootId: CABINET_ROOT_ID, memberId: FINIAL_ID });
		const answer = definitionSurfaceHit({
			instancePath: hit.instancePath, meshRevision: hit.meshRevision, sourceTriangle: hit.sourceTriangle,
			barycentric: hit.barycentric, worldPosition: hit.position as [number, number, number],
			windingParity: hit.windingParity, evaluated: definition,
			binding: bindingOf(hit.instancePath, FINIAL_ID, REVISION, definition.contentKey, hit.meshRevision),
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

		const occurrencePath = (rootId: string) => [...scene.occurrences.keys()].find((path) => path.includes(rootId) && gotMember(path, FINIAL_ID))!;
		const twin = scene.occurrences.get(occurrencePath(CABINET_TWIN_ID))!;
		const base = scene.occurrences.get(occurrencePath(CABINET_ROOT_ID))!;
		expect(twin.mesh).toBe(base.mesh);
		expect(twin.record.world).not.toEqual(base.record.world);

		const read = (binding: DefinitionOccurrenceBinding, meshRevision = hit.meshRevision, memberPath?: string, evaluated: EvaluatedDefinition = definition) =>
			definitionSurfaceHit({
				instancePath: hit.instancePath, meshRevision, sourceTriangle: hit.sourceTriangle,
				barycentric: hit.barycentric, worldPosition: hit.position as [number, number, number],
				windingParity: hit.windingParity, evaluated, binding,
				...(memberPath === undefined ? {} : { memberPath }),
			});
		const codeOf = (result: ReturnType<typeof read>) => 'kind' in result ? result.code : 'accepted';
		const edited = evaluatedDefinition(journey.finialEdited, 'r2')!;
		expect(codeOf(read(bindingOf(hit.instancePath, FINIAL_ID, REVISION, definition.contentKey, hit.meshRevision), hit.meshRevision, undefined, edited))).toBe('stale-revision');
		expect(codeOf(read(bindingOf(hit.instancePath, FINIAL_ID, 'r2', 'other-content', hit.meshRevision), hit.meshRevision, undefined, edited))).toBe('incompatible-definition');
		expect(codeOf(read(bindingOf(hit.instancePath, FINIAL_ID, REVISION, definition.contentKey, 'old-mesh')))).toBe('stale-mesh');
		expect(codeOf(read(bindingOf(definitionOccurrencePath(CABINET_TWIN_ID, FINIAL_ID), FINIAL_ID, REVISION, definition.contentKey, hit.meshRevision)))).toBe('conflicting-occurrence');
		expect(codeOf(read(bindingOf(hit.instancePath, BAY_MEMBERS[0]!, REVISION, definition.contentKey, hit.meshRevision)))).toBe('conflicting-occurrence');
		expect(codeOf(read(bindingOf(hit.instancePath, FINIAL_ID, REVISION, definition.contentKey, hit.meshRevision), hit.meshRevision, `repeat:${BAY_REPEAT_ID}/member:${BAY_MEMBERS[0]}`))).toBe('conflicting-member');
		const past = definitionSurfaceHit({
			instancePath: hit.instancePath, meshRevision: hit.meshRevision, sourceTriangle: 1e6,
			barycentric: hit.barycentric, worldPosition: hit.position as [number, number, number],
			windingParity: hit.windingParity, evaluated: definition,
			binding: bindingOf(hit.instancePath, FINIAL_ID, REVISION, definition.contentKey, hit.meshRevision),
		});
		expect(codeOf(past)).toBe('unknown-triangle');
	});

	it('shares captured bodies, trees and evaluated geometry across twins and copies', async () => {
		const definition = evaluatedDefinition(journey.base, REVISION)!;
		const world = place(definition, [{ rootId: CABINET_ROOT_ID, world: at(0) }, { rootId: CABINET_TWIN_ID, world: at(3.2) }]);
		const first = await install(world);
		expect(first.update.meshes).toHaveLength(4);
		expect(first.work).toMatchObject({ meshInstalls: 4, blasBuilds: 4, blasReuses: 0 });
		expect(opticalAccelerationStore.stats('v1').builds).toBe(4);
		expect(opticalAccelerationStore.stats().resident).toBe(4);
		const second = await install(world, 2, first.lease, first.scene);
		expect(second.update.meshes).toHaveLength(0);
		expect(second.work).toMatchObject({ meshInstalls: 0, blasBuilds: 0, blasReuses: 0 });

		const finial = memberAt(definition, `component:${FINIAL_ID}`)!;
		const shared = sharedAcceleration(finial.surface!.surface)!;
		const finialPath = [...first.scene.occurrences.keys()].find((candidate) => gotMember(candidate, FINIAL_ID))!;
		expect(shared.bvh).toBe(first.scene.occurrences.get(finialPath)!.mesh.ranges[0]!.tree);
		expect(shared.record.coverage).toContain('/');
		expect(opticalAccelerationStore.stats('s2')).toMatchObject({ builds: 0, installs: 1, reuses: 1 });
		for (const bayId of BAY_MEMBERS) {
			const bay = memberAt(definition, `repeat:${BAY_REPEAT_ID}/member:${bayId}`);
			if (bay?.surface) sharedAcceleration(bay.surface!.surface);
		}
		expect(opticalAccelerationStore.stats('s2').installs).toBe(2);

		opticalAccelerationStore.reset();
		resetDefinitionGeometryCaches();
		const originalDefinition = evaluatedDefinition(journey.base, REVISION)!;
		const copyDefinition = evaluatedDefinition(copy, 'r-copy')!;
		const originalWorld = place(originalDefinition, [{ rootId: CABINET_ROOT_ID, world: at(0) }]);
		const copyWorld = place(copyDefinition, [{ rootId: CABINET_COPY_ROOT_ID, world: at(4.5) }]);
		originalWorld.container.add(copyWorld.container);
		originalWorld.container.updateMatrixWorld(true);
		const { scene } = await install(originalWorld);
		const paths = [...scene.occurrences.keys()];
		const members = (root: string) => paths.filter((path) => path.includes(root)).map((path) => JSON.parse(path)[2] as string);
		expect(members(CABINET_ROOT_ID)).toHaveLength(6);
		expect(members(CABINET_COPY_ROOT_ID)).toHaveLength(6);
		const originalIds = new Set(members(CABINET_ROOT_ID));
		expect(members(CABINET_COPY_ROOT_ID).every((id) => !originalIds.has(id))).toBe(true);
		expect(opticalAccelerationStore.stats().builds).toBe(5);
		expect(originalDefinition.contentKey).not.toBe(copyDefinition.contentKey);
		const digestOf = (evaluated: EvaluatedDefinition) => evaluated.members
			.filter((member) => member.surface !== null).map((member) => formMeshDigest(member.surface!.surface.mesh)).sort();
		const copied = evaluatedDefinition(independentCabinetCopy(journey.memberReinserted, 'copy'), 'r-copy')!;
		const reinserted = evaluatedDefinition(journey.memberReinserted, 'r7')!;
		expect(digestOf(copied)).toEqual(digestOf(reinserted));

		resetCaches();
		const subjects = sceneDrawSubjects(sceneOf(journey.base, copy));
		expect(subjects).toHaveLength(18);
		expect(new Set(subjects.map((subject) => subject.component?.id)).size).toBe(12);
		expect(definitionEvaluationStats().evaluated).toBe(2);
		expect(definitionEvaluationStats().reused).toBeGreaterThanOrEqual(1);
		const firstEval = evaluatedDefinition(journey.base, BASE_REVISION)!;
		const secondEval = evaluatedDefinition(journey.base, BASE_REVISION)!;
		expect(firstEval.contentKey).toBe(secondEval.contentKey);
		const finialEval = memberAt(firstEval, `component:${FINIAL_ID}`)!;
		const sharedEval = sharedAcceleration(finialEval.surface!.surface)!;
		const again = sharedAcceleration(memberAt(secondEval, `component:${FINIAL_ID}`)!.surface!.surface)!;
		expect(again.primitive).toBe(sharedEval.primitive);
		expect(again.slotOrder).toBe(sharedEval.slotOrder);
		expect(again.bvh).toBe(sharedEval.bvh);
		for (const evaluated of [firstEval, secondEval]) {
			for (const member of evaluated.members) if (member.surface !== null) sharedAcceleration(member.surface.surface);
		}
		expect(definitionGeometryStats()).toMatchObject({ surfacesEvaluated: 4, accelerationsBuilt: 4, surfacesReused: 2 });
		expect(definitionGeometryStats().accelerationsReused).toBeGreaterThanOrEqual(10);
	});

	it('edits turned, pierced and repeated members without changing identity', () => {
		const radius = followTransition(journey.base, journey.finialEdited, 'r1', 'r2');
		const finial = radius.members.find((member) => member.afterPath === `component:${FINIAL_ID}`)!;
		expect(finial).toMatchObject({ outcome: 'preserved', frameMoved: false });
		expect(finial.surface!.pieces.every((piece) => piece.class === 'deformation')).toBe(true);
		expect(finial.roleKeysBefore).toEqual(finial.roleKeysAfter);
		for (const member of radius.members) if (member.afterPath !== `component:${FINIAL_ID}`) expect(member.touchedRoleKeys).toEqual([]);
		expect(radius.touchedMemberPaths).toEqual([`component:${FINIAL_ID}`]);

		const before = evaluatedDefinition(journey.base, 'r1')!;
		const after = evaluatedDefinition(journey.finialEdited, 'r2')!;
		const beforeFinial = memberAt(before, `component:${FINIAL_ID}`)!.surface!.surface;
		const afterFinial = memberAt(after, `component:${FINIAL_ID}`)!.surface!.surface;
		let worstAngle = 0;
		let radiusRatio = 0;
		for (let triangle = 0; triangle < 40; triangle += 1) {
			const oldPoint = formSurfacePoint(beforeFinial.mesh, memberFrame(beforeFinial), triangle, [0.25, 0.4, 0.35]);
			const newPoint = formSurfacePoint(afterFinial.mesh, memberFrame(afterFinial), triangle, [0.25, 0.4, 0.35]);
			if ('kind' in oldPoint || 'kind' in newPoint) continue;
			if (oldPoint.role.kind !== 'meridian' || newPoint.role.kind !== 'meridian' || oldPoint.role.segmentKey !== newPoint.role.segmentKey) continue;
			worstAngle = Math.max(worstAngle, Math.abs(oldPoint.intrinsic[1] - newPoint.intrinsic[1]));
			radiusRatio = newPoint.metresPerRadian! / oldPoint.metresPerRadian!;
		}
		expect(worstAngle).toBeLessThan(1e-12);
		expect(radiusRatio).toBeCloseTo(1.25, 3);
		const mapped = radius.toOld(`component:${FINIAL_ID}`, finial.surface!.pieces[0]!.roleKey, [0.01, 0.5]);
		expect(mapped!.intrinsic[1]).toBeCloseTo(0.5, 12);

		const pierce = followTransition(journey.finialEdited, journey.sidePierced, 'r2', 'r3');
		const bayPath = `repeat:${BAY_REPEAT_ID}/member:${BAY_MEMBERS[0]}`;
		const bay = pierce.members.find((member) => member.afterPath === bayPath)!;
		const births = bay.surface!.pieces.filter((piece) => piece.class === 'birth');
		expect(births.length).toBeGreaterThanOrEqual(4);
		for (const birth of births) expect(birth.roleKey.startsWith('side:')).toBe(true);
		expect(bay.surface!.pieces.some((piece) => piece.roleKey === 'cap:base')).toBe(true);

		const pierced = evaluatedDefinition(journey.sidePierced, 'r3')!;
		const bayMember = memberAt(pierced, bayPath)!;
		const piercedSurface = bayMember.surface!.surface;
		const piercedAnswer = formSurfaceAnswer(piercedSurface.mesh, memberFrame(piercedSurface));
		let holeSides = 0;
		for (let triangle = 0; triangle < piercedSurface.mesh.indices.length / 3; triangle += 1) {
			const hitAnswer = piercedAnswer(triangle, [1 / 3, 1 / 3, 1 / 3], 0);
			if (hitAnswer.kind !== 'refused' && hitAnswer.orientedSide === 'hole') holeSides += 1;
		}
		expect(holeSides).toBeGreaterThan(0);
		let holeTriangle = -1;
		for (let triangle = 0; triangle < bayMember.surface!.charts!.length; triangle += 1) {
			const point = formSurfacePoint(piercedSurface.mesh, memberFrame(piercedSurface), triangle, [1 / 3, 1 / 3, 1 / 3]);
			if ('role' in point && point.role.kind === 'side' && point.role.loopKind === 'hole') { holeTriangle = triangle; break; }
		}
		expect(holeTriangle).toBeGreaterThanOrEqual(0);
		const instancePath = definitionOccurrencePath(CABINET_ROOT_ID, BAY_MEMBERS[0]!);
		const holeAnswer = definitionSurfaceHit({
			instancePath, meshRevision: 'r3', sourceTriangle: holeTriangle,
			barycentric: [1 / 3, 1 / 3, 1 / 3], worldPosition: [0, 0, 0], windingParity: 1,
			evaluated: pierced, binding: bindingOf(instancePath, BAY_MEMBERS[0]!, 'r3', pierced.contentKey, 'r3'),
		});
		if ('kind' in holeAnswer) throw new Error(holeAnswer.code);
		expect(holeAnswer.answer.orientedSide).toBe('hole');
		expect(holeAnswer.memberPath).toBe(bayPath);

		const resize = followTransition(journey.sidePierced, journey.bayResized, 'r3', 'r4');
		const bays = resize.members.filter((member) => member.repeatId === BAY_REPEAT_ID);
		expect(bays).toHaveLength(3);
		for (const repeated of bays) {
			expect(repeated).toMatchObject({ outcome: 'preserved', ordinalBefore: repeated.ordinalAfter });
			expect(repeated.surface!.pieces.some((piece) => piece.class === 'deformation')).toBe(true);
			expect(repeated.roleKeysBefore).toEqual(repeated.roleKeysAfter);
		}
		for (const id of [CARCASE_ID, PLINTH_ID, FINIAL_ID]) {
			expect(resize.members.find((candidate) => candidate.afterPath === `component:${id}`)!.touchedRoleKeys).toEqual([]);
		}
		expect(resize.relation.repeats[0]).toMatchObject({ addedMemberIds: [], removedMemberIds: [], templateChanged: true });
	});

	it('keeps draw order separate from identity and retires, births and scopes targets', () => {
		const reorder = followTransition(journey.bayResized, journey.reordered, 'r4', 'r5');
		expect(reorder.touchedMemberPaths).toEqual([]);
		expect(reorder.touchedRoleKeys).toEqual([]);
		expect(reorder.oldBounds).toBeNull();
		expect(reorder.newBounds).toBeNull();
		for (const member of reorder.members) {
			expect(member).toMatchObject({ outcome: 'preserved', frameMoved: false });
			expect(member.surface!.pieces.every((piece) => piece.class === 'isometry')).toBe(true);
		}
		const beforeOrder = journey.bayResized.components.map((component) => component.id);
		const afterOrder = journey.reordered.components.map((component) => component.id);
		expect(afterOrder).not.toEqual(beforeOrder);
		expect([...afterOrder].sort()).toEqual([...beforeOrder].sort());

		const removal = followTransition(journey.reordered, journey.memberRemoved, 'r5', 'r6');
		const retiredPath = `repeat:${BAY_REPEAT_ID}/member:${BAY_MEMBERS[2]}`;
		const retired = removal.members.find((member) => member.beforePath === retiredPath)!;
		expect(retired).toMatchObject({ outcome: 'retired', afterPath: null });
		const retained = retainAuthoredTargets(removal, [{ id: 'mark-bay-3', scope: 'definition', memberPath: retiredPath, roleKeys: null, cardinality: 'singular' }]);
		expect(retained[0]!.kind).toBe('retired');

		const reinsertion = followTransition(journey.memberRemoved, journey.memberReinserted, 'r6', 'r7');
		const bornPath = `repeat:${BAY_REPEAT_ID}/member:${REINSERTED_BAY_ID}`;
		const born = reinsertion.members.find((member) => member.afterPath === bornPath)!;
		expect(born).toMatchObject({ outcome: 'created', beforePath: null });
		expect(reinsertion.toOld(bornPath, born.roleKeysAfter[0]!, [0, 0])).toBeNull();
		expect(reinsertion.members.some((member) => member.outcome === 'retired')).toBe(false);
		for (const survivor of [BAY_MEMBERS[0], BAY_MEMBERS[1]]) {
			const member = reinsertion.members.find((candidate) => candidate.afterPath === `repeat:${BAY_REPEAT_ID}/member:${survivor}`)!;
			expect(member).toMatchObject({ outcome: 'preserved', frameMoved: false });
			expect(member.ordinalBefore).toBe(member.ordinalAfter);
		}

		const bayPath = `repeat:${BAY_REPEAT_ID}/member:${BAY_MEMBERS[0]}`;
		const targets: AuthoredSurfaceTarget[] = [
			{ id: 'finish-bays-definition', scope: 'definition', memberPath: bayPath, roleKeys: null, cardinality: 'set-valued' },
			{ id: 'finish-carcase-occurrence', scope: 'occurrence', occurrenceId: CABINET_TWIN_ID, memberPath: `component:${CARCASE_ID}`, roleKeys: ['cap:top'], cardinality: 'singular' },
			{ id: 'mark-carcase-role', scope: 'definition', memberPath: `component:${CARCASE_ID}`, roleKeys: ['side:0:11'], cardinality: 'singular' },
			{ id: 'mark-missing-role', scope: 'definition', memberPath: `component:${CARCASE_ID}`, roleKeys: ['side:0:999'], cardinality: 'singular' },
		];
		const journeyTransition = followTransition(journey.bayResized, journey.memberReinserted, 'r4', 'r7');
		const kept = retainAuthoredTargets(journeyTransition, targets);
		expect(kept[0]!.kind === 'retargeted' || kept[0]!.kind === 'kept').toBe(true);
		if (kept[0]!.kind === 'retargeted') expect(kept[0]!.toPaths).toContain(bornPath);
		expect(kept[2]!.kind).toBe('kept');
		expect(kept[3]).toEqual({ kind: 'unresolved', id: 'mark-missing-role', memberPath: `component:${CARCASE_ID}`, reason: 'role-missing' });
		const occurrences = [
			{ rootId: CABINET_ROOT_ID, definitionId: CABINET_DEFINITION_ID, revision: 'r7', contentKey: 'k' },
			{ rootId: CABINET_TWIN_ID, definitionId: CABINET_DEFINITION_ID, revision: 'r7', contentKey: 'k' },
			{ rootId: CABINET_COPY_ROOT_ID, definitionId: CABINET_COPY_DEFINITION_ID, revision: 'c', contentKey: 'c' },
		];
		expect(authoredTargetReach(targets[0]!, occurrences, CABINET_DEFINITION_ID)).toMatchObject({ occurrenceIds: [CABINET_ROOT_ID, CABINET_TWIN_ID], splitsOccurrenceKey: false });
		expect(authoredTargetReach(targets[1]!, occurrences, CABINET_DEFINITION_ID)).toMatchObject({ occurrenceIds: [CABINET_TWIN_ID], splitsOccurrenceKey: true });
		const resolved = resolveAuthoredMemberTargets(reinsertion.relation, [{ path: bornPath, cardinality: 'singular' }]);
		expect(resolved).toHaveLength(1);
		expect(resolved[0]!.kind).toBe('resolved');
	});

	it('builds a turned stock frame that survives a radius revision', () => {
		const definition = evaluatedDefinition(journey.base, REVISION)!;
		const base = memberAt(definition, `component:${FINIAL_ID}`)!;
		const edited = memberAt(evaluatedDefinition(journey.finialEdited, 'r2')!, `component:${FINIAL_ID}`)!;
		const scan = scanRevolveMesh(base.surface!.surface.mesh);
		expect(scan.kind).toBe('turned');
		if (scan.kind === 'turned') {
			expect(scan.turningAxis).toEqual([0, 1, 0]);
			expect(scan.poleTriangles).toBeGreaterThan(0);
		}
		const contextOf = (member: EvaluatedMember, binding: boolean) => formSolidWoodContext(
			{
				id: FINIAL_ID,
				form: { scale: [1, 1, 1], generator: { kind: 'revolve', axis: 'y' } },
				materialFrame: binding
					? { mode: 'construction-axis', axis: 'turning', rollRadians: 0.35 }
					: { mode: 'construction-axis', axis: 'turning' },
			},
			{ mesh: member.surface!.surface.mesh, plane: 'plan' as const },
		).resolve();
		const before = contextOf(base, true);
		const after = contextOf(edited, true);
		expect(before.refusal).toBeUndefined();
		expect(after.refusal).toBeUndefined();
		expect(before.hints!.defined).toEqual(['turning']);
		expect(before.hints!.turningAxis).toEqual([0, 1, 0]);
		expect(after.hints!.turningAxis).toEqual(before.hints!.turningAxis);
		expect(after.hints!.originMeters).toEqual(before.hints!.originMeters);
		const planOf = (context: typeof before) => {
			const issues: unknown[] = [];
			const plan = solidWoodPlanForInputs({ profile: 'solid-wood/v1', solidWood: DEFAULT_SOLID_WOOD_RECIPE } as never, undefined, context, issues as never);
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
		const bare = planOf(contextOf(base, false));
		expect(bare.plan?.orientationStatus).toBe('ambiguous-roll');
		expect(bare.issues.length).toBeGreaterThan(0);
		const answerBase = {
			kind: 'persistent' as const, owner: 'form' as const, roleKey: 'meridian:1', chartKind: 'meridian-angle' as const,
			orientedSide: 'outward' as const, intrinsic: [0, 0] as const, position: [0, 0, 0] as const,
			normal: [1, 0, 0] as const, dPda: [0, 1, 0] as const, dPdb: [0, 0, 1] as const, chartParity: 1 as const,
			hints: { turningAxis: [0, 1, 0] as const, meridian: { key: 1, index: 0, interval: [0, 0.1] as const }, anglePeriod: Math.PI * 2, defined: ['turning', 'meridian', 'angle'] as const },
		};
		const segment = resolveSurfaceMaterialFrame(answerBase, DEFAULT_SOLID_WOOD_RECIPE, { mode: 'construction-axis', axis: 'segment' });
		expect(segment.frame.status).toBe('undefined-orientation');
		expect(segment.tangent).not.toBeNull();
		expect(constructionFrameHintsFromSurfaceAnswer(answerBase).turningAxis).toEqual([0, 1, 0]);
	});

	it('reopens saved source without generated frames and rebuilds the same transition', async () => {
		const definition = journey.memberReinserted;
		const envelope = await createProjectEnvelope({
			id: 's2-cabinet', name: 'S2 cabinet',
			acceptedRevision: { projectId: 's2-cabinet', revisionId: 'rev-0' },
			dependencyLock: {
				formatVersion: 1,
				entries: [{
					domain: 'resource:object-definition', subjectKind: 'resource', subjectId: CABINET_DEFINITION_ID,
					instancePath: [], contentRevision: 'r7',
					requiredCapabilities: [{ id: 'scene.object-definition', version: '1' }], pin: null,
				}],
			},
			layout: { unitId: 'layout', data: createEmptyWallFirstLayoutDocument() },
			scene: {
				unitId: 'scene',
				data: {
					formatVersion: SCENE_UNIT_FORMAT_VERSION, textures: [], materials: [],
					entities: [cabinetRoot(CABINET_ROOT_ID, CABINET_DEFINITION_ID, 'r7', [0, 0, 0])] as unknown as SceneEntity[],
				},
			},
			camera: { unitId: 'camera', data: { formatVersion: CAMERA_UNIT_FORMAT_VERSION, views: [], connections: [] } },
			experience: { unitId: 'experience', data: { formatVersion: EXPERIENCE_UNIT_FORMAT_VERSION, experiences: [] } },
			resources: {
				unitId: 'resources',
				data: {
					formatVersion: RESOURCE_UNIT_FORMAT_VERSION,
					resources: [{
						kind: 'object-definition', id: CABINET_DEFINITION_ID, contentRevision: 'r7',
						pin: null, unresolved: null, objectDefinition: definition,
					}],
				},
			},
		});
		const bytes = serializeProjectEnvelope(envelope);
		for (const forbidden of ['intrinsic', 'roleKey', 'chartTable', 'vertexMeridian', 'slotOrder', 'bvh', 'correspondence']) {
			expect(bytes.includes(forbidden)).toBe(false);
		}
		const validation = validateProjectEnvelope(JSON.parse(bytes));
		expect(validation.success).toBe(true);
		if (!validation.success) throw new Error(validation.issues[0]?.message);
		const reopened = validation.envelope;
		const reopenedDefinition = reopened.units.resources.data.resources.find(
			(resource) => resource.kind === 'object-definition' && resource.id === CABINET_DEFINITION_ID,
		)!.objectDefinition!;
		expect(evaluatedDefinitionOf(reopenedDefinition)).not.toBeNull();
		const beforeSave = followTransition(journey.bayResized, definition, 'r4', 'r7');
		const afterReopen = followTransition(journey.bayResized, reopenedDefinition, 'r4', 'r7');
		const project = (transition: typeof beforeSave) => JSON.stringify({
			from: transition.from, to: transition.to, touched: transition.touchedRoleKeys,
			members: transition.members.map((member) => [member.path, member.outcome, member.ordinalBefore, member.ordinalAfter, member.frameMoved, member.roleKeysBefore, member.roleKeysAfter, member.touchedRoleKeys, member.surface?.pieces.map((piece) => [piece.roleKey, piece.class, piece.mapEligible]) ?? null]),
		});
		expect(project(afterReopen)).toBe(project(beforeSave));
		expect(evaluatedDefinition(reopenedDefinition, 'r7')!.contentKey).toBe(evaluatedDefinition(definition, 'r7')!.contentKey);

		resetCaches();
		const cold = evaluatedDefinition(reopenedDefinition, 'r7')!;
		const world = place(cold, [{ rootId: CABINET_ROOT_ID, world: at(0) }]);
		const { scene } = await install(world);
		const hit = nearestHit(world, scene, CABINET_ROOT_ID, FINIAL_ID);
		const answer = definitionSurfaceHit({
			instancePath: hit.instancePath, meshRevision: hit.meshRevision, sourceTriangle: hit.sourceTriangle,
			barycentric: hit.barycentric, worldPosition: hit.position as [number, number, number],
			windingParity: hit.windingParity, evaluated: cold,
			binding: bindingOf(hit.instancePath, FINIAL_ID, 'r7', cold.contentKey, hit.meshRevision),
		});
		if ('kind' in answer) throw new Error(answer.code);
		expect(answer.memberPath).toBe(`component:${FINIAL_ID}`);
		expect(answer.answer.chartKind).toBe('meridian-angle');
	});
});
