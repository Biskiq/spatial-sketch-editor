/**
 * G4 Stage 6b WS4a · lifecycle qualification runner.
 *
 * Drives the production worker host (`createSceneHost`), production optical
 * client, production caustic controller, publication binding and producer
 * through the non-glass W8 lifecycle journeys. Emits reproducible evidence for
 * dependency-keyed reuse, invalidation, receiver geometry reuse, the explicit
 * studio/no-D1 route, constrained budgets, eviction, cold replay and
 * two-source illumination. No test-only lighting or cache path is used.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DirectionalLight, Mesh, MeshStandardMaterial, PlaneGeometry, Scene } from 'three';
import type { FogVolume, SceneSkySource } from '@portfolio/project-model/units';
import {
	G4_LIFECYCLE_DEPENDENCY_CONTRACT,
} from '$lib/render/g4/lifecycle-dependencies';
import type { CausticOutcome } from '$lib/render/g4/caustic-producer';
import type { CausticStageRequest } from '$lib/render/g4/publication-binding';
import { resolveNonGeoLighting, nonGeoRouteAvailable } from '$lib/render/transport/non-geo-lighting';
import { weatherScenes } from '$lib/render/weather/playback';
import { SceneWorker, setup, until } from './stage-6a-worker-harness';

type Harness = ReturnType<typeof setup>;
type Published = Extract<CausticOutcome, { status: 'published' }>;

const round = (value: number, digits = 4) => Number(value.toPrecision(digits));

function assert(condition: unknown, message: string): asserts condition {
	if (!condition) throw new Error(`WS4a qualification failed: ${message}`);
}

/** In-process evidence access to the full payload of a published candidate. */
function candidatePayload(state: Harness, request: CausticStageRequest) {
	const candidate = request.candidate;
	if (!('generation' in candidate)) return candidate;
	const inspected = state.worker().inspectGeneration(candidate.generation.generationId);
	assert(inspected, 'resident generation payload available');
	return inspected.payload;
}

function causticSnapshot(state: Harness) {
	const stats = state.controller.stats();
	const binding = state.binding.status();
	const report = stats.lastReport;
	return {
		starts: stats.starts,
		published: stats.published,
		absent: stats.absent,
		withheld: stats.withheld,
		cancelled: stats.cancelled,
		superseded: stats.superseded,
		failed: stats.failed,
		staleRejected: stats.staleRejected,
		reused: stats.reused,
		outcomeReused: stats.outcomeReused,
		running: stats.running,
		route: stats.route,
		retainedOutcome: stats.retainedOutcome,
		retainedProduct: stats.retainedKey !== null,
		lastStatus: stats.lastStatus,
		lastReason: stats.lastReason,
		proof: stats.lastDependencyProof
			? {
					contract: stats.lastDependencyProof.contract,
					artifact: stats.lastDependencyProof.artifact,
					outcome: stats.lastDependencyProof.outcome,
					reason: stats.lastDependencyProof.reason,
					verified: stats.lastDependencyProof.verified,
					matched: stats.lastDependencyProof.matched,
					changed: stats.lastDependencyProof.changed,
				}
			: null,
		workerCausticRequests: state.worker().causticRequests,
		residencyLast: SceneWorker.residency.at(-1) ?? null,
		binding: {
			state: binding.state,
			version: binding.version,
			reason: binding.reason,
			qualified: binding.qualified,
			installs: binding.installs,
			clears: binding.clears,
			ghostFrames: binding.ghostFrames,
		},
		report: report
			? {
					route: report.route,
					lifecycle: report.lifecycle,
					casters: report.casters,
					sources: report.sources,
					unsupported: report.untransported,
					roots: report.roots,
					cellSizeM: report.cellSizeM,
					timingsMs: report.timingsMs,
					variability: report.variability,
					labels: report.labels,
					detail: report.detail,
				}
			: null,
	};
}

function fieldLuminanceFlux(field: Published['candidate']['field'], mesh: Published['candidate']['mesh']) {
	const areas = new Map(mesh.cells.map((cell) => [cell.cellId, cell.coveredAreaM2]));
	let sum = 0;
	for (const id of field.cellIds) {
		const cell = field.cells[id];
		const area = areas.get(id) ?? 0;
		const values = cell?.combinedValues ?? [0, 0, 0];
		sum += area * (0.2126 * values[0]! + 0.7152 * values[1]! + 0.0722 * values[2]!);
	}
	return sum;
}

