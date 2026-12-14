/**
 * S2 · authored targets over a definition transition.
 *
 * A Finish/role assignment or a mark anchor was authored on one member and one
 * point of an accepted revision. This module resolves it through the definition
 * transition: a singular target needs exactly one drawn successor, a group
 * target may cover a split, and an anchored detail needs point evidence from
 * the leaf kernel — a surviving role name alone is not evidence.
 *
 * Nothing here is serialized: a resolution is runtime data for the current
 * accepted revision.
 */
import { REVOLVE_ANGLE_PERIOD, type Chart2, type TransitionClass } from '@portfolio/geometry-core';
import {
	resolveAuthoredMemberTargets,
	type AuthoredTargetCardinality,
	type ObjectMemberPath,
} from '@portfolio/project-model/scene-planning';
import type { DefinitionMemberTransition, DefinitionTransition } from './definition-correspondence';

/* -------------------------------------------------------------------------- */
/* Authored targets: Finish scope, mark anchors and unresolved handling        */
/* -------------------------------------------------------------------------- */

/**
 * One authored target on a definition's surface.
 *
 * `scope: 'definition'` applies to every placed occurrence of that definition.
 * `scope: 'occurrence'` applies to one root only, so a local override splits
 * exactly its own product key and leaves the other occurrences untouched.
 * `roleKeys: null` means the target was assigned to a group on that member; a
 * group assignment may cover every role a split produces. A named role is an
 * individually anchored detail and needs exactly one surviving domain.
 */
export type AuthoredSurfaceTarget = {
	readonly id: string;
	readonly scope: 'definition' | 'occurrence';
	/** Required when `scope` is `'occurrence'`. */
	readonly occurrenceId?: string;
	/** The predecessor member path the target was authored on. */
	readonly memberPath: ObjectMemberPath;
	readonly roleKeys: readonly string[] | null;
	readonly cardinality: AuthoredTargetCardinality;
	/**
	 * An individually anchored detail (a mark, a pin, a measured point) also
	 * names its intrinsic point on the role. A surviving role key alone does not
	 * prove that the anchored point survived: the kernel transition must map the
	 * point itself, and the mapped point must round-trip back to the same place.
	 */
	readonly anchor?: AuthoredAnchor;
};

export type AuthoredAnchor = {
	readonly roleKey: string;
	readonly intrinsic: Chart2;
};

export type RetainedAnchor = {
	readonly memberPath: ObjectMemberPath;
	readonly roleKey: string;
	readonly intrinsic: Chart2;
};

export type AuthoredTargetOutcome =
	| {
			readonly kind: 'kept';
			readonly id: string;
			readonly memberPath: ObjectMemberPath;
			readonly roleKeys: readonly string[];
			/** The anchored point, mapped to the surviving revision. */
			readonly anchor?: RetainedAnchor;
	  }
	| {
			readonly kind: 'retargeted';
			readonly id: string;
			readonly fromPath: ObjectMemberPath;
			readonly toPaths: readonly ObjectMemberPath[];
			readonly roleKeys: readonly string[];
			/** True when a group target covered roles the revision created. */
			readonly coveredBirths: boolean;
			readonly anchors?: readonly RetainedAnchor[];
	  }
	/** The member identity survives but draws nothing; the record is preserved. */
	| { readonly kind: 'dormant'; readonly id: string; readonly memberPath: ObjectMemberPath }
	| { readonly kind: 'retired'; readonly id: string; readonly memberPath: ObjectMemberPath }
	| {
			readonly kind: 'unresolved';
			readonly id: string;
			readonly memberPath: ObjectMemberPath;
			readonly reason:
				| 'missing-member'
				| 'ambiguous-successor'
				| 'cardinality-conflict'
				| 'role-missing'
				| 'anchor-lost';
	  };

