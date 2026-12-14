/**
 * S2 · a definition surface answer read from the production optical owner.
 *
 * V1's `OpticalScene` already answers "what did the ray hit?": the occurrence
 * path, the source triangle in the captured mesh, the barycentrics, the world
 * point and the winding parity. S2's job is only to name that point on the
 * definition: which member path, which role key, which intrinsic `(s, θ)` or
 * profile coordinate, and whether the answer is persistent.
 *
 * The mesh is a captured copy of the drawn body, so `sourceTriangle` indexes
 * the same evaluated triangle the definition chart is keyed by, and
 * `barycentric` is in that triangle's own vertex order. No position lookup and
 * no triangle-index identity is used: the member path comes from the occurrence
 * path the draw root registered, and the role comes from the kernel chart.
 */
import { formSurfacePoint, type FormMesh } from '@portfolio/geometry-core';
import type { ObjectMemberPath } from '@portfolio/project-model/scene-planning';
import { memberFrame, type EvaluatedDefinition, type EvaluatedMember } from '../definition-geometry';
import type { SurfaceAnswer } from './trace-correspondence';

export const DEFINITION_HIT_VERSION = 'editor/definition-hit/1';

export type Vec3 = readonly [number, number, number];

/**
 * The production capture's instance path for one assembly member: the
 * registered root id, the member id the draw root tags, then the child indices
 * of the part group and its mesh. `definitionSurfaceHit` reads only the first
 * three entries, so a deeper draw structure stays valid.
 */
export function definitionOccurrencePath(
	rootId: string,
	memberId: string,
	childIndices: readonly number[] = [],
): string {
	return JSON.stringify(['scene-entity', rootId, memberId, ...childIndices]);
}

/** Read the root and member ids back out of a capture instance path. */
export function definitionOccurrenceOf(
	instancePath: string,
): { readonly rootId: string; readonly memberId: string } | null {
	let parsed: unknown;
	try {
		parsed = JSON.parse(instancePath);
	} catch {
		return null;
	}
	if (!Array.isArray(parsed) || parsed.length < 3) return null;
	const [kind, rootId, memberId] = parsed;
	if (kind !== 'scene-entity' || typeof rootId !== 'string' || typeof memberId !== 'string') return null;
	return { rootId, memberId };
}

export type DefinitionSurfaceHit = {
	readonly version: typeof DEFINITION_HIT_VERSION;
	readonly instancePath: string;
	readonly memberPath: ObjectMemberPath;
	readonly meshRevision: string;
	/** The same shape S1 answers, so every S1 consumer reads it unchanged. */
	readonly answer: Extract<SurfaceAnswer, { kind: 'persistent' }>;
	/** World point and normal exactly as the optical owner reported them. */
	readonly worldPosition: Vec3;
	readonly transformParity: 1 | -1;
};

export type DefinitionHitRefusal = {
	readonly kind: 'refused';
	readonly instancePath: string;
	readonly code:
		| 'unknown-occurrence-path'
		| 'unknown-member'
		| 'no-surface'
		| 'unknown-triangle'
		| 'bad-barycentric'
		| 'chart-refused';
};

/** The evaluated member a capture path belongs to, or null. */
export function memberOfOccurrence(
	evaluated: EvaluatedDefinition,
	instancePath: string,
): { readonly memberPath: ObjectMemberPath; readonly member: EvaluatedMember } | null {
	const occurrence = definitionOccurrenceOf(instancePath);
	if (occurrence === null) return null;
	// The capture path already names the member id; a repeat member keeps the
	// same member id in its own path, so the match is by identity, not ordinal.
	const member =
		evaluated.members.find((candidate) => candidate.memberId === occurrence.memberId) ?? null;
	return member === null ? null : { memberPath: member.path, member };
}

/**
 * Answer one optical hit on a captured definition body.
 *
 * `worldPosition` is copied from the hit; the role and intrinsic come from the
 * kernel chart at the hit's own source triangle and barycentrics, so the answer
 * survives a different capture order or a different triangle index.
 */
export function definitionSurfaceHit(input: {
	readonly instancePath: string;
	readonly meshRevision: string;
	readonly sourceTriangle: number;
	readonly barycentric: readonly [number, number, number];
	readonly worldPosition: Vec3;
	readonly windingParity: 1 | -1;
	readonly evaluated: EvaluatedDefinition;
	readonly memberPath?: ObjectMemberPath;
}): DefinitionSurfaceHit | DefinitionHitRefusal {
	const located = memberOfOccurrence(input.evaluated, input.instancePath);
	const memberPath = input.memberPath ?? located?.memberPath;
	const member =
		memberPath === undefined
			? null
			: (input.evaluated.members.find((candidate) => candidate.path === memberPath) ?? null);
	const refuse = (code: DefinitionHitRefusal['code']): DefinitionHitRefusal => ({
		kind: 'refused',
		instancePath: input.instancePath,
		code,
	});
	if (member === null || located === null) return refuse('unknown-member');
	if (member.surface === null) return refuse('no-surface');
	const mesh: FormMesh = member.surface.surface.mesh;
	if (!Number.isInteger(input.sourceTriangle) || input.sourceTriangle < 0) return refuse('unknown-triangle');
	if (input.sourceTriangle * 3 + 2 >= mesh.indices.length) return refuse('unknown-triangle');
	if (
		!input.barycentric.every(
			(weight) => Number.isFinite(weight) && weight >= -1e-6 && weight <= 1 + 1e-6,
		)
	)
		return refuse('bad-barycentric');
	const point = formSurfacePoint(mesh, memberFrame(member.surface.surface), input.sourceTriangle, input.barycentric);
	if ('kind' in point) return refuse('chart-refused');
	const chartParity = point.parity;
	return {
		version: DEFINITION_HIT_VERSION,
		instancePath: input.instancePath,
		memberPath: member.path,
		meshRevision: input.meshRevision,
		answer: {
			kind: 'persistent',
			owner: 'form',
			roleKey: point.roleKey,
			chartKind: point.chart,
			orientedSide:
				point.role.kind === 'cap'
					? point.role.cap
					: point.role.kind === 'side'
						? point.role.loopKind === 'outer'
							? 'outward'
							: 'hole'
						: 'outward',
			intrinsic: point.intrinsic,
			position: point.position,
			normal: point.normal,
			dPda: point.dPda,
			dPdb: point.dPdb,
			chartParity,
			hints: point.hints,
		},
		worldPosition: input.worldPosition,
		transformParity: input.windingParity,
	};
}