async function reuseAcrossD1AndInvalidation() {
	const state = setup();
	try {
		await state.settle();
		const initial = state.frame();
		assert(initial.state !== 'valid', 'no presentation before the first publication');
		assert(state.controller.stats().starts === 1, 'initial update starts once');
		await until(() => state.controller.stats().published === 1, 'initial publication');
		const firstStatus = state.frame();
		assert(firstStatus.state === 'valid' && firstStatus.qualified, 'initial qualified presentation');
		const published = causticSnapshot(state);
		const retainedRequest = state.controller.read();
		assert(retainedRequest !== null, 'retained request available');
		const sceneRevision = retainedRequest!.identity.sceneRevision;

		// Camera rest: views change but no physical input changes.
		const cameraFrames = [];
		for (const view of ['view-b', 'view-c', 'view-a']) {
			const status = state.frame(view);
			cameraFrames.push({ view, state: status.state, version: status.version });
		}
		const afterCamera = causticSnapshot(state);
		assert(afterCamera.starts === published.starts, 'camera orbit starts no update');
		assert(afterCamera.workerCausticRequests === published.workerCausticRequests, 'camera orbit requests no worker update');

		// D1 transition: presentation withheld fail-closed; product retained.
		state.unsettle();
		const hidden = state.frame();
		assert(hidden.state !== 'valid', 'D1 transition hides presentation');
		const duringTransition = causticSnapshot(state);
		assert(duringTransition.running === false, 'in-flight work stops on D1 transition');
		assert(duringTransition.retainedProduct === true, 'verified product retained during D1 transition');
		await state.settle();
		const t0 = performance.now();
		const restored = state.frame();
		const restoreMs = performance.now() - t0;
		assert(restored.state === 'valid', 'presentation restores on D1 resettle');
		const afterTransition = causticSnapshot(state);
		assert(afterTransition.starts === published.starts, 'D1 transition with unchanged deps starts no update');
		assert(
			afterTransition.workerCausticRequests === published.workerCausticRequests,
			'D1 transition with unchanged deps requests no worker work',
		);
		assert(afterTransition.published === published.published, 'D1 transition republishes nothing');
		assert(afterTransition.reused === published.reused + 1, 'D1 transition counts one verified reuse');
		assert(afterTransition.proof?.outcome === 'reusable', 'D1 resettle proof says reusable');
		assert(afterTransition.proof.changed.length === 0, 'D1 resettle proof lists no changed dependency');
		assert(state.controller.read()!.identity.sceneRevision === sceneRevision, 'retained request identity is unchanged');

		// Source change: physical invalidation, fail closed, one new update.
		(state.sources.lights as { irradiance: number[] }[])[0]!.irradiance = [5, 5, 5];
		(state.sources as { key: string }).key = 'sun@5';
		await state.settle();
		const sourceHidden = state.frame();
		assert(sourceHidden.state !== 'valid', 'source change hides stale presentation');
		const sourceInvalidated = causticSnapshot(state);
		assert(sourceInvalidated.proof?.outcome === 'invalidate', 'source change invalidates');
		assert(
			JSON.stringify(sourceInvalidated.proof.changed) === JSON.stringify(['sources']),
			'source change names sources as the changed dependency',
		);
		await until(() => state.controller.stats().published === 2, 'source publication');
		const sourcePresented = state.frame();
		assert(sourcePresented.state === 'valid', 'source change republishes');
		const afterSource = causticSnapshot(state);
		assert(afterSource.starts === published.starts + 1, 'source change starts one update');
		assert(afterSource.workerCausticRequests === published.workerCausticRequests + 1, 'source change runs one worker update');

		// Shading change: transport invalidates, receiver geometry reuses.
		state.mirrorMaterial.roughness = 0.15;
		const shadingHidden = state.frame();
		assert(shadingHidden.state !== 'valid', 'shading change hides stale presentation');
		const shadingInvalidated = causticSnapshot(state);
		assert(
			JSON.stringify(shadingInvalidated.proof?.changed) === JSON.stringify(['shading']),
			'shading change names shading as the changed dependency',
		);
		await until(() => state.controller.stats().published === 3, 'shading publication');
		const afterShading = causticSnapshot(state);
		assert(state.frame().state === 'valid', 'shading change republishes');
		assert(afterShading.report?.lifecycle.receiverGeometryReused === true, 'shading change reuses receiver geometry');

		// Capture drop: physical capture lost; ABA must not resurrect the old product.
		state.queries.invalidate('source');
		assert(state.frame().state !== 'valid', 'capture drop hides presentation');
		const captureDropped = causticSnapshot(state);
		assert(captureDropped.retainedProduct === false, 'capture drop clears the retained product');
		await state.accept();
		await state.settle();
		assert(state.frame().state !== 'valid', 'capture ABA does not present old product');
		const captureReaccepted = causticSnapshot(state);
		assert(captureReaccepted.starts === afterShading.starts + 1, 'capture ABA starts a new update');
		await until(() => state.controller.stats().published === 4, 'capture ABA publication');
		assert(state.frame().state === 'valid', 'capture ABA recovers');
		const recovered = causticSnapshot(state);

		return {
			ok: true,
			sceneRevision,
			steps: { published, duringTransition, afterTransition, sourceInvalidated, shadingInvalidated, captureDropped, recovered },
			cameraFrames,
			restorePresentationMs: round(restoreMs, 4),
		};
	} finally {
		state.dispose();
	}
}

