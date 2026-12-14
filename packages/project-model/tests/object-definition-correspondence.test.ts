import { describe, expect, it } from 'vitest';
import {
	OBJECT_DEFINITION_CORRESPONDENCE_VERSION,
	objectDefinitionContentKey,
	objectDefinitionRevisionRelation,
	objectMemberUses,
	remapObjectDefinition,
	resolveAuthoredMemberTargets,
	type ObjectComponent,
	type ObjectDefinition,
	type ObjectLinearRepeat,
} from '@portfolio/project-model/scene-planning';
import type { SceneFormSource } from '@portfolio/project-model/scene';

function boxForm(width: number, height: number, depth: number, nextKey = 5): SceneFormSource {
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
		nextKey,
	};
}

function makePart(
	id: string,
	position: [number, number, number],
	size: [number, number, number] = [0.4, 0.6, 0.4],
): ObjectComponent {
	return {
		id,
		name: id,
		position,
		rotation: [0, 0, 0],
		leaf: {
			kind: 'form',
			form: boxForm(size[0], size[1], size[2]),
			materialId: 'wood-walnut',
			castShadow: true,
			receiveShadow: true,
		},
	};
}

const TEMPLATE_LEAF = makePart('template-source', [0, 0, 0]).leaf;

function makeRepeat(
	id: string,
	members: readonly (readonly [string, boolean])[],
	options?: {
		readonly axis?: 'x' | 'y' | 'z';
		readonly spacing?: number;
		readonly origin?: [number, number, number];
		readonly rotation?: [number, number, number];
		readonly leaf?: ObjectComponent['leaf'];
	},
): ObjectLinearRepeat {
	return {
		id,
		name: id,
		template: {
			rotation: options?.rotation ?? [0, 0.2, 0],
			leaf: options?.leaf ?? TEMPLATE_LEAF,
		},
		origin: options?.origin ?? [0.2, 0.1, 0],
		axis: options?.axis ?? 'x',
		spacing: options?.spacing ?? 0.5,
		members: members.map(([memberId, suppressed]) => ({ id: memberId, suppressed })),
	};
}

function defined(definition: ObjectDefinition): ObjectDefinition {
	return definition;
}

