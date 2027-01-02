import assert from 'node:assert/strict';
import { createAcceptanceCoordinator } from '$lib/authoring/f4/acceptance-coordinator';
import {
	createScenePlanners,
	createObjectDefinitionParametricPlanner,
} from '@portfolio/project-model/scene-planning';
import {
	createUnitAcceptanceAdapter,
	createUnitAcceptancePreparation,
	createUnitPlannerRegistry,
	type ProjectEnvelope,
} from '@portfolio/project-model/units';
import type { AuthoringIntent } from '@portfolio/project-model/f4';

export const now = () => performance.now();
type Share = (next: ProjectEnvelope, previous: ProjectEnvelope) => ProjectEnvelope;
export async function boot(
	env: ProjectEnvelope,
	{
		experimentalShare,
		register,
		member,
	}: { experimentalShare?: Share; register?: boolean; member?: boolean } = {},
) {
	const adapter = createUnitAcceptanceAdapter({ compound: true, resourceStaging: true });
	const admitted = await adapter.admit(env, []);
	if (admitted.kind !== 'admitted') throw Error(JSON.stringify(admitted));
	const sessionEpoch = 'load';
	const raw = createUnitAcceptancePreparation({
		sessionEpoch,
		registry: createUnitPlannerRegistry<ProjectEnvelope>({ resourceStaging: true }),
	});
	const slices = { plan: 0, admit: 0 };
	const host = createAcceptanceCoordinator<ProjectEnvelope>({
		sessionEpoch,
		planners: member
			? [...createScenePlanners(), createObjectDefinitionParametricPlanner()]
			: createScenePlanners(),
		mintRevisionId: (i) => 'rev-' + i,
		baseline: {
			revision: env.acceptedRevision,
			source: admitted.source,
			canonicalJson: admitted.canonicalJson,
			sourceContentId: admitted.sourceContentId,
		},
		preparation: {
			...raw,
			prepare(...args) {
				const t = now();
				try {
					return raw.prepare(...args);
				} finally {
					slices.plan = now() - t;
				}
			},
		},
		adapter: {
			...adapter,
			shareUnchanged(next, prior) {
				const shared = adapter.shareUnchanged!(next, prior);
				if (!experimentalShare) return shared;
				const equivalent = experimentalShare(shared, prior);
				// Same admitted value, rebuilt from equal frozen records. Exercise the adapter's
				// own whole-unit capture again to retain the existing admission on its result.
				if (!register) return equivalent;
				const captured = adapter.shareUnchanged!(shared, equivalent);
				assert.equal(captured.units.scene, equivalent.units.scene);
				return captured;
			},
			async admit(...args) {
				const t = now();
				try {
					return await adapter.admit(...args);
				} finally {
					slices.admit = now() - t;
				}
			},
		},
	});
	let step = 0,
		serial = 0;
	function move(group = false, omitLast = false): AuthoringIntent {
		const { revision, source } = host.current();
		const frame = {
			frame: { origin: [0, 0, 0], yaw: 0 },
			frameReference: { version: 1, kind: 'project-world' },
		};
		const ids = source.units.scene.data.clusters?.[0].memberIds ?? [];
		const delta = (omitLast ? step : step++) % 2 ? -0.01 : 0.01;
		return {
			version: 1,
			kind: group ? 'scene-group-transform' : 'move-horizontal',
			operationId: 'move-' + ++serial,
			expectedRevision: revision,
			allocatedIds: [],
			capturedInputs: [],
			targets: [
				{
					version: 1,
					domain: 'scene',
					revision: { kind: 'exact', contentRevision: source.units.scene.header.contentRevision },
					subject: group ? { kind: 'cluster', id: 'set' } : { kind: 'entity', id: 'chair-0' },
					instancePath: [],
					location: { kind: 'project-root' },
					componentId: null,
					capabilityId: null,
				},
			],
			payload: group
				? {
						...frame,
						clusterId: 'set',
						motion: { kind: 'move', deltaXZ: [delta, 0] },
						contacts: (omitLast ? ids.slice(0, -1) : ids).map((entityId) => ({
							entityId,
							contactMinY: entityId.startsWith('place') ? -0.04 : -0.125,
						})),
					}
				: { ...frame, entityId: 'chair-0', worldXZ: [delta > 0 ? 9.01 : 9, 9], contactMinY: -0.45 },
		};
	}
	async function accept(intent: AuthoringIntent) {
		const t = now();
		const result = await host.accept(intent);
		const elapsed = now() - t;
		if (result.kind !== 'accepted') throw Error(JSON.stringify(result));
		assert.equal(host.current().revision.revisionId, result.afterRevision.revisionId);
		return { ...slices, accept: elapsed };
	}
	return { host, move, accept };
}