async function receiverGeometryReuseAndEviction() {
	const state = setup();
	try {
		await state.settle();
		state.frame();
		await until(() => state.controller.stats().published === 1, 'initial publication');
		state.frame();
		const first = causticSnapshot(state);
		const firstKey = first.report?.lifecycle.receiverGeometryKey ?? null;
		assert(firstKey !== null, 'first publication has a receiver geometry key');
		assert(first.report?.lifecycle.receiverGeometryReused === false, 'first build is not a reuse');

		const shadingRows = [];
		const roughnesses = [0.02, 0.04, 0.06, 0.08, 0.1, 0.12, 0.14, 0.16];
		let expected = 1;
		for (const roughness of roughnesses) {
			state.mirrorMaterial.roughness = roughness;
			const t0 = performance.now();
			const hidden = state.frame();
			assert(hidden.state !== 'valid', `shading ${roughness} hides presentation`);
			await until(() => state.controller.stats().published === expected + 1, `shading ${roughness} publish`);
			const latencyMs = performance.now() - t0;
			expected += 1;
			assert(state.frame().state === 'valid', `shading ${roughness} presents`);
			const snap = causticSnapshot(state);
			assert(snap.report?.lifecycle.receiverGeometryReused === true, `shading ${roughness} reuses geometry`);
			assert(snap.report?.lifecycle.receiverGeometryKey === firstKey, `shading ${roughness} keeps geometry key`);
			shadingRows.push({
				roughness,
				latencyMs: round(latencyMs, 4),
				receiverTimingsMs: round(snap.report!.timingsMs.receivers ?? 0, 4),
				totalTimingsMs: round(snap.report!.timingsMs.total ?? 0, 4),
				geometryReused: true,
				starts: snap.starts,
				workerCausticRequests: snap.workerCausticRequests,
			});
		}
		const afterShading = causticSnapshot(state);
		assert(afterShading.starts === first.starts + roughnesses.length, 'each shading key starts one transport update');
		assert(afterShading.workerCausticRequests === first.workerCausticRequests + roughnesses.length, 'each shading key requests one worker product');

		// Geometry epoch change: move the mirror, invalidate, settle; geometry rebuilds and evicts.
		state.mirror.position.x = -1.2;
		state.mirror.updateMatrixWorld();
		state.queries.invalidate('source');
		assert(state.frame().state !== 'valid', 'epoch change hides presentation');
		await state.settle();
		state.frame();
		await until(() => state.controller.stats().published === expected + 1, 'epoch publication');
		assert(state.frame().state === 'valid', 'epoch publication presents');
		const afterEpoch = causticSnapshot(state);
		const epochKey = afterEpoch.report?.lifecycle.receiverGeometryKey ?? null;
		const cache = afterEpoch.report?.lifecycle.receiverGeometryCache;
		assert(epochKey !== null && epochKey !== firstKey, 'epoch change produces a new geometry key');
		assert(afterEpoch.report?.lifecycle.receiverGeometryReused === false, 'epoch change rebuilds geometry');
		assert(cache?.builds === 2 && cache.invalidations === 1 && cache.releases === 1, 'epoch change evicts exactly the old cache entry');
		assert(cache?.lastProof?.outcome === 'reusable', 'epoch geometry proof is bound reusable');
		assert(SceneWorker.residency.at(-1) === 0, 'no resident producer after settle');

		return {
			ok: true,
			firstGeometryKey: firstKey,
			firstReceiversMs: round(first.report?.timingsMs.receivers ?? 0, 4),
			shadingRows,
			shadingReceiversTotalMs: round(
				shadingRows.reduce((sum, row) => sum + row.receiverTimingsMs, 0),
				4,
			),
			geometryCacheAfterShading: afterShading.report?.lifecycle.receiverGeometryCache ?? null,
			eviction: {
				beforeKey: firstKey,
				afterKey: epochKey,
				cache,
				reused: afterEpoch.report?.lifecycle.receiverGeometryReused,
			},
		};
	} finally {
		state.dispose();
	}
}

