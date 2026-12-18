/**
 * G4 Stage 3c · reproducible W7 measured qualification report.
 *
 * The W7 Cabinet reuses the real Stage 3a V1 witness readback/field/mesh/
 * bindings and binds it through the Stage 3b Q provider into the real G3
 * trace host. Every caustic number below comes from an actual host pass or the
 * published Stage 3a witness; policy controls call the production composition,
 * binding, presentation and preservation functions. Stage lifecycle controls
 * use a controlled trace client and are labelled as lifecycle evidence, not
 * rendered radiance.
 */
import { BoxGeometry, Mesh, MeshStandardMaterial, PerspectiveCamera, Scene, Vector3 } from 'three';
import type { ChartDomain } from '@portfolio/geometry-core';
import { compileWallFirstLayoutGeometry } from '@portfolio/layout-core/geometry';
import { CRAFT_SURFACE_SPECIMENS } from '@portfolio/project-model/materials';
import { buildCraftSurfaceMaterialPlan } from '$lib/render/materials/craft-surface-plan';
import { createOpticalSolidMaterial } from '$lib/render/resources/optical-solid-material';
import type { DiffuseSources } from '$lib/render/diffuse/types';
import type { Epoch } from '$lib/render/optics/types';
import type { D1Settled } from '$lib/render/skylight/bounce-d1';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { createTraceHost, primaryRay, type TraceJob, type TraceOutcome } from '$lib/render/transport/host';
import { queryOpticalScene } from '$lib/render/optics/query';
import { buildCausticTraceRuntime } from '$lib/render/g4/publication';
import { createG3Stage, REST_MS, type TraceClient } from '$lib/render/transport/stage';
import {
	ADDITIVE_TOLERANCE,
	OWNERSHIP_PROBES,
	composeCausticSample,
	filterFractionalComposition,
	resolvePixelOwnership,
	tileReplacesRasterSuffix,
	type CausticLinearChannels,
	type CompositionFilterSample,
} from '$lib/render/g4/composition-policy';
import { createCausticPublicationBinding } from '$lib/render/g4/publication-binding';
import { traceEyePathSample, type EyePathSample } from '$lib/render/g4/eye-transport';
import {
	CALIBRATED_RESPONSE,
	displayResponseIdentity,
	reproduceSrgb8,
} from '$lib/render/presentation/reproduction';
import { presentationOutputState } from '$lib/render/presentation/frame-presenter';
import { styleIdentity, STYLE_PRESETS, normalizeStyleRecipe } from '$lib/render/presentation/style/recipe';
import { styleAdmitsMarks } from '$lib/render/presentation/style/reach';
import {
	createStyleOverlay,
	styleOverlayDraws,
} from '$lib/render/presentation/style/overlay';
import { chartStyleLayout } from '$lib/render/presentation/style/marks';
import { STYLE_RENDER_LAYER } from '$lib/render/render-layers';
import {
	STAGE_OVERLAY_LAYER,
	STAGE_WORLD_LAYER,
	stageCameraLayerMask,
} from '$lib/authoring/stage/paper-plan';
import { createFinishMaterial } from '$lib/render/resources/finish-sampling';
import { qualifiedLocalRooms } from '$lib/render/reflection/local-reflection-geometry';
import { buildStudyProject } from '../../../fixtures/study-recipe';
import { uniformSky } from '../diffuse/fixtures';
import { opticalWorld } from '../diffuse/world';
import { surfaceShading } from '$lib/render/transport/shading';
import { identitySignature } from './stage-3c-fixtures';
import {
	STAGE3C_EPOCH,
	buildCabinetWorld,
	cabinetCamera,
	cabinetClosureSource,
	cabinetState,
	loadStage3cWitness,
	traceViewOf,
	witnessBindingIdentity,
	witnessPublication,
	witnessStageRequest,
	type CabinetWorld,
} from './stage-3c-fixtures';

const EPOCH: Epoch = STAGE3C_EPOCH;
const sources = {
	fog: [],
	skyIrradiance: [0, 0, 0],
	sky: uniformSky(2),
	lights: [],
	key: 'sky',
} as unknown as DiffuseSources & D1Settled['sources'];

type PassSummary = {
	readonly view: string;
	readonly width: number;
	readonly height: number;
	readonly spp: number;
	readonly ownedPixels: number;
	readonly unresolved: number;
	readonly retainedQSum: number;
	readonly explicitUSum: number;
	readonly ordinarySum: number;
	readonly combinedSum: number;
	readonly maxAdditiveError: number;
	readonly additiveOk: boolean;
	readonly ownedChannelsError: number;
	readonly qualifiedPixels: number;
	readonly provisionalPixels: number;
	readonly refusedPixels: number;
	readonly dispersivePixels: number;
	readonly coverage: TracePassG4Coverage;
	readonly labels: readonly string[];
	readonly g4Labels: readonly string[];
	readonly causticPixelCount: number;
	readonly maxQ: readonly number[];
	readonly milliseconds: number;
	readonly bytes: number;
	readonly channels?: CausticLinearChannels;
};

type TracePassG4Coverage = {
	readonly noD1: boolean;
	readonly closureMiss: boolean;
	readonly g3OnlyFallback: boolean;
	readonly noG4: boolean;
	readonly refusedPath: boolean;
	readonly provisionalQDiagnostic: boolean;
	readonly dispersiveRgbBoundary: boolean;
	readonly qualified: boolean;
};

function worstOwnedChannelsError(pass: Extract<TraceOutcome, { status: 'pass' }>['pass']) {
	if (!pass.g4) return 0;
	let max = 0;
	for (let i = 0; i < pass.width * pass.height; i++) {
		if (pass.radiance[i * 4 + 3] === 0) continue;
		for (let c = 0; c < 3; c++) {
			const index = i * 3 + c;
			const sum =
				pass.g4.channels.ordinary[index]! +
				pass.g4.channels.retainedQ[index]! +
				pass.g4.channels.explicitU[index]!;
			max = Math.max(max, Math.abs(sum - pass.g4.channels.combined[index]!));
			max = Math.max(
				max,
				Math.abs(
					pass.g4.channels.combined[index]! -
						pass.radiance[i * 4 + c]! * pass.radiance[i * 4 + 3]!,
				),
			);
		}
	}
	return max;
}

function summarizePass(
	pass: Extract<TraceOutcome, { status: 'pass' }>['pass'],
): PassSummary {
	const g4 = pass.g4;
	const sums = { ordinary: 0, retainedQ: 0, explicitU: 0, combined: 0 };
	let maxQ = [0, 0, 0];
	let causticPixelCount = 0;
	if (g4) {
		for (let i = 0; i < g4.channels.ordinary.length; i++) {
			sums.ordinary += g4.channels.ordinary[i]!;
			sums.retainedQ += g4.channels.retainedQ[i]!;
			sums.explicitU += g4.channels.explicitU[i]!;
			sums.combined += g4.channels.combined[i]!;
		}
		for (let i = 0; i < pass.width * pass.height; i++) {
			const q = [0, 1, 2].map((c) => g4.channels.retainedQ[i * 3 + c]!);
			if (q.some((value) => value > 0)) causticPixelCount += 1;
			maxQ = maxQ.map((value, c) => Math.max(value, q[c]!));
		}
	}
	return {
		view: pass.view,
		width: pass.width,
		height: pass.height,
		spp: pass.spp,
		ownedPixels: pass.owned,
		unresolved: pass.unresolved,
		retainedQSum: sums.retainedQ,
		explicitUSum: sums.explicitU,
		ordinarySum: sums.ordinary,
		combinedSum: sums.combined,
		maxAdditiveError: g4?.maxAdditiveError ?? 0,
		additiveOk: g4?.additiveOk ?? false,
		ownedChannelsError: worstOwnedChannelsError(pass),
		qualifiedPixels: g4?.qualifiedPixels ?? 0,
		provisionalPixels: g4?.provisionalPixels ?? 0,
		refusedPixels: g4?.refusedPixels ?? 0,
		dispersivePixels: g4?.dispersivePixels ?? 0,
		coverage: g4?.coverage ?? {
			noD1: false,
			closureMiss: false,
			g3OnlyFallback: false,
			noG4: false,
			refusedPath: false,
			provisionalQDiagnostic: false,
			dispersiveRgbBoundary: false,
			qualified: false,
		},
		labels: [...pass.labels].sort(),
		g4Labels: [...new Set(g4?.labels ?? [])].sort(),
		causticPixelCount,
		maxQ,
		milliseconds: pass.milliseconds,
		bytes: pass.bytes,
	};
}