describe('object definition revision relation', () => {
	it('keeps identity by member id when the components array is reordered', () => {
		const before = defined({
			components: [
				makePart('alpha', [0, 0, 0]),
				makePart('beta', [1, 0, 0]),
				makePart('gamma', [2, 0, 0]),
			],
		});
		const after = defined({
			components: [
				makePart('gamma', [2, 0, 0]),
				makePart('alpha', [0, 0, 0]),
				makePart('beta', [1, 0, 0]),
			],
		});
		const relation = objectDefinitionRevisionRelation(before, after);
		// Presentation order follows the predecessor, not the moved array slot.
		expect(relation.members.map((member) => member.memberId)).toEqual([
			'alpha',
			'beta',
			'gamma',
		]);
		expect(relation.members.every((member) => member.outcome === 'preserved')).toBe(true);
		expect(relation.members.every((member) => !member.frameChanged)).toBe(true);
		expect(relation.preservedMemberPaths).toEqual([
			'component:alpha',
			'component:beta',
			'component:gamma',
		]);
		expect(relation.touchedMemberPaths).toEqual([]);
	});

	it('reports a shape change on one part and preserves the rest', () => {
		const before = defined({
			components: [makePart('alpha', [0, 0, 0]), makePart('beta', [1, 0, 0])],
		});
		const after = defined({
			components: [makePart('alpha', [0, 0, 0]), makePart('beta', [1, 0, 0], [0.6, 0.6, 0.4])],
		});
		const relation = objectDefinitionRevisionRelation(before, after);
		const beta = relation.members.find((member) => member.memberId === 'beta')!;
		const alpha = relation.members.find((member) => member.memberId === 'alpha')!;
		// Identity survives an edit; the shape is what changed.
		expect(beta.outcome).toBe('preserved');
		expect(beta.shapeChanged).toBe(true);
		expect(beta.frameChanged).toBe(false);
		expect(alpha.shapeChanged).toBe(false);
		expect(relation.preservedMemberPaths).toEqual(['component:alpha']);
		expect(relation.touchedMemberPaths).toEqual(['component:beta']);
	});

	it('reports a repeat count increase as created and a decrease as retired', () => {
		const two = defined({
			components: [],
			repeats: [makeRepeat('bays', [['bay-1', false], ['bay-2', false]])],
		});
		const three = defined({
			components: [],
			repeats: [makeRepeat('bays', [['bay-1', false], ['bay-2', false], ['bay-3', false]])],
		});
		const grown = objectDefinitionRevisionRelation(two, three);
		expect(grown.members.find((member) => member.memberId === 'bay-3')!.outcome).toBe('created');
		expect(grown.members.find((member) => member.memberId === 'bay-1')!.outcome).toBe('preserved');
		expect(grown.repeats[0]!.addedMemberIds).toEqual(['bay-3']);
		expect(grown.repeats[0]!.removedMemberIds).toEqual([]);

		const shrunk = objectDefinitionRevisionRelation(three, two);
		expect(shrunk.members.find((member) => member.memberId === 'bay-3')!.outcome).toBe('retired');
		expect(shrunk.members.find((member) => member.memberId === 'bay-2')!.outcome).toBe('preserved');
		expect(shrunk.repeats[0]!.removedMemberIds).toEqual(['bay-3']);
		expect(shrunk.repeats[0]!.addedMemberIds).toEqual([]);
		// A retired target is retired, never re-pointed at a survivor.
		expect(
			resolveAuthoredMemberTargets(shrunk, [
				{ path: 'repeat:bays/member:bay-3', cardinality: 'singular' },
			]),
		).toEqual([{ kind: 'retired', path: 'repeat:bays/member:bay-3' }]);
	});

	it('keeps a suppressed member dormant and restores it with the same identity', () => {
		const drawn = defined({
			components: [],
			repeats: [makeRepeat('bays', [['bay-1', false], ['bay-2', false]])],
		});
		const hidden = defined({
			components: [],
			repeats: [makeRepeat('bays', [['bay-1', false], ['bay-2', true]])],
		});
		const suppressed = objectDefinitionRevisionRelation(drawn, hidden);
		const bay2 = suppressed.members.find((member) => member.memberId === 'bay-2')!;
		expect(bay2.outcome).toBe('suppressed');
		expect(bay2.after!.suppressed).toBe(true);
		expect(suppressed.touchedMemberPaths).toEqual(['repeat:bays/member:bay-2']);
		expect(
			resolveAuthoredMemberTargets(suppressed, [
				{ path: 'repeat:bays/member:bay-2', cardinality: 'singular' },
			]),
		).toEqual([{ kind: 'dormant', path: 'repeat:bays/member:bay-2' }]);

		const restored = objectDefinitionRevisionRelation(hidden, drawn);
		const back = restored.members.find((member) => member.memberId === 'bay-2')!;
		expect(back.outcome).toBe('restored');
		// A drawn-state change touches the member even though its identity survives.
		expect(restored.preservedMemberPaths).toEqual(['repeat:bays/member:bay-1']);
		expect(restored.touchedMemberPaths).toEqual(['repeat:bays/member:bay-2']);
		expect(
			resolveAuthoredMemberTargets(restored, [
				{ path: 'repeat:bays/member:bay-2', cardinality: 'singular' },
			]),
		).toEqual([
			{
				kind: 'resolved',
				path: 'repeat:bays/member:bay-2',
				successors: ['repeat:bays/member:bay-2'],
			},
		]);
	});

	it('records an explicit replacement only when the owner supplies it', () => {
		const before = defined({
			components: [],
			repeats: [makeRepeat('bays', [['bay-1', false], ['bay-2', false]])],
		});
		// T5's make-repeat-member-independent: a fresh literal part carries the
		// evaluated member forward (same frame, same leaf) and the source record
		// stays suppressed.
		const independent: ObjectComponent = {
			...makePart('bay-1-part', [0.2, 0.1, 0]),
			rotation: [0, 0.2, 0],
		};
		const after = defined({
			components: [independent],
			repeats: [makeRepeat('bays', [['bay-1', true], ['bay-2', false]])],
		});

		const pairOnly = objectDefinitionRevisionRelation(before, after);
		expect(pairOnly.members.find((member) => member.memberId === 'bay-1')!.outcome).toBe(
			'suppressed',
		);
		expect(pairOnly.members.find((member) => member.memberId === 'bay-1-part')!.outcome).toBe(
			'created',
		);
		// A pair of definitions cannot prove a replacement, so it does not claim one.
		expect(
			resolveAuthoredMemberTargets(pairOnly, [
				{ path: 'repeat:bays/member:bay-1', cardinality: 'singular' },
			]),
		).toEqual([{ kind: 'dormant', path: 'repeat:bays/member:bay-1' }]);

		const explicit = objectDefinitionRevisionRelation(before, after, {
			replacements: [{ fromMemberId: 'bay-1', toMemberId: 'bay-1-part' }],
		});
		const replaced = explicit.members.find((member) => member.memberId === 'bay-1')!;
		expect(replaced.outcome).toBe('replaced');
		expect(replaced.replacedByMemberId).toBe('bay-1-part');
		expect(replaced.frameChanged).toBe(false);
		expect(replaced.shapeChanged).toBe(false);

		const resolutions = resolveAuthoredMemberTargets(explicit, [
			{ path: 'repeat:bays/member:bay-1', cardinality: 'singular' },
			{ path: 'repeat:bays/member:bay-1', cardinality: 'set-valued' },
		]);
		expect(resolutions[0]).toEqual({
			kind: 'resolved',
			path: 'repeat:bays/member:bay-1',
			successors: ['component:bay-1-part'],
		});
		// The source record is dormant, so it is not a drawn successor.
		expect(resolutions[1]!.kind).toBe('resolved');
		if (resolutions[1]!.kind !== 'resolved') throw new Error('unreachable');
		expect(resolutions[1]!.successors).toEqual(['component:bay-1-part']);
	});

	it('preserves the source member across the literal-to-repeat migration', () => {
		const source = makePart('bay', [0.2, 0.1, 0]);
		const before = defined({ components: [source] });
		const after = defined({
			components: [],
			repeats: [
				makeRepeat(
					'bays',
					[
						['bay', false],
						['bay-2', false],
					],
					{
						origin: [0.2, 0.1, 0],
						rotation: [0, 0, 0],
						leaf: source.leaf,
					},
				),
			],
		});
		const relation = objectDefinitionRevisionRelation(before, after);
		const migrated = relation.members.find((member) => member.memberId === 'bay')!;
		expect(migrated.outcome).toBe('preserved');
		expect(migrated.before!.path).toBe('component:bay');
		expect(migrated.after!.path).toBe('repeat:bays/member:bay');
		expect(migrated.after!.ordinal).toBe(0);
		expect(migrated.frameChanged).toBe(false);
		expect(migrated.shapeChanged).toBe(false);
		expect(relation.preservedMemberPaths).toEqual(['repeat:bays/member:bay']);
		expect(relation.touchedMemberPaths).toEqual(['repeat:bays/member:bay-2']);
	});

	it('lets a group target cover a split but refuses to guess for a singular one', () => {
		const source = makePart('bay', [0.2, 0.1, 0]);
		const before = defined({ components: [source] });
		const after = defined({
			components: [],
			repeats: [
				makeRepeat(
					'bays',
					[
						['bay', false],
						['bay-2', false],
						['bay-3', false],
					],
					{
						origin: [0.2, 0.1, 0],
						rotation: [0, 0, 0],
						leaf: source.leaf,
					},
				),
			],
		});
		const relation = objectDefinitionRevisionRelation(before, after);
		const resolutions = resolveAuthoredMemberTargets(relation, [
			{ path: 'component:bay', cardinality: 'set-valued' },
			{ path: 'component:bay', cardinality: 'singular' },
		]);
		expect(resolutions[0]).toEqual({
			kind: 'resolved',
			path: 'component:bay',
			successors: [
				'repeat:bays/member:bay',
				'repeat:bays/member:bay-2',
				'repeat:bays/member:bay-3',
			],
		});
		// One predecessor domain covers one drawn successor: a singular anchor is safe.
		expect(resolutions[1]).toEqual({
			kind: 'resolved',
			path: 'component:bay',
			successors: ['repeat:bays/member:bay'],
		});
	});

	it('never preserves identity through an independent copy', () => {
		const before = defined({
			components: [makePart('alpha', [0, 0, 0]), makePart('beta', [1, 0, 0])],
			repeats: [makeRepeat('bays', [['bay-1', false]])],
		});
		const remapped = remapObjectDefinition(before, {
			components: [
				{ from: 'alpha', to: 'alpha-copy' },
				{ from: 'beta', to: 'beta-copy' },
				{ from: 'bay-1', to: 'bay-1-copy' },
			],
			repeats: [{ from: 'bays', to: 'bays-copy' }],
		});
		expect(remapped.kind).toBe('remapped');
		if (remapped.kind !== 'remapped') throw new Error('unreachable');
		const relation = objectDefinitionRevisionRelation(before, remapped.definition);
		expect(relation.members.some((member) => member.outcome === 'preserved')).toBe(false);
		expect(relation.preservedMemberPaths).toEqual([]);
		expect(
			relation.members
				.filter((member) => member.outcome === 'created')
				.map((member) => member.memberId)
				.sort(),
		).toEqual(['alpha-copy', 'bay-1-copy', 'beta-copy']);
		expect(
			relation.members
				.filter((member) => member.outcome === 'retired')
				.map((member) => member.memberId)
				.sort(),
		).toEqual(['alpha', 'bay-1', 'beta']);
		expect(relation.repeats.map((repeat) => repeat.repeatId).sort()).toEqual([
			'bays',
			'bays-copy',
		]);
	});

	it('reports a repeat trajectory and template change without touching member ids', () => {
		const before = defined({
			components: [],
			repeats: [makeRepeat('bays', [['bay-1', false], ['bay-2', false]])],
		});
		const after = defined({
			components: [],
			repeats: [makeRepeat('bays', [['bay-1', false], ['bay-2', false]], { spacing: 0.75 })],
		});
		const relation = objectDefinitionRevisionRelation(before, after);
		expect(relation.repeats[0]!.addedMemberIds).toEqual([]);
		expect(relation.repeats[0]!.removedMemberIds).toEqual([]);
		expect(relation.repeats[0]!.reorderedMemberIds).toEqual([]);
		expect(relation.repeats[0]!.templateChanged).toBe(false);
		expect(relation.repeats[0]!.before!.trajectory).not.toBe(
			relation.repeats[0]!.after!.trajectory,
		);
		const bay2 = relation.members.find((member) => member.memberId === 'bay-2')!;
		// Ordinal 1 moved with the spacing; the first member stayed on the origin.
		expect(bay2.outcome).toBe('preserved');
		expect(bay2.frameChanged).toBe(true);
		expect(relation.touchedMemberPaths).toEqual(['repeat:bays/member:bay-2']);
	});

	it('reports added and removed parameters and bindings by id', () => {
		const parameters = [
			{
				id: 'width',
				name: 'Width',
				type: 'length' as const,
				value: 0.5,
				min: 0.01,
				max: 10,
			},
		];
		const before = defined({ components: [makePart('alpha', [0, 0, 0])] });
		const after = defined({
			components: [makePart('alpha', [0, 0, 0])],
			parameters,
			bindings: [
				{
					id: 'bind-width',
					target: { scope: 'component', componentId: 'alpha', family: 'form', port: 'size-x' },
					expression: { kind: 'affine-length', constant: 0, terms: [{ parameterId: 'width', coefficient: 1 }] },
				},
			],
		});
		const relation = objectDefinitionRevisionRelation(before, after);
		expect(relation.parameterIdsAdded).toEqual(['width']);
		expect(relation.parameterIdsRemoved).toEqual([]);
		expect(relation.bindingIdsAdded).toEqual(['bind-width']);
		expect(relation.bindingIdsRemoved).toEqual([]);
		expect(relation.version).toBe(OBJECT_DEFINITION_CORRESPONDENCE_VERSION);
	});
});