async function studioRoute() {
	let state!: Harness;
	state = setup(undefined, {
		studio: () => ({ sources: state.sources, reflectance: state.reflectance }),
	});
	try {
		await state.accept();
		assert(state.frame().state !== 'valid', 'studio route starts without D1');
		await until(() => state.controller.stats().published === 1, 'studio publication');
		const presented = state.frame();
		assert(presented.state === 'valid' && presented.qualified, 'studio publication presents qualified');
		const request = state.controller.read();
		assert(request !== null, 'studio request present');
		const readback = candidatePayload(state, request!).readback;
		assert(readback.provenance.route === 'studio-no-d1', 'studio provenance route');
		assert(readback.provenance.d1Certificate.kind === 'explicit-no-d1', 'explicit no-D1 certificate');
		assert(readback.caustic.patches !== null, 'studio caustic patch terms present');
		assert(
			Array.from(readback.caustic.patches.bounce).every((v) => v === 0),
			'studio route has zero caustic bounce',
		);
		assert(
			Array.from(readback.ordinary.patches.firstResponse).every((v) => v === 0),
			'studio route has zero ordinary first response',
		);
		const initial = causticSnapshot(state);
		assert(initial.report?.route === 'studio-no-d1', 'studio route reported');
		assert(
			initial.report?.labels.includes('studio-no-d1') &&
				initial.report?.labels.includes('explicit-diffuse-route'),
			'studio route labels present',
		);

		// View changes stay valid without work.
		for (const view of ['view-b', 'view-c', 'view-a']) assert(state.frame(view).state === 'valid', 'studio view stays valid');
		assert(state.controller.stats().starts === initial.starts, 'studio views start no work');

		// Shading edit reuses receiver geometry on the explicit route.
		state.mirrorMaterial.roughness = 0.15;
		assert(state.frame().state !== 'valid', 'studio shading hides presentation');
		const shadingProof = causticSnapshot(state).proof;
		assert(JSON.stringify(shadingProof?.changed) === JSON.stringify(['shading']), 'studio shading invalidates shading only');
		await until(() => state.controller.stats().published === 2, 'studio shading publication');
		assert(state.frame().state === 'valid', 'studio shading presents');
		const afterShading = causticSnapshot(state);
		assert(afterShading.report?.lifecycle.receiverGeometryReused === true, 'studio shading reuses geometry');

		// Source edit invalidates sources.
		(state.sources.lights as { irradiance: number[] }[])[0]!.irradiance = [4, 4, 4];
		(state.sources as { key: string }).key = 'sun@4';
		assert(state.frame().state !== 'valid', 'studio source edit hides presentation');
		const sourceProof = causticSnapshot(state).proof;
		assert(JSON.stringify(sourceProof?.changed) === JSON.stringify(['sources']), 'studio source edit invalidates sources only');
		await until(() => state.controller.stats().published === 3, 'studio source publication');
		assert(state.frame().state === 'valid', 'studio source edit presents');

		// Capture drop clears the retained product and requires a new update.
		state.queries.invalidate('source');
		assert(state.frame().state !== 'valid', 'studio capture drop hides presentation');
		await state.accept();
		assert(state.frame().state !== 'valid', 'studio capture ABA presents nothing stale');
		await until(() => state.controller.stats().published === 4, 'studio capture publication');
		assert(state.frame().state === 'valid', 'studio capture recovers');
		const final = causticSnapshot(state);

		return {
			ok: true,
			initial,
			shadingProof,
			sourceProof,
			afterShading,
			final,
			certificate: readback.provenance.d1Certificate,
			readbackQualified: readback.qualified,
			causticStatus: readback.causticStatus,
		};
	} finally {
		state.dispose();
	}
}

async function studioFog() {
	const fogScene = new Scene();
	const light = new DirectionalLight(0xffffff, 10);
	light.position.set(1, 1, 0);
	fogScene.add(light, light.target);
	const fogA: FogVolume = {
		id: 'studio-haze',
		center: [0, 1, 0],
		halfSize: [2, 1, 2],
		yaw: 0,
		density: 0.01,
		albedo: [0.8, 0.8, 0.8],
		g: 0,
	};
	const fogB: FogVolume = { ...fogA, density: 0.05 };
	weatherScenes.set(fogScene, { volumes: [fogA], view: null as never });
	let state!: Harness;
	state = setup(undefined, { studio: () => resolveNonGeoLighting(fogScene, [state.root]) });
	try {
		fogScene.add(state.root);
		fogScene.updateMatrixWorld(true);
		assert(nonGeoRouteAvailable(null), 'null sky takes the explicit studio route');
		assert(
			nonGeoRouteAvailable({ preset: 'studio' } as SceneSkySource),
			'studio preset takes the explicit studio route',
		);
		assert(
			!nonGeoRouteAvailable({ preset: 'stylized' } as unknown as SceneSkySource),
			'stylized non-geographic sky stays withheld',
		);
		const sourceBefore = resolveNonGeoLighting(fogScene, [state.root])?.sources.key ?? '';
		assert(sourceBefore.includes('fog='), 'shared source key carries fog');
		await state.accept();
		state.frame();
		await until(() => state.controller.stats().published === 1, 'studio fog initial publication');
		assert(state.frame().state === 'valid', 'studio fog presents');
		const initial = causticSnapshot(state);
		for (const view of ['view-b', 'view-a']) {
			assert(state.frame(view).state === 'valid', 'studio fog views stay valid');
		}
		assert(state.controller.stats().starts === 1, 'studio fog views start no work');

		// Fog-only edit: same punctual lights, shading and geometry; one shared key
		// changes for both G3 and G4 and the old caustic field is invalidated.
		weatherScenes.set(fogScene, { volumes: [fogB], view: null as never });
		const sourceAfter = resolveNonGeoLighting(fogScene, [state.root])?.sources.key ?? '';
		assert(sourceAfter !== sourceBefore, 'fog edit changes the shared source key');
		assert(state.frame().state !== 'valid', 'fog edit hides presentation');
		const fogProof = causticSnapshot(state).proof;
		assert(JSON.stringify(fogProof?.changed) === JSON.stringify(['sources']), 'fog edit invalidates sources');
		await until(() => state.controller.stats().published === 2, 'studio fog publication');
		assert(state.frame().state === 'valid', 'studio fog presents after edit');
		const after = causticSnapshot(state);
		assert(after.report?.lifecycle.receiverGeometryReused === true, 'fog edit reuses receiver geometry');
		return { ok: true, sourceKeyBefore: sourceBefore, sourceKeyAfter: sourceAfter, initial, fogProof, after };
	} finally {
		weatherScenes.delete(fogScene);
		state.dispose();
	}
}

