/**
 * S2 · the authoritative identity relation between two accepted object
 * definitions.
 *
 * T5's revision machinery already names every member and every repeat record.
 * This module reads that provenance and nothing else:
 *
 * - identity is the **member id**. Array order, evaluation order, a repeat
 *   ordinal, a draw index or a primitive index are reported facts and never
 *   establish continuity;
 * - a literal part may migrate into a repeat and keep its id
 *   (`create-repeat`), which is `preserved`, not created plus retired;
 * - a repeat count change follows T5: reduction retires the tail records,
 *   increase allocates fresh ids, and suppression keeps the identity while the
 *   member stops being drawn;
 * - a copy through `remapObjectDefinition` re-identifies every part, so a copy
 *   shares no member identity even when its geometry is byte-identical.
 *
 * The relation never guesses. A member that T5 replaced with a fresh part is
 * only `replaced` when the owner supplies that explicit replacement record
 * (T5's `correspondence` entry already carries it). A pair of definitions
 * alone cannot tell a replacement from an unrelated new part, so it reports
 * suppression plus creation instead.
 *
 * Authored targets (a role or Finish scoped to a group, a mark anchor) resolve
 * through the relation with an explicit cardinality contract: an individually
 * anchored detail needs exactly one surviving drawn domain, while a
 * group-scoped target may cover every drawn successor of a split.
 */
import type { ObjectComponent, ObjectDefinition } from './object-definition';
import { evaluateObjectDefinition } from './object-definition-evaluate';
import type { ObjectLinearRepeat, ObjectRepeatAxis } from './object-definition-parametric';
import type { SceneFormSource, Vec3 } from './scene';

export const OBJECT_DEFINITION_CORRESPONDENCE_VERSION = 'project-model/definition-correspondence/1';

/** `component:<id>` for a literal part, `repeat:<repeatId>/member:<id>` for a repeat member. */
export type ObjectMemberPath = string;

export type ObjectMemberFrame = {
	readonly position: Vec3;
	readonly rotation: Vec3;
};

export type ObjectMemberUse = {
	readonly path: ObjectMemberPath;
	readonly memberId: string;
	readonly role: 'literal' | 'repeat-member';
	readonly repeatId?: string;
	/** Zero-based place among its repeat's member records. Reported, never identity. */
	readonly ordinal?: number;
	readonly suppressed: boolean;
	/** Definition-local frame (before the root occurrence transform). */
	readonly frame: ObjectMemberFrame;
	/** Unit repeat axis in the definition frame, for a repeat member. */
	readonly repeatAxis?: Vec3;
};

const literalPath = (id: string): ObjectMemberPath => `component:${id}`;
const memberPathOf = (repeatId: string, id: string): ObjectMemberPath =>
	`repeat:${repeatId}/member:${id}`;

const AXIS_UNIT: Readonly<Record<ObjectRepeatAxis, Vec3>> = {
	x: [1, 0, 0],
	y: [0, 1, 0],
	z: [0, 0, 1],
};

const repeatAxisUnit = (axis: ObjectRepeatAxis): Vec3 => AXIS_UNIT[axis];
const vec3 = (value: Vec3): Vec3 => [value[0], value[1], value[2]];

/** T5's own member placement: `origin + ordinal · spacing · axis`. */
function authoredMemberPosition(repeat: ObjectLinearRepeat, ordinal: number): Vec3 {
	const delta = ordinal * repeat.spacing;
	const [x, y, z] = repeat.origin;
	if (repeat.axis === 'x') return [x + delta, y, z];
	if (repeat.axis === 'y') return [x, y + delta, z];
	return [x, y, z + delta];
}

type MemberFacts = {
	readonly uses: readonly ObjectMemberUse[];
	/** Effective leaf form per member id, after any port binding resolves. */
	readonly leaves: ReadonlyMap<string, SceneFormSource>;
	readonly byId: ReadonlyMap<string, ObjectMemberUse>;
};

function factsOf(
	uses: readonly ObjectMemberUse[],
	leaves: ReadonlyMap<string, SceneFormSource>,
): MemberFacts {
	const byId = new Map<string, ObjectMemberUse>();
	for (const use of uses) byId.set(use.memberId, use);
	return { uses, leaves, byId };
}