export function retainAuthoredTargets(
	transition: DefinitionTransition,
	targets: readonly AuthoredSurfaceTarget[],
	options?: Parameters<typeof resolveAuthoredMemberTargets>[2],
): readonly AuthoredTargetOutcome[] {
	const resolutions = resolveAuthoredMemberTargets(
		transition.relation,
		targets.map((target) => ({ path: target.memberPath, cardinality: target.cardinality })),
		options,
	);
	return targets.map((target, index) => {
		const resolution = resolutions[index]!;
		if (resolution.kind === 'dormant') {
			return { kind: 'dormant', id: target.id, memberPath: target.memberPath };
		}
		if (resolution.kind === 'retired') {
			return { kind: 'retired', id: target.id, memberPath: target.memberPath };
		}
		if (resolution.kind === 'unresolved') {
			return {
				kind: 'unresolved',
				id: target.id,
				memberPath: target.memberPath,
				reason: resolution.reason,
			};
		}
		const paths = resolution.successors;
		if (target.cardinality === 'singular' && paths.length > 1) {
			return {
				kind: 'unresolved',
				id: target.id,
				memberPath: target.memberPath,
				reason: 'cardinality-conflict',
			};
		}
		const member = transition.members.find((candidate) => candidate.afterPath === paths[0]);
		if (member === undefined && paths.length === 1) {
			return {
				kind: 'unresolved',
				id: target.id,
				memberPath: target.memberPath,
				reason: 'missing-member',
			};
		}
		const successors = paths
			.map((path) => transition.members.find((candidate) => candidate.afterPath === path))
			.filter((candidate): candidate is DefinitionMemberTransition => candidate !== undefined);
		if (successors.length !== paths.length) {
			return {
				kind: 'unresolved',
				id: target.id,
				memberPath: target.memberPath,
				reason: 'missing-member',
			};
		}
		if (target.roleKeys === null) {
			// A group assignment covers every role of every successor, including a
			// split or a repeat that gained members.
			const covered = successors.flatMap((successor) => successor.roleKeysAfter);
			const previousRoles = transition.members
				.filter((candidate) => candidate.beforePath === target.memberPath)
				.flatMap((candidate) => candidate.roleKeysBefore);
			return {
				kind: 'retargeted',
				id: target.id,
				fromPath: target.memberPath,
				toPaths: paths,
				roleKeys: [...new Set(covered)],
				coveredBirths: covered.some((key) => !previousRoles.includes(key)),
			};
		}
		if (target.anchor !== undefined) {
			return retainAnchoredTarget(target, successors[0]!);
		}
		const surviving = successors.flatMap((successor) =>
			target.roleKeys!.filter((key) => successor.roleKeysAfter.includes(key)),
		);
		if (surviving.length === 0) {
			return {
				kind: 'unresolved',
				id: target.id,
				memberPath: target.memberPath,
				reason: 'role-missing',
			};
		}
		const samePath = paths.length === 1 && paths[0] === target.memberPath;
		const everyRoleSurvives = surviving.length === target.roleKeys.length && paths.length === 1;
		const lastSurface = successors[0]!.surface;
		const unchangedClass =
			lastSurface !== null &&
			target.roleKeys.every((key) => transitionClassOf(lastSurface, key) !== 'ambiguous');
		if (samePath && everyRoleSurvives && unchangedClass) {
			return {
				kind: 'kept',
				id: target.id,
				memberPath: target.memberPath,
				roleKeys: [...new Set(surviving)],
			};
		}
		return {
			kind: 'retargeted',
			id: target.id,
			fromPath: target.memberPath,
			toPaths: paths,
			roleKeys: [...new Set(surviving)],
			coveredBirths: false,
		};
	});
}

/* -------------------------------------------------------------------------- */
/* Occurrence reach                                                            */
/* -------------------------------------------------------------------------- */

export type DefinitionOccurrence = {
	readonly rootId: string;
	readonly definitionId: string;
	readonly revision: string;
	readonly contentKey: string;
};

export type AuthoredTargetReach = {
	readonly occurrenceIds: readonly string[];
	/**
	 * True when the target applies to one occurrence only, so only that
	 * occurrence's own product key changes.
	 */
	readonly splitsOccurrenceKey: boolean;
};