async function weatherBlockerAlpha() {
	const state = setup();
	try {
		await state.settle();
		state.frame();
		await until(() => state.controller.stats().published === 1, 'initial publication');
		const initial = causticSnapshot(state);
		const initialGeometryKey = initial.report?.lifecycle.receiverGeometryKey ?? null;

		// Weather: source key change.
		(state.sources as { key: string }).key = 'sun+fog';
		await state.settle();
		assert(state.frame().state !== 'valid', 'weather hides presentation');
		const weatherProof = causticSnapshot(state).proof;
		await until(() => state.controller.stats().published === 2, 'weather publication');
		assert(state.frame().state === 'valid', 'weather presents');
		const weather = causticSnapshot(state);

		// Remote blocker: new geometry and receiver material; geometry rebuilds.
		const blockerMaterial = new MeshStandardMaterial({ metalness: 1, roughness: 0.4 });
		(blockerMaterial as unknown as { uuid: string }).uuid = 'remote-blocker-material';
		const blocker = new Mesh(new PlaneGeometry(0.7, 0.7), blockerMaterial);
		blocker.uuid = 'remote-blocker';
		blocker.position.set(0.4, 1.5, 0.1);
		blocker.rotation.y = Math.PI / 2;
		state.root.add(blocker);
		state.root.updateMatrixWorld(true);
		state.reflectance.push([blockerMaterial.uuid, { rho: [0.1, 0.1, 0.1], labels: [] }]);
		state.queries.invalidate('source');
		assert(state.frame().state !== 'valid', 'remote blocker hides presentation');
		await state.settle();
		assert(state.frame().state !== 'valid', 'remote blocker hides during settle');
		await until(() => state.controller.stats().published === 3, 'blocker publication');
		assert(state.frame().state === 'valid', 'remote blocker presents');
		const blockerReport = causticSnapshot(state);
		assert(blockerReport.report?.lifecycle.receiverGeometryReused === false, 'remote blocker rebuilds geometry');
		assert(
			blockerReport.report?.lifecycle.receiverGeometryKey !== initialGeometryKey,
			'remote blocker changes geometry key',
		);

		// Alpha asset arrival: material identity changes; geometry rebuilds.
		const preAlphaKey = blockerReport.report?.lifecycle.receiverGeometryKey ?? null;
		state.floorMaterial.alphaTest = 0.5;
		state.floorMaterial.needsUpdate = true;
		state.queries.invalidate('assets');
		assert(state.frame().state !== 'valid', 'alpha arrival hides presentation');
		await state.settle();
		assert(state.frame().state !== 'valid', 'alpha arrival hides during settle');
		await until(() => state.controller.stats().published === 4, 'alpha publication');
		assert(state.frame().state === 'valid', 'alpha arrival presents');
		const alpha = causticSnapshot(state);
		assert(alpha.report?.lifecycle.receiverGeometryReused === false, 'alpha arrival rebuilds geometry');
		assert(alpha.report?.lifecycle.receiverGeometryKey !== preAlphaKey, 'alpha arrival changes geometry key');

		const clean = (snap: ReturnType<typeof causticSnapshot>) => ({
			starts: snap.starts,
			published: snap.published,
			workerCausticRequests: snap.workerCausticRequests,
			proof: snap.proof,
			geometryKey: snap.report?.lifecycle.receiverGeometryKey ?? null,
			geometryReused: snap.report?.lifecycle.receiverGeometryReused ?? null,
		});
		return {
			ok: true,
			note: 'Weather is modeled as a settled source-key edit on the D1-coupled route; the studioFog journey covers a real fog-only edit through the shared non-geo resolver.',
			initial: clean(initial),
			weather: { ...clean(weather), proof: weatherProof },
			remoteBlocker: clean(blockerReport),
			alphaArrival: clean(alpha),
			cacheFinal: alpha.report?.lifecycle.receiverGeometryCache ?? null,
		};
	} finally {
		state.dispose();
	}
}

