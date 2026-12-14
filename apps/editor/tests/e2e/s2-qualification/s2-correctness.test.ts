/**
 * S2 · correctness witnesses for the five review findings.
 *
 * These are the adversarial cases a later refactor must not undo:
 *
 * - a revision is the caller's identity, never a property of the content cache;
 * - a mark on the seam keeps its point under an unchanged revision;
 * - an explicit make-independent replacement maps the old member to the new one;
 * - an inexact replacement witness is refused, not half-applied;
 * - a tree is reused only when its exact position and index values agree;
 * - two identical bays trade draw order without trading identity.
 */
import { BufferAttribute, BufferGeometry } from 'three';
import { formSurfacePoint, REVOLVE_ANGLE_PERIOD } from '@portfolio/geometry-core';
import {
	evaluateObjectDefinition,
	type ObjectDefinition,
} from '@portfolio/project-model/scene-planning';
import {
	accelerationClaimOf,
	accelerationCoverageKey,
	OpticalAccelerationStore,
	opticalAccelerationOf,
} from '$lib/render/optics/acceleration';
import { ownedTracePrimitive } from '$lib/render/correspondence/trace-primitive';
import {
	definitionSurfaceHit,
	definitionOccurrencePath,
} from '$lib/render/correspondence/definition-hit';
import {
	definitionTransition,
	retainAuthoredTargets,
} from '$lib/render/correspondence/definition-correspondence';
import { resolveAuthoredMemberTargets } from '@portfolio/project-model/scene-planning';
import {
	evaluatedDefinition,
	memberAt,
	memberFrame,
	resetDefinitionGeometryCaches,
} from '$lib/render/definition-geometry';
import { describe, expect, it } from 'vitest';
import { BAY_REPEAT_ID, FINIAL_ID, cabinetJourney } from './cabinet';

const REVISION = 'rev-base';

function revisionPair() {
	const { base } = cabinetJourney();
	resetDefinitionGeometryCaches();
	const before = evaluatedDefinition(base, 'r1')!;
	const current = evaluatedDefinition(structuredClone(base) as ObjectDefinition, 'r3')!;
	return { base, before, current };
}

/** A non-pole, non-seam triangle of the finial, with a safe interior point. */
function safeFinialTriangle() {
	const { base } = cabinetJourney();
	const evaluated = evaluatedDefinition(base, REVISION)!;
	const finial = memberAt(evaluated, `component:${FINIAL_ID}`)!;
	for (let triangle = 0; triangle < finial.surface!.charts!.length; triangle += 1) {
		const chart = finial.surface!.charts![triangle]!;
		if (chart.atPole?.some(Boolean) || !chart.seamCrossing) continue;
		const point = formSurfacePoint(
			finial.surface!.surface.mesh,
			memberFrame(finial.surface!.surface),
			triangle,
			[1 / 3, 1 / 3, 1 / 3],
		);
		if (!('kind' in point)) return { triangle, point };
	}
	throw new Error('no safe finial triangle');
}

