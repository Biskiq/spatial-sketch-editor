/**
 * S2 · definition roles, repeats and revolved surfaces — engineering exit.
 *
 * Every assertion drives the **production** path, not a standalone parameter
 * function:
 *
 * - `sceneDrawSubjects` expands the accepted Scene into draw subjects;
 * - `evaluatedDefinition` / `sharedAcceleration` / `traceOccurrenceOf` are the
 *   descriptors the renderer and the S1 bridge use;
 * - `formSurfaceAnswer` + `resolveTraceHit` read a packed BV1 hit back to a
 *   definition address and an intrinsic point;
 * - `definitionTransition` composes T5's revision relation with the kernel
 *   chart transition;
 * - the Scene/resources units serialize and reopen the accepted source.
 *
 * The journey is the approved exit: edit a turned finial, pierce a side, resize
 * a repeated pierced bay, reorder components, remove and reinsert a member, and
 * copy an object independently — then reopen the source.
 */
import { createEmptyWallFirstLayoutDocument } from '@portfolio/layout-core/wall';
import {
	formMeshDigest,
	formSurfacePoint,
	revolveTriangleChart,
	type FormMesh,
} from '@portfolio/geometry-core';
import type { RuntimeScene, SceneEntity } from '@portfolio/project-model/scene';
import {
	remapObjectDefinition,
	type ObjectDefinition,
} from '@portfolio/project-model/scene-planning';
import {
	clearDefinitionEvaluationCache,
	definitionEvaluationStats,
	evaluatedDefinitionOf,
} from '$lib/content/definition-evaluation';
import { clearFormEvaluationCache } from '$lib/content/form-evaluation';
import {
	definitionGeometryStats,
	evaluatedDefinition,
	memberAt,
	resetDefinitionGeometryCaches,
	sharedAcceleration,
	traceOccurrenceOf,
	type MemberSurface,
} from '$lib/render/definition-geometry';
import {
	authoredTargetReach,
	definitionTransition,
	retainAuthoredTargets,
	type AuthoredSurfaceTarget,
} from '$lib/render/correspondence/definition-correspondence';
import {
	FORM_REVOLVE_EVALUATOR,
	formEvaluatorOf,
	formSurfaceAnswer,
} from '$lib/render/correspondence/trace-participants';
import { resolveTraceHit } from '$lib/render/correspondence/trace-correspondence';
import { sceneDrawSubjects } from '$lib/render/scene-draw-subjects';
import {
	CAMERA_UNIT_FORMAT_VERSION,
	EXPERIENCE_UNIT_FORMAT_VERSION,
	RESOURCE_UNIT_FORMAT_VERSION,
	SCENE_UNIT_FORMAT_VERSION,
	createProjectEnvelope,
	serializeProjectEnvelope,
	validateProjectEnvelope,
} from '@portfolio/project-model/units';
import { describe, expect, it } from 'vitest';
import {
	BAY_MEMBERS,
	BAY_REPEAT_ID,
	CABINET_COPY_DEFINITION_ID,
	CABINET_COPY_ROOT_ID,
	CABINET_DEFINITION_ID,
	CABINET_ROOT_ID,
	CABINET_TWIN_ID,
	CARCASE_ID,
	FINIAL_ID,
	PLINTH_ID,
	REINSERTED_BAY_ID,
	cabinetJourney,
	cabinetRoot,
} from './cabinet';

const BASE_REVISION = 'rev-base';

function sceneOf(definition: ObjectDefinition, copy: ObjectDefinition): RuntimeScene {
	// The draw path resolves a root's definition through `objectDefinitions`.
	const byRoot = new Map<string, ObjectDefinition>([
		[CABINET_ROOT_ID, definition],
		[CABINET_TWIN_ID, definition],
		[CABINET_COPY_ROOT_ID, copy],
	]);
	return {
		objectDefinitions: byRoot,
		textures: [],
		materials: [],
		entities: [
			cabinetRoot(CABINET_ROOT_ID, CABINET_DEFINITION_ID, BASE_REVISION, [0, 0, 0]),
			cabinetRoot(CABINET_TWIN_ID, CABINET_DEFINITION_ID, BASE_REVISION, [3, 0, 0]),
			cabinetRoot(CABINET_COPY_ROOT_ID, CABINET_COPY_DEFINITION_ID, 'rev-copy', [6, 0, 0]),
		],
	} as unknown as RuntimeScene;
}

function resetCaches(): void {
	resetDefinitionGeometryCaches();
	clearDefinitionEvaluationCache();
	clearFormEvaluationCache();
}

function translation(x: number, y: number, z: number): readonly number[] {
	// Column-major 4x4 with an identity basis and a translation.
	return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
}

function memberPaths(definition: ObjectDefinition): string[] {
	const paths: string[] = [];
	for (const component of definition.components) paths.push(`component:${component.id}`);
	for (const repeat of definition.repeats ?? []) {
		for (const member of repeat.members) paths.push(`repeat:${repeat.id}/member:${member.id}`);
	}
	return paths.sort();
}