/**
 * Authored frames: the values written in the source, before a bound port
 * resolves. Used when the definition cannot evaluate.
 */
function authoredFacts(definition: ObjectDefinition): MemberFacts {
	const uses: ObjectMemberUse[] = [];
	const leaves = new Map<string, SceneFormSource>();
	for (const component of definition.components) {
		uses.push({
			path: literalPath(component.id),
			memberId: component.id,
			role: 'literal',
			suppressed: false,
			frame: { position: vec3(component.position), rotation: vec3(component.rotation) },
		});
		leaves.set(component.id, component.leaf.form);
	}
	for (const repeat of definition.repeats ?? []) {
		for (const [ordinal, member] of repeat.members.entries()) {
			uses.push({
				path: memberPathOf(repeat.id, member.id),
				memberId: member.id,
				role: 'repeat-member',
				repeatId: repeat.id,
				ordinal,
				suppressed: member.suppressed,
				frame: {
					position: authoredMemberPosition(repeat, ordinal),
					rotation: vec3(repeat.template.rotation),
				},
				repeatAxis: repeatAxisUnit(repeat.axis),
			});
			leaves.set(member.id, repeat.template.leaf.form);
		}
	}
	return factsOf(uses, leaves);
}

/**
 * Evaluated frames: the same reader the renderer and the planners use, so a
 * bound origin, spacing or template size is visible in the frame table.
 */
function evaluatedFacts(definition: ObjectDefinition): MemberFacts | null {
	const evaluated = evaluateObjectDefinition(definition);
	if (evaluated.kind !== 'evaluated') return null;
	const axes = new Map<string, ObjectRepeatAxis>();
	for (const repeat of definition.repeats ?? []) axes.set(repeat.id, repeat.axis);
	const uses: ObjectMemberUse[] = [];
	const leaves = new Map<string, SceneFormSource>();
	for (const part of evaluated.parts) {
		const repeatId = part.repeatId;
		const axis = repeatId === undefined ? undefined : axes.get(repeatId);
		uses.push({
			path: repeatId === undefined ? literalPath(part.id) : memberPathOf(repeatId, part.id),
			memberId: part.id,
			role: part.kind,
			...(repeatId === undefined ? {} : { repeatId }),
			...(part.ordinal === undefined ? {} : { ordinal: part.ordinal }),
			suppressed: part.suppressed,
			frame: {
				position: vec3(part.component.position),
				rotation: vec3(part.component.rotation),
			},
			...(axis === undefined ? {} : { repeatAxis: repeatAxisUnit(axis) }),
		});
		leaves.set(part.id, part.component.leaf.form);
	}
	return factsOf(uses, leaves);
}

const factsCache = new WeakMap<ObjectDefinition, MemberFacts>();

function cachedFacts(definition: ObjectDefinition): MemberFacts {
	const cached = factsCache.get(definition);
	if (cached !== undefined) return cached;
	const facts = evaluatedFacts(definition) ?? authoredFacts(definition);
	factsCache.set(definition, facts);
	return facts;
}

/**
 * Both sides of a relation are read by one reader, so a frame comparison never
 * mixes a resolved bound port with an authored default. When either definition
 * cannot evaluate, the pair falls back to authored frames together.
 */
function pairedFacts(
	before: ObjectDefinition,
	after: ObjectDefinition,
): { readonly before: MemberFacts; readonly after: MemberFacts } {
	const beforeEvaluated = evaluatedFacts(before);
	const afterEvaluated = beforeEvaluated === null ? null : evaluatedFacts(after);
	if (beforeEvaluated !== null && afterEvaluated !== null) {
		return { before: beforeEvaluated, after: afterEvaluated };
	}
	return { before: authoredFacts(before), after: authoredFacts(after) };
}

/** Every member in evaluation order: literal parts first, then each repeat's records. */
export function objectMemberUses(definition: ObjectDefinition): readonly ObjectMemberUse[] {
	return cachedFacts(definition).uses;
}

