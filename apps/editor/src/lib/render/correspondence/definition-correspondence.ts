/**
 * S2 · definition- and occurrence-level surface correspondence for native assemblies.
 *
 * S1 answers "which points and frames survived?" for one evaluated Form. S2
 * composes that answer over T5's **actual revision relation**: a member joins by
 * its stable id (and its repeat's member record), never by repeat ordinal, draw
 * order or triangle index. The leaf chart then joins its own role keys, so a
 * survivor keeps `(memberPath, roleKey, intrinsic)` across an edit.
 *
 * Three layers, each owned by an existing authority:
 *
 * 1. `objectDefinitionRevisionRelation` (project-model) says what happened to a
 *    member — preserved, suppressed, restored, created, retired, or explicitly
 *    replaced by the owning planner.
 * 2. `formSurfaceTransition` / `revolveSurfaceTransition` (geometry-core) say
 *    what happened to that member's own surface roles.
 * 3. This module joins them, composes the member's definition-local frame, and
 *    resolves the authored targets (a Finish/role assignment, a mark anchor)
 *    through that relation.
 *
 * Placement of a whole occurrence is the editor's business: a root transform is
 * composed by the occurrence-aware caller, never inside `geometry-core`. Every
 * generated frame here is runtime data and is never serialized.
 */
import {
	type Chart2,
	type FormTransition,
	type RevolveTransition,
	type WorldBounds,
	formSurfaceTransition,
} from '@portfolio/geometry-core';
import type { ObjectDefinition } from '@portfolio/project-model/scene-planning';
import {
	objectDefinitionRevisionRelation,
	type AuthoredTargetCardinality,
	type ObjectDefinitionReplacement,
	type ObjectDefinitionRevisionRelation,
	type ObjectMemberOutcome,
	type ObjectMemberPath,
	type ObjectMemberRelation,
} from '@portfolio/project-model/scene-planning';
import {
	evaluatedDefinition,
	type EvaluatedDefinition,
	type EvaluatedMember,
	type MemberSurface,
} from '../definition-geometry';

export const DEFINITION_CORRESPONDENCE_VERSION = 'editor/definition-correspondence/1';

/** One accepted definition revision: ownership plus its exact source. */
export type DefinitionRevision = {
	readonly definitionId: string;
	readonly revision: string;
	readonly definition: ObjectDefinition;
};

export type DefinitionIdentity = {
	readonly definitionId: string;
	readonly revision: string;
	readonly contentKey: string;
};

type LeafTransition = FormTransition | RevolveTransition;

export type DefinitionMemberTransition = {
	/** The successor's path; the predecessor's path when the member retired. */
	readonly path: ObjectMemberPath;
	readonly memberId: string;
	readonly outcome: ObjectMemberOutcome;
	readonly beforePath: ObjectMemberPath | null;
	readonly afterPath: ObjectMemberPath | null;
	readonly repeatId?: string;
	/** Ordinals are reported, never used as identity. */
	readonly ordinalBefore?: number;
	readonly ordinalAfter?: number;
	/** The member's own leaf-surface transition, or null when a side has no surface. */
	readonly surface: LeafTransition | null;
	/** The member's definition-local frame moved between the revisions. */
	readonly frameMoved: boolean;
	readonly roleKeysBefore: readonly string[];
	readonly roleKeysAfter: readonly string[];
	/** Prefixed role keys: `memberPath#roleKey`. */
	readonly touchedRoleKeys: readonly string[];
	readonly oldBounds: WorldBounds | null;
	readonly newBounds: WorldBounds | null;
};