/** A copy made exactly as `duplicate-object` makes one: every identity remapped. */
function independentCopy(definition: ObjectDefinition, suffix: string): ObjectDefinition {
	const ids: string[] = [];
	for (const component of definition.components) ids.push(component.id);
	for (const repeat of definition.repeats ?? []) {
		for (const member of repeat.members) ids.push(member.id);
	}
	const remapped = remapObjectDefinition(definition, {
		components: ids.map((from) => ({ from, to: `${from}-${suffix}` })),
		repeats: (definition.repeats ?? []).map((repeat) => ({
			from: repeat.id,
			to: `${repeat.id}-${suffix}`,
		})),
	});
	if (remapped.kind === 'refused') throw new Error(remapped.message);
	return remapped.definition;
}

function surfaceOf(surface: MemberSurface): { mesh: FormMesh; frame: ReturnType<typeof memberFrameOf> } {
	return {
		mesh: surface.mesh,
		frame:
			surface.kind === 'extrude'
				? surface.frame
				: { plane: 'plan' as const, extent: 0, scale: [1, 1, 1] as const },
	};
}

function memberFrameOf(surface: MemberSurface) {
	return surface.kind === 'extrude'
		? surface.frame
		: { plane: 'plan' as const, extent: 0, scale: [1, 1, 1] as const };
}

