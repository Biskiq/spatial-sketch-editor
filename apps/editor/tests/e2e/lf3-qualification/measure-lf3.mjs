#!/usr/bin/env node
/**
 * LF3 qualification measurements.
 *
 *   node tests/e2e/lf3-qualification/measure-lf3.mjs [evidence-dir] [report.json]
 *
 * Reads the browser witness JSON written by run.mjs. The witness already
 * records the exact 5x5 sRGB sample means for the chart, so this script does
 * not resample PNGs and cannot drift from the frame the browser actually saw.
 *
 * Thresholds:
 *  - P5 controlled metal contrast (steel vs brass local luma) >= 0.03
 *  - matte and Artwork local-vs-fallback CIEDE2000 <= 2
 *  - teardown: zero live targets/bytes/products, zero stale installs, every
 *    completed capture installed, every filter run belongs to a capture
 *  - parallax: the recorded raw/projected readings must agree with their own
 *    expected faces. A mismatch is reported, never converted into a pass.
 */
import { readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const evidenceDir = resolve(process.argv[2] ?? join(import.meta.dirname, 'evidence'));
const reportPath = resolve(
	process.argv[3] ?? join(evidenceDir, 'measure-lf3.json'),
);

const REC709 = [0.2126, 0.7152, 0.0722];

function luma(rgb) {
	return rgb[0] * REC709[0] + rgb[1] * REC709[1] + rgb[2] * REC709[2];
}

function srgbToLinear(value) {
	return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function linearToXyz(rgb) {
	const r = srgbToLinear(rgb[0]);
	const g = srgbToLinear(rgb[1]);
	const b = srgbToLinear(rgb[2]);
	return [
		0.4124564 * r + 0.3575761 * g + 0.1804375 * b,
		0.2126729 * r + 0.7151522 * g + 0.072175 * b,
		0.0193339 * r + 0.119192 * g + 0.9503041 * b,
	];
}

function xyzToLab(rgb) {
	const [x, y, z] = linearToXyz(rgb);
	const white = [0.95047, 1, 1.08883];
	const epsilon = (6 / 29) ** 3;
	const f = (value) =>
		value > epsilon ? Math.cbrt(value) : value / (3 * (6 / 29) ** 2) + 4 / 29;
	const fx = f(x / white[0]);
	const fy = f(y / white[1]);
	const fz = f(z / white[2]);
	return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

const degrees = (radians) => (radians * 180) / Math.PI;
const radians = (degreesValue) => (degreesValue * Math.PI) / 180;

/** Sharma, Wu & Dalal (2005) CIEDE2000, with all hue branches explicit. */
export function ciede2000(first, second) {
	const [l1, a1, b1] = first;
	const [l2, a2, b2] = second;
	const c1 = Math.hypot(a1, b1);
	const c2 = Math.hypot(a2, b2);
	const cBar = (c1 + c2) / 2;
	const cBar7 = cBar ** 7;
	const g = 0.5 * (1 - Math.sqrt(cBar7 / (cBar7 + 25 ** 7)));
	const a1p = (1 + g) * a1;
	const a2p = (1 + g) * a2;
	const c1p = Math.hypot(a1p, b1);
	const c2p = Math.hypot(a2p, b2);
	const hue = (a, b) => (Math.abs(a) + Math.abs(b) === 0 ? 0 : (degrees(Math.atan2(b, a)) + 360) % 360);
	const h1p = hue(a1p, b1);
	const h2p = hue(a2p, b2);
	const deltaLp = l2 - l1;
	const deltaCp = c2p - c1p;
	let deltahp = 0;
	if (c1p * c2p !== 0) {
		deltahp = h2p - h1p;
		if (deltahp > 180) deltahp -= 360;
		else if (deltahp < -180) deltahp += 360;
	}
	const deltaHp = 2 * Math.sqrt(c1p * c2p) * Math.sin(radians(deltahp) / 2);
	const lBar = (l1 + l2) / 2;
	const cBarp = (c1p + c2p) / 2;
	let hBarp = h1p + h2p;
	if (c1p * c2p === 0) hBarp = h1p + h2p;
	else if (Math.abs(h1p - h2p) <= 180) hBarp = (h1p + h2p) / 2;
	else if (h1p + h2p < 360) hBarp = (h1p + h2p + 360) / 2;
	else hBarp = (h1p + h2p - 360) / 2;
	const t =
		1 -
		0.17 * Math.cos(radians(hBarp - 30)) +
		0.24 * Math.cos(radians(2 * hBarp)) +
		0.32 * Math.cos(radians(3 * hBarp + 6)) -
		0.2 * Math.cos(radians(4 * hBarp - 63));
	const deltaTheta = 30 * Math.exp(-(((hBarp - 275) / 25) ** 2));
	const cBarp7 = cBarp ** 7;
	const rc = 2 * Math.sqrt(cBarp7 / (cBarp7 + 25 ** 7));
	const sl = 1 + (0.015 * (lBar - 50) ** 2) / Math.sqrt(20 + (lBar - 50) ** 2);
	const sc = 1 + 0.045 * cBarp;
	const sh = 1 + 0.015 * cBarp * t;
	const rt = -Math.sin(radians(2 * deltaTheta)) * rc;
	const lTerm = deltaLp / sl;
	const cTerm = deltaCp / sc;
	const hTerm = deltaHp / sh;
	return Math.sqrt(lTerm ** 2 + cTerm ** 2 + hTerm ** 2 + rt * cTerm * hTerm);
}

function assertNear(label, actual, expected, tolerance = 1e-4) {
	if (Math.abs(actual - expected) > tolerance) {
		throw new Error(`${label}: expected ${expected}, measured ${actual}`);
	}
}

// Guard the implementation against the published verification pairs before it
// decides whether the evidence passes.
const referencePairs = [
	[[50, 2.6772, -79.7751], [50, 0, -82.7485], 2.0425],
	[[50, 3.1571, -77.2803], [50, 0, -82.7485], 2.8615],
	[[50, 2.8361, -74.02], [50, 0, -82.7485], 3.4412],
];
for (const [left, right, expected] of referencePairs) {
	assertNear('CIEDE2000 reference', ciede2000(left, right), expected, 5e-4);
}

function deltaE00(leftRgb, rightRgb) {
	return ciede2000(xyzToLab(leftRgb), xyzToLab(rightRgb));
}

function readLocal(record) {
	return record?.state?.local ?? record?.local ?? null;
}

function measureBackend(backend, data) {
	const localSamples = data.localSamples ?? {};
	const fallbackSamples = data.fallbackSamples ?? {};
	const steel = localSamples.steel;
	const brass = localSamples.brass;
	if (!Array.isArray(steel) || !Array.isArray(brass)) {
		throw new Error(`${backend}: chart-local steel/brass samples are missing`);
	}
	const steelLuma = luma(steel);
	const brassLuma = luma(brass);
	const metalContrast = Math.abs(steelLuma - brassLuma);
	const matteDeltaE = deltaE00(localSamples.matte, fallbackSamples.matte);
	const artworkDeltaE = deltaE00(localSamples.artwork, fallbackSamples.artwork);

	const teardownLocal = readLocal(data.teardown);
	const churnBefore = data.churn?.before ? readLocal(data.churn.before) : null;
	const churnAfter = data.churn?.after ? readLocal(data.churn.after) : null;
	const resourceChecks = {
		teardownLiveProducts: data.teardown?.liveProducts === 0,
		teardownLiveBytes: teardownLocal?.liveBytes === 0,
		teardownLiveTargets: teardownLocal?.liveTargets === 0,
		teardownAllTargets: teardownLocal?.resources.totalTargets === 0,
		teardownAllBytes: teardownLocal?.resources.totalBytes === 0,
		teardownStaleCaptures: teardownLocal?.staleCaptures === 0,
		storeStaleResults: data.teardown?.state?.store?.staleResults === 0,
		everyCaptureInstalled:
			teardownLocal !== null && teardownLocal.installs === teardownLocal.captures,
		everyCaptureFiltered:
			teardownLocal !== null && teardownLocal.filterRuns === teardownLocal.captures,
		peakAtLeastLive:
			teardownLocal !== null &&
			teardownLocal.liveBytes <= teardownLocal.peakLiveBytes,
		cancellationObserved:
			teardownLocal !== null && teardownLocal.cancelledFaces > 0,
		storePeakReady:
			(data.teardown?.state?.store?.peakReady ?? 99) <= 3,
		peakStagingTargets:
			(teardownLocal?.resources?.peakStagingTargets ?? 99) <= 2,
		peakTotalBytesBounded:
			(teardownLocal?.resources?.peakTotalBytes ?? Infinity) <= 24 * 1024 * 1024,
	};
	const resourceOk = Object.values(resourceChecks).every(Boolean);

	const marker = data.planarMarker ?? null;
	const lifted = data.liftedSectioned ?? null;
	const late = data.lateAsset ?? null;
	const recovery = data.generationRecovery ?? null;
	const imported = data.importedExtent ?? null;
	const movingHighlight = data.movingHighlight ?? null;
	const movingMaps = data.movingMaps ?? null;
	const oracle = data.inspectionOracle ?? null;
	const maxAbs = (values) => Math.max(0, ...(values ?? []).map((value) => Math.abs(value)));
	const exitChecks = {
		planarMarkerWithinTolerance:
			marker !== null &&
			Array.isArray(marker.poses) &&
			marker.poses.length === 2 &&
			marker.poses.every(
				(pose) =>
					pose.pixels > 0 &&
					pose.errorPx !== null &&
					pose.errorPx <= pose.tolerancePx &&
					pose.exitErrorM < 0.05,
			) &&
			marker.poseShiftPx > 10,
		liftedSectionedCaptured:
			lifted !== null && lifted.keyChanged === true && maxAbs(lifted.delta) > 0.001,
		lateAssetCaptured:
			late !== null &&
			late.keyChanged === true &&
			maxAbs(late.faceMeanDelta) > 0.001 &&
			late.liveProducts === 1,
		generationRecovery:
			recovery !== null &&
			recovery.rendererChanged === true &&
			recovery.gen1Teardown?.totalTargets === 0 &&
			recovery.gen1Teardown?.totalBytes === 0 &&
			recovery.gen2?.activeTargets === 2 &&
			recovery.gen2?.globalLiveProducts === 1 &&
			recovery.gen2?.installs >= 1 &&
			recovery.gen2?.staleCaptures === 0 &&
			recovery.gen2?.faceCount === 6,
		importedExtent:
			imported !== null &&
			imported.authored === 'local' &&
			imported.smallLoaded === 'local' &&
			imported.oversizedLoaded !== 'local',
		movingHighlight:
			movingHighlight !== null &&
			movingHighlight.delta > 0.002 &&
			movingHighlight.installsBefore === movingHighlight.installsAfter &&
			movingHighlight.keyUnchanged === true,
		movingMaps:
			movingMaps !== null &&
			movingMaps.delta > 0.002 &&
			movingMaps.installsBefore === movingMaps.installsAfter,
		matchedPatch:
			oracle !== null &&
			oracle.separateRenderer === true &&
			oracle.steel.deltaE00 <= 2 &&
			oracle.dielectric.deltaE00 <= 2 &&
			oracle.anchor2.deltaE00 <= 2 &&
			oracle.anchorSeparationDeltaE00 > 2 &&
			oracle.localBuilds === 1 &&
			oracle.localHits >= 1 &&
			oracle.localStale === 0 &&
			oracle.inspectionTeardown?.totalTargets === 0 &&
			oracle.inspectionTeardown?.totalBytes === 0,
		dielectricLobes:
			data.lobes !== undefined &&
			data.lobes.dielectric45 > 0.002 &&
			data.lobes.dielectric55 < 1e-4,
		boundaries:
			data.boundaries !== undefined &&
			data.boundaries.inside === 'local' &&
			data.boundaries.outside !== 'local' &&
			data.boundaries.spanning !== 'local' &&
			data.boundaries.secondRoom !== 'local' &&
			data.boundaries.globalEnvironment === false,
		displayIndependence:
			data.displayIndependence !== undefined &&
			data.displayIndependence.installsBefore === data.displayIndependence.installsAfter &&
			maxAbs(data.displayIndependence.faceMeanDelta) < 1e-4,
		feedback:
			data.feedback !== undefined && maxAbs(data.feedback.faceMeanDelta) < 1e-4,
		boundedLedger: (() => {
			const resources = churnAfter?.resources;
			return (
				resources !== undefined &&
				resources.activeTargets <= 2 &&
				resources.pooledTargets <= 2 &&
				resources.scratchTargets <= 1 &&
				resources.stagingTargets === 0 &&
				resources.pendingRetirementTargets === 0
			);
		})(),
	};
	const exitsOk = Object.values(exitChecks).every(Boolean);

	const readings = data.parallax?.readings ?? {};
	const names = Object.keys(readings);
	const raw = names.filter((name) => name.endsWith('-raw'));
	const projected = names.filter((name) => name.endsWith('-projected'));
	const rawMatches = raw.filter((name) => readings[name]?.rawMatch === true);
	const projectedMatches = projected.filter(
		(name) => readings[name]?.projectedMatch === true,
	);
	const corrections = [];
	for (const name of projected) {
		const pose = name.slice(0, -'-projected'.length);
		const projectedReading = readings[name];
		const rawReading = readings[`${pose}-raw`];
		if (
			projectedReading !== undefined &&
			rawReading !== undefined &&
			projectedReading.actual !== rawReading.actual
		) {
			corrections.push({
				pose,
				rawActual: rawReading.actual,
				projectedActual: projectedReading.actual,
				rawExpected: rawReading.rawExpected,
				projectedExpected: projectedReading.projectedExpected,
				lumaDelta: +(projectedReading.luma - rawReading.luma).toFixed(6),
			});
		}
	}
	const mismatches = names
		.filter((name) => {
			const reading = readings[name];
			return name.endsWith('-raw')
				? reading?.rawMatch !== true
				: reading?.projectedMatch !== true;
		})
		.map((name) => ({
			reading: name,
			expected: name.endsWith('-raw')
				? readings[name]?.rawExpected
				: readings[name]?.projectedExpected,
			actual: readings[name]?.actual,
			pixel: readings[name]?.pixel,
			origin: readings[name]?.origin,
		}));
	const parallaxOk =
		raw.length > 0 &&
		projected.length > 0 &&
		rawMatches.length === raw.length &&
		projectedMatches.length === projected.length &&
		corrections.length > 0;

	return {
		backend,
		metalContrast: {
			steelLuma: +steelLuma.toFixed(6),
			brassLuma: +brassLuma.toFixed(6),
			separation: +metalContrast.toFixed(6),
			threshold: 0.03,
			ok: metalContrast >= 0.03,
		},
		matteDeltaE00: {
			value: +matteDeltaE.toFixed(6),
			threshold: 2,
			ok: matteDeltaE <= 2,
		},
		artworkDeltaE00: {
			value: +artworkDeltaE.toFixed(6),
			threshold: 2,
			ok: artworkDeltaE <= 2,
		},
		exits: {
			marker,
			liftedSectioned: lifted,
			lateAsset: late,
			generationRecovery: recovery,
			importedExtent: imported,
			movingHighlight,
			movingMaps,
			matchedPatch: oracle,
			checks: exitChecks,
			ok: exitsOk,
		},
		resources: {
			teardown: teardownLocal,
			churnBefore,
			churnAfter,
			liveProducts: data.teardown?.liveProducts,
			checks: resourceChecks,
			ok: resourceOk,
		},
		parallax: {
			readings: names.map((name) => ({
				reading: name,
				expected: name.endsWith('-raw')
					? readings[name]?.rawExpected
					: readings[name]?.projectedExpected,
				actual: readings[name]?.actual,
				pixel: readings[name]?.pixel,
				luma: readings[name]?.luma,
				match: name.endsWith('-raw')
					? readings[name]?.rawMatch
					: readings[name]?.projectedMatch,
				origin: readings[name]?.origin,
			})),
			rawMatches: rawMatches.length,
			rawReadings: raw.length,
			projectedMatches: projectedMatches.length,
			projectedReadings: projected.length,
			boxCorrections: corrections,
			mismatches,
			reportedSeparation: data.parallax?.separation,
			ok: parallaxOk,
		},
		witnesses: {
			boundaries: data.boundaries,
			displayIndependence: data.displayIndependence,
			movingMaps: data.movingMaps,
			movingHighlight: data.movingHighlight,
			liftedSectioned: data.liftedSectioned,
			lateAsset: data.lateAsset,
			generationRecovery: data.generationRecovery,
			importedExtent: data.importedExtent,
			planarMarker: data.planarMarker,
			inspectionOracle: data.inspectionOracle,
			feedback: data.feedback,
			shadow: data.shadow,
			directShadow: data.directShadow,
			directCubeShadow: data.directCubeShadow,
			teardownPhase: data.teardown?.state?.phase,
		},
	};
}

const files = [];
for (const backend of ['webgpu', 'webgl2']) {
	try {
		files.push([backend, JSON.parse(await readFile(join(evidenceDir, `${backend}.json`), 'utf8'))]);
	} catch (error) {
		if (error.code !== 'ENOENT') throw error;
	}
}
if (files.length === 0) {
	throw new Error(`no webgpu.json/webgl2.json under ${evidenceDir}`);
}

const backends = files.map(([backend, data]) => measureBackend(backend, data));
const failures = [];
for (const result of backends) {
	if (!result.metalContrast.ok) failures.push(`${result.backend}: metal contrast`);
	if (!result.matteDeltaE00.ok) failures.push(`${result.backend}: matte ΔE00`);
	if (!result.artworkDeltaE00.ok) failures.push(`${result.backend}: Artwork ΔE00`);
	if (!result.resources.ok) failures.push(`${result.backend}: resource accounting`);
	if (!result.parallax.ok) failures.push(`${result.backend}: parallax correspondence`);
	if (!result.exits.ok) failures.push(`${result.backend}: LF3 exit witnesses`);
}
const report = {
	schema: 'lf3-qualification-measurements/1',
	evidenceDir,
	createdAt: new Date().toISOString(),
	ciede2000: 'Sharma/Wu/Dalal with D65 sRGB decode; published pairs verified',
	backends,
	failures,
	ok: failures.length === 0,
};
await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
for (const result of backends) {
	console.log(
		`${result.backend}: metal ${result.metalContrast.separation.toFixed(4)} ` +
			`(>=0.03 ${result.metalContrast.ok ? 'PASS' : 'FAIL'}); ` +
			`matte ΔE00 ${result.matteDeltaE00.value.toFixed(3)}; ` +
			`Artwork ΔE00 ${result.artworkDeltaE00.value.toFixed(3)}; ` +
			`resources ${result.resources.ok ? 'PASS' : 'FAIL'}; ` +
			`exits ${result.exits.ok ? 'PASS' : 'FAIL'}; ` +
			`parallax raw ${result.parallax.rawMatches}/${result.parallax.rawReadings}, ` +
			`projected ${result.parallax.projectedMatches}/${result.parallax.projectedReadings}, ` +
			`box corrections ${JSON.stringify(result.parallax.boxCorrections)}`,
	);
}
if (failures.length > 0) {
	console.error(`FAIL: ${failures.join('; ')}`);
	console.error(`report: ${reportPath}`);
	process.exitCode = 1;
} else {
	console.log(`PASS: report ${reportPath}`);
}
