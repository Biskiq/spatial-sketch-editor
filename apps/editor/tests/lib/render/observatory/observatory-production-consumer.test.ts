/**
 * E3 production optical consumer witness.
 *
 * The proposal is accepted through `createGeographicAuthoring` and the real
 * F.4 acceptance coordinator. The accepted source is then read by the World's
 * own `worldEnvironmentLook`, which is the downstream lighting resolver, not a
 * test-only copy of the optical product. Undo restores the exact accepted
 * content, and a cold validated envelope resolves the same light.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import type { AuthoringIntent } from '@portfolio/project-model/f4';
import {
	computeEnvelopeSourceContentId,
	createEmptyUnitSceneDocument,
	geographicSkyFrom,
	prepareUnitRuntime,
	serializeProjectEnvelope,
	validateProjectEnvelope,
	SCENE_UNIT_FORMAT_VERSION,
	type ProjectEnvelope,
	type SceneGeographicSky,
} from '@portfolio/project-model/units';
import {
	createUnitAcceptanceProfile,
	SCENE_GEOGRAPHIC_SKY_UPDATE_KIND,
} from '@portfolio/project-model/units/planning';
import { createAcceptanceCoordinator } from '$lib/authoring/f4/acceptance-coordinator';
import { createUnitProject } from '../../../../../../packages/project-model/tests/__fixtures__/unit-envelope';
import { createGeographicAuthoring } from '$lib/authoring/look/look-geographic';
import { worldEnvironmentLook } from '$lib/render/world-environment';
import {
	apertureKey,
	inverseSunlight,
} from '$lib/render/observatory/inverse-sunlight';
import { apertureFixture, upwardReceiver, type ApertureFixture } from './v1-fixture';

const SITE = { latitude: 0, longitude: 0, elevation: 0, northBearing: 0 };
const BASELINE_UTC = Math.floor(Date.UTC(2026, 2, 20, 0) / 1000);
const DATE = '2026-03-20';

let open: ApertureFixture;

beforeAll(async () => {
	open = await apertureFixture({
		label: 'e3-production-consumer',
		openingHeight: 1,
		openingWidth: 1.4,
	});
});

function skyOf(project: ProjectEnvelope): SceneGeographicSky {
	return project.units.scene.data.environment!.sky as SceneGeographicSky;
}

async function fixture() {
	const baselineSky = geographicSkyFrom({
		site: SITE,
		instant: { utcSeconds: BASELINE_UTC, offsetMinutes: 0 },
	});
	const scene = createEmptyUnitSceneDocument();
	scene.environment = { sky: baselineSky };
	const project = await createUnitProject({
		id: 'e3-production-consumer',
		name: 'E3 production consumer',
		scene: { ...scene, formatVersion: SCENE_UNIT_FORMAT_VERSION },
	});
	const profile = createUnitAcceptanceProfile({ compound: true, sessionEpoch: 'e3-consumer' });
	const coordinator = createAcceptanceCoordinator<ProjectEnvelope>({
		adapter: profile.adapter,
		sessionEpoch: 'e3-consumer',
		baseline: {
			revision: project.acceptedRevision,
			source: project,
			canonicalJson: serializeProjectEnvelope(project),
			sourceContentId: await computeEnvelopeSourceContentId(project),
		},
		preparation: { registry: profile.registry, prepare: profile.prepare },
		mintRevisionId: (ordinal) => `e3-consumer-revision-${ordinal + 1}`,
	});
	let operation = 0;
	const authoring = createGeographicAuthoring({
		write: async (kind, payload, expectedRevision) => {
			const intent = {
				version: 1,
				kind,
				operationId: `e3-consumer-op-${++operation}`,
				expectedRevision: expectedRevision ?? coordinator.acceptedRevision(),
				targets: [],
				payload,
				capturedInputs: [],
				allocatedIds: [],
			} as AuthoringIntent;
			const outcome = await coordinator.accept(intent);
			return outcome.kind === 'accepted';
		},
		gesture: { cancel() {} } as never,
		revision: () => coordinator.acceptedRevision(),
		sky: () => skyOf(coordinator.current().source),
	});
	return { coordinator, authoring, baselineSky };
}

describe('E3 production optical consumer', () => {
	it('accepts a proposal through F.4, relights the World, Undoes and reopens cold', { timeout: 60_000 }, async () => {
		const { coordinator, authoring, baselineSky } = await fixture();
		const baselineContentId = coordinator.current().sourceContentId;
		const baselineLook = worldEnvironmentLook(baselineSky);
		expect(baselineLook?.kind).toBe('geographic');

		const binding = {
			revision: coordinator.acceptedRevision(),
			sourceContentId: baselineContentId,
		};
		const result = inverseSunlight({
			sky: baselineSky,
			calendar: { kind: 'date', date: DATE },
			aperture: { id: 'opening', point: open.a, evaluated: open.evaluated },
			binding,
			receiver: upwardReceiver(open.p),
			receiverPoint: open.p,
			angularToleranceDegrees: 0.05,
			scene: open.scene,
		});
		expect(result.candidates.length).toBeGreaterThan(0);
		const candidate = result.candidates[0]!;
		expect(candidate.source).not.toBeNull();
		expect(candidate.utcSeconds).not.toBe(BASELINE_UTC);

		const accepted = await authoring.acceptSunlight(candidate, {
			allowApproximate: !candidate.certificate.definitive,
			current: () => ({
				revision: coordinator.acceptedRevision(),
				sourceContentId: coordinator.current().sourceContentId,
				apertureKey: apertureKey({
					id: 'opening',
					point: open.a,
					evaluated: open.evaluated,
				}),
				opticalEpoch: open.scene.epoch(),
			}),
		});
		expect(accepted).toBe(true);
		expect(coordinator.current().sourceContentId).not.toBe(baselineContentId);
		expect(skyOf(coordinator.current().source).instant.utcSeconds).toBe(candidate.utcSeconds);

		// The actual World consumer resolves the accepted instant's light.
		const acceptedLook = worldEnvironmentLook(skyOf(coordinator.current().source));
		expect(acceptedLook?.kind).toBe('geographic');
		if (acceptedLook?.kind !== 'geographic') throw new Error('accepted look is not geographic');
		expect(acceptedLook.recipeKey).not.toBe(
			baselineLook?.kind === 'geographic' ? baselineLook.recipeKey : null,
		);
		expect(acceptedLook.lightIntensity).toBeGreaterThan(0);
		expect(acceptedLook.direction).not.toEqual(
			baselineLook?.kind === 'geographic' ? baselineLook.direction : null,
		);
		expect(skyOf(coordinator.current().source).artistic).toBeUndefined();

		const undo = await coordinator.undo();
		expect(undo.kind).toBe('restored');
		if (undo.kind !== 'restored') return;
		expect(undo.restoredContentId).toBe(baselineContentId);
		const undoneLook = worldEnvironmentLook(skyOf(coordinator.current().source));
		expect(undoneLook?.kind).toBe('geographic');
		if (undoneLook?.kind !== 'geographic') throw new Error('undone look is not geographic');
		expect(undoneLook.recipeKey).toBe(
			baselineLook?.kind === 'geographic' ? baselineLook.recipeKey : null,
		);

		const bytes = serializeProjectEnvelope(coordinator.current().source);
		const reopened = validateProjectEnvelope(JSON.parse(bytes));
		expect(reopened.success).toBe(true);
		if (!reopened.success) return;
		const runtime = prepareUnitRuntime(reopened.envelope);
		expect(runtime.kind).toBe('ready');
		const coldLook = worldEnvironmentLook(skyOf(reopened.envelope));
		expect(coldLook?.kind).toBe('geographic');
		if (coldLook?.kind !== 'geographic') throw new Error('cold look is not geographic');
		expect(coldLook.recipeKey).toBe(undoneLook.recipeKey);
		expect(coldLook.direction).toEqual(undoneLook.direction);
		expect(skyOf(reopened.envelope)).toEqual(skyOf(coordinator.current().source));
	});
});
