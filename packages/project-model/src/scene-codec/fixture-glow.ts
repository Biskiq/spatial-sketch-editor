/**
 * The project Scene's linked Glow referent check.
 *
 * A link must name an existing Point in the receiver's own group. A dangling,
 * non-Point or cross-group referent is a structural refusal, never an inferred
 * link, and an ungrouped receiver cannot own one: the association is defined by
 * the group the fixture was placed as.
 */
import type { SceneDocumentIssue } from './types';
import { addIssue } from './readers';
import type { SceneEntity } from '../scene';

export function validateFixtureGlowLinks(
	entities: readonly SceneEntity[],
	clusters: readonly { readonly memberIds: readonly string[] }[] | undefined,
	issues: SceneDocumentIssue[],
): void {
	const entityById = new Map(entities.map((entity) => [entity.id, entity]));
	const clusterOf = new Map<string, number>();
	for (const [index, cluster] of (clusters ?? []).entries()) {
		for (const memberId of cluster.memberIds) clusterOf.set(memberId, index);
	}
	for (const [index, entity] of entities.entries()) {
		if (entity.kind !== 'model' || entity.fixtureGlow === undefined) continue;
		const path = `$.entities[${index}].fixtureGlow.emitterId`;
		const emitter = entityById.get(entity.fixtureGlow.emitterId);
		if (emitter === undefined) {
			addIssue(
				issues,
				path,
				'unknown_fixture_emitter',
				`Unknown linked Glow emitter: ${entity.fixtureGlow.emitterId}`,
			);
			continue;
		}
		if (emitter.kind !== 'light' || emitter.light !== 'point') {
			addIssue(
				issues,
				path,
				'fixture_glow_not_point',
				`A linked Glow needs a Point emitter, not "${entity.fixtureGlow.emitterId}"`,
			);
			continue;
		}
		const own = clusterOf.get(entity.id);
		if (own === undefined || own !== clusterOf.get(emitter.id)) {
			addIssue(
				issues,
				path,
				'fixture_glow_cross_group',
				`Linked Glow emitter "${entity.fixtureGlow.emitterId}" is not in the receiver's group`,
			);
		}
	}
}