async function saveEscapeScrub() {
	const state = setup();
	try {
		await state.settle();
		state.frame();
		await until(() => state.controller.stats().published === 1, 'initial publication');
		const initial = state.frame();
		assert(initial.state === 'valid', 'initial presentation');
		const beforeSave = causticSnapshot(state);

		// Save: repeated frames and views perform no work and keep the verified layer.
		for (const view of ['view-b', 'view-a']) {
			const status = state.frame(view);
			assert(status.state === 'valid', 'Save keeps presentation valid');
		}
		const afterSave = causticSnapshot(state);
		assert(afterSave.starts === beforeSave.starts, 'Save starts no update');
		assert(afterSave.workerCausticRequests === beforeSave.workerCausticRequests, 'Save requests no worker update');

		// Escape/cancel: start edit in flight, restore accepted state with fresh acceptance.
		state.mirrorMaterial.roughness = 0.15;
		assert(state.frame().state !== 'valid', 'edit hides presentation');
		assert(state.controller.stats().running === true, 'edit runs in flight');
		state.mirrorMaterial.roughness = 0;
		state.mirrorMaterial.needsUpdate = true;
		state.queries.invalidate('source');
		assert(state.frame().state !== 'valid', 'Escape hides presentation');
		assert(state.controller.stats().running === false, 'Escape aborts in-flight work');
		assert(state.controller.stats().retainedKey === null, 'Escape capture change clears retained product');
		await state.settle();
		assert(state.frame().state !== 'valid', 'Escape waits for fresh publication');
		await until(() => state.controller.stats().published === 2, 'post-escape publication');
		const escaped = state.frame();
		assert(escaped.state === 'valid' && escaped.ghostFrames === 0, 'Escape recovers with no ghost');
		const afterEscape = causticSnapshot(state);
		assert(afterEscape.staleRejected + afterEscape.cancelled >= 1, 'Escape rejected superseded work');

		// Scrub: rapid physical changes; only the final accepted key presents.
		const scrubKeys = ['sun@2', 'sun@3', 'sun@4', 'sun@5', 'sun@6'];
		const scrubSteps = [];
		for (const key of scrubKeys) {
			(state.sources as { key: string }).key = key;
			await state.settle();
			const status = state.frame();
			assert(status.state !== 'valid', `scrub ${key} hides stale presentation`);
			scrubSteps.push({
				key,
				state: status.state,
				starts: state.controller.stats().starts,
				published: state.controller.stats().published,
			});
		}
		await until(() => {
			const stats = state.controller.stats();
			return (
				!stats.running &&
				stats.retainedKey !== null &&
				stats.retainedKey.includes('sun@6') &&
				stats.lastDependencyProof?.key === stats.retainedKey &&
				stats.lastDependencyProof.outcome === 'reusable'
			);
		}, 'scrub convergence');
		const converged = state.frame();
		assert(converged.state === 'valid' && converged.ghostFrames === 0, 'scrub converges on final key');
		const afterScrub = causticSnapshot(state);
		assert(afterScrub.starts === afterEscape.starts + scrubKeys.length, 'scrub starts once per physical key');
		assert(
			afterScrub.staleRejected + afterScrub.cancelled + afterScrub.superseded >=
				afterEscape.staleRejected + afterEscape.cancelled + afterEscape.superseded + scrubKeys.length - 1,
			'scrub rejects superseded intermediate work',
		);
		assert(SceneWorker.residency.at(-1) === 0, 'scrub leaves no resident producer');

		return {
			ok: true,
			note: 'Save is modeled as repeated unchanged frames/views; Escape/cancel is modeled as capture dependency loss and re-accept on the production controller (no UI Save/Escape/Undo/Redo action is mounted in this harness); scrub converges on the final source key.',
			save: { before: beforeSave, after: afterSave },
			escape: { afterEscape, ghostFrames: escaped.ghostFrames },
			scrub: { steps: scrubSteps, final: afterScrub, convergedVersion: converged.version },
		};
	} finally {
		state.dispose();
	}
}

async function constrainedBudgetAndOutcomeReuse() {
	const geometryState = setup({
		replicates: 2,
		rootsPerReplicate: 32,
		cellSizeM: 0.25,
		maxLeaves: 1,
	});
	let geometryRefusal: ReturnType<typeof causticSnapshot>;
	let geometryReuse: ReturnType<typeof causticSnapshot> & {
		afterChange?: ReturnType<typeof causticSnapshot>;
	};
	try {
		await geometryState.settle();
		assert(geometryState.frame().state !== 'valid', 'constrained geometry starts withheld');
		await until(() => geometryState.controller.stats().withheld === 1, 'geometry budget refusal');
		geometryRefusal = causticSnapshot(geometryState);
		assert(geometryRefusal.lastReason === 'receiver-leaf-budget-exceeded', 'geometry budget reason');
		assert(geometryRefusal.retainedOutcome === 'withheld', 'geometry refusal retained by key');
		assert(geometryRefusal.report?.lifecycle.receiverGeometryKey === null, 'no geometry stored on budget refusal');

		// Same physical dependencies return after a D1 transition: refusal reused, no recompute.
		geometryState.unsettle();
		assert(geometryState.frame().state !== 'valid', 'D1 transition keeps refusal withheld');
		await geometryState.settle();
		assert(geometryState.frame().state !== 'valid', 'D1 resettle keeps refusal withheld');
		geometryReuse = causticSnapshot(geometryState);
		assert(geometryReuse.starts === geometryRefusal.starts, 'refusal reuse starts no update');
		assert(geometryReuse.outcomeReused === geometryRefusal.outcomeReused + 1, 'refusal reuse counted');
		assert(geometryReuse.withheld === geometryRefusal.withheld, 'refusal reuse adds no outcome');
		assert(
			geometryReuse.proof?.outcome === 'reusable' &&
				geometryReuse.proof.reason === 'unchanged-physical-dependencies',
			'refusal reuse carries a verified reusable dependency proof',
		);

		// Changed shading still invalidates and attempts once.
		geometryState.mirrorMaterial.roughness = 0.15;
		assert(geometryState.frame().state !== 'valid', 'changed shading attempts new withheld update');
		await until(() => geometryState.controller.stats().withheld === 2, 'second geometry refusal');
		geometryReuse.afterChange = causticSnapshot(geometryState);
		assert(geometryReuse.afterChange.starts === geometryRefusal.starts + 1, 'changed shading starts one new update');
	} finally {
		geometryState.dispose();
	}

	const forwardState = setup({
		replicates: 2,
		rootsPerReplicate: 32,
		cellSizeM: 0.25,
		cpuBytes: 1024,
	});
	let forwardRefusal: ReturnType<typeof causticSnapshot>;
	try {
		await forwardState.settle();
		assert(forwardState.frame().state !== 'valid', 'constrained forward starts withheld');
		await until(() => forwardState.controller.stats().withheld === 1, 'forward budget refusal');
		forwardRefusal = causticSnapshot(forwardState);
		assert(forwardRefusal.lastReason?.startsWith('forward-'), 'forward budget refusal reason');
		assert(forwardRefusal.retainedOutcome === 'withheld', 'forward refusal retained by key');
		assert(forwardRefusal.report?.lifecycle.receiverGeometryKey !== null, 'geometry built before forward refusal');
	} finally {
		forwardState.dispose();
	}

	return {
		ok: true,
		geometryBudget: { refusal: geometryRefusal, d1Reuse: geometryReuse },
		forwardBudget: forwardRefusal,
	};
}