export type DefinitionTransition = {
	readonly version: typeof DEFINITION_CORRESPONDENCE_VERSION;
	readonly from: DefinitionIdentity;
	readonly to: DefinitionIdentity;
	/** T5's own member/parameter/binding relation, carried unchanged. */
	readonly relation: ObjectDefinitionRevisionRelation;
	readonly members: readonly DefinitionMemberTransition[];
	readonly preservedMemberPaths: readonly ObjectMemberPath[];
	readonly touchedMemberPaths: readonly ObjectMemberPath[];
	readonly touchedRoleKeys: readonly string[];
	/** Definition-local bounds of everything that is not preserved. */
	readonly oldBounds: WorldBounds | null;
	readonly newBounds: WorldBounds | null;
	/**
	 * New-to-old map. A member keeps its own path when it survived, follows the
	 * planner's explicit replacement when it was made independent, and otherwise
	 * refuses. `roleKey` is the leaf role (`cap:top`, `side:1:7`, `meridian:12`).
	 */
	readonly toOld: (
		memberPath: ObjectMemberPath,
		roleKey: string,
		intrinsic: Chart2,
	) => {
		readonly memberPath: ObjectMemberPath;
		readonly roleKey: string;
		readonly intrinsic: Chart2;
	} | null;
	readonly toNew: (
		memberPath: ObjectMemberPath,
		roleKey: string,
		intrinsic: Chart2,
	) => {
		readonly memberPath: ObjectMemberPath;
		readonly roleKey: string;
		readonly intrinsic: Chart2;
	} | null;
};

function identityOf(
	revision: DefinitionRevision,
	evaluated: EvaluatedDefinition | null,
): DefinitionIdentity {
	return {
		definitionId: revision.definitionId,
		revision: revision.revision,
		contentKey: evaluated?.contentKey ?? '',
	};
}

function leafTransitionOf(before: EvaluatedMember, after: EvaluatedMember): LeafTransition | null {
	if (before.surface === null || after.surface === null) return null;
	const previous = before.surface.surface;
	const next = after.surface.surface;
	const evaluation = (surface: MemberSurface) =>
		surface.kind === 'extrude'
			? { mesh: surface.mesh, frame: surface.frame, contentId: surface.formKey }
			: {
					mesh: surface.mesh,
					frame: { plane: 'plan' as const, extent: 0, scale: [1, 1, 1] as const },
					contentId: surface.formKey,
				};
	return formSurfaceTransition(evaluation(previous), evaluation(next));
}

function roleKeysOf(member: EvaluatedMember): readonly string[] {
	if (member.surface?.charts == null) return [];
	return member.surface.charts.map((chart) => chart.roleKey);
}

function transformBounds(bounds: WorldBounds, frame: EvaluatedMember['frame']): WorldBounds {
	const [rx, ry, rz] = frame.rotation;
	const cx = Math.cos(rx);
	const sx = Math.sin(rx);
	const cy = Math.cos(ry);
	const sy = Math.sin(ry);
	const cz = Math.cos(rz);
	const sz = Math.sin(rz);
	// R = Ry · Rx · Rz, the editor's Euler XYZ convention.
	const m: readonly [
		readonly [number, number, number],
		readonly [number, number, number],
		readonly [number, number, number],
	] = [
		[cy * cz + sy * sx * sz, -cy * sz + sy * sx * cz, sy * cx],
		[cx * sz, cx * cz, -sx],
		[-sy * cz + cy * sx * sz, sy * sz + cy * sx * cz, cy * cx],
	];
	const min: [number, number, number] = [Infinity, Infinity, Infinity];
	const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
	for (const x of [bounds.min[0], bounds.max[0]])
		for (const y of [bounds.min[1], bounds.max[1]])
			for (const z of [bounds.min[2], bounds.max[2]]) {
				const local = [x!, y!, z!] as const;
				for (let axis = 0; axis < 3; axis += 1) {
					const value =
						frame.position[axis]! +
						m[axis]![0]! * local[0] +
						m[axis]![1]! * local[1] +
						m[axis]![2]! * local[2];
					min[axis] = Math.min(min[axis], value);
					max[axis] = Math.max(max[axis], value);
				}
			}
	return { min: [min[0], min[1], min[2]], max: [max[0], max[1], max[2]] };
}

function unionBounds(boxes: readonly (WorldBounds | null)[]): WorldBounds | null {
	const present = boxes.filter((box): box is WorldBounds => box !== null);
	if (present.length === 0) return null;
	const min: [number, number, number] = [Infinity, Infinity, Infinity];
	const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
	for (const box of present)
		for (let axis = 0; axis < 3; axis += 1) {
			min[axis] = Math.min(min[axis], box.min[axis]!);
			max[axis] = Math.max(max[axis], box.max[axis]!);
		}
	return { min: [min[0], min[1], min[2]], max: [max[0], max[1], max[2]] };
}

