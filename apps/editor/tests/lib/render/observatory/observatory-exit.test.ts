/**
 * E3 Observatory exit at the production owners.
 *
 * Day/night, an E2 cloud transition, two deliberate Artistic Sun changes,
 * downstream optical products, actual F.4 Undo and a cold envelope reopen.
 * No creator UI or second environment authority is introduced.
 */
import { describe, expect, it } from 'vitest';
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
import {
	resolveGeographicBodies,
	resolveGeographicOpticalProduct,
} from '$lib/render/geographic-environment';
import { createUnitProject } from '../../../../../../packages/project-model/tests/__fixtures__/unit-envelope';

const SITE = { latitude: 43.6532, longitude: -79.3832, elevation: 76, northBearing: 0 };
const DAY_UTC = Math.floor(Date.UTC(2026, 5, 21, 16) / 1000);
const NIGHT_UTC = Math.floor(Date.UTC(2026, 5, 22, 4) / 1000);

function skyOf(project: ProjectEnvelope): SceneGeographicSky {
	return project.units.scene.data.environment!.sky as SceneGeographicSky;
}

function opticalOf(project: ProjectEnvelope) {
	return resolveGeographicOpticalProduct(skyOf(project), 'coarse');
}

async function fixture() {
	const baselineSky = geographicSkyFrom({
		site: SITE,
		instant: { utcSeconds: DAY_UTC, offsetMinutes: -240 },
	});
	const scene = createEmptyUnitSceneDocument();
	scene.environment = { sky: baselineSky };
	const project = await createUnitProject({
		id: 'e3-observatory-exit',
		name: 'E3 Observatory exit',
		scene: { ...scene, formatVersion: SCENE_UNIT_FORMAT_VERSION },
	});
	const profile = createUnitAcceptanceProfile({ compound: true, sessionEpoch: 'e3-exit' });
	const coordinator = createAcceptanceCoordinator<ProjectEnvelope>({
		adapter: profile.adapter,
		sessionEpoch: 'e3-exit',
		baseline: {
			revision: project.acceptedRevision,
			source: project,
			canonicalJson: serializeProjectEnvelope(project),
			sourceContentId: await computeEnvelopeSourceContentId(project),
		},
		preparation: { registry: profile.registry, prepare: profile.prepare },
		mintRevisionId: (ordinal) => `e3-exit-revision-${ordinal + 1}`,
	});
	let operation = 0;
	const accept = async (payload: Record<string, unknown>) => {
		const intent = {
			version: 1,
			kind: SCENE_GEOGRAPHIC_SKY_UPDATE_KIND,
			operationId: `e3-exit-op-${++operation}`,
			expectedRevision: coordinator.acceptedRevision(),
			targets: [],
			payload,
			capturedInputs: [],
			allocatedIds: [],
		} as AuthoringIntent;
		const outcome = await coordinator.accept(intent);
		expect(outcome.kind).toBe('accepted');
		if (outcome.kind !== 'accepted') throw new Error(`accept refused: ${outcome.kind}`);
		return outcome;
	};
	return { coordinator, baselineSky, accept };
}