async function coldReplay() {
	const budget = { replicates: 4, rootsPerReplicate: 1024, cellSizeM: 0.25 } as const;
	const run = async () => {
		const state = setup(budget, { deterministicMaterials: true });
		try {
			await state.settle();
			state.frame();
			await until(() => state.controller.stats().published === 1, 'cold replay publication');
			assert(state.frame().state === 'valid', 'cold replay presents');
			const request = state.controller.read();
			assert(request !== null, 'cold replay request');
			const snap = causticSnapshot(state);
			const payload = candidatePayload(state, request!);
			const field = payload.field;
			return {
				cellIds: [...field.cellIds],
				basisKey: field.basisKey,
				method: field.method,
				channelUnits: [...field.channelUnits],
				patchKeys: payload.bindings.map((binding) => binding.patchKey),
				fluxDensityIntegral: round(fieldLuminanceFlux(field, payload.mesh), 6),
				meanFlux: round(snap.report?.variability?.meanFlux ?? 0, 6),
				labels: snap.report?.labels ?? [],
				casters: snap.report?.casters ?? [],
				sources: snap.report?.sources ?? [],
				roots: snap.report?.roots ?? 0,
				cellSizeM: snap.report?.cellSizeM ?? null,
				readbackCertificate: payload.readback.provenance.d1Certificate,
				causticStatus: payload.readback.causticStatus,
				qualified: state.binding.status().qualified,
			};
		} finally {
			state.dispose();
		}
	};
	const a = await run();
	const b = await run();
	assert(JSON.stringify(a.cellIds) === JSON.stringify(b.cellIds), 'cold replay receiver geometry parity');
	assert(JSON.stringify(a.patchKeys) === JSON.stringify(b.patchKeys), 'cold replay chart binding parity');
	assert(
		JSON.stringify(a.channelUnits) === JSON.stringify(b.channelUnits) &&
			a.basisKey === b.basisKey &&
			a.method === b.method,
		'cold replay contract parity',
	);
	assert(JSON.stringify(a.casters) === JSON.stringify(b.casters), 'cold replay caster parity');
	assert(JSON.stringify(a.sources) === JSON.stringify(b.sources), 'cold replay source parity');
	assert(a.roots === b.roots && a.cellSizeM === b.cellSizeM, 'cold replay budget parity');
	assert(a.qualified && b.qualified, 'cold replay qualified');
	assert(a.meanFlux > 0 && b.meanFlux > 0, 'cold replay mean flux positive');
	const fluxRelativeDifference = Math.abs(b.meanFlux - a.meanFlux) / Math.max(a.meanFlux, 1e-12);
	assert(fluxRelativeDifference < 0.5, 'cold replay mean flux within Monte Carlo tolerance');
	return {
		ok: true,
		budget,
		first: a,
		replay: b,
		deterministicParity: {
			receiverCells: a.cellIds.length,
			patchBindings: a.patchKeys.length,
			contract: true,
			casters: true,
			sources: true,
			budget: true,
		},
		meanFluxRelativeDifference: round(fluxRelativeDifference, 6),
		note: 'Both replays share one process with distinct world:N project scopes, so sampling seeds differ and flux is compared within Monte Carlo error. The focused regression test resets the module scope to verify bit-identical cold parity.',
	};
}