async function runCabinetPass(input: {
	readonly cabinet: CabinetWorld;
	readonly trace: ReturnType<typeof witnessPublication>['trace'];
	readonly kind: Parameters<typeof cabinetCamera>[0];
	readonly viewKey: string;
	readonly width: number;
	readonly height: number;
	readonly passes?: readonly number[];
	readonly closure?: 'match' | 'missing' | 'mismatch';
}): Promise<{ summary: PassSummary; pass: Extract<TraceOutcome, { status: 'pass' }>['pass'] }> {
	const closure =
		input.closure === 'missing'
			? () => null
			: cabinetClosureSource(input.cabinet.shading, {
					mismatch: input.closure === 'mismatch',
				});
	const host = createTraceHost(input.cabinet.scene, closure);
	const view = traceViewOf(cabinetCamera(input.kind), input.viewKey, input.width, input.height);
	const outcome = await host.run(
		1,
		EPOCH,
		{
			view,
			sources,
			shading: input.cabinet.shading,
			passes: input.passes ?? [2],
			caustic: input.trace,
		},
		() => {},
	);
	if (outcome.status !== 'pass') throw new Error(`cabinet pass failed: ${outcome.status}`);
	return { summary: summarizePass(outcome.pass), pass: outcome.pass };
}

function withheldTraceOf(trace: ReturnType<typeof witnessPublication>['trace']) {
	return {
		...trace,
		qualified: false,
		readback: {
			...trace.readback,
			qualified: false,
			causticStatus: 'withheld',
			withholdReason: 'qualification-withheld-control',
		},
	} as typeof trace;
}

function round(value: number, places = 6): number {
	return Number(value.toFixed(places));
}

function channelSnapshot(pass: Extract<TraceOutcome, { status: 'pass' }>['pass']): CausticLinearChannels | null {
	const g4 = pass.g4;
	if (!g4) return null;
	let best = -1;
	let bestValue = 0;
	for (let i = 0; i < pass.width * pass.height; i++) {
		const value =
			g4.channels.retainedQ[i * 3]! +
			g4.channels.retainedQ[i * 3 + 1]! +
			g4.channels.retainedQ[i * 3 + 2]!;
		if (value > bestValue) {
			bestValue = value;
			best = i;
		}
	}
	if (best < 0) return null;
	const at = (array: Float64Array): [number, number, number] => [
		array[best * 3]!,
		array[best * 3 + 1]!,
		array[best * 3 + 2]!,
	];
	return {
		ordinary: at(g4.channels.ordinary),
		retainedQ: at(g4.channels.retainedQ),
		explicitU: at(g4.channels.explicitU),
		combined: at(g4.channels.combined),
	};
}

function publisherHarness() {
	const capacity = createOpticalCapacity();
	let overlay = 0;
	let visible = false;
	let installs = 0;
	let clears = 0;
	let clearReasons: string[] = [];
	const binding = createCausticPublicationBinding({
		surface: 'stage',
		capacity,
		owner: 'g4-3c-qualification-binding',
		consumer: {
			install() {
				installs += 1;
				visible = true;
			},
			clear(reason) {
				clears += 1;
				clearReasons.push(reason);
				visible = false;
				overlay = 0;
			},
			overlayBytes: () => overlay,
		},
	});
	return {
		capacity,
		binding,
		attachOverlay(bytes: number) {
			overlay = bytes;
			binding.reportOverlayBytes(bytes);
		},
		snapshot() {
			const status = binding.status();
			return {
				state: status.state,
				reason: status.reason,
				version: status.version,
				installs,
				clears,
				clearReasons: [...clearReasons],
				visible,
				overlayBytes: status.overlayBytes,
				residencyBytes: status.residencyBytes,
				used: capacity.stats().used,
				ghostFrames: status.ghostFrames,
			};
		},
	};
}

function dependencyEditControls(witness: Awaited<ReturnType<typeof loadStage3cWitness>>) {
	const edits = [
		{ name: 'remove-lens', state: cabinetState({ lensPresent: false }), reason: 'lens-removed' },
		{ name: 'roughness', state: cabinetState({ roughness: 0.16 }), reason: 'roughness-changed' },
		{ name: 'size', state: cabinetState({ sizeM: 0.6 }), reason: 'size-changed' },
		{ name: 'spectrum', state: cabinetState({ spectrumKey: 'rgb-d55' }), reason: 'spectrum-changed' },
	] as const;
	return (async () => {
		const results: Record<
			string,
			{
				readonly reason: string | null;
				readonly clearSynchronous: boolean;
				readonly clearReasons: readonly string[];
				readonly overlayBytesAfter: number;
				readonly capacityAfter: { readonly cpu: number; readonly gpu: number };
				readonly ghostFrames: number;
				readonly installs: number;
				readonly clears: number;
				readonly scene: {
					readonly lensPresent: boolean;
					readonly lensRadius: number | null;
					readonly paneRoughness: number;
					readonly solidRoughness: number | null;
					readonly solidTransmittance: readonly number[] | null;
				};
				readonly ordinaryFallback: { readonly owned: number; readonly g4Absent: boolean };
			}
		> = {};
		for (const edit of edits) {
			const cabinet = await buildCabinetWorld(witness, edit.state);
			const harness = publisherHarness();
			harness.binding.setView({ key: 'cabinet-primary', width: 36, height: 27 });
			const first = harness.binding.publish(witnessStageRequest(witness));
			harness.attachOverlay(36 * 27 * 8);
			const version = harness.binding.status().version;
			const editRequest = witnessStageRequest(witness, {
				identity: { dependencies: { ...edit.state } },
			});
			const outcome = harness.binding.publish(editRequest);
			const snap = harness.snapshot();
			const lensMaterial = cabinet.lens?.material as
				| (MeshStandardMaterial & { userData?: { biskiqOpticalSolid?: { roughness?: number; transmittance?: number[] } } })
				| undefined;
			const paneMaterial = cabinet.straightPane.material as unknown as MeshStandardMaterial & { userData?: unknown };
			const paneRoughness =
				(paneMaterial.userData as { biskiqOpticalPane?: { roughness?: number } } | undefined)
					?.biskiqOpticalPane?.roughness ?? paneMaterial.roughness;
			// A real ordinary fallback pass on the edited Cabinet, without any caustic payload.
			const host = createTraceHost(cabinet.scene, cabinetClosureSource(cabinet.shading));
			const view = traceViewOf(cabinetCamera('mirror'), 'edited-fallback', 20, 15);
			const fallback = await host.run(
				1,
				EPOCH,
				{ view, sources, shading: cabinet.shading, passes: [1] },
				() => {},
			);
			const g4Absent = fallback.status === 'pass' && fallback.pass.g4 === undefined;
			const owned = fallback.status === 'pass' ? fallback.pass.owned : 0;
			results[edit.name] = {
				reason: outcome?.ok ? null : (outcome?.reason ?? snap.reason),
				clearSynchronous:
					!first?.ok ? false : !outcome?.ok && snap.clears === 1 && snap.overlayBytes === 0,
				clearReasons: snap.clearReasons,
				overlayBytesAfter: snap.overlayBytes,
				capacityAfter: snap.used,
				ghostFrames: snap.ghostFrames,
				installs: snap.installs,
				clears: snap.clears,
				scene: {
					lensPresent: cabinet.lens !== null,
					lensRadius:
						cabinet.lens ? (cabinet.lens.geometry as { parameters?: { radius?: number } }).parameters?.radius ?? null : null,
					paneRoughness,
					solidRoughness: lensMaterial?.userData?.biskiqOpticalSolid?.roughness ?? null,
					solidTransmittance: lensMaterial?.userData?.biskiqOpticalSolid?.transmittance ?? null,
				},
				ordinaryFallback: { owned, g4Absent },
			};
			void version;
		}
		return results;
	})();
}

