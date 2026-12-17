// The editor's E3 witness builder supplies a compiled opening and captured V1
// triangles. This bounded architectural study never claims to query the maquette.
import {
	apertureFixture,
	upwardReceiver,
} from "$lib/../../tests/lib/render/observatory/v1-fixture";
import {
	inverseSunlight,
	proposeArtisticSunlight,
	sunlightAcceptance,
	apertureKey,
} from "$lib/render/observatory/inverse-sunlight";
import { resolveGeographicEnvironment } from "$lib/render/geographic-environment";

export function meter(sky) {
	const { meterIlluminance, meteredGain } = resolveGeographicEnvironment(
		sky,
		undefined,
		{ quality: "coarse" },
	);
	return {
		lux: meterIlluminance,
		ev: Math.round(Math.log2(meteredGain) * 1000) / 1000,
	};
}
export async function study({
	sky,
	yearOnly,
	point,
	opening,
	shutter,
	quick,
	revision,
}) {
	const fixture = await apertureFixture({
		label: "west",
		openingWidth: 1.4,
		openingHeight: 2,
		sill: 0.5,
		shutter,
	});
	const scene = quick && !shutter ? undefined : fixture.scene;
	const aperture = {
		id: "opening",
		point: [0, opening, 0],
		evaluated: fixture.evaluated,
	};
	const binding = {
		revision: { projectId: "west", revisionId: String(revision) },
		sourceContentId: JSON.stringify([revision, point, opening, shutter, quick]),
	};
	const year = new Date(
		(sky.instant.utcSeconds + sky.instant.offsetMinutes * 60) * 1000,
	).getUTCFullYear();
	const request = {
		sky,
		binding,
		receiver: upwardReceiver(point),
		receiverPoint: point,
		scene,
		aperture,
		angularToleranceDegrees: 0.2,
		calendar: yearOnly
			? {
					kind: "interval",
					startDate: year + "-01-01",
					endDate: year + "-12-31",
				}
			: { kind: "day" },
	};
	const result = inverseSunlight(request);
	const custom = proposeArtisticSunlight(request);
	const choices = result.candidates.slice(0, 6);
	if (
		custom &&
		["visible", "approximate"].includes(custom.certificate.status) &&
		!["indeterminate", "invalid", "artistic-pin"].includes(result.status)
	)
		choices.push(custom);
	return {
		summary: {
			status: result.status,
			incomplete:
				!result.temporalComplete ||
				!result.opticalComplete ||
				!result.opticalResolved,
			items: choices.map(
				({ kind, civilDate, localTime, utcSeconds, certificate: c }) => ({
					manual: kind === "artistic",
					date: civilDate,
					time: localTime,
					utcSeconds,
					direction: c.direction,
					approx: !c.definitive,
					mm: Math.round(c.metric.missMeters * 1000),
				}),
			),
		},
		accept(index, currentSky, liveRevision, allowApproximate) {
			if (revision !== liveRevision || !choices[index])
				return { kind: "refused" };
			return sunlightAcceptance(currentSky, choices[index], {
				allowApproximate,
				current: () => ({
					...binding,
					apertureKey: apertureKey(aperture),
					opticalEpoch: scene?.epoch() ?? null,
				}),
			});
		},
	};
}