/**
 * Compose the definition-level transition between two accepted revisions.
 *
 * `options.replacements` are T5's own explicit replacement records, captured by
 * the planner that made a member independent. Two definitions alone never imply
 * a replacement: the old member record survives as a suppressed member.
 */
export function definitionTransition(
	before: DefinitionRevision,
	after: DefinitionRevision,
	options?: { readonly replacements?: readonly ObjectDefinitionReplacement[] },
): DefinitionTransition {
	const beforeEvaluated = evaluatedDefinition(before.definition, before.revision);
	const afterEvaluated = evaluatedDefinition(after.definition, after.revision);
	const relation = objectDefinitionRevisionRelation(before.definition, after.definition, {
		...(options?.replacements === undefined ? {} : { replacements: options.replacements }),
	});
	const members: DefinitionMemberTransition[] = [];
	for (const entry of relation.members) {
		const member = memberTransition(entry, beforeEvaluated, afterEvaluated, roleKeysOf);
		if (member !== null) members.push(member);
	}
	// A replaced successor also has its own `created` entry. That entry has no
	// predecessor, so it must not shadow the `replaced` entry in `byPath` (or
	// count its bounds twice): the predecessor's entry names the successor.
	const replacedSuccessorIds = new Set(
		relation.members.flatMap((entry) =>
			entry.replacedByMemberId === undefined ? [] : [entry.replacedByMemberId],
		),
	);
	const isReplacementCopy = (member: DefinitionMemberTransition) =>
		member.outcome === 'created' && replacedSuccessorIds.has(member.memberId);
	// Role-level maps: the leaf transition owns the metric and the class; this
	// layer owns which member and which path the role belongs to.
	const byPath = new Map<ObjectMemberPath, DefinitionMemberTransition>();
	for (const member of members) {
		if (member.afterPath !== null && !isReplacementCopy(member))
			byPath.set(member.afterPath, member);
	}
	const mapThrough =
		(direction: 'toOld' | 'toNew') =>
		(
			memberPath: ObjectMemberPath,
			roleKey: string,
			intrinsic: Chart2,
		): { memberPath: ObjectMemberPath; roleKey: string; intrinsic: Chart2 } | null => {
			const member =
				direction === 'toOld'
					? byPath.get(memberPath)
					: members.find((candidate) => candidate.beforePath === memberPath);
			if (member === undefined || member.surface === null) return null;
			const targetPath = direction === 'toOld' ? member.beforePath : member.afterPath;
			if (targetPath === null) return null;
			const mapped = member.surface[direction](roleKey, intrinsic);
			return mapped === null ? null : { memberPath: targetPath, roleKey, intrinsic: mapped };
		};

	const touchedMembers = members.filter(
		(member) =>
			!isReplacementCopy(member) &&
			(member.outcome !== 'replaced'
				? !relation.preservedMemberPaths.includes(member.path) || member.touchedRoleKeys.length > 0
				: true),
	);
	return {
		version: DEFINITION_CORRESPONDENCE_VERSION,
		from: identityOf(before, beforeEvaluated),
		to: identityOf(after, afterEvaluated),
		relation,
		members,
		preservedMemberPaths: relation.preservedMemberPaths,
		touchedMemberPaths: relation.touchedMemberPaths,
		touchedRoleKeys: touchedMembers.flatMap((member) => member.touchedRoleKeys),
		oldBounds: unionBounds(touchedMembers.map((member) => member.oldBounds)),
		newBounds: unionBounds(touchedMembers.map((member) => member.newBounds)),
		toOld: mapThrough('toOld'),
		toNew: mapThrough('toNew'),
	};
}