describe('S2 · review correctness witnesses', () => {
	it('keeps the accepted revision with the call, not with the content cache', () => {
		const { before, current } = revisionPair();
		expect(before.revision).toBe('r1');
		expect(current.revision).toBe('r3');
		expect(current).not.toBe(before);
		expect(current.contentKey).toBe(before.contentKey);
		expect(current.members).toBe(before.members);
		// An unversioned read does not poison a later revision.
		const { base } = cabinetJourney();
		expect(evaluatedDefinition(structuredClone(base) as ObjectDefinition)!.revision).toBeUndefined();
		expect(
			evaluatedDefinition(structuredClone(base) as ObjectDefinition, 'r9')!.revision,
		).toBe('r9');
	});

	it('accepts the current capture and refuses the stale one under one content', () => {
		const { base, current } = revisionPair();
		const path = definitionOccurrencePath('cabinet-a', FINIAL_ID, [0, 0]);
		const { triangle } = safeFinialTriangle();
		const read = (revision: string) =>
			definitionSurfaceHit({
				instancePath: path,
				meshRevision: 'mesh-k',
				sourceTriangle: triangle,
				barycentric: [1 / 3, 1 / 3, 1 / 3],
				worldPosition: [0, 0, 0],
				windingParity: 1,
				evaluated: current,
				binding: {
					instancePath: path,
					memberId: FINIAL_ID,
					meshRevision: 'mesh-k',
					revision,
					contentKey: current.contentKey,
				},
			});
		const fresh = read('r3');
		const stale = read('r1');
		expect('kind' in fresh).toBe(false);
		expect('kind' in stale && stale.code).toBe('stale-revision');
		// The stale capture was made from equal content but an older revision.
		expect(current.contentKey).toBe(evaluatedDefinition(base, 'r1')!.contentKey);
	});

	it('keeps an anchored mark on the seam under an unchanged revision', () => {
		const { base } = cabinetJourney();
		const evaluated = evaluatedDefinition(base, REVISION)!;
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
		const transition = definitionTransition(
			{ definitionId: 'd', revision: 'r1', definition: base },
			{ definitionId: 'd', revision: 'r2', definition: structuredClone(base) as ObjectDefinition },
		);
		const [outcome] = retainAuthoredTargets(transition, [
			{
				id: 'mark-seam',
				scope: 'definition',
				memberPath: `component:${FINIAL_ID}`,
				roleKeys: [anchor!.roleKey],
				cardinality: 'singular',
				anchor: { roleKey: anchor!.roleKey, intrinsic: anchor!.intrinsic },
			},
		]);
		expect(outcome!.kind).toBe('kept');
		const kept = outcome!.kind === 'kept' ? outcome!.anchor : undefined;
		expect(kept).toBeDefined();
		const angular = Math.abs(kept!.intrinsic[1] - anchor!.intrinsic[1]);
		const wrapped = angular - Math.round(angular / REVOLVE_ANGLE_PERIOD) * REVOLVE_ANGLE_PERIOD;
		expect(Math.abs(wrapped)).toBeLessThan(1e-9);
	});

	it('maps an explicit make-independent replacement to its new member', () => {
		const { base } = cabinetJourney();
		const evaluated = evaluateObjectDefinition(base);
		if (evaluated.kind !== 'evaluated') throw new Error('eval');
		const repeat = base.repeats![0]!;
		const fromId = repeat.members[1]!.id;
		const part = evaluated.parts.find((entry) => entry.id === fromId)!;
		const after: ObjectDefinition = {
			...base,
			components: [...base.components, { ...part.component, id: 'part-indep', name: 'Independent bay' }],
			repeats: [
				{ ...repeat, members: repeat.members.map((member) => (member.id === fromId ? { ...member, suppressed: true } : member)) },
			],
		};
		const transition = definitionTransition(
			{ definitionId: 'd', revision: 'r1', definition: base },
			{ definitionId: 'd', revision: 'r2', definition: after },
			{ replacements: [{ fromMemberId: fromId, toMemberId: 'part-indep' }] },
		);
		const entry = transition.relation.members.find((member) => member.memberId === fromId)!;
		expect(entry.outcome).toBe('replaced');
		expect(entry.replacedByMemberId).toBe('part-indep');
		const before = evaluatedDefinition(base, 'r1')!;
		const fromPath = `repeat:${BAY_REPEAT_ID}/member:${fromId}`;
		const member = memberAt(before, fromPath)!;
		const surface = member.surface!.surface;
		const point = formSurfacePoint(surface.mesh, memberFrame(surface), 0, [1 / 3, 1 / 3, 1 / 3]);
		if ('kind' in point) throw new Error(point.code);
		const mapped = transition.toNew(fromPath, point.roleKey, point.intrinsic);
		expect(mapped).not.toBeNull();
		expect(mapped!.memberPath).toBe('component:part-indep');
		// The successor's own created entry must not shadow the replacement, so
		// the round trip returns the predecessor, not null.
		const back = transition.toOld(mapped!.memberPath, mapped!.roleKey, mapped!.intrinsic);
		expect(back).not.toBeNull();
		expect(back!.memberPath).toBe(fromPath);
		const [outcome] = retainAuthoredTargets(transition, [
			{
				id: 'mark-indep',
				scope: 'definition',
				memberPath: fromPath,
				roleKeys: [point.roleKey],
				cardinality: 'singular',
				anchor: { roleKey: point.roleKey, intrinsic: point.intrinsic },
			},
		]);
		expect(['kept', 'retargeted']).toContain(outcome!.kind);
	});

	it('refuses an inexact replacement witness instead of applying half of it', () => {
		const { base } = cabinetJourney();
		const repeat = base.repeats![0]!;
		const [a, b] = [repeat.members[0]!.id, repeat.members[1]!.id];
		const after: ObjectDefinition = {
			...base,
			components: [...base.components, { ...base.components[0]!, id: 'part-x' }],
		};
		const relation = definitionTransition(
			{ definitionId: 'd', revision: 'r1', definition: base },
			{ definitionId: 'd', revision: 'r2', definition: after },
			{
				replacements: [
					{ fromMemberId: a, toMemberId: 'part-x' },
					{ fromMemberId: b, toMemberId: 'part-x' },
				],
			},
		).relation;
		const replaced = relation.members.filter((member) => member.outcome === 'replaced');
		expect(replaced).toHaveLength(0);
		// Both predecessors are still drawn after the pair, so neither is a
		// suppression; the successor is created. Each target keeps its own member
		// and never collapses onto the member both witnesses named.
		const targets = [a, b].map((id) => ({ path: `repeat:${BAY_REPEAT_ID}/member:${id}`, cardinality: 'singular' as const }));
		const resolutions = resolveAuthoredMemberTargets(relation, targets);
		for (const [index, resolution] of resolutions.entries()) {
			expect(resolution.kind).toBe('resolved');
			if (resolution.kind === 'resolved') {
				expect(resolution.successors).toEqual([targets[index]!.path]);
			}
		}
		const transition = definitionTransition(
			{ definitionId: 'd', revision: 'r1', definition: base },
			{ definitionId: 'd', revision: 'r2', definition: after },
			{
				replacements: [
					{ fromMemberId: a, toMemberId: 'part-x' },
					{ fromMemberId: b, toMemberId: 'part-x' },
				],
			},
		);
		const outcomes = retainAuthoredTargets(
			transition,
			targets.map((target, index) => ({
				id: `mark-${index}`,
				scope: 'definition' as const,
				memberPath: target.path,
				roleKeys: null,
				cardinality: target.cardinality,
			})),
		);
		expect(outcomes.every((outcome) => outcome.kind !== 'kept' || outcome.memberPath !== 'component:part-x')).toBe(true);
	});

	it('refuses a one-to-many replacement instead of keeping the first record', () => {
		const { base } = cabinetJourney();
		const evaluated = evaluateObjectDefinition(base);
		if (evaluated.kind !== 'evaluated') throw new Error('eval');
		const repeat = base.repeats![0]!;
		const fromId = repeat.members[1]!.id;
		const part = evaluated.parts.find((entry) => entry.id === fromId)!;
		const after: ObjectDefinition = {
			...base,
			components: [
				...base.components,
				{ ...part.component, id: 'part-a', name: 'Bay A' },
				{ ...part.component, id: 'part-b', name: 'Bay B' },
			],
			repeats: [
				{ ...repeat, members: repeat.members.map((member) => (member.id === fromId ? { ...member, suppressed: true } : member)) },
			],
		};
		const transition = definitionTransition(
			{ definitionId: 'd', revision: 'r1', definition: base },
			{ definitionId: 'd', revision: 'r2', definition: after },
			{
				replacements: [
					{ fromMemberId: fromId, toMemberId: 'part-a' },
					{ fromMemberId: fromId, toMemberId: 'part-b' },
				],
			},
		);
		expect(transition.relation.ignoredReplacements).toEqual([
			{ fromMemberId: fromId, toMemberId: 'part-a', reason: 'duplicate-predecessor' },
			{ fromMemberId: fromId, toMemberId: 'part-b', reason: 'duplicate-predecessor' },
		]);
		expect(transition.relation.members.some((member) => member.outcome === 'replaced')).toBe(false);
		const fromPath = `repeat:${BAY_REPEAT_ID}/member:${fromId}`;
		const before = evaluatedDefinition(base, 'r1')!;
		const member = memberAt(before, fromPath)!;
		const surface = member.surface!.surface;
		const point = formSurfacePoint(surface.mesh, memberFrame(surface), 0, [1 / 3, 1 / 3, 1 / 3]);
		if ('kind' in point) throw new Error(point.code);
		expect(transition.toNew(fromPath, point.roleKey, point.intrinsic)).toBeNull();
	});

	it('refuses a many-to-one replacement in either record order', () => {
		const { base } = cabinetJourney();
		const evaluated = evaluateObjectDefinition(base);
		if (evaluated.kind !== 'evaluated') throw new Error('eval');
		const repeat = base.repeats![0]!;
		const [firstId, secondId] = [repeat.members[0]!.id, repeat.members[1]!.id];
		const part = evaluated.parts.find((entry) => entry.id === firstId)!;
		const after: ObjectDefinition = {
			...base,
			components: [...base.components, { ...part.component, id: 'part-shared', name: 'Shared' }],
			repeats: [
				{
					...repeat,
					members: repeat.members.map((member) => ({ ...member, suppressed: true })),
				},
			],
		};
		const transitionFor = (
			records: readonly { fromMemberId: string; toMemberId: string }[],
		) =>
			definitionTransition(
				{ definitionId: 'd', revision: 'r1', definition: base },
				{ definitionId: 'd', revision: 'r2', definition: after },
				{ replacements: records },
			);
		const forward = transitionFor([
			{ fromMemberId: firstId, toMemberId: 'part-shared' },
			{ fromMemberId: secondId, toMemberId: 'part-shared' },
		]);
		const reversed = transitionFor([
			{ fromMemberId: secondId, toMemberId: 'part-shared' },
			{ fromMemberId: firstId, toMemberId: 'part-shared' },
		]);
		const claimantIds = new Set([firstId, secondId]);
		for (const transition of [forward, reversed]) {
			// Both claims are otherwise valid, so both are refused, not just the
			// second one to arrive.
			expect(transition.relation.ignoredReplacements).toHaveLength(2);
			for (const ignored of transition.relation.ignoredReplacements) {
				expect(ignored.toMemberId).toBe('part-shared');
				expect(ignored.reason).toBe('successor-claimed');
				expect(claimantIds.has(ignored.fromMemberId)).toBe(true);
			}
			expect(
				new Set(transition.relation.ignoredReplacements.map((entry) => entry.fromMemberId)),
			).toEqual(claimantIds);
			expect(transition.relation.members.some((member) => member.outcome === 'replaced')).toBe(
				false,
			);
		}
		const outcomesOf = (transition: typeof forward) =>
			new Map(transition.relation.members.map((member) => [member.memberId, member.outcome]));
		expect(outcomesOf(reversed)).toEqual(outcomesOf(forward));
		expect(reversed.relation.touchedMemberPaths).toEqual(forward.relation.touchedMemberPaths);
		expect(reversed.relation.preservedMemberPaths).toEqual(forward.relation.preservedMemberPaths);
		const createdPath = 'component:part-shared';
		expect(forward.relation.preservedMemberPaths.concat(forward.relation.touchedMemberPaths)).toContain(
			createdPath,
		);

		// A single claimant is still a valid one-to-one replacement.
		const alone = transitionFor([{ fromMemberId: firstId, toMemberId: 'part-shared' }]);
		expect(alone.relation.ignoredReplacements).toEqual([]);
		expect(
			alone.relation.members.find((member) => member.memberId === firstId)?.outcome,
		).toBe('replaced');
	});

	it('serves a tree only when the exact position and index values agree', () => {
		const primitiveOf = (positions: Float32Array, index: Uint32Array) => {
			const primitive = ownedTracePrimitive(index, [
				{ start: 0, count: index.length, materialIndex: 0, groupIndex: 0 },
			]);
			const geometry = new BufferGeometry();
			geometry.setAttribute('position', new BufferAttribute(positions, 3));
			geometry.setIndex(new BufferAttribute(primitive.indices, 1));
			return { primitive, geometry };
		};
		const store = new OpticalAccelerationStore();
		const a = primitiveOf(
			new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
			new Uint32Array([0, 1, 2]),
		);
		const b = primitiveOf(
			new Float32Array([5, 5, 5, 6, 5, 5, 5, 6, 5]),
			new Uint32Array([0, 1, 2]),
		);
		const positionsOf = (entry: typeof a) =>
			entry.geometry.getAttribute('position').array as Float32Array;
		const claimA = accelerationClaimOf(
			{ positions: positionsOf(a), index: a.primitive.indices, ranges: a.primitive.ranges },
			a.primitive,
		);
		const claimB = accelerationClaimOf(
			{ positions: positionsOf(b), index: b.primitive.indices, ranges: b.primitive.ranges },
			b.primitive,
		);
		const tree = store.intern(() => opticalAccelerationOf(a.geometry, a.primitive, claimA), claimA);
		// Force the fingerprint's string but keep B's own values: no aliasing.
		const collided = { ...claimA, positions: claimB.positions, index: claimB.index };
		const served = store.intern(() => opticalAccelerationOf(b.geometry, b.primitive, collided), collided);
		expect(served).not.toBe(tree);
		expect(served.geometry.getAttribute('position').array[0]).toBe(5);
		expect(store.stats().builds).toBe(2);

		// Every typed array is hashed over its real bytes; a plain array is refused.
		const ranges = [{ start: 0, count: 3, materialIndex: 0, groupIndex: 0 }];
		const f64 = (value: number) =>
			accelerationCoverageKey({
				positions: new Float64Array([value, 0, 0, 1, 0, 0, 0, 1, 0]),
				index: new Uint16Array([0, 1, 2]),
				ranges,
			});
		expect(f64(0.1)).not.toBe(f64(0.9));
		expect(
			accelerationCoverageKey({
				positions: new Uint16Array([256, 1, 2, 3, 4, 5, 6, 7, 8]),
				index: new Uint16Array([0, 1, 2]),
				ranges,
			}),
		).not.toBe(
			accelerationCoverageKey({
				positions: new Uint16Array([0, 1, 2, 3, 4, 5, 6, 7, 8]),
				index: new Uint16Array([0, 1, 2]),
				ranges,
			}),
		);
		expect(() =>
			accelerationCoverageKey({ positions: [0, 1, 2], index: null, ranges }),
		).toThrow();
	});

	it('trades draw order between two identical bays without trading identity', () => {
		const { base } = cabinetJourney();
		const repeat = base.repeats![0]!;
		const first = repeat.members[0]!;
		const second = repeat.members[1]!;
		const reordered: ObjectDefinition = {
			...base,
			repeats: [
				{
					...repeat,
					members: [second, first, ...repeat.members.slice(2)],
				},
			],
		};
		const transition = definitionTransition(
			{ definitionId: 'd', revision: 'r1', definition: base },
			{ definitionId: 'd', revision: 'r2', definition: reordered },
		);
		for (const member of [first, second]) {
			const entry = transition.members.find((candidate) => candidate.memberId === member.id)!;
			expect(entry.outcome).toBe('preserved');
			expect(entry.ordinalBefore).not.toBe(entry.ordinalAfter);
			expect(entry.path).toBe(`repeat:${BAY_REPEAT_ID}/member:${member.id}`);
		}
		const before = evaluatedDefinition(base, 'r1')!;
		const path = `repeat:${BAY_REPEAT_ID}/member:${first.id}`;
		const member = memberAt(before, path)!;
		const chart = member.surface!.charts![0]!;
		const mapped = transition.toNew(path, chart.roleKey, chart.intrinsic[0]);
		expect(mapped?.memberPath).toBe(path);
	});
});