async function twoSource() {
	let moonGain = 2.5;
	let state!: Harness;
	state = setup({ replicates: 4, rootsPerReplicate: 2048, cellSizeM: 0.25 }, {
		studio: () => ({
			sources: {
				sky: null,
				key: `studio-two-source@${moonGain}`,
				lights: [
					...(state.sources.lights as unknown[]),
					{
						kind: 'distant',
						key: 'moon',
						direction: [0.8, 0.6, 0],
						irradiance: [moonGain, moonGain, moonGain],
					},
				],
			} as typeof state.sources,
			reflectance: state.reflectance,
		}),
	});
	try {
		await state.accept();
		state.frame();
		await until(() => state.controller.stats().published === 1, 'two-source publication');
		assert(state.frame().state === 'valid', 'two-source presents');
		const first = causticSnapshot(state);
		const before = first.report?.variability;
		assert(before !== null && before !== undefined, 'two-source variability present');
		assert(first.report?.sources.includes('sun') && first.report?.sources.includes('moon'), 'both sources transported');
		assert((before.perSource.sun?.flux ?? 0) > 0 && (before.perSource.moon?.flux ?? 0) > 0, 'both sources carry flux');

		moonGain = 5;
		assert(state.frame().state !== 'valid', 'two-source gain hides stale presentation');
		const gainProof = causticSnapshot(state).proof;
		assert(JSON.stringify(gainProof?.changed) === JSON.stringify(['sources']), 'two-source gain invalidates sources');
		await until(() => state.controller.stats().published === 2, 'two-source gain publication');
		assert(state.frame().state === 'valid', 'two-source gain presents');
		const after = causticSnapshot(state);
		const afterVariability = after.report?.variability;
		assert(afterVariability !== null && afterVariability !== undefined, 'two-source gain variability present');
		const moonRatio = (afterVariability.perSource.moon?.flux ?? 0) / Math.max(before.perSource.moon?.flux ?? 1e-12, 1e-12);
		assert(moonRatio > 1.4, 'moon gain doubles its flux');
		assert((afterVariability.perSource.sun?.flux ?? 0) > 0, 'sun remains present after moon gain edit');
		assert(after.report?.route === 'studio-no-d1', 'two-source runs on explicit studio route');
		return {
			ok: true,
			route: after.report?.route,
			before: { sources: first.report?.sources, variability: before, proof: first.proof },
			after: { sources: after.report?.sources, variability: afterVariability, proof: gainProof, gainProof },
			moonFluxRatio: round(moonRatio, 4),
			meanFlux: {
				before: round(before.meanFlux, 6),
				after: round(afterVariability.meanFlux, 6),
			},
		};
	} finally {
		state.dispose();
	}
}

export async function runStage6bWs4aQualification(outDir?: string) {
	const started = performance.now();
	const journeyResults = {
		reuseAcrossD1TransitionAndCameraRest: await reuseAcrossD1AndInvalidation(),
		receiverGeometryPerEpoch: await receiverGeometryReuseAndEviction(),
		studioNoD1Route: await studioRoute(),
		studioFogAndWiring: await studioFog(),
		weatherRemoteBlockerAlphaArrival: await weatherBlockerAlpha(),
		saveEscapeScrub: await saveEscapeScrub(),
		constrainedBudget: await constrainedBudgetAndOutcomeReuse(),
		coldReplay: await coldReplay(),
		twoSource: await twoSource(),
	};
	const first = journeyResults.reuseAcrossD1TransitionAndCameraRest;
	const report = {
		stage: '6b',
		workstream: 'WS4a',
		date: '2026-12-19',
		route: 'production worker host (createSceneHost, optical client, caustic controller, publication binding, producer)',
		contract: {
			dependencyContract: G4_LIFECYCLE_DEPENDENCY_CONTRACT,
			productDependencies: ['epoch', 'capture', 'route', 'sources', 'shading'],
			receiverGeometryDependencies: ['epoch', 'sceneDigest', 'patchSizeM', 'cellSizeM', 'maxLeaves'],
			presentationOnly: ['camera', 'view', 'grading', 'd1Serial', 'd1SettleState'],
		},
		summary: {
			d1TransitionReused: first.steps.afterTransition.reused - first.steps.published.reused,
			d1TransitionStartsDelta: first.steps.afterTransition.starts - first.steps.published.starts,
			d1TransitionWorkerRequestsDelta:
				first.steps.afterTransition.workerCausticRequests - first.steps.published.workerCausticRequests,
			d1TransitionRestorePresentationMs: first.restorePresentationMs,
			geometryShadingReuses: journeyResults.receiverGeometryPerEpoch.shadingRows.length,
			geometryBuildsAcrossEviction: journeyResults.receiverGeometryPerEpoch.eviction.cache?.builds ?? null,
			geometryInvalidationsAcrossEviction: journeyResults.receiverGeometryPerEpoch.eviction.cache?.invalidations ?? null,
			geometryReleasesAcrossEviction: journeyResults.receiverGeometryPerEpoch.eviction.cache?.releases ?? null,
			studioQualified: journeyResults.studioNoD1Route.readbackQualified,
			studioCertificate: journeyResults.studioNoD1Route.certificate.kind,
			studioFogInvalidatedSources:
				JSON.stringify(journeyResults.studioFogAndWiring.fogProof?.changed) === JSON.stringify(['sources']),
			constrainedOutcomeReuses: journeyResults.constrainedBudget.geometryBudget.d1Reuse.outcomeReused,
			coldReplayFluxRelativeDifference: journeyResults.coldReplay.meanFluxRelativeDifference,
			twoSourceMoonFluxRatio: journeyResults.twoSource.moonFluxRatio,
		},
		journeys: journeyResults,
		runtimeMs: round(performance.now() - started, 5),
	};
	if (outDir) {
		mkdirSync(outDir, { recursive: true });
		writeFileSync(join(outDir, 'ws4a-qualification.json'), `${JSON.stringify(report, null, 2)}\n`);
	}
	return report;
}