function stageTransitionControl(witness: Awaited<ReturnType<typeof loadStage3cWitness>>) {
	return (async () => {
		const epoch: Epoch = EPOCH;
		const jobs: {
			job: TraceJob;
			signal?: AbortSignal;
			resolve: (outcome: TraceOutcome) => void;
		}[] = [];
		const client: TraceClient = {
			epoch: () => epoch,
			trace: (job, _onPass, signal) =>
				new Promise((resolve) => {
					jobs.push({ job, signal, resolve });
					signal?.addEventListener('abort', () =>
						resolve({ status: 'cancelled', epoch, reason: 'cancelled' }),
					);
				}),
		};
		const camera = new PerspectiveCamera(38, 4 / 3, 0.05, 100);
		camera.position.set(1.35, 1.75, 2.55);
		camera.lookAt(1.35, 0.3, 0.65);
		camera.updateMatrixWorld();
		const stageScene = new Scene();
		const previewScene = new Scene();
		const capacity = createOpticalCapacity();
		let settled: D1Settled | null = {
			serial: 1,
			sources,
			reflectance: [],
			labels: [],
		};
		let request: ReturnType<typeof witnessStageRequest> | null = witnessStageRequest(witness);
		const size: [number, number] = [32, 24];
		const stage = createG3Stage({
			client,
			scene: () => stageScene,
			camera: () => camera,
			roots: () => [],
			settled: () => settled,
			size: () => size,
			caustic: {
				surface: 'stage',
				capacity,
				read: () => request,
			},
			invalidate: () => {},
		});
		const preview = createG3Stage({
			client,
			scene: () => previewScene,
			camera: () => camera,
			roots: () => [],
			settled: () => settled,
			size: () => size,
			invalidate: () => {},
		});
		const passFor = (job: TraceJob): TraceOutcome => {
			const radiance = new Float32Array(size[0] * size[1] * 4);
			for (let i = 0; i < size[0] * size[1]; i++) {
				radiance[i * 4] = 0.5;
				radiance[i * 4 + 1] = 0.25;
				radiance[i * 4 + 2] = 0.125;
				radiance[i * 4 + 3] = 1;
			}
			const g4 = job.caustic
				? {
						publicationVersion: job.caustic.publicationVersion,
						qualified: true,
						diagnostic: false,
						labels: ['g4-caustic-composed'],
						additiveTolerance: ADDITIVE_TOLERANCE,
						maxAdditiveError: 0,
						additiveOk: true,
						ownedPixels: size[0] * size[1],
						qualifiedPixels: size[0] * size[1],
						provisionalPixels: 0,
						refusedPixels: 0,
						dispersivePixels: 0,
						coverage: {
							noD1: false,
							closureMiss: false,
							g3OnlyFallback: false,
							noG4: false,
							refusedPath: false,
							provisionalQDiagnostic: false,
							dispersiveRgbBoundary: false,
							qualified: true,
						},
						channels: {
							ordinary: new Float64Array(size[0] * size[1] * 3).fill(0.5),
							retainedQ: new Float64Array(size[0] * size[1] * 3).fill(0.1),
							explicitU: new Float64Array(size[0] * size[1] * 3),
							combined: new Float64Array(size[0] * size[1] * 3).fill(0.6),
						},
					}
				: undefined;
			return {
				status: 'pass',
				epoch,
				pass: {
					view: job.view.key,
					width: size[0],
					height: size[1],
					spp: 1,
					radiance,
					owned: size[0] * size[1],
					unresolved: 0,
					final: true,
					labels: [],
					closure: 'd1',
					stats: {} as never,
					milliseconds: 1,
					bytes: 0,
					...(g4 ? { g4 } : {}),
				},
			};
		};
		const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
		stage.frame();
		preview.frame();
		const initial = stage.stats();
		const settleStage = async () => {
			await sleep(REST_MS + 25);
			stage.frame();
			await Promise.resolve();
		};
		await settleStage();
		const firstJob = jobs.find((entry) => entry.job.caustic !== undefined);
		if (!firstJob) throw new Error('stage transition: no caustic job started');
		firstJob.resolve(passFor(firstJob.job));
		await Promise.resolve();
		await Promise.resolve();
		const shownValid = stage.stats().shown;
		const validOverlayBytes = stage.stats().caustic?.overlayBytes ?? 0;
		const validCapacity = capacity.stats().used;
		request = witnessStageRequest(witness, {
			identity: {
				dependencies: { ...witnessBindingIdentity(witness).dependencies, lensPresent: false },
			},
		});
		stage.frame();
		const invalid = stage.stats();
		const invalidOverlayVisible = stage.overlay.visible;
		const invalidCapacity = capacity.stats().used;
		await settleStage();
		const fallbackJob = jobs.at(-1);
		if (fallbackJob) fallbackJob.resolve(passFor(fallbackJob.job));
		await Promise.resolve();
		await Promise.resolve();
		const fallbackShown = stage.stats().shown;
		const fallbackHadCaustic = fallbackJob?.job.caustic !== undefined;
		const previewIsolation = {
			previewSceneContainsStageOverlay: previewScene.children.includes(stage.overlay),
			stageSceneContainsPreviewOverlay: stageScene.children.includes(preview.overlay),
			previewSceneContainsPreviewOverlay: previewScene.children.includes(preview.overlay),
			previewHasCausticStatus: preview.stats().caustic !== undefined,
			previewOverlayVisible: preview.overlay.visible,
			previewOverlayBytes: preview.stats().textureBytes,
		};
		const result = {
			clientKind: 'controlled-lifecycle-client',
			initialState: initial.caustic?.state ?? null,
			initialInstalls: initial.caustic?.installs ?? 0,
			shownValid,
			validOverlayBytes,
			validCapacity,
			invalid: {
				state: invalid.caustic?.state ?? null,
				reason: invalid.caustic?.reason ?? null,
				shownAfterEdit: invalid.shown,
				overlayVisibleAfterEdit: invalidOverlayVisible,
				textureBytesAfterEdit: invalid.textureBytes,
				causticOverlayBytesAfterEdit: invalid.caustic?.overlayBytes ?? -1,
				capacityAfterEdit: invalidCapacity,
				ghostFrames: invalid.caustic?.ghostFrames ?? -1,
				clearReasons: invalid.caustic?.labels ?? [],
			},
			fallback: {
				jobHadCaustic: fallbackHadCaustic,
				shownOrdinary: fallbackShown,
				causticState: stage.stats().caustic?.state ?? null,
				ghostFrames: stage.stats().caustic?.ghostFrames ?? -1,
			},
			previewIsolation,
		};
		stage.dispose();
		preview.dispose();
		const disposed = {
			stageOverlayVisible: stage.overlay.visible,
			stageOverlayBytes: stage.stats().textureBytes,
			causticState: stage.stats().caustic?.state ?? null,
			causticOverlayBytes: stage.stats().caustic?.overlayBytes ?? -1,
			capacity: capacity.stats().used,
			leases: capacity.stats().leases,
		};
		return { ...result, disposed };
	})();
}

async function backendProbe() {
	try {
		const { chromium } = await import('playwright');
		const browser = await chromium.launch({
			headless: true,
			args: [
				'--use-gl=angle',
				'--use-angle=swiftshader',
				'--enable-unsafe-swiftshader',
				'--ignore-gpu-blocklist',
			],
		});
		const page = await browser.newPage();
		const probe = await page.evaluate(async () => {
			let webgpuSupported = false;
			let adapter: {
				readonly info?: {
					readonly vendor?: string;
					readonly architecture?: string;
					readonly device?: string;
					readonly description?: string;
				};
			} | null = null;
			let adapterError: string | null = null;
			try {
				const nav = navigator as Navigator & {
					gpu?: { requestAdapter?: () => Promise<typeof adapter> };
				};
				webgpuSupported = 'gpu' in navigator && typeof nav.gpu?.requestAdapter === 'function';
				if (webgpuSupported) adapter = await nav.gpu!.requestAdapter!();
			} catch (error) {
				adapterError = String(error);
			}
			const canvas = document.createElement('canvas');
			canvas.width = 16;
			canvas.height = 16;
			const gl = canvas.getContext('webgl2', {
				preserveDrawingBuffer: true,
				antialias: false,
			}) as WebGL2RenderingContext | null;
			let webgl2: Record<string, unknown> | null = null;
			if (gl) {
				const info = {
					version: gl.getParameter(gl.VERSION) as string,
					vendor: gl.getParameter(gl.VENDOR) as string,
					renderer: gl.getParameter(gl.RENDERER) as string,
					shadingLanguageVersion: gl.getParameter(gl.SHADING_LANGUAGE_VERSION) as string,
				};
				gl.viewport(0, 0, 16, 16);
				gl.clearColor(0.25, 0.5, 0.75, 1);
				gl.clear(gl.COLOR_BUFFER_BIT);
				const cleared = new Uint8Array(4);
				gl.readPixels(8, 8, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, cleared);
				const vertex = gl.createShader(gl.VERTEX_SHADER)!;
				gl.shaderSource(
					vertex,
					'#version 300 es\nin vec2 p; void main(){gl_Position=vec4(p,0.0,1.0);}',
				);
				gl.compileShader(vertex);
				const fragment = gl.createShader(gl.FRAGMENT_SHADER)!;
				gl.shaderSource(
					fragment,
					'#version 300 es\nprecision mediump float; out vec4 c; void main(){c=vec4(0.2,0.4,0.8,1.0);}',
				);
				gl.compileShader(fragment);
				const program = gl.createProgram()!;
				gl.attachShader(program, vertex);
				gl.attachShader(program, fragment);
				gl.linkProgram(program);
				const buffer = gl.createBuffer()!;
				gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
				gl.bufferData(
					gl.ARRAY_BUFFER,
					new Float32Array([-1, -1, 3, -1, -1, 3]),
					gl.STATIC_DRAW,
				);
				const location = gl.getAttribLocation(program, 'p');
				gl.enableVertexAttribArray(location);
				gl.vertexAttribPointer(location, 2, gl.FLOAT, false, 0, 0);
				gl.useProgram(program);
				gl.drawArrays(gl.TRIANGLES, 0, 3);
				const drawn = new Uint8Array(4);
				gl.readPixels(8, 8, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, drawn);
				webgl2 = {
					...info,
					linkOk: Boolean(gl.getProgramParameter(program, gl.LINK_STATUS)),
					vertexCompiled: Boolean(gl.getShaderParameter(vertex, gl.COMPILE_STATUS)),
					fragmentCompiled: Boolean(gl.getShaderParameter(fragment, gl.COMPILE_STATUS)),
					glError: gl.getError(),
					clearPixels: [...cleared],
					trianglePixels: [...drawn],
					deterministic:
						[...drawn].join(',') === '51,102,204,255' &&
						[...cleared].join(',') === '64,128,191,255',
				};
				gl.deleteBuffer(buffer);
				gl.deleteProgram(program);
				gl.deleteShader(vertex);
				gl.deleteShader(fragment);
			}
			return {
				userAgent: navigator.userAgent,
				webgpuSupported,
				webgpuAdapter: adapter
					? {
							vendor: adapter.info?.vendor ?? null,
							architecture: adapter.info?.architecture ?? null,
							device: adapter.info?.device ?? null,
							description: adapter.info?.description ?? null,
						}
					: null,
				adapterError,
				webgl2,
			};
		});
		await browser.close();
		const webgpuAvailable = probe.webgpuSupported && probe.webgpuAdapter !== null;
		return {
			probe: 'playwright-headless-chromium',
			userAgent: probe.userAgent,
			webgpu: {
				available: webgpuAvailable,
				navigatorGpuSupported: probe.webgpuSupported,
				adapter: probe.webgpuAdapter,
				error: probe.adapterError,
				limitation: webgpuAvailable
					? null
					: 'Headless Chromium exposes no WebGPU adapter; Stage/Preview WebGPU canvas evidence is not captured and is not extrapolated from WebGL2.',
			},
			webgl2: {
				available: Boolean(probe.webgl2),
				rendererContract: probe.webgl2,
				limitation: probe.webgl2
					? 'Real raw WebGL2 shader/clear/readback contract passed in headless Chromium; production Stage/Preview canvas presentation was not booted in this runner.'
					: 'Headless Chromium returned no WebGL2 context.',
			},
		};
	} catch (error) {
		return {
			probe: 'playwright-headless-chromium',
			userAgent: null,
			webgpu: {
				available: false,
				navigatorGpuSupported: false,
				adapter: null,
				error: String(error),
				limitation: 'Headless browser probe failed; no WebGPU/WebGL2 backend evidence captured.',
			},
			webgl2: {
				available: false,
				rendererContract: null,
				limitation: 'Headless browser probe failed; no WebGL2 renderer contract evidence captured.',
			},
		};
	}
}