describe('S2 · the Collector’s Cabinet through a revision journey', () => {
	const journey = cabinetJourney();
	const copy = independentCopy(journey.memberReinserted, 'copy');

	it('expands the accepted source through the production draw path', () => {
		resetCaches();
		const scene = sceneOf(journey.base, copy);
		const subjects = sceneDrawSubjects(scene);
		// 3 literal parts + 3 repeat members, for two occurrences of one pin and
		// for the independent copy: 18 draw subjects from 6 distinct members.
		expect(subjects).toHaveLength(18);
		const memberIds = subjects.map((subject) => subject.component?.id);
		// Six members of the accepted pin, plus six fresh identities for the copy.
		expect(new Set(memberIds).size).toBe(12);
		// Every subject under one root keeps that root's identity.
		const byRoot = new Map<string, number>();
		for (const subject of subjects) {
			const rootId = subject.component!.rootId;
			byRoot.set(rootId, (byRoot.get(rootId) ?? 0) + 1);
		}
		expect(byRoot.get(CABINET_ROOT_ID)).toBe(6);
		expect(byRoot.get(CABINET_TWIN_ID)).toBe(6);
	});

	it('shares evaluated geometry, frame tables and acceleration across identical pins', () => {
		resetCaches();
		// The production draw path is what shares: three roots resolve the same
		// accepted definition content and evaluate it once.
		sceneDrawSubjects(sceneOf(journey.base, copy));
		// Two distinct contents (the pin and its independent copy); each is
		// evaluated once and reused by every later root.
		expect(definitionEvaluationStats().evaluated).toBe(2);
		expect(definitionEvaluationStats().reused).toBeGreaterThanOrEqual(1);
		const first = evaluatedDefinition(journey.base, BASE_REVISION);
		const second = evaluatedDefinition(journey.base, BASE_REVISION);
		expect(first).not.toBeNull();
		expect(first!.contentKey).toBe(second!.contentKey);

		// Two occurrences of the same pin share the very same surfaces.
		const finial = memberAt(first!, `component:${FINIAL_ID}`)!;
		expect(finial.surface).not.toBeNull();
		const shared = sharedAcceleration(finial.surface!.surface);
		const again = sharedAcceleration(memberAt(second!, `component:${FINIAL_ID}`)!.surface!.surface);
		expect(again).not.toBeNull();
		expect(again!.primitive).toBe(shared!.primitive);
		expect(again!.slotOrder).toBe(shared!.slotOrder);
		expect(again!.bvh).toBe(shared!.bvh);

		// Touch every member of the same pin twice. Only the four distinct leaf
		// bodies are evaluated and accelerated; the bays' identical body and the
		// whole second pass are pure reuse.
		for (const evaluated of [first!, second!]) {
			for (const member of evaluated.members) {
				if (member.surface === null) continue;
				sharedAcceleration(member.surface.surface);
			}
		}
		const stats = definitionGeometryStats();
		expect(stats.surfacesEvaluated).toBe(4);
		expect(stats.accelerationsBuilt).toBe(4);
		// The three bays share one leaf body: two of the six parts are pure reuse.
		expect(stats.surfacesReused).toBe(2);
		expect(stats.accelerationsReused).toBeGreaterThanOrEqual(10);
	});

	it('reads a packed BV1 hit back to a definition address for both chart families', () => {
		resetCaches();
		const evaluated = evaluatedDefinition(journey.base, BASE_REVISION)!;
		const finial = memberAt(evaluated, `component:${FINIAL_ID}`)!;
		const bay = memberAt(evaluated, `repeat:${BAY_REPEAT_ID}/member:${BAY_MEMBERS[1]}`)!;
		expect(finial.surface!.surface.kind).toBe('revolve');
		expect(bay.surface!.surface.kind).toBe('extrude');

		for (const [member, expectedChart, expectedEvaluator] of [
			[finial, 'meridian-angle', FORM_REVOLVE_EVALUATOR],
			[bay, 'profile-plane', 'geometry-core/form-chart/1'],
		] as const) {
			const shared = sharedAcceleration(member.surface!.surface)!;
			const { mesh, frame } = surfaceOf(member.surface!.surface);
			const occurrence = traceOccurrenceOf(shared, {
				instancePath: `${CABINET_ROOT_ID}/${member.path}`,
				meshRevision: BASE_REVISION,
				evaluator: formEvaluatorOf(mesh),
				matrixWorld: translation(0.5, 0.25, -0.5) as never,
				evaluate: formSurfaceAnswer(mesh, frame),
			});
			if ('kind' in occurrence) throw new Error('occurrence refused');
			expect(occurrence.evaluator).toBe(expectedEvaluator);

			const target = occurrence.primitive.sourceTriangle.findIndex((_triangle, owned) => {
				const hit = resolveTraceHit(
					[occurrence],
					{ objectIndex: 0, slot: occurrence.slotOrder.indexOf(owned), barycentric: [1 / 3, 1 / 3, 1 / 3] },
				);
				return !('kind' in hit) && hit.answer.kind === 'persistent' && hit.answer.chartKind === expectedChart;
			});
			expect(target).toBeGreaterThanOrEqual(0);
			const slot = occurrence.slotOrder.findIndex(
				(_owned, candidateSlot) =>
					occurrence.primitive.sourceTriangle[occurrence.slotOrder[candidateSlot]!] === target,
			);
			expect(slot).toBeGreaterThanOrEqual(0);
			const hit = resolveTraceHit([occurrence], {
				objectIndex: 0,
				slot,
				barycentric: [0.2, 0.3, 0.5],
			});
			if ('kind' in hit) throw new Error('hit refused');
			const answer = hit.answer;
			if (answer.kind === 'refused') throw new Error('answer refused');
			expect(answer.chartKind).toBe(expectedChart);
			expect(answer.roleKey.length).toBeGreaterThan(0);
			// The world point is the authored local point under the occurrence.
			expect(hit.worldPosition![0]).toBeCloseTo(answer.position[0] + 0.5, 9);
			expect(hit.worldPosition![1]).toBeCloseTo(answer.position[1] + 0.25, 9);
			expect(hit.worldPosition![2]).toBeCloseTo(answer.position[2] - 0.5, 9);
			expect(hit.worldChartParity).toBe(answer.chartParity);
		}
	});

	it('keeps every occurrence’s own identity while the acceleration is shared', () => {
		resetCaches();
		const evaluated = evaluatedDefinition(journey.base, BASE_REVISION)!;
		const members = evaluated.members.filter((member) => member.surface !== null);
		let sharedPairs = 0;
		for (const member of members) {
			const shared = sharedAcceleration(member.surface!.surface)!;
			const { mesh, frame } = surfaceOf(member.surface!.surface);
			const first = traceOccurrenceOf(shared, {
				instancePath: `${CABINET_ROOT_ID}/${member.path}`,
				meshRevision: BASE_REVISION,
				evaluator: formEvaluatorOf(mesh),
				matrixWorld: translation(0, 0, 0) as never,
				evaluate: formSurfaceAnswer(mesh, frame),
			});
			const second = traceOccurrenceOf(shared, {
				instancePath: `${CABINET_TWIN_ID}/${member.path}`,
				meshRevision: BASE_REVISION,
				evaluator: formEvaluatorOf(mesh),
				matrixWorld: translation(3, 0, 0) as never,
				evaluate: formSurfaceAnswer(mesh, frame),
			});
			if ('kind' in first || 'kind' in second) throw new Error('occurrence refused');
			expect(first.instancePath).not.toBe(second.instancePath);
			expect(first.primitive).toBe(second.primitive);
			const hitFirst = resolveTraceHit([first], { objectIndex: 0, slot: 0, barycentric: [1 / 3, 1 / 3, 1 / 3] });
			const hitSecond = resolveTraceHit([second], { objectIndex: 0, slot: 0, barycentric: [1 / 3, 1 / 3, 1 / 3] });
			if ('kind' in hitFirst || 'kind' in hitSecond) throw new Error('hit refused');
			expect(hitFirst.instancePath).toBe(`${CABINET_ROOT_ID}/${member.path}`);
			expect(hitSecond.worldPosition![0] - hitFirst.worldPosition![0]).toBeCloseTo(3, 9);
			sharedPairs += 1;
		}
		expect(sharedPairs).toBe(6);
	});

	it('edits the turned finial: θ survives, metres per radian is recomputed', () => {
		resetCaches();
		const transition = definitionTransition(
			{ definitionId: CABINET_DEFINITION_ID, revision: 'r1', definition: journey.base },
			{ definitionId: CABINET_DEFINITION_ID, revision: 'r2', definition: journey.finialEdited },
		);
		const finial = transition.members.find((member) => member.afterPath === `component:${FINIAL_ID}`)!;
		expect(finial.outcome).toBe('preserved');
		expect(finial.frameMoved).toBe(false);
		expect(finial.surface).not.toBeNull();
		const pieces = finial.surface!.pieces;
		expect(pieces.length).toBeGreaterThan(0);
		for (const piece of pieces) expect(piece.class).toBe('deformation');
		expect(finial.roleKeysBefore).toEqual(finial.roleKeysAfter);

		// Every other member is physically unchanged: its identity did not move.
		for (const member of transition.members) {
			if (member.afterPath === `component:${FINIAL_ID}`) continue;
			expect(member.touchedRoleKeys).toEqual([]);
		}
		expect(transition.touchedMemberPaths).toEqual([`component:${FINIAL_ID}`]);

		// θ is the authored angle; the radius changed by exactly 1.25.
		const before = evaluatedDefinition(journey.base, 'r1')!;
		const after = evaluatedDefinition(journey.finialEdited, 'r2')!;
		const beforeFinial = memberAt(before, `component:${FINIAL_ID}`)!.surface!.surface;
		const afterFinial = memberAt(after, `component:${FINIAL_ID}`)!.surface!.surface;
		const roleKey = finial.roleKeysAfter.find((key) => {
			const first = revolveTriangleChart(beforeFinial.mesh, 0);
			return 'kind' in first ? false : key === first.roleKey;
		});
		expect(roleKey).toBeDefined();
		let worstAngle = 0;
		let radiusRatio = 0;
		for (let triangle = 0; triangle < 40; triangle += 1) {
			const oldPoint = formSurfacePoint(beforeFinial.mesh, memberFrameOf(beforeFinial), triangle, [0.25, 0.4, 0.35]);
			const newPoint = formSurfacePoint(afterFinial.mesh, memberFrameOf(afterFinial), triangle, [0.25, 0.4, 0.35]);
			if ('kind' in oldPoint || 'kind' in newPoint) continue;
			if (oldPoint.role.kind !== 'meridian' || newPoint.role.kind !== 'meridian') continue;
			if (oldPoint.role.segmentKey !== newPoint.role.segmentKey) continue;
			worstAngle = Math.max(worstAngle, Math.abs(oldPoint.intrinsic[1] - newPoint.intrinsic[1]));
			radiusRatio = newPoint.metresPerRadian! / oldPoint.metresPerRadian!;
		}
		expect(worstAngle).toBeLessThan(1e-12);
		expect(radiusRatio).toBeCloseTo(1.25, 3);
		// The map answers everywhere the radius is positive.
		const mapped = transition.toOld(`component:${FINIAL_ID}`, pieces[0]!.roleKey, [0.01, 0.5]);
		expect(mapped).not.toBeNull();
		expect(mapped!.intrinsic[1]).toBeCloseTo(0.5, 12);
	});

	it('pierces a side: the cut gains its own inner loop and winding', () => {
		resetCaches();
		const transition = definitionTransition(
			{ definitionId: CABINET_DEFINITION_ID, revision: 'r2', definition: journey.finialEdited },
			{ definitionId: CABINET_DEFINITION_ID, revision: 'r3', definition: journey.sidePierced },
		);
		const bay = transition.members.find(
			(member) => member.afterPath === `repeat:${BAY_REPEAT_ID}/member:${BAY_MEMBERS[0]}`,
		)!;
		expect(bay.surface).not.toBeNull();
		const classes = new Set(bay.surface!.pieces.map((piece) => piece.class));
		// The outer sides keep their keyed roles; the new hole's sides are born,
		// and the caps lose the hole's area from their covered domain.
		expect(classes.has('birth')).toBe(true);
		const births = bay.surface!.pieces.filter((piece) => piece.class === 'birth');
		expect(births.length).toBeGreaterThanOrEqual(4);
		for (const birth of births) expect(birth.roleKey.startsWith('side:')).toBe(true);
		expect(bay.surface!.pieces.some((piece) => piece.roleKey === 'cap:base')).toBe(true);

		// The hole loop presents its own oriented side, read through the kernel.
		const pierced = evaluatedDefinition(journey.sidePierced, 'r3')!;
		const bayMember = memberAt(pierced, `repeat:${BAY_REPEAT_ID}/member:${BAY_MEMBERS[0]}`)!;
		const { mesh, frame } = surfaceOf(bayMember.surface!.surface);
		const answer = formSurfaceAnswer(mesh, frame);
		let holeSides = 0;
		for (let triangle = 0; triangle < mesh.indices.length / 3; triangle += 1) {
			const hitAnswer = answer(triangle, [1 / 3, 1 / 3, 1 / 3], 0);
			if (hitAnswer.kind === 'refused') continue;
			if (hitAnswer.orientedSide === 'hole') holeSides += 1;
		}
		expect(holeSides).toBeGreaterThan(0);
		// The unpierced revision has no hole side at all.
		const plain = evaluatedDefinition(journey.base, 'r1')!;
		const plainBay = memberAt(plain, `repeat:${BAY_REPEAT_ID}/member:${BAY_MEMBERS[0]}`)!;
		const plainSurface = surfaceOf(plainBay.surface!.surface);
		const plainAnswer = formSurfaceAnswer(plainSurface.mesh, plainSurface.frame);
		let plainHoles = 0;
		for (let triangle = 0; triangle < plainSurface.mesh.indices.length / 3; triangle += 1) {
			const hitAnswer = plainAnswer(triangle, [1 / 3, 1 / 3, 1 / 3], 0);
			if (hitAnswer.kind !== 'refused' && hitAnswer.orientedSide === 'hole') plainHoles += 1;
		}
		expect(plainHoles).toBe(0);
	});

	it('resizes a repeated pierced bay: all members deform, identity stays', () => {
		resetCaches();
		const transition = definitionTransition(
			{ definitionId: CABINET_DEFINITION_ID, revision: 'r3', definition: journey.sidePierced },
			{ definitionId: CABINET_DEFINITION_ID, revision: 'r4', definition: journey.bayResized },
		);
		const bays = transition.members.filter((member) => member.repeatId === BAY_REPEAT_ID);
		expect(bays).toHaveLength(3);
		for (const bay of bays) {
			expect(bay.outcome).toBe('preserved');
			expect(bay.ordinalBefore).toBe(bay.ordinalAfter);
			expect(bay.surface!.pieces.some((piece) => piece.class === 'deformation')).toBe(true);
			expect(bay.roleKeysBefore).toEqual(bay.roleKeysAfter);
		}
		// The carcase and finial keep their identity untouched.
		for (const id of [CARCASE_ID, PLINTH_ID, FINIAL_ID]) {
			const member = transition.members.find((candidate) => candidate.afterPath === `component:${id}`)!;
			expect(member.touchedRoleKeys).toEqual([]);
		}
		// The repeat relation reports no member identity change.
		expect(transition.relation.repeats[0]!.addedMemberIds).toEqual([]);
		expect(transition.relation.repeats[0]!.removedMemberIds).toEqual([]);
		expect(transition.relation.repeats[0]!.templateChanged).toBe(true);
	});

	it('reorders components: draw order is not identity', () => {
		resetCaches();
		const transition = definitionTransition(
			{ definitionId: CABINET_DEFINITION_ID, revision: 'r4', definition: journey.bayResized },
			{ definitionId: CABINET_DEFINITION_ID, revision: 'r5', definition: journey.reordered },
		);
		expect(transition.touchedMemberPaths).toEqual([]);
		expect(transition.touchedRoleKeys).toEqual([]);
		expect(transition.oldBounds).toBeNull();
		expect(transition.newBounds).toBeNull();
		for (const member of transition.members) {
			expect(member.outcome).toBe('preserved');
			expect(member.surface!.pieces.every((piece) => piece.class === 'isometry')).toBe(true);
			expect(member.frameMoved).toBe(false);
		}
		// The successor's definition order really did change.
		const beforeOrder = journey.bayResized.components.map((component) => component.id);
		const afterOrder = journey.reordered.components.map((component) => component.id);
		expect(afterOrder).not.toEqual(beforeOrder);
		expect([...afterOrder].sort()).toEqual([...beforeOrder].sort());
	});

	it('removes and reinserts a member: retirement, then a fresh birth', () => {
		resetCaches();
		const removal = definitionTransition(
			{ definitionId: CABINET_DEFINITION_ID, revision: 'r5', definition: journey.reordered },
			{ definitionId: CABINET_DEFINITION_ID, revision: 'r6', definition: journey.memberRemoved },
		);
		const retiredPath = `repeat:${BAY_REPEAT_ID}/member:${BAY_MEMBERS[2]}`;
		const retired = removal.members.find((member) => member.beforePath === retiredPath)!;
		expect(retired.outcome).toBe('retired');
		expect(retired.afterPath).toBeNull();
		// Its authored target is retired, never silently re-pointed.
		const retiredTarget: AuthoredSurfaceTarget = {
			id: 'mark-bay-3',
			scope: 'definition',
			memberPath: retiredPath,
			roleKeys: null,
			cardinality: 'singular',
		};
		const retained = retainAuthoredTargets(removal, [retiredTarget]);
		expect(retained[0]!.kind).toBe('retired');

		const reinsertion = definitionTransition(
			{ definitionId: CABINET_DEFINITION_ID, revision: 'r6', definition: journey.memberRemoved },
			{ definitionId: CABINET_DEFINITION_ID, revision: 'r7', definition: journey.memberReinserted },
		);
		const bornPath = `repeat:${BAY_REPEAT_ID}/member:${REINSERTED_BAY_ID}`;
		const born = reinsertion.members.find((member) => member.afterPath === bornPath)!;
		expect(born.outcome).toBe('created');
		expect(born.beforePath).toBeNull();
		// The removed identity never maps onto the new one, by any route.
		expect(reinsertion.toOld(bornPath, born.roleKeysAfter[0]!, [0, 0])).toBeNull();
		expect(reinsertion.members.some((member) => member.outcome === 'retired')).toBe(false);
		// The surviving bays keep their own member path and their own frame.
		for (const survivor of [BAY_MEMBERS[0], BAY_MEMBERS[1]]) {
			const member = reinsertion.members.find(
				(candidate) => candidate.afterPath === `repeat:${BAY_REPEAT_ID}/member:${survivor}`,
			)!;
			expect(member.outcome).toBe('preserved');
			expect(member.ordinalBefore).toBe(member.ordinalAfter);
			expect(member.frameMoved).toBe(false);
		}
	});

	it('copies an object independently: equal geometry, different identity', () => {
		resetCaches();
		const transition = definitionTransition(
			{ definitionId: CABINET_DEFINITION_ID, revision: 'r7', definition: journey.memberReinserted },
			{ definitionId: CABINET_COPY_DEFINITION_ID, revision: 'r-copy', definition: copy },
		);
		expect(transition.members.every((member) => member.outcome !== 'preserved')).toBe(true);
		expect(transition.preservedMemberPaths).toEqual([]);
		const beforePaths = new Set(memberPaths(journey.memberReinserted));
		const afterPaths = new Set(memberPaths(copy));
		for (const path of afterPaths) expect(beforePaths.has(path)).toBe(false);

		// Equal content in geometry, never in identity: the same digest per body.
		const original = evaluatedDefinition(journey.memberReinserted, 'r7')!;
		const duplicate = evaluatedDefinition(copy, 'r-copy')!;
		expect(original.contentKey).not.toBe(duplicate.contentKey);
		const digests = (evaluated: typeof original) =>
			evaluated.members
				.filter((member) => member.surface !== null)
				.map((member) => formMeshDigest(member.surface!.surface.mesh))
				.sort();
		expect(digests(duplicate)).toEqual(digests(original));
		// Two equal copies still have different paths.
		const copyPaths = duplicate.members.map((member) => member.path);
		expect(copyPaths.some((path) => original.members.some((member) => member.path === path))).toBe(false);
	});

	it('keeps Finish scope and mark retention explicit across the journey', () => {
		resetCaches();
		const transition = definitionTransition(
			{ definitionId: CABINET_DEFINITION_ID, revision: 'r4', definition: journey.bayResized },
			{ definitionId: CABINET_DEFINITION_ID, revision: 'r7', definition: journey.memberReinserted },
		);
		const bayPath = `repeat:${BAY_REPEAT_ID}/member:${BAY_MEMBERS[0]}`;
		const targets: AuthoredSurfaceTarget[] = [
			{
				id: 'finish-bays-definition',
				scope: 'definition',
				memberPath: bayPath,
				roleKeys: null,
				cardinality: 'set-valued',
			},
			{
				id: 'finish-carcase-local',
				scope: 'occurrence',
				occurrenceId: CABINET_TWIN_ID,
				memberPath: `component:${CARCASE_ID}`,
				roleKeys: ['cap:top'],
				cardinality: 'singular',
			},
			{
				id: 'mark-carcase-role',
				scope: 'definition',
				memberPath: `component:${CARCASE_ID}`,
				roleKeys: ['side:0:11'],
				cardinality: 'singular',
			},
			{
				id: 'mark-missing-role',
				scope: 'definition',
				memberPath: `component:${CARCASE_ID}`,
				roleKeys: ['side:0:999'],
				cardinality: 'singular',
			},
		];
		const retained = retainAuthoredTargets(transition, targets);
		// A group assignment covers every surviving bay, including the new member.
		const group = retained[0]!;
		expect(group.kind === 'retargeted' || group.kind === 'kept').toBe(true);
		if (group.kind === 'retargeted') {
			expect(group.toPaths).toContain(`repeat:${BAY_REPEAT_ID}/member:${REINSERTED_BAY_ID}`);
		}
		// A named role survives; a role that does not exist is unresolved, not dropped.
		expect(retained[2]!.kind).toBe('kept');
		expect(retained[3]).toEqual({
			kind: 'unresolved',
			id: 'mark-missing-role',
			memberPath: `component:${CARCASE_ID}`,
			reason: 'role-missing',
		});

		// Scope: a definition target reaches both occurrences of the pin; an
		// occurrence target splits only its own product key.
		const occurrences = [
			{ rootId: CABINET_ROOT_ID, definitionId: CABINET_DEFINITION_ID, revision: 'r7', contentKey: 'k' },
			{ rootId: CABINET_TWIN_ID, definitionId: CABINET_DEFINITION_ID, revision: 'r7', contentKey: 'k' },
			{ rootId: CABINET_COPY_ROOT_ID, definitionId: CABINET_COPY_DEFINITION_ID, revision: 'c', contentKey: 'c' },
		];
		const definitionReach = authoredTargetReach(targets[0]!, occurrences, CABINET_DEFINITION_ID);
		expect(definitionReach.occurrenceIds).toEqual([CABINET_ROOT_ID, CABINET_TWIN_ID]);
		expect(definitionReach.splitsOccurrenceKey).toBe(false);
		const occurrenceReach = authoredTargetReach(targets[1]!, occurrences, CABINET_DEFINITION_ID);
		expect(occurrenceReach.occurrenceIds).toEqual([CABINET_TWIN_ID]);
		expect(occurrenceReach.splitsOccurrenceKey).toBe(true);
	});

	it('pays for one body per distinct definition, not per occurrence', () => {
		const occurrences = 24;
		const roots = Array.from({ length: occurrences }, (_unused, index) => `root-${index}`);
		const scene: RuntimeScene = {
			objectDefinitions: new Map(roots.map((root) => [root, journey.memberReinserted])),
			textures: [],
			materials: [],
			entities: roots.map((root, index) =>
				cabinetRoot(root, CABINET_DEFINITION_ID, 'r7', [index * 2, 0, 0]),
			),
		} as unknown as RuntimeScene;

		resetCaches();
		// Cold: the first occurrence pays for every distinct leaf body.
		const coldStart = performance.now();
		const cold = sceneDrawSubjects(scene);
		const firstDefinition = evaluatedDefinition(journey.memberReinserted, 'r7')!;
		for (const member of firstDefinition.members) {
			if (member.surface !== null) sharedAcceleration(member.surface.surface);
		}
		const coldMs = performance.now() - coldStart;
		const coldStats = { ...definitionGeometryStats(), ...definitionEvaluationStats() };

		// Warm: every further occurrence is a draw-subject expansion over shared
		// geometry. The work counters must not move.
		resetCaches();
		sceneDrawSubjects(scene);
		evaluatedDefinition(journey.memberReinserted, 'r7');
		const warmStart = performance.now();
		const warm = sceneDrawSubjects(scene);
		const warmDefinition = evaluatedDefinition(journey.memberReinserted, 'r7')!;
		for (const member of warmDefinition.members) {
			if (member.surface !== null) sharedAcceleration(member.surface.surface);
		}
		const warmMs = performance.now() - warmStart;
		const warmStats = { ...definitionGeometryStats(), ...definitionEvaluationStats() };

		expect(cold).toHaveLength(occurrences * 6);
		expect(warm).toHaveLength(occurrences * 6);
		// 24 occurrences evaluate the definition once and its bodies once; the
		// other 23 expansions are reuse.
		expect(coldStats.evaluated).toBe(1);
		expect(warmStats.evaluated).toBe(1);
		expect(warmStats.reused).toBeGreaterThanOrEqual(occurrences - 1);
		expect(warmStats.surfacesEvaluated).toBe(coldStats.surfacesEvaluated);
		expect(warmStats.accelerationsBuilt).toBe(coldStats.accelerationsBuilt);

		// A representative trace cost: one packed primitive per occurrence, then
		// 2000 hits resolved across all of them.
		const shared = sharedAcceleration(firstDefinition.members.find((member) => member.surface !== null)!.surface!.surface)!;
		const traced = warm.slice(0, occurrences).map((subject, index) => {
			const member = warmDefinition.members[index % warmDefinition.members.length]!;
			const { mesh, frame } = surfaceOf(member.surface!.surface);
			const occurrence = traceOccurrenceOf(shared, {
				instancePath: `${subject.component!.rootId}/${member.path}`,
				meshRevision: 'r7',
				evaluator: formEvaluatorOf(mesh),
				matrixWorld: translation(index, 0, 0) as never,
				evaluate: formSurfaceAnswer(mesh, frame),
			});
			if ('kind' in occurrence) throw new Error('occurrence refused');
			return occurrence;
		});
		const hits = 2000;
		const traceStart = performance.now();
		let resolved = 0;
		for (let index = 0; index < hits; index += 1) {
			const occurrence = traced[index % traced.length]!;
			const hit = resolveTraceHit([occurrence], {
				objectIndex: 0,
				slot: index % occurrence.slotOrder.length,
				barycentric: [0.2, 0.3, 0.5],
			});
			if (!('kind' in hit)) resolved += 1;
		}
		const traceMs = performance.now() - traceStart;
		expect(resolved).toBe(hits);

		console.log(
			`[s2] occurrences=${occurrences} cold=${coldMs.toFixed(2)}ms warm=${warmMs.toFixed(2)}ms ` +
				`coldEval=${coldStats.evaluated} warmEval=${warmStats.evaluated} ` +
				`warmReuse=${warmStats.reused} ` +
				`surfaces=${coldStats.surfacesEvaluated} accel=${coldStats.accelerationsBuilt} ` +
				`reuse=${coldStats.surfacesReused}->${warmStats.surfacesReused} ` +
				`trace=${(traceMs / hits * 1000).toFixed(1)}us/hit`,
		);
	});

	it('reopens the Cabinet source with no generated frame serialized', async () => {
		resetCaches();
		const definition = journey.memberReinserted;
		const envelope = await createProjectEnvelope({
			id: 's2-cabinet',
			name: 'S2 cabinet',
			acceptedRevision: { projectId: 's2-cabinet', revisionId: 'rev-0' },
			dependencyLock: {
				formatVersion: 1,
				entries: [
					{
						domain: 'resource:object-definition',
						subjectKind: 'resource',
						subjectId: CABINET_DEFINITION_ID,
						instancePath: [],
						contentRevision: 'r7',
						requiredCapabilities: [{ id: 'scene.object-definition', version: '1' }],
						pin: null,
					},
					{
						domain: 'resource:object-definition',
						subjectKind: 'resource',
						subjectId: CABINET_COPY_DEFINITION_ID,
						instancePath: [],
						contentRevision: 'r-copy',
						requiredCapabilities: [{ id: 'scene.object-definition', version: '1' }],
						pin: null,
					},
				],
			},
			layout: { unitId: 'layout', data: createEmptyWallFirstLayoutDocument() },
			scene: {
				unitId: 'scene',
				data: {
					formatVersion: SCENE_UNIT_FORMAT_VERSION,
					textures: [],
					materials: [],
					entities: [
						cabinetRoot(CABINET_ROOT_ID, CABINET_DEFINITION_ID, 'r7', [0, 0, 0]),
						cabinetRoot(CABINET_TWIN_ID, CABINET_DEFINITION_ID, 'r7', [3, 0, 0]),
						cabinetRoot(CABINET_COPY_ROOT_ID, CABINET_COPY_DEFINITION_ID, 'r-copy', [6, 0, 0]),
					] as unknown as SceneEntity[],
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
				data: {
					formatVersion: RESOURCE_UNIT_FORMAT_VERSION,
					resources: [
						{
							kind: 'object-definition',
							id: CABINET_DEFINITION_ID,
							contentRevision: 'r7',
							pin: null,
							unresolved: null,
							objectDefinition: definition,
						},
						{
							kind: 'object-definition',
							id: CABINET_COPY_DEFINITION_ID,
							contentRevision: 'r-copy',
							pin: null,
							unresolved: null,
							objectDefinition: copy,
						},
					],
				},
			},
		});

		const bytes = serializeProjectEnvelope(envelope);
		// No generated frame, chart table, acceleration or correspondence state
		// enters the saved source.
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
		const reopenedKey = evaluatedDefinitionOf(reopenedDefinition);
		expect(reopenedKey).not.toBeNull();

		// The reopened source rebuilds the very same relation and the same map.
		const beforeSave = definitionTransition(
			{ definitionId: CABINET_DEFINITION_ID, revision: 'r4', definition: journey.bayResized },
			{ definitionId: CABINET_DEFINITION_ID, revision: 'r7', definition },
		);
		const afterReopen = definitionTransition(
			{ definitionId: CABINET_DEFINITION_ID, revision: 'r4', definition: journey.bayResized },
			{ definitionId: CABINET_DEFINITION_ID, revision: 'r7', definition: reopenedDefinition },
		);
		const project = (transition: typeof beforeSave) =>
			JSON.stringify({
				from: transition.from,
				to: transition.to,
				members: transition.members.map((member) => ({
					path: member.path,
					outcome: member.outcome,
					frames: [member.ordinalBefore, member.ordinalAfter, member.frameMoved],
					roles: [member.roleKeysBefore, member.roleKeysAfter],
					touched: member.touchedRoleKeys,
					pieces: member.surface?.pieces.map((piece) => [piece.roleKey, piece.class, piece.mapEligible]) ?? null,
				})),
				touched: transition.touchedRoleKeys,
			});
		expect(project(afterReopen)).toBe(project(beforeSave));
		// The reopened definition evaluates to the same geometry.
		expect(evaluatedDefinition(reopenedDefinition, 'r7')!.contentKey).toBe(
			evaluatedDefinition(definition, 'r7')!.contentKey,
		);
	});
});