describe('E3 Observatory exit', () => {
	it('follows day/night, weather, two Artistic pins, Undo and cold reopen', async () => {
		const { coordinator, baselineSky, accept } = await fixture();
		const baseline = opticalOf(coordinator.current().source);
		expect(baseline.sun.altitudeDegrees).toBeGreaterThan(45);
		const dayLux = baseline.sun.directNormalIlluminance[1];
		expect(dayLux).toBeGreaterThan(1);

		const night = await accept({ instant: { utcSeconds: NIGHT_UTC } });
		const nightSky = skyOf(night.snapshot.domain.source);
		const nightProduct = opticalOf(night.snapshot.domain.source);
		expect(nightSky.instant.utcSeconds).toBe(NIGHT_UTC);
		expect(nightProduct.sun.altitudeDegrees).toBeLessThan(0);
		expect(nightProduct.sun.directNormalIlluminance[1]).toBeLessThan(dayLux);

		const day = await accept({ instant: { utcSeconds: DAY_UTC } });
		const daySky = skyOf(day.snapshot.domain.source);
		const dayProduct = opticalOf(day.snapshot.domain.source);
		expect(dayProduct.sun.altitudeDegrees).toBeGreaterThan(45);

		// E2 weather is a sparse edit to the same accepted geographic Sky. The
		// cloud layer must move the downstream optical product through F.4, not a
		// test-only local object.
		const layer = {
			base: 300,
			top: 900,
			originX: 0,
			originZ: 0,
			phaseX: 0,
			phaseZ: 0,
			coverage: 1,
			opticalDepth: 12,
			seed: 7,
			precipitation: 0,
		};
		const cloudy = await accept({ clouds: layer });
		const cloudySky = skyOf(cloudy.snapshot.domain.source);
		expect(cloudySky.clouds).toEqual(layer);
		const cloudyProduct = opticalOf(cloudy.snapshot.domain.source);
		expect(cloudyProduct.opticalKey).not.toBe(dayProduct.opticalKey);
		expect(cloudyProduct.sun.directNormalIlluminance[1]).toBeLessThan(
			dayProduct.sun.directNormalIlluminance[1],
		);

		const first = await accept({ artistic: { sunDirection: [0, 1, 0] } });
		const firstSky = skyOf(first.snapshot.domain.source);
		expect(firstSky.artistic?.sunDirection).toEqual([0, 1, 0]);
		const firstBodies = resolveGeographicBodies(firstSky);
		expect(firstBodies.sun.direction[0]).toBeCloseTo(0, 12);
		expect(firstBodies.sun.direction[1]).toBeCloseTo(1, 12);
		expect(firstBodies.sun.direction[2]).toBeCloseTo(0, 12);
		const firstProduct = opticalOf(first.snapshot.domain.source);
		expect(firstProduct.artistic).toBe(true);

		const second = await accept({ artistic: { sunDirection: [0.6, 0.8, 0] } });
		const secondSky = skyOf(second.snapshot.domain.source);
		expect(secondSky.artistic?.sunDirection).toEqual([0.6, 0.8, 0]);
		const secondBodies = resolveGeographicBodies(secondSky);
		expect(secondBodies.sun.direction[0]).toBeCloseTo(0.6, 12);
		expect(secondBodies.sun.direction[1]).toBeCloseTo(0.8, 12);
		const secondProduct = opticalOf(second.snapshot.domain.source);
		expect(secondProduct.opticalKey).not.toBe(firstProduct.opticalKey);

		// Actual F.4 Undo: the first returns the first Artistic pin, the next
		// returns the cloudy source, and the last returns the accepted day source.
		// Content identity, not a lookalike.
		const undoPin = await coordinator.undo();
		expect(undoPin.kind).toBe('restored');
		if (undoPin.kind !== 'restored') return;
		expect(skyOf(coordinator.current().source).artistic?.sunDirection).toEqual([0, 1, 0]);
		const undoArtistic = await coordinator.undo();
		expect(undoArtistic.kind).toBe('restored');
		if (undoArtistic.kind !== 'restored') return;
		expect(undoArtistic.restoredContentId).toBe(cloudy.snapshot.sourceContentId);
		expect(skyOf(coordinator.current().source).artistic).toBeUndefined();
		expect(skyOf(coordinator.current().source).clouds).toEqual(layer);
		const undoCloud = await coordinator.undo();
		expect(undoCloud.kind).toBe('restored');
		if (undoCloud.kind !== 'restored') return;
		expect(undoCloud.restoredContentId).toBe(day.snapshot.sourceContentId);
		expect(skyOf(coordinator.current().source).clouds).toBeUndefined();
		expect(opticalOf(coordinator.current().source).opticalKey).toBe(dayProduct.opticalKey);
		expect(opticalOf(coordinator.current().source).sun.altitudeDegrees).toBeGreaterThan(45);

		// Cold reopen: canonical JSON, strict envelope validation, then the same
		// downstream body/optical fields.
		const bytes = serializeProjectEnvelope(coordinator.current().source);
		const reopened = validateProjectEnvelope(JSON.parse(bytes));
		expect(reopened.success).toBe(true);
		if (!reopened.success) return;
		const runtime = prepareUnitRuntime(reopened.envelope);
		expect(runtime.kind).toBe('ready');
		const reopenedProduct = opticalOf(reopened.envelope);
		expect(reopenedProduct.opticalKey).toBe(opticalOf(coordinator.current().source).opticalKey);
		expect(reopenedProduct.sun.altitudeDegrees).toBeCloseTo(
			opticalOf(coordinator.current().source).sun.altitudeDegrees,
			9,
		);
		expect(skyOf(reopened.envelope)).toEqual(skyOf(coordinator.current().source));
		expect(baselineSky.site).toEqual(SITE);
	}, 15_000);
});