/** Which placed occurrences one authored target reaches. */
export function authoredTargetReach(
	target: AuthoredSurfaceTarget,
	occurrences: readonly DefinitionOccurrence[],
	definitionId: string,
): AuthoredTargetReach {
	if (target.scope === 'occurrence') {
		return {
			occurrenceIds: occurrences
				.filter(
					(occurrence) =>
						occurrence.rootId === target.occurrenceId && occurrence.definitionId === definitionId,
				)
				.map((occurrence) => occurrence.rootId),
			splitsOccurrenceKey: true,
		};
	}
	return {
		occurrenceIds: occurrences
			.filter((occurrence) => occurrence.definitionId === definitionId)
			.map((occurrence) => occurrence.rootId),
		splitsOccurrenceKey:
			new Set(
				occurrences
					.filter((occurrence) => occurrence.definitionId === definitionId)
					.map((occurrence) => occurrence.contentKey),
			).size > 1,
	};
}

/**
 * Resolve one anchored detail: the leaf transition must map the point, the
 * mapped point must round-trip, and the role must survive. A turned role's
 * angular coordinate is periodic, so its drift is measured modulo 2π.
 */
function retainAnchoredTarget(
	target: AuthoredSurfaceTarget,
	successor: DefinitionMemberTransition,
): AuthoredTargetOutcome {
	const anchor = target.anchor!;
	if (target.cardinality !== 'singular') {
		return unresolved(target, 'cardinality-conflict');
	}
	const surface = successor.surface;
	if (surface === null) return unresolved(target, 'anchor-lost');
	if (!successor.roleKeysBefore.includes(anchor.roleKey)) return unresolved(target, 'role-missing');
	const mapped = surface.toNew(anchor.roleKey, anchor.intrinsic);
	if (mapped === null || !successor.roleKeysAfter.includes(anchor.roleKey)) {
		return unresolved(target, 'anchor-lost');
	}
	const back = surface.toOld(anchor.roleKey, mapped);
	if (back === null) return unresolved(target, 'anchor-lost');
	// A turned angle is periodic: 0 and 2π are the same physical ray.
	const period = anchor.roleKey.startsWith('meridian:') ? REVOLVE_ANGLE_PERIOD : null;
	const angular = back[1] - anchor.intrinsic[1];
	const wrapped = period === null ? angular : angular - Math.round(angular / period) * period;
	const scale = Math.max(1, Math.abs(anchor.intrinsic[0]), Math.abs(anchor.intrinsic[1]));
	const drift = Math.max(Math.abs(back[0] - anchor.intrinsic[0]), Math.abs(wrapped));
	if (!(drift <= 1e-6 * scale)) return unresolved(target, 'anchor-lost');
	const retainedAnchor: RetainedAnchor = {
		memberPath: successor.afterPath!,
		roleKey: anchor.roleKey,
		intrinsic: mapped,
	};
	const sameMember = successor.afterPath === target.memberPath;
	const targetAllowsRole = target.roleKeys === null || target.roleKeys.includes(anchor.roleKey);
	if (
		sameMember &&
		targetAllowsRole &&
		transitionClassOf(surface, anchor.roleKey) !== 'ambiguous'
	) {
		return {
			kind: 'kept',
			id: target.id,
			memberPath: target.memberPath,
			roleKeys: [anchor.roleKey],
			anchor: retainedAnchor,
		};
	}
	return {
		kind: 'retargeted',
		id: target.id,
		fromPath: target.memberPath,
		toPaths: [successor.afterPath!],
		roleKeys: [anchor.roleKey],
		coveredBirths: false,
		anchors: [retainedAnchor],
	};
}

function unresolved(
	target: AuthoredSurfaceTarget,
	reason: Extract<AuthoredTargetOutcome, { kind: 'unresolved' }>['reason'],
): AuthoredTargetOutcome {
	return { kind: 'unresolved', id: target.id, memberPath: target.memberPath, reason };
}

function transitionClassOf(
	transition: NonNullable<DefinitionMemberTransition['surface']>,
	roleKey: string,
): TransitionClass | null {
	const piece = transition.pieces.find((candidate) => candidate.roleKey === roleKey);
	return piece?.class ?? null;
}