function memberTransition(
	entry: ObjectMemberRelation,
	before: EvaluatedDefinition | null,
	after: EvaluatedDefinition | null,
	roleKeys: (member: EvaluatedMember) => readonly string[],
): DefinitionMemberTransition | null {
	const beforePath = entry.before?.path ?? null;
	// A replacement is only meaningful when it names the drawn successor; the
	// predecessor's own record is suppressed and draws nothing.
	const replacement =
		entry.outcome === 'replaced' && entry.replacedByMemberId !== undefined
			? (after?.members.find((member) => member.memberId === entry.replacedByMemberId) ?? null)
			: null;
	const afterPath = replacement?.path ?? entry.after?.path ?? null;
	if (beforePath === null && afterPath === null) return null;
	const beforeMember = beforePath === null ? null : memberAtPath(before, beforePath);
	const afterMember = afterPath === null ? null : memberAtPath(after, afterPath);
	const surface =
		beforeMember !== null && afterMember !== null
			? leafTransitionOf(beforeMember, afterMember)
			: null;
	const path = (afterPath ?? beforePath) as ObjectMemberPath;
	const roleKeysBefore = beforeMember === null ? [] : roleKeys(beforeMember);
	const roleKeysAfter = afterMember === null ? [] : roleKeys(afterMember);
	const frameMoved = entry.frameChanged;
	const untouchedRoles = new Set(roleKeysBefore.filter((key) => roleKeysAfter.includes(key)));
	const touchedLeafRoles = new Set(surface?.touchedRoleKeys ?? []);
	const touched: string[] = [];
	if (surface === null) {
		// No shared leaf chart: every role on either side is touched by definition.
		for (const key of new Set([...roleKeysBefore, ...roleKeysAfter]))
			touched.push(`${path}#${key}`);
	} else {
		for (const key of roleKeysAfter) {
			if (frameMoved || touchedLeafRoles.has(key) || surface.pieces.length === 0) {
				touched.push(`${path}#${key}`);
			}
		}
		for (const key of roleKeysBefore) {
			if (!roleKeysAfter.includes(key)) touched.push(`${path}#${key}`);
		}
		if (frameMoved) {
			for (const key of roleKeysBefore) {
				if (!untouchedRoles.has(key) && !touched.includes(`${path}#${key}`)) {
					touched.push(`${path}#${key}`);
				}
			}
		}
	}
	const oldBounds =
		beforeMember === null
			? null
			: surface === null
				? boundsOfMember(beforeMember)
				: composeLeafBounds(surface, 'oldBounds', beforeMember);
	const newBounds =
		afterMember === null
			? null
			: surface === null
				? boundsOfMember(afterMember)
				: composeLeafBounds(surface, 'newBounds', afterMember);
	return {
		path,
		memberId: entry.memberId,
		outcome: entry.outcome,
		beforePath,
		afterPath,
		...((afterMember?.repeatId ?? beforeMember?.repeatId) === undefined
			? {}
			: { repeatId: (afterMember?.repeatId ?? beforeMember?.repeatId)! }),
		...(beforeMember?.ordinal === undefined ? {} : { ordinalBefore: beforeMember.ordinal }),
		...(afterMember?.ordinal === undefined ? {} : { ordinalAfter: afterMember.ordinal }),
		surface,
		frameMoved,
		roleKeysBefore,
		roleKeysAfter,
		touchedRoleKeys: touched,
		oldBounds,
		newBounds,
	};
}

function memberAtPath(
	evaluated: EvaluatedDefinition | null,
	path: ObjectMemberPath,
): EvaluatedMember | null {
	return evaluated?.members.find((member) => member.path === path) ?? null;
}

function boundsOfMember(member: EvaluatedMember): WorldBounds | null {
	if (member.surface === null) return null;
	return transformBounds(member.surface.surface.mesh.bounds, member.frame);
}

function composeLeafBounds(
	transition: LeafTransition,
	side: 'oldBounds' | 'newBounds',
	member: EvaluatedMember,
): WorldBounds | null {
	const bounds = transition[side];
	return bounds === null ? null : transformBounds(bounds, member.frame);
}

/*
 * Authored targets (Finish scope, mark anchors, unresolved handling) live in
 * `definition-targets.ts`. They are re-exported here so every existing import
 * of the definition-correspondence surface keeps working.
 */
export {
	authoredTargetReach,
	retainAuthoredTargets,
	type AuthoredAnchor,
	type AuthoredSurfaceTarget,
	type AuthoredTargetOutcome,
	type AuthoredTargetReach,
	type DefinitionOccurrence,
	type RetainedAnchor,
} from './definition-targets';