/** Canonical JSON text: sorted object keys, deterministic array order. */
function canonical(value: unknown): string {
	if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
	if (Array.isArray(value)) return `[${value.map((entry) => canonical(entry)).join(',')}]`;
	const record = value as Record<string, unknown>;
	const keys = Object.keys(record).sort();
	return `{${keys.map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`).join(',')}}`;
}

function componentContent(component: ObjectComponent): unknown {
	return {
		id: component.id,
		name: component.name,
		position: vec3(component.position),
		rotation: vec3(component.rotation),
		leaf: {
			kind: component.leaf.kind,
			form: component.leaf.form,
			materialId: component.leaf.materialId,
			castShadow: component.leaf.castShadow,
			receiveShadow: component.leaf.receiveShadow,
		},
	};
}

function repeatContent(repeat: ObjectLinearRepeat): unknown {
	return {
		id: repeat.id,
		name: repeat.name,
		template: {
			rotation: vec3(repeat.template.rotation),
			leaf: {
				kind: repeat.template.leaf.kind,
				form: repeat.template.leaf.form,
				materialId: repeat.template.leaf.materialId,
				castShadow: repeat.template.leaf.castShadow,
				receiveShadow: repeat.template.leaf.receiveShadow,
			},
		},
		origin: vec3(repeat.origin),
		axis: repeat.axis,
		spacing: repeat.spacing,
		members: repeat.members.map((member) => ({ id: member.id, suppressed: member.suppressed })),
	};
}

/**
 * Exact canonical content key. Equal keys mean equal definitions; the key is
 * the text itself, so it cannot collide. Two independent copies have different
 * keys because their ids differ.
 */
export function objectDefinitionContentKey(definition: ObjectDefinition): string {
	return canonical({
		components: definition.components.map(componentContent),
		parameters: definition.parameters ?? [],
		bindings: definition.bindings ?? [],
		repeats: (definition.repeats ?? []).map(repeatContent),
	});
}

export type ObjectMemberOutcome =
	| 'preserved'
	| 'suppressed'
	| 'restored'
	| 'created'
	| 'retired'
	| 'replaced';

export type ObjectMemberRelation = {
	readonly memberId: string;
	readonly outcome: ObjectMemberOutcome;
	readonly before: ObjectMemberUse | null;
	readonly after: ObjectMemberUse | null;
	/** Set when an explicit replacement record named `after.memberId`. */
	readonly replacedByMemberId?: string;
	readonly ordinalChanged: boolean;
	readonly frameChanged: boolean;
	/** The effective leaf form source (geometry) differs between the two sides. */
	readonly shapeChanged: boolean;
};

export type ObjectRepeatRelation = {
	readonly repeatId: string;
	readonly before: { readonly memberIds: readonly string[]; readonly trajectory: string } | null;
	readonly after: { readonly memberIds: readonly string[]; readonly trajectory: string } | null;
	/** The template's pose or leaf source differs. */
	readonly templateChanged: boolean;
	/** Member ids present only after; T5 allocates fresh ids for these. */
	readonly addedMemberIds: readonly string[];
	readonly removedMemberIds: readonly string[];
	/** Member ids present on both sides whose ordinal changed. */
	readonly reorderedMemberIds: readonly string[];
};

export type ObjectDefinitionRevisionRelation = {
	readonly version: typeof OBJECT_DEFINITION_CORRESPONDENCE_VERSION;
	readonly beforeContentKey: string | null;
	readonly afterContentKey: string | null;
	readonly members: readonly ObjectMemberRelation[];
	readonly repeats: readonly ObjectRepeatRelation[];
	readonly parameterIdsAdded: readonly string[];
	readonly parameterIdsRemoved: readonly string[];
	readonly bindingIdsAdded: readonly string[];
	readonly bindingIdsRemoved: readonly string[];
	/** Member paths whose identity survives and nothing physical changed. */
	readonly preservedMemberPaths: readonly ObjectMemberPath[];
	/** Every member path that is not preserved: created, retired, replaced, dormant, moved or reshaped. */
	readonly touchedMemberPaths: readonly ObjectMemberPath[];
};

export type ObjectDefinitionReplacement = {
	/** The member that stopped being drawn. */
	readonly fromMemberId: string;
	/** The fresh member that carries its content forward. */
	readonly toMemberId: string;
};

export type ObjectDefinitionRevisionOptions = {
	/**
	 * T5's explicit replacement records, captured by the owning planner. A pair
	 * of definitions never implies one on its own.
	 */
	readonly replacements?: readonly ObjectDefinitionReplacement[];
};

function frameKey(frame: ObjectMemberFrame): string {
	return canonical({ position: vec3(frame.position), rotation: vec3(frame.rotation) });
}

/** The geometry source only: a repeat's own allocation cursor is not shape. */
function geometryKey(form: SceneFormSource): string {
	return canonical({ generator: form.generator, scale: form.scale });
}

function trajectoryOf(repeat: ObjectLinearRepeat): string {
	return canonical({
		origin: vec3(repeat.origin),
		axis: repeat.axis,
		spacing: repeat.spacing,
		rotation: vec3(repeat.template.rotation),
		scale: repeat.template.leaf.form.scale,
	});
}

function templateKey(repeat: ObjectLinearRepeat): string {
	return canonical({
		rotation: vec3(repeat.template.rotation),
		kind: repeat.template.leaf.kind,
		form: repeat.template.leaf.form,
		materialId: repeat.template.leaf.materialId,
		castShadow: repeat.template.leaf.castShadow,
		receiveShadow: repeat.template.leaf.receiveShadow,
	});
}

function orderedMemberIds(facts: MemberFacts): readonly string[] {
	return facts.uses.map((use) => use.memberId);
}

function unionOrder(before: MemberFacts, after: MemberFacts): readonly string[] {
	const order: string[] = [];
	const seen = new Set<string>();
	for (const id of orderedMemberIds(before)) {
		if (seen.has(id)) continue;
		seen.add(id);
		order.push(id);
	}
	for (const id of orderedMemberIds(after)) {
		if (seen.has(id)) continue;
		seen.add(id);
		order.push(id);
	}
	return order;
}

function unionIds(before: readonly string[], after: readonly string[]): readonly string[] {
	const order: string[] = [];
	const seen = new Set<string>();
	for (const id of [...before, ...after]) {
		if (seen.has(id)) continue;
		seen.add(id);
		order.push(id);
	}
	return order;
}

function added(before: readonly string[], after: readonly string[]): readonly string[] {
	const held = new Set(before);
	return after.filter((id) => !held.has(id));
}

/**
 * The identity relation between two accepted definitions. Member order only
 * decides presentation order; identity is always the member id.
 */
export function objectDefinitionRevisionRelation(
	before: ObjectDefinition,
	after: ObjectDefinition,
	options?: ObjectDefinitionRevisionOptions,
): ObjectDefinitionRevisionRelation {
	const { before: beforeFacts, after: afterFacts } = pairedFacts(before, after);
	const replacementByFrom = new Map<string, string>();
	for (const replacement of options?.replacements ?? []) {
		if (replacement.fromMemberId !== replacement.toMemberId) {
			replacementByFrom.set(replacement.fromMemberId, replacement.toMemberId);
		}
	}

	const members: ObjectMemberRelation[] = [];
	const preservedMemberPaths: ObjectMemberPath[] = [];
	const touchedMemberPaths: ObjectMemberPath[] = [];
	for (const memberId of unionOrder(beforeFacts, afterFacts)) {
		const beforeUse = beforeFacts.byId.get(memberId) ?? null;
		const afterUse = afterFacts.byId.get(memberId) ?? null;
		let outcome: ObjectMemberOutcome;
		let replacedByMemberId: string | undefined;
		// Only an explicit owner record makes a replacement. A drawn target is a
		// real successor; a suppressed or missing one is not.
		const explicit = replacementByFrom.get(memberId);
		const replacement = explicit === undefined ? null : (afterFacts.byId.get(explicit) ?? null);
		if (replacement !== null && !replacement.suppressed) {
			outcome = 'replaced';
			replacedByMemberId = replacement.memberId;
		} else if (beforeUse !== null && afterUse !== null) {
			if (!afterUse.suppressed) {
				outcome = beforeUse.suppressed ? 'restored' : 'preserved';
			} else {
				outcome = 'suppressed';
			}
		} else if (afterUse !== null) {
			outcome = 'created';
		} else {
			outcome = 'retired';
		}

		const ordinalChanged =
			beforeUse?.ordinal !== undefined &&
			afterUse?.ordinal !== undefined &&
			beforeUse.ordinal !== afterUse.ordinal;
		const frameChanged =
			beforeUse !== null &&
			afterUse !== null &&
			frameKey(beforeUse.frame) !== frameKey(afterUse.frame);
		const beforeLeaf = beforeUse === null ? undefined : beforeFacts.leaves.get(memberId);
		const afterLeaf = afterUse === null ? undefined : afterFacts.leaves.get(memberId);
		const shapeChanged =
			beforeLeaf !== undefined &&
			afterLeaf !== undefined &&
			geometryKey(beforeLeaf) !== geometryKey(afterLeaf);

		members.push({
			memberId,
			outcome,
			before: beforeUse,
			after: afterUse,
			...(replacedByMemberId === undefined ? {} : { replacedByMemberId }),
			ordinalChanged,
			frameChanged,
			shapeChanged,
		});

		const path = afterUse?.path ?? beforeUse?.path;
		if (path === undefined) continue;
		if (outcome === 'preserved' && !ordinalChanged && !frameChanged && !shapeChanged) {
			preservedMemberPaths.push(path);
		} else {
			touchedMemberPaths.push(path);
		}
	}

	const repeats: ObjectRepeatRelation[] = [];
	const beforeRepeats = new Map((before.repeats ?? []).map((repeat) => [repeat.id, repeat]));
	const afterRepeats = new Map((after.repeats ?? []).map((repeat) => [repeat.id, repeat]));
	for (const repeatId of unionIds(
		(before.repeats ?? []).map((repeat) => repeat.id),
		(after.repeats ?? []).map((repeat) => repeat.id),
	)) {
		const previous = beforeRepeats.get(repeatId) ?? null;
		const next = afterRepeats.get(repeatId) ?? null;
		const previousIds = previous?.members.map((member) => member.id) ?? [];
		const nextIds = next?.members.map((member) => member.id) ?? [];
		const reorderedMemberIds = nextIds.filter((id) => {
			const index = previousIds.indexOf(id);
			return index >= 0 && index !== nextIds.indexOf(id);
		});
		repeats.push({
			repeatId,
			before:
				previous === null ? null : { memberIds: previousIds, trajectory: trajectoryOf(previous) },
			after: next === null ? null : { memberIds: nextIds, trajectory: trajectoryOf(next) },
			templateChanged:
				previous !== null && next !== null && templateKey(previous) !== templateKey(next),
			addedMemberIds: added(previousIds, nextIds),
			removedMemberIds: added(nextIds, previousIds),
			reorderedMemberIds,
		});
	}

	const beforeParameters = (before.parameters ?? []).map((entry) => entry.id);
	const afterParameters = (after.parameters ?? []).map((entry) => entry.id);
	const beforeBindings = (before.bindings ?? []).map((entry) => entry.id);
	const afterBindings = (after.bindings ?? []).map((entry) => entry.id);

	return {
		version: OBJECT_DEFINITION_CORRESPONDENCE_VERSION,
		beforeContentKey: objectDefinitionContentKey(before),
		afterContentKey: objectDefinitionContentKey(after),
		members,
		repeats,
		parameterIdsAdded: added(beforeParameters, afterParameters),
		parameterIdsRemoved: added(afterParameters, beforeParameters),
		bindingIdsAdded: added(beforeBindings, afterBindings),
		bindingIdsRemoved: added(afterBindings, beforeBindings),
		preservedMemberPaths,
		touchedMemberPaths,
	};
}

export type AuthoredTargetCardinality = 'singular' | 'set-valued';

export type AuthoredMemberTarget = {
	readonly path: ObjectMemberPath;
	readonly cardinality: AuthoredTargetCardinality;
};

export type AuthoredMemberResolution =
	| {
			readonly kind: 'resolved';
			readonly path: ObjectMemberPath;
			readonly successors: readonly ObjectMemberPath[];
	  }
	| { readonly kind: 'retired'; readonly path: ObjectMemberPath }
	| { readonly kind: 'dormant'; readonly path: ObjectMemberPath }
	| {
			readonly kind: 'unresolved';
			readonly path: ObjectMemberPath;
			readonly reason: 'ambiguous-successor' | 'cardinality-conflict' | 'missing-member';
	  };

export type AuthoredMemberResolutionOptions = {
	/**
	 * Optional supplement of member ids that a group gained but the pair of
	 * definitions cannot show, keyed by repeat id. Unknown or dormant ids are
	 * ignored, so an inexact supplement can never invent a drawn successor.
	 */
	readonly createRepeatId?: (repeatId: string) => readonly string[];
};

function parsePath(path: ObjectMemberPath): { repeatId?: string; memberId: string } | null {
	if (path.startsWith('component:')) {
		const memberId = path.slice('component:'.length);
		return memberId.length === 0 ? null : { memberId };
	}
	const member = /^repeat:(.+)\/member:(.+)$/.exec(path);
	if (member === null) return null;
	return { repeatId: member[1]!, memberId: member[2]! };
}

function repeatIdOfPath(path: ObjectMemberPath): string | undefined {
	return parsePath(path)?.repeatId;
}

/**
 * Resolve authored targets through the relation.
 *
 * A singular target needs exactly one drawn successor. A group-scoped target
 * may cover several: one predecessor that became a repeat (a split), plus the
 * drawn members that repeat gained. Retired and dormant targets are reported as
 * such — never dropped and never re-pointed at a different member.
 */
export function resolveAuthoredMemberTargets(
	relation: ObjectDefinitionRevisionRelation,
	targets: readonly AuthoredMemberTarget[],
	options?: AuthoredMemberResolutionOptions,
): readonly AuthoredMemberResolution[] {
	const byBeforePath = new Map<ObjectMemberPath, ObjectMemberRelation>();
	const byAfterPath = new Map<ObjectMemberPath, ObjectMemberRelation>();
	for (const member of relation.members) {
		if (member.before !== null) byBeforePath.set(member.before.path, member);
		if (member.after !== null) byAfterPath.set(member.after.path, member);
	}
	const drawnAfter = new Map<string, ObjectMemberPath>();
	for (const member of relation.members) {
		if (member.after === null || member.after.suppressed) continue;
		drawnAfter.set(member.memberId, member.after.path);
	}

	return targets.map((target): AuthoredMemberResolution => {
		const member = byBeforePath.get(target.path) ?? byAfterPath.get(target.path);
		if (member === undefined) {
			return { kind: 'unresolved', path: target.path, reason: 'missing-member' };
		}
		if (member.outcome === 'retired') return { kind: 'retired', path: target.path };
		if (member.outcome === 'suppressed') return { kind: 'dormant', path: target.path };

		let successorMemberId: string | undefined;
		if (member.outcome === 'replaced') {
			successorMemberId = member.replacedByMemberId;
		} else if (member.after !== null && !member.after.suppressed) {
			successorMemberId = member.after.memberId;
		}
		if (successorMemberId === undefined) {
			return { kind: 'unresolved', path: target.path, reason: 'ambiguous-successor' };
		}
		const successorPath = drawnAfter.get(successorMemberId);
		if (successorPath === undefined) {
			return { kind: 'unresolved', path: target.path, reason: 'ambiguous-successor' };
		}

		const successors: ObjectMemberPath[] = [successorPath];
		if (target.cardinality === 'set-valued') {
			const repeatId =
				repeatIdOfPath(member.after?.path ?? member.before?.path ?? target.path) ?? undefined;
			if (repeatId !== undefined) {
				const repeat = relation.repeats.find((entry) => entry.repeatId === repeatId);
				for (const id of repeat?.addedMemberIds ?? []) {
					const path = drawnAfter.get(id);
					if (path !== undefined && !successors.includes(path)) successors.push(path);
				}
				for (const id of options?.createRepeatId?.(repeatId) ?? []) {
					const path = drawnAfter.get(id);
					if (path !== undefined && !successors.includes(path)) successors.push(path);
				}
			}
		}
		if (target.cardinality === 'singular' && successors.length !== 1) {
			return { kind: 'unresolved', path: target.path, reason: 'cardinality-conflict' };
		}
		return { kind: 'resolved', path: target.path, successors };
	});
}