export async function runStage3cQualification() {
	const witness = await loadStage3cWitness();
	const cabinet = await buildCabinetWorld(witness);
	const publication = witnessPublication(witness, {
		view: { key: 'cabinet-primary', width: 36, height: 27 },
	});
	const trace = publication.trace;
	const passes = [2] as const;

	const caseRuns = {
		primaryCaustic: await runCabinetPass({
			cabinet,
			trace,
			kind: 'primary',
			viewKey: 'cabinet-primary',
			width: 36,
			height: 27,
			passes,
		}),
		diffuseFloorPrimary: await runCabinetPass({
			cabinet,
			trace,
			kind: 'diffuse-floor',
			viewKey: 'cabinet-diffuse-floor',
			width: 36,
			height: 27,
			passes,
		}),
		straightPanePrimary: await runCabinetPass({
			cabinet,
			trace,
			kind: 'straight',
			viewKey: 'cabinet-straight',
			width: 36,
			height: 27,
			passes,
		}),
		indirectView: await runCabinetPass({
			cabinet,
			trace,
			kind: 'indirect',
			viewKey: 'cabinet-indirect',
			width: 36,
			height: 27,
			passes,
		}),
		remoteBounce: await runCabinetPass({
			cabinet,
			trace,
			kind: 'remote-bounce',
			viewKey: 'cabinet-remote-bounce',
			width: 36,
			height: 27,
			passes,
		}),
		sharpMixedMetal: await runCabinetPass({
			cabinet,
			trace,
			kind: 'mirror',
			viewKey: 'cabinet-sharp-mixed-metal',
			width: 36,
			height: 27,
			passes,
		}),
		foregroundSlat: await runCabinetPass({
			cabinet,
			trace,
			kind: 'slat',
			viewKey: 'cabinet-foreground-slat',
			width: 36,
			height: 27,
			passes,
		}),
		refusedPath: await runCabinetPass({
			cabinet,
			trace: withheldTraceOf(trace),
			kind: 'primary',
			viewKey: 'cabinet-refused',
			width: 28,
			height: 21,
			passes: [1],
		}),
		noD1: await runCabinetPass({
			cabinet,
			trace,
			kind: 'primary',
			viewKey: 'cabinet-no-d1',
			width: 28,
			height: 21,
			passes: [1],
			closure: 'missing',
		}),
		closureMiss: await runCabinetPass({
			cabinet,
			trace,
			kind: 'primary',
			viewKey: 'cabinet-closure-miss',
			width: 28,
			height: 21,
			passes: [1],
			closure: 'mismatch',
		}),
	};

	// Ordinary G3 bit identity: same Cabinet view with G4 absent, compared to the
	// ordinary linear channel of the real G4 pass.
	const hostBaseline = createTraceHost(cabinet.scene, cabinetClosureSource(cabinet.shading));
	const baselineView = traceViewOf(cabinetCamera('primary'), 'cabinet-primary', 36, 27);
	const baselineJob = { view: baselineView, sources, shading: cabinet.shading, passes: [2] };
	const baseline = await hostBaseline.run(1, EPOCH, baselineJob, () => {});
	if (baseline.status !== 'pass') throw new Error('ordinary baseline failed');
	const baselineRepeat = await hostBaseline.run(2, EPOCH, baselineJob, () => {});
	if (baselineRepeat.status !== 'pass') throw new Error('ordinary baseline repeat failed');
	let ordinaryMaxDelta = 0;
	let ordinaryComparedPixels = 0;
	let ordinaryFloat32Mismatch = 0;
	const g4Pass = caseRuns.primaryCaustic.pass;
	if (g4Pass.g4) {
		for (let i = 0; i < 36 * 27; i++) {
			// Compare pixels owned by both runs; G4 additionally owns diffuse receivers,
			// which the ordinary-only baseline leaves as raster.
			if (g4Pass.radiance[i * 4 + 3] === 0 || baseline.pass.radiance[i * 4 + 3] === 0) continue;
			ordinaryComparedPixels += 1;
			for (let c = 0; c < 3; c++) {
				const base = baseline.pass.radiance[i * 4 + c]!;
				const ordinary = g4Pass.g4.channels.ordinary[i * 3 + c]!;
				ordinaryMaxDelta = Math.max(ordinaryMaxDelta, Math.abs(base - ordinary));
				if (Math.fround(ordinary) !== base) ordinaryFloat32Mismatch += 1;
			}
		}
	}
	let baselineRepeatMismatch = 0;
	let baselineRepeatMaxDelta = 0;
	for (let i = 0; i < baseline.pass.radiance.length; i++) {
		const first = baseline.pass.radiance[i]!;
		const second = baselineRepeat.pass.radiance[i]!;
		if (first !== second) {
			baselineRepeatMismatch += 1;
			baselineRepeatMaxDelta = Math.max(baselineRepeatMaxDelta, Math.abs(first - second));
		}
	}
	const remoteWitnessView = traceViewOf(
		cabinetCamera('remote-bounce'),
		'cabinet-remote-bounce',
		36,
		27,
	);
	const remoteWitnessRay = primaryRay(remoteWitnessView, 0, 0);
	const remoteWitnessHit = queryOpticalScene(cabinet.scene, {
		kind: 'nearest',
		ray: { origin: remoteWitnessRay.origin, direction: remoteWitnessRay.direction, mip: 0 },
	});
	const remoteWitnessQ =
		remoteWitnessHit.status === 'hit'
			? buildCausticTraceRuntime(trace).provider.query(remoteWitnessHit.hit)
			: null;
	const remoteBounceWitness = {
		hitStatus: remoteWitnessHit.status,
		ok: remoteWitnessQ?.ok === true,
		cellId: remoteWitnessQ?.ok ? remoteWitnessQ.cellId : null,
		patchIndex: remoteWitnessQ?.ok ? remoteWitnessQ.patchIndex : null,
		localExitance: remoteWitnessQ?.ok ? [...remoteWitnessQ.localExitance] : null,
		bounceExitance: remoteWitnessQ?.ok ? [...remoteWitnessQ.bounceExitance] : null,
		radiance: remoteWitnessQ?.ok ? [...remoteWitnessQ.radiance] : null,
		qualified: remoteWitnessQ?.ok ? remoteWitnessQ.qualified : false,
	};

	const channels = channelSnapshot(g4Pass);
	const ownershipProbes = {
		'native-2x2': {
			probes: OWNERSHIP_PROBES['native-2x2'],
			partialOwned: resolvePixelOwnership('native-2x2', ['owned', 'raster', 'raster', 'raster']),
			allOwned: resolvePixelOwnership('native-2x2', ['owned', 'owned', 'owned', 'owned']),
		},
		'capped-5x5': {
			probes: OWNERSHIP_PROBES['capped-5x5'],
			partialOwned: resolvePixelOwnership('capped-5x5', [
				'owned',
				'owned',
				'owned',
				'owned',
				'raster',
			]),
			allOwned: resolvePixelOwnership('capped-5x5', ['owned', 'owned', 'owned', 'owned', 'owned']),
		},
	};

	// Real host comparison at nearly equal resolution: <=480 edge is native 2×2,
	// 481 edge triggers the capped 5/5 interior-only path.
	const nativeOwnershipPass = await runCabinetPass({
		cabinet,
		trace,
		kind: 'pane',
		viewKey: 'cabinet-native-2x2',
		width: 480,
		height: 2,
		passes: [1],
	});
	const cappedOwnershipPass = await runCabinetPass({
		cabinet,
		trace,
		kind: 'pane',
		viewKey: 'cabinet-capped-5x5',
		width: 481,
		height: 2,
		passes: [1],
	});

	const sampleChannels = channels ?? {
		ordinary: [0.5, 0.25, 0.125],
		retainedQ: [0.2, 0.4, 0.6],
		explicitU: [0.05, 0.1, 0.15],
		combined: [0.75, 0.75, 0.875],
	};
	const edgeSamples: CompositionFilterSample[] = [
		{
			weight: 0.25,
			alpha: 1,
			surfaceId: 'owned-edge',
			channels: sampleChannels,
		},
		{
			weight: 0.25,
			alpha: 0.6,
			surfaceId: 'owned-edge',
			channels: sampleChannels,
		},
		{
			weight: 0.25,
			alpha: 0.2,
			surfaceId: 'diffuse-edge',
			channels: sampleChannels,
		},
		{
			weight: 0.25,
			alpha: 0,
			surfaceId: 'diffuse-edge',
			channels: sampleChannels,
		},
	];
	const fractionalEdge = filterFractionalComposition(edgeSamples, {
		centerSurfaceId: 'owned-edge',
	});
	const fractionalSlat = filterFractionalComposition(
		[
			{
				weight: 0.5,
				alpha: 1,
				surfaceId: 'receiver',
				channels: sampleChannels,
			},
			{
				weight: 0.5,
				alpha: 1,
				surfaceId: 'slat',
				foregroundOccluder: true,
				channels: sampleChannels,
			},
		],
		{ centerSurfaceId: 'receiver', excludeForegroundOccluders: true },
	);

	const noG4Eye = traceEyePathSample({
		ctx: {} as never,
		origin: [0, 1, 0],
		direction: [0, -1, 0],
		pixelOwner: 'no-g4-control',
	});
	const noG4Composition = composeCausticSample({
		ordinary: sampleChannels.ordinary,
		eye: noG4Eye,
		d1: 'available',
	});
	const policyEye = (labels: string[]): EyePathSample => {
		const retainedQ = [0.2, 0.4, 0.6] as [number, number, number];
		const explicitU = [0.05, 0.1, 0.15] as [number, number, number];
		const total = [0.25, 0.5, 0.75] as [number, number, number];
		return {
			ok: true,
			mode: 'gated-hybrid',
			radiance: total,
			contributions: [],
			ownership: { retainedQ, explicitU, total, bySource: {}, byOrder: [] },
			omissions: [],
			termination: {
				reason: 'light',
				order: 1,
				label: 'eye-hit-light',
				terminalApproximation: false,
				omittedMassBound: 0,
			},
			labels,
			fallback: { explicitU: true, g3Only: false, terminal: false, labels: [] },
			pathWord: 'SQ',
			pathWordEyeToLight: 'LS',
			qualified: false,
			stats: {
				vertices: 2,
				queries: 1,
				triangles: 1,
				scoredQ: 1,
				scoredU: 0,
				qQueries: 1,
				uQueries: 0,
				roulette: 0,
				spectral: 0,
				coincident: 0,
				stackMismatch: 0,
				stackOverflow: 0,
				shadingLeak: 0,
				depthCaps: 0,
				workCaps: 0,
			},
		};
	};
	const provisionalComposition = composeCausticSample({
		ordinary: [0.1, 0.1, 0.1],
		eye: policyEye(['caustic-provisional-diagnostic', 'provisional-q-diagnostic']),
		d1: 'available',
		diagnosticOptIn: true,
	});
	const dispersiveComposition = composeCausticSample({
		ordinary: [0.25, 0.25, 0.25],
		eye: policyEye(['spectral-eye-suffix-rgb-boundary', 'dispersive-eye-suffix-replay-required']),
		d1: 'available',
		diagnosticOptIn: true,
	});

	const edits = await dependencyEditControls(witness);
	const stageControl = await stageTransitionControl(witness);

	// Grading/display identity is presentation-only: the physical version and
	// linear channels stay fixed across calibrated and spatial responses.
	const gradingHarness = publisherHarness();
	gradingHarness.binding.setView({ key: 'cabinet-primary', width: 36, height: 27 });
	const calibratedRequest = witnessStageRequest(witness, {
		identity: { displayResponseKey: displayResponseIdentity(CALIBRATED_RESPONSE) },
	});
	const gradedRequest = witnessStageRequest(witness, {
		identity: { displayResponseKey: displayResponseIdentity({ kind: 'spatial-v1', exposureEV: 0 }) },
	});
	const calibratedPublish = gradingHarness.binding.publish(calibratedRequest);
	const calibratedVersion = gradingHarness.binding.status().version;
	gradingHarness.attachOverlay(36 * 27 * 8);
	const gradedPublish = gradingHarness.binding.publish(gradedRequest);
	const gradingStatus = gradingHarness.snapshot();
	gradingHarness.binding.release();
	const linearTerms = {
		ordinary: sampleChannels.ordinary,
		retainedQ: sampleChannels.retainedQ,
		explicitU: sampleChannels.explicitU,
		combined: sampleChannels.combined,
	};
	const highlightLinear = [0.9, 0.5, 0.25] as [number, number, number];
	const graded = {
		calibratedResponse: displayResponseIdentity(CALIBRATED_RESPONSE),
		spatialResponse: displayResponseIdentity({ kind: 'spatial-v1', exposureEV: 0 }),
		calibratedOutput: presentationOutputState(CALIBRATED_RESPONSE, 1),
		spatialOutput: presentationOutputState({ kind: 'spatial-v1', exposureEV: 0 }, 1),
		calibratedSrgb: Object.fromEntries(
			Object.entries(linearTerms).map(([term, value]) => [
				term,
				reproduceSrgb8(value as [number, number, number], CALIBRATED_RESPONSE),
			]),
		),
		gradedSrgb: Object.fromEntries(
			Object.entries(linearTerms).map(([term, value]) => [
				term,
				reproduceSrgb8(value as [number, number, number], { kind: 'spatial-v1', exposureEV: 0 }),
			]),
		),
		highlightControl: {
			linear: highlightLinear,
			calibratedSrgb: reproduceSrgb8(highlightLinear, CALIBRATED_RESPONSE),
			gradedSrgb: reproduceSrgb8(highlightLinear, { kind: 'spatial-v1', exposureEV: 0 }),
		},
		physicalVersionUnchanged:
			calibratedPublish?.ok === true &&
			gradedPublish?.ok === true &&
			gradingStatus.version === calibratedVersion &&
			gradingStatus.installs === 1 &&
			gradingStatus.clears === 0,
		linearTerms,
	};

	// Preservation checks: ordinary G1/G2/G3, LF3, Artwork, P7 and marks.
	const study = await buildStudyProject({
		projectId: 'g4-3c-lf3',
		artworkAssetId: '11111111-1111-4111-8111-111111111111',
	});
	const compiled = compileWallFirstLayoutGeometry(study.project.units.layout.data);
	const rooms = qualifiedLocalRooms(compiled.geometry);
	const roomBox = rooms[0]?.box ?? null;
	const wall: ChartDomain = {
		roleKey: 'wall-side:g4-3c-marks',
		chart: [
			[
				[0, 0],
				[2, 0],
				[2, 1],
			],
			[
				[0, 0],
				[2, 1],
				[0, 1],
			],
		],
		world: [
			[
				[0, 0, 0],
				[2, 0, 0],
				[2, 1, 0],
			],
			[
				[0, 0, 0],
				[2, 1, 0],
				[0, 1, 0],
			],
		],
	};
	const styleRecipe = normalizeStyleRecipe({ ...STYLE_PRESETS.illustrated, markMeters: 0.2 });
	const styleLayout = chartStyleLayout([wall], styleRecipe);
	const overlay = createStyleOverlay();
	overlay.update(styleLayout, styleRecipe);
	const markMesh = overlay.object3d.getObjectByName('StyleOverlayMarks') as Mesh | null;
	const markLayerMask = markMesh?.layers.mask ?? 0;
	const overlayStats = overlay.stats();
	const styleOverlayBytes = overlayStats.instanceBytes;
	const overlayDraws = styleOverlayDraws(overlayStats);
	overlay.clear();
	overlay.dispose();
	const p7Material = createFinishMaterial({
		kind: 'standard',
		color: '#ffffff',
		roughness: 0.4,
		metalness: 0,
		craftSurface: buildCraftSurfaceMaterialPlan(CRAFT_SURFACE_SPECIMENS.ceramic),
		glowKey: 'fixture:g4-3c',
		emissiveLinear: [0.25, 0.5, 0.125],
	});
	const p7Emission = [p7Material.emissive.r, p7Material.emissive.g, p7Material.emissive.b];
	p7Material.dispose();
	const ordinarySolidMaterial = createOpticalSolidMaterial({
		transmittance: [1, 1, 1] as [number, number, number],
		distance: 1,
		refraction: { kind: 'constant', ior: 1.5 },
		roughness: 0,
	});
	const ordinaryFloorMaterial = new MeshStandardMaterial({ metalness: 0.9, roughness: 0.1 });
	const ordinarySolid = new Mesh(new BoxGeometry(1, 1, 1), ordinarySolidMaterial);
	ordinarySolid.uuid = 'ordinary-g1-solid';
	const ordinaryFloor = new Mesh(new BoxGeometry(20, 20, 0.5), ordinaryFloorMaterial);
	ordinaryFloor.uuid = 'ordinary-g2-floor';
	ordinaryFloor.position.set(0, 0, -3);
	const paneScene = opticalWorld([ordinarySolid, ordinaryFloor]);
	await paneScene.install();
	const ordinaryHost = createTraceHost(paneScene.scene, () => null);
	const ordinaryCamera = new PerspectiveCamera(40, 1.5, 0.1, 100);
	ordinaryCamera.position.set(0, 0, 6);
	ordinaryCamera.lookAt(0, 0, 0);
	const ordinaryOutcome = await ordinaryHost.run(
		1,
		{ project: 'd1', source: 0, assets: 0, acceptance: 0 },
		{
			view: traceViewOf(ordinaryCamera, 'ordinary-g1-g2-g3', 24, 16),
			sources,
			shading: [
				[ordinarySolidMaterial.uuid, surfaceShading(ordinarySolidMaterial, [0, 0, 0])],
				[ordinaryFloorMaterial.uuid, surfaceShading(ordinaryFloorMaterial, [0.5, 0.5, 0.5])],
			],
			passes: [1],
		},
		() => {},
	);
	const ordinaryOwned = ordinaryOutcome.status === 'pass' ? ordinaryOutcome.pass.owned : 0;
	const ordinaryG4Absent =
		ordinaryOutcome.status === 'pass' && ordinaryOutcome.pass.g4 === undefined;

	const backend = await backendProbe();
	const bounce = trace.readback.caustic.patches?.bounce;
	const total = trace.readback.caustic.patches?.total;
	let bounceSum = 0;
	let totalSum = 0;
	let bounceRatio = 0;
	if (bounce && total) {
		for (let i = 0; i < bounce.length; i++) {
			bounceSum += Math.abs(bounce[i]!);
			totalSum += Math.abs(total[i]!);
		}
		bounceRatio = totalSum > 0 ? bounceSum / totalSum : 0;
	}

	const report = {
		contract: 'g4-stage-3c-qualification/v1',
		date: '2026-12-18',
		runner: 'apps/editor/tests/e2e/g4-stage-3c/run.ts',
		contracts: {
			compositionPolicy: 'g4-composition-policy/v1',
			publicationVersion: publication.version,
			identitySignature: identitySignature(witness.identity),
			newSolver: false,
			newOperator: false,
			newWorker: false,
			newCapacityAllowance: false,
			productionDiffuseOptionsUnchanged: true,
			savedSchemaChanged: false,
			uiChromeAdded: false,
		},
		witness: {
			readbackDomain: witness.readback.domain,
			readbackQualified: witness.readback.qualified,
			causticStatus: witness.readback.causticStatus,
			cells: witness.mesh.cells.length,
			bindings: witness.bindings.length,
			receiverPaths: [...new Set(witness.bindings.map((binding) => binding.path))],
			readbackBounceRatio: round(bounceRatio),
			publishedBytes: publication.estimatedBytes,
			publicationLabels: publication.labels,
		},
		cabinet: {
			curvedGlass: cabinet.lens !== null,
			curvedGlassSizeM: cabinet.state.sizeM,
			curvedGlassRoughness: cabinet.state.roughness,
			mirror: cabinet.mirror.uuid,
			straightPane: cabinet.straightPane.uuid,
			thinWall: cabinet.wall.uuid,
			foregroundSlat: cabinet.slat.uuid,
			steppedReceivers: [cabinet.floor.uuid, cabinet.box.uuid],
			shadingMaterials: cabinet.shading.length,
		},
		cases: {
			primaryCaustic: caseRuns.primaryCaustic.summary,
			diffuseFloorPrimary: caseRuns.diffuseFloorPrimary.summary,
			straightPanePrimary: caseRuns.straightPanePrimary.summary,
			indirectView: caseRuns.indirectView.summary,
			remoteBounce: {
				...caseRuns.remoteBounce.summary,
				readbackBounceRatio: round(bounceRatio),
				bounceLabelPresent: caseRuns.remoteBounce.summary.g4Labels.includes(
					'stage-3a-caustic-bounce',
				),
				bounceWitness: remoteBounceWitness,
			},
			sharpMixedMetal: caseRuns.sharpMixedMetal.summary,
			jitteredDiffuseEdge: {
				fractional: fractionalEdge,
				edgeSampleCount: edgeSamples.length,
				tileReplacement: {
					ownedAlpha1: tileReplacesRasterSuffix(1),
					ownedAlpha0: tileReplacesRasterSuffix(0),
				},
				policy: ownershipProbes,
			},
			foregroundSlat: {
				...caseRuns.foregroundSlat.summary,
				slatFractional: fractionalSlat,
				straightPaneOwnedPixels: caseRuns.straightPanePrimary.summary.ownedPixels,
				slatOwnedPixels: caseRuns.foregroundSlat.summary.ownedPixels,
				occludedOwnedDifference:
					caseRuns.straightPanePrimary.summary.ownedPixels -
					caseRuns.foregroundSlat.summary.ownedPixels,
			},
			refusedPath: caseRuns.refusedPath.summary,
		},
		edits,
		controls: {
			ownership: {
				native2x2: {
					hostView: 'cabinet-native-2x2 (480x2)',
					ownedPixels: nativeOwnershipPass.summary.ownedPixels,
					labels: nativeOwnershipPass.summary.labels,
					probes: OWNERSHIP_PROBES['native-2x2'],
					partialDecision: ownershipProbes['native-2x2'].partialOwned,
				},
				capped5x5: {
					hostView: 'cabinet-capped-5x5 (481x2 scaled to 480x2)',
					ownedPixels: cappedOwnershipPass.summary.ownedPixels,
					labels: cappedOwnershipPass.summary.labels,
					probes: OWNERSHIP_PROBES['capped-5x5'],
					partialDecision: ownershipProbes['capped-5x5'].partialOwned,
				},
			},
			fractionalFiltering: {
				diffuseEdge: fractionalEdge,
				softAlphaUnrenormalized: fractionalEdge.alpha < 0.65 && fractionalEdge.alpha > 0.39,
				foregroundSlat: fractionalSlat,
			},
			validToInvalidStage: stageControl,
			noD1: caseRuns.noD1.summary,
			closureMiss: caseRuns.closureMiss.summary,
			noG4: {
				eyeMode: noG4Eye.mode,
				eyeLabels: noG4Eye.labels,
				eyeRadiance: noG4Eye.radiance,
				composition: {
					fallback: noG4Composition.fallback,
					qualified: noG4Composition.qualified,
					coverage: noG4Composition.coverage,
					channels: noG4Composition.channels,
					additive: noG4Composition.additive,
				},
				hostG4Absent: baseline.pass.g4 === undefined,
				hostBaselineOwned: baseline.pass.owned,
			},
			compositionPolicy: {
				provisional: {
					fallback: provisionalComposition.fallback,
					diagnostic: provisionalComposition.diagnostic,
					qualified: provisionalComposition.qualified,
					causticQualified: provisionalComposition.causticQualified,
					coverage: provisionalComposition.coverage,
					additive: provisionalComposition.additive,
				},
				dispersive: {
					fallback: dispersiveComposition.fallback,
					qualified: dispersiveComposition.qualified,
					coverage: dispersiveComposition.coverage,
					additive: dispersiveComposition.additive,
				},
			},
			linearVsGraded: graded,
			stageVsPreview: stageControl.previewIsolation,
			preservation: {
				ordinaryG3: {
					maxOrdinaryDelta: ordinaryMaxDelta,
					float64VsFloat32RoundingDelta: ordinaryMaxDelta,
					float32ExactOrdinary: ordinaryFloat32Mismatch === 0 && ordinaryComparedPixels > 0,
					float32ComparedPixels: ordinaryComparedPixels,
					float32MismatchCount: ordinaryFloat32Mismatch,
					baselineRepeatMaxDelta,
					baselineRepeatMismatchCount: baselineRepeatMismatch,
					baselineRepeatExact: baselineRepeatMismatch === 0 && baselineRepeatMaxDelta === 0,
					bitIdenticalWithinFloat32:
						ordinaryFloat32Mismatch === 0 &&
						ordinaryComparedPixels > 0 &&
						baselineRepeatMismatch === 0 &&
						baselineRepeatMaxDelta === 0,
					g4AbsentBaseline: baseline.pass.g4 === undefined,
				},
				g1g2: {
					ordinaryOwnedPixels: ordinaryOwned,
					g4Absent: ordinaryG4Absent,
				},
				lf3: {
					qualifiedRooms: rooms.length,
					halfExtents: roomBox ? [...roomBox.halfExtents] : null,
					planArea: roomBox?.planArea ?? null,
					floorElevation: roomBox?.floorElevation ?? null,
					ceilingElevation: roomBox?.ceilingElevation ?? null,
				},
				artwork: {
					imagePlaneAdmitted: styleAdmitsMarks('artwork-image-plane'),
					frameAdmitted: styleAdmitsMarks('artwork-frame'),
				},
				p7: {
					glowEmission: p7Emission,
					emissionMatchesAuthored: p7Emission.every(
						(value, index) => Math.abs(value - [0.25, 0.5, 0.125][index]!) < 1e-9,
					),
					cutoutCarrierTestLane: 'tests/lib/render/materials/cutout-treatment.test.ts',
				},
				marks: {
					styleIdentity: styleIdentity(styleRecipe),
					marksCount: styleLayout.counts.marks,
					instanceBytes: styleOverlayBytes,
					markLayerMask,
					expectedMarkLayerBit: 1 << STYLE_RENDER_LAYER,
					stageMaskWithOverlay: stageCameraLayerMask(false),
					stageMaskWithoutOverlay: stageCameraLayerMask(true),
					stageWorldLayer: STAGE_WORLD_LAYER,
					stageOverlayLayer: STAGE_OVERLAY_LAYER,
					overlayDraws,
				},
			},
		},
		backend,
		limitations: [
			'W7 qualification runs deterministic single-pass/single-process fixtures, not a paired convergence benchmark or production GPU performance run.',
			'The Cabinet uses the real Stage 3a V1 witness readback/field/mesh/bindings and a controlled zero diffuse closure fixture so the host takes its D1-available branch; D1 diffuse recomputation is not re-solved here.',
			'The thin wall and foreground slat are geometric occluders with zero-reflectance fixture shading; only the floor and box carry Q receiver bindings, so positive Cabinet qualifying cases contain no uncovered diffuse vertices while the withheld-provider control exercises refusal.',
			'filterFractionalComposition and tileReplacesRasterSuffix are executed per-pixel for G4 boundary pixels inside transport/host.ts; see apps/editor/tests/e2e/g4-stage-3c/mounted.mjs for live mounted WebGPU and forced WebGL2 Cabinet evidence.',
			'Stage valid→invalid/preview isolation measurements use a controlled lifecycle trace client; real host radiance measurements are reported separately in cases and controls.',
			'The headless browser backend probe verifies a real raw WebGL2 shader/clear/readback contract but cannot expose WebGPU or boot the production Stage/Preview canvases; no WebGPU or graphic-canvas parity is claimed.',
			'Dispersive and provisional Q suffixes are composed as explicit unqualified controls; physical dispersive replay remains Stage 4c, and adaptive exchange wiring remains Stage 5c/6a.',
		],
	};
	const failed = findFailedGates(report);
	const gates = gatesOf(report, failed);
	return { ...report, gates };
}

