/**
 * Linked Glow referential integrity for Scene planners.
 *
 * The document codec is the authority that *refuses* a dangling, non-Point or
 * cross-group `fixtureGlow`. A planner that removes or re-groups its referent
 * must therefore clear the link in the very same write rather than produce a
 * candidate the next admission would reject. There is no inferred repair: a
 * cleared link means the model is no longer linked, and the authored uniform is
 * untouched.
 */

import type { SceneDocument, SceneEntity } from '../scene';

export type ClearedFixtureGlow = {
	readonly entities: SceneEntity[];
	/** Receivers whose link this write removed, in document order. */
	readonly clearedEntityIds: string[];
};

/**
 * Clear every link the given document can no longer honour.
 *
 * A link survives only while it names an existing Point light that shares the
 * receiver's cluster. Everything else is removed; no emitter is re-pointed at a
 * neighbour, because a Glow link is authored ownership, never proximity.
 */
export function clearInvalidFixtureGlow(
	document: Pick<SceneDocument, 'entities' | 'clusters'>,
): ClearedFixtureGlow {
	const entityById = new Map(document.entities.map((entity) => [entity.id, entity]));
	const clusterOf = new Map<string, string>();
	for (const cluster of document.clusters ?? []) {
		for (const memberId of cluster.memberIds) clusterOf.set(memberId, cluster.id);
	}
	const clearedEntityIds: string[] = [];
	const entities = document.entities.map((entity) => {
		if (entity.kind !== 'model' || entity.fixtureGlow === undefined) return entity;
		const emitter = entityById.get(entity.fixtureGlow.emitterId);
		const valid =
			emitter !== undefined &&
			emitter.kind === 'light' &&
			emitter.light === 'point' &&
			clusterOf.get(entity.id) !== undefined &&
			clusterOf.get(entity.id) === clusterOf.get(emitter.id);
		if (valid) return entity;
		const { fixtureGlow: _cleared, ...rest } = entity;
		clearedEntityIds.push(entity.id);
		return rest as SceneEntity;
	});
	return { entities, clearedEntityIds };
}

/** Drop the link from one detached copy; an ungrouped copy owns no emitter. */
export function withoutFixtureGlow(entity: SceneEntity): SceneEntity {
	if (entity.kind !== 'model' || entity.fixtureGlow === undefined) return entity;
	const { fixtureGlow: _cleared, ...rest } = entity;
	return rest as SceneEntity;
}