describe('object definition content key', () => {
	it('is exact, order-independent for object keys, and sensitive to every authored fact', () => {
		const left = defined({ components: [makePart('alpha', [0, 0, 0])] });
		const right: ObjectDefinition = {
			components: [
				{
					leaf: {
						receiveShadow: true,
						castShadow: true,
						materialId: 'wood-walnut',
						form: boxForm(0.4, 0.6, 0.4),
						kind: 'form',
					},
					rotation: [0, 0, 0],
					position: [0, 0, 0],
					name: 'alpha',
					id: 'alpha',
				},
			],
		};
		expect(objectDefinitionContentKey(left)).toBe(objectDefinitionContentKey(right));

		const moved = defined({ components: [makePart('alpha', [0, 0.1, 0])] });
		expect(objectDefinitionContentKey(moved)).not.toBe(objectDefinitionContentKey(left));

		const renamed = defined({
			components: [{ ...makePart('alpha', [0, 0, 0]), name: 'Alpha' }],
		});
		expect(objectDefinitionContentKey(renamed)).not.toBe(objectDefinitionContentKey(left));

		const nextKeyOnly = defined({
			components: [
				{
					...makePart('alpha', [0, 0, 0]),
					leaf: { ...makePart('alpha', [0, 0, 0]).leaf, form: boxForm(0.4, 0.6, 0.4, 9) },
				},
			],
		});
		expect(objectDefinitionContentKey(nextKeyOnly)).not.toBe(objectDefinitionContentKey(left));
	});
});

describe('object member uses', () => {
	it('lists literal parts then repeat members in evaluation order, including suppressed records', () => {
		const definition = defined({
			components: [makePart('alpha', [0, 0, 0])],
			repeats: [
				makeRepeat(
					'bays',
					[
						['bay-1', false],
						['bay-2', true],
					],
					{ origin: [0.2, 0.1, 0], spacing: 0.5 },
				),
			],
		});
		const uses = objectMemberUses(definition);
		expect(uses.map((use) => use.path)).toEqual([
			'component:alpha',
			'repeat:bays/member:bay-1',
			'repeat:bays/member:bay-2',
		]);
		const bay2 = uses[2]!;
		expect(bay2.suppressed).toBe(true);
		expect(bay2.ordinal).toBe(1);
		expect(bay2.repeatAxis).toEqual([1, 0, 0]);
		expect(bay2.frame.position[0]).toBeCloseTo(0.7, 12);
		expect(bay2.frame.position[1]).toBeCloseTo(0.1, 12);
		expect(bay2.frame.position[2]).toBe(0);
	});
});