type QualificationReport = Omit<Awaited<ReturnType<typeof runStage3cQualification>>, 'gates'>;

function findFailedGates(report: QualificationReport): string[] {
	const failures: string[] = [];
	const require = (name: string, ok: boolean) => {
		if (!ok) failures.push(name);
	};
	const primary = report.cases.primaryCaustic;
	require('primaryCaustic:additive', primary.additiveOk && primary.maxAdditiveError <= ADDITIVE_TOLERANCE);
	require('primaryCaustic:causticQ', primary.retainedQSum > 0 && primary.causticPixelCount > 0);
	require('primaryCaustic:ownedChannels', primary.ownedChannelsError <= 1e-5);
	const diffuseFloor = report.cases.diffuseFloorPrimary;
	require(
		'diffuseFloorPrimary:additive',
		diffuseFloor.additiveOk && diffuseFloor.maxAdditiveError <= ADDITIVE_TOLERANCE,
	);
	require(
		'diffuseFloorPrimary:causticQ',
		diffuseFloor.ownedPixels > 0 &&
			diffuseFloor.retainedQSum > 0 &&
			diffuseFloor.causticPixelCount > 0,
	);
	require('diffuseFloorPrimary:ownedChannels', diffuseFloor.ownedChannelsError <= 1e-5);
	require(
		'diffuseFloorPrimary:qualified',
		diffuseFloor.coverage.qualified &&
			diffuseFloor.qualifiedPixels === diffuseFloor.ownedPixels &&
			diffuseFloor.refusedPixels === 0 &&
			diffuseFloor.g4Labels.includes('local-q-exact'),
	);
	const straight = report.cases.straightPanePrimary;
	require(
		'straightPanePrimary:causticQ',
		straight.retainedQSum > 0 && straight.g4Labels.includes('sheet-exchange-break-physical'),
	);
	require(
		'straightPanePrimary:qualified',
		straight.additiveOk &&
			straight.maxAdditiveError <= ADDITIVE_TOLERANCE &&
			straight.ownedChannelsError <= 1e-5 &&
			straight.coverage.qualified &&
			straight.qualifiedPixels === straight.ownedPixels &&
			straight.refusedPixels === 0,
	);
	require('indirectView:causticQ', report.cases.indirectView.retainedQSum > 0);
	const remote = report.cases.remoteBounce;
	const remoteWitness = remote.bounceWitness;
	require(
		'remoteBounce:readbackAndLabel',
		remote.readbackBounceRatio > 0 &&
			remote.bounceLabelPresent &&
			remote.ownedPixels > 0 &&
			remote.retainedQSum > 0,
	);
	require(
		'remoteBounce:zeroLocalPositiveBounce',
		remoteWitness.ok &&
			remoteWitness.cellId !== null &&
			remoteWitness.localExitance !== null &&
			remoteWitness.localExitance.every((value) => value === 0) &&
			remoteWitness.bounceExitance !== null &&
			remoteWitness.bounceExitance.some((value) => value > 0) &&
			remoteWitness.radiance !== null &&
			remoteWitness.radiance.some((value) => value > 0) &&
			remoteWitness.qualified,
	);
	require(
		'sharpMixedMetal:causticQ',
		report.cases.sharpMixedMetal.ownedPixels > 0 &&
			report.cases.sharpMixedMetal.retainedQSum > 0,
	);
	require(
		'jitteredDiffuseEdge:noBleed',
		report.cases.jitteredDiffuseEdge.fractional.additive.ok &&
			report.cases.jitteredDiffuseEdge.fractional.excluded.surfaceBoundary > 0 &&
			report.cases.jitteredDiffuseEdge.fractional.alpha < 0.65,
	);
	require(
		'foregroundSlat:occlusion',
		report.cases.foregroundSlat.occludedOwnedDifference > 0 &&
			report.cases.foregroundSlat.slatFractional.excluded.foregroundOccluder > 0 &&
			report.cases.foregroundSlat.slatFractional.additive.ok,
	);
	require(
		'refusedPath:fallback',
		report.cases.refusedPath.coverage.refusedPath &&
			!report.cases.refusedPath.coverage.qualified &&
			report.cases.refusedPath.retainedQSum === 0 &&
			report.cases.refusedPath.explicitUSum === 0 &&
			report.cases.refusedPath.additiveOk,
	);
	const edits = Object.values(report.edits);
	require('edits:allInvalidate', edits.length === 4 && edits.every((edit) => edit.reason !== null));
	require(
		'edits:clearSynchronous',
		edits.every(
			(edit) =>
				edit.clearSynchronous &&
				edit.overlayBytesAfter === 0 &&
				edit.capacityAfter.cpu === 0 &&
				edit.capacityAfter.gpu === 0 &&
				edit.ghostFrames === 0,
		),
	);
	require(
		'edits:ordinaryFallback',
		edits.every((edit) => edit.ordinaryFallback.g4Absent && edit.ordinaryFallback.owned >= 0),
	);
	require(
		'edits:sceneEditApplied',
		report.edits['remove-lens'].scene.lensPresent === false &&
			report.edits.roughness.scene.paneRoughness !== 0.04 &&
			report.edits.size.scene.lensRadius !== 0.42 &&
			JSON.stringify(report.edits.spectrum.scene.solidTransmittance) !==
				JSON.stringify(report.edits['remove-lens'].scene.solidTransmittance ?? [1, 1, 1]),
	);
	const ownership = report.controls.ownership;
	require(
		'ownership:nativeVsCapped',
		ownership.native2x2.ownedPixels >= ownership.capped5x5.ownedPixels &&
			ownership.capped5x5.labels.includes('tile-resolution-capped') &&
			ownership.native2x2.partialDecision.owned &&
			!ownership.capped5x5.partialDecision.owned &&
			ownership.capped5x5.partialDecision.deferredPartial,
	);
	require(
		'fractional:noRenormalization',
		report.controls.fractionalFiltering.softAlphaUnrenormalized &&
			report.controls.fractionalFiltering.diffuseEdge.additive.ok &&
			report.controls.fractionalFiltering.foregroundSlat.excluded.foregroundOccluder > 0,
	);
	const stage = report.controls.validToInvalidStage;
	require(
		'validToInvalidStage:clear',
		stage.shownValid &&
			stage.validOverlayBytes > 0 &&
			stage.invalid.state === 'invalid' &&
			stage.invalid.reason === 'lens-removed' &&
			!stage.invalid.shownAfterEdit &&
			!stage.invalid.overlayVisibleAfterEdit &&
			stage.invalid.textureBytesAfterEdit === 0 &&
			stage.invalid.causticOverlayBytesAfterEdit === 0 &&
			stage.invalid.capacityAfterEdit.cpu === 0 &&
			stage.invalid.capacityAfterEdit.gpu === 0 &&
			stage.invalid.ghostFrames === 0 &&
			!stage.fallback.jobHadCaustic &&
			stage.fallback.shownOrdinary &&
			stage.disposed.capacity.cpu === 0 &&
			stage.disposed.capacity.gpu === 0 &&
			stage.disposed.leases === 0,
	);
	const noD1 = report.controls.noD1;
	require(
		'noD1:labels',
		noD1.coverage.noD1 &&
			noD1.labels.includes('no-d1') &&
			noD1.labels.includes('closure-miss') &&
			noD1.labels.includes('qualified-false') &&
			noD1.retainedQSum === 0 &&
			noD1.additiveOk,
	);
	const closureMiss = report.controls.closureMiss;
	require(
		'closureMiss:labels',
		closureMiss.coverage.closureMiss &&
			closureMiss.labels.includes('closure-reflectance-mismatch') &&
			closureMiss.labels.includes('qualified-false') &&
			closureMiss.retainedQSum === 0 &&
			closureMiss.additiveOk,
	);
	const noG4 = report.controls.noG4;
	require(
		'noG4:fallback',
		noG4.eyeMode === 'g3-only-fallback' &&
			noG4.composition.fallback === 'g3-only-fallback' &&
			noG4.composition.coverage.g3OnlyFallback &&
			noG4.composition.coverage.noG4 &&
			noG4.composition.coverage.labels.includes('no-g4') &&
			noG4.composition.channels.retainedQ.every((value) => value === 0) &&
			noG4.hostG4Absent,
	);
	const provisional = report.controls.compositionPolicy.provisional;
	const dispersive = report.controls.compositionPolicy.dispersive;
	require(
		'compositionPolicy:provisional',
		provisional.fallback === 'none' &&
			provisional.diagnostic &&
			!provisional.qualified &&
			!provisional.causticQualified &&
			provisional.coverage.provisionalQDiagnostic &&
			!provisional.coverage.qualified &&
			provisional.coverage.labels.includes('qualified-false') &&
			provisional.additive.ok,
	);
	require(
		'compositionPolicy:dispersive',
		dispersive.fallback === 'none' &&
			!dispersive.qualified &&
			dispersive.coverage.dispersiveRgbBoundary &&
			!dispersive.coverage.qualified &&
			dispersive.coverage.labels.includes('spectral-eye-suffix-rgb-boundary') &&
			dispersive.coverage.labels.includes('dispersive-eye-suffix-replay-required') &&
			dispersive.coverage.labels.includes('qualified-false') &&
			dispersive.additive.ok,
	);
	const graded = report.controls.linearVsGraded;
	require(
		'linearVsGraded:physicalIdentity',
		graded.physicalVersionUnchanged &&
			graded.calibratedResponse !== graded.spatialResponse &&
			graded.calibratedOutput.toneMapping !== graded.spatialOutput.toneMapping &&
			JSON.stringify(graded.highlightControl.calibratedSrgb) !==
				JSON.stringify(graded.highlightControl.gradedSrgb),
	);
	const preview = report.controls.stageVsPreview;
	require(
		'stageVsPreview:isolation',
		!preview.previewSceneContainsStageOverlay &&
			!preview.stageSceneContainsPreviewOverlay &&
			preview.previewSceneContainsPreviewOverlay &&
			!preview.previewHasCausticStatus &&
			!preview.previewOverlayVisible &&
			preview.previewOverlayBytes === 0,
	);
	const preservation = report.controls.preservation;
	require(
		'preservation:ordinaryG3',
		preservation.ordinaryG3.maxOrdinaryDelta <= 1e-5 &&
			preservation.ordinaryG3.float32ExactOrdinary &&
			preservation.ordinaryG3.baselineRepeatExact &&
			preservation.ordinaryG3.baselineRepeatMaxDelta === 0 &&
			preservation.ordinaryG3.g4AbsentBaseline,
	);
	require(
		'preservation:g1g2',
		preservation.g1g2.g4Absent && preservation.g1g2.ordinaryOwnedPixels >= 0,
	);
	require(
		'preservation:lf3',
		preservation.lf3.qualifiedRooms === 1 &&
			preservation.lf3.planArea !== null &&
			Math.abs((preservation.lf3.planArea ?? 0) - 30) < 1e-9,
	);
	require(
		'preservation:artwork',
		!preservation.artwork.imagePlaneAdmitted && preservation.artwork.frameAdmitted,
	);
	require('preservation:p7', preservation.p7.emissionMatchesAuthored);
	require(
		'preservation:marks',
		preservation.marks.marksCount > 0 &&
			preservation.marks.markLayerMask === preservation.marks.expectedMarkLayerBit &&
			preservation.marks.stageMaskWithOverlay.includes(STYLE_RENDER_LAYER) &&
			!preservation.marks.stageMaskWithoutOverlay.includes(STYLE_RENDER_LAYER),
	);
	require('backend:webgl2Contract', report.backend.webgl2.available &&
		Boolean((report.backend.webgl2.rendererContract as { deterministic?: boolean } | null)?.deterministic));
	require('backend:honestWebgpuLimitation', report.backend.webgpu.available || Boolean(report.backend.webgpu.limitation));
	return failures;
}

function gatesOf(report: QualificationReport, failed: string[]) {
	const ok = (names: string | readonly string[]) => {
		const list = typeof names === 'string' ? [names] : names;
		return list.every((name) => !failed.some((failure) => failure.startsWith(name)));
	};
	return {
		cabinet: ok([
			'primaryCaustic',
			'diffuseFloorPrimary',
			'straightPanePrimary',
			'indirectView',
			'remoteBounce',
			'sharpMixedMetal',
		]),
		w7Cases: ok([
			'primaryCaustic',
			'diffuseFloorPrimary',
			'straightPanePrimary',
			'indirectView',
			'remoteBounce',
			'sharpMixedMetal',
			'jitteredDiffuseEdge',
			'foregroundSlat',
			'refusedPath',
		]),
		edits: ok('edits'),
		ownership: ok('ownership'),
		fractional: ok('fractional'),
		validToInvalidStage: ok('validToInvalidStage'),
		noD1: ok('noD1'),
		closureMiss: ok('closureMiss'),
		noG4: ok('noG4'),
		compositionPolicy: ok('compositionPolicy'),
		linearVsGraded: ok('linearVsGraded'),
		stageVsPreview: ok('stageVsPreview'),
		preservation: ok('preservation'),
		backend: ok('backend'),
		all: failed.length === 0,
		failedGates: failed,
	};
}

export type Stage3cQualificationReport = Awaited<ReturnType<typeof runStage3cQualification>>;
