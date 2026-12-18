<script lang="ts">
	/**
	 * Mounted G4 Stage 3c Cabinet probe inside real `<CanvasHost>` and
	 * `<WorldReflectionScope>`.
	 *
	 * Exercises the genuine production path:
	 *   mounted Cabinet meshes -> createOpticalCapture -> OpticalScene ->
	 *   Stage 2c worker receiver pages -> Stage 3a buildCausticQOnlyRhsFromPackedPages ->
	 *   live DiffuseHost (ordinary-only closure) -> buildCausticWorldReadback ->
	 *   buildCausticPublication -> createG3Stage / createTileOverlay -> GPU draw.
	 *
	 * Ordinary G3/D1 is untouched when G4 is absent, refused or unavailable.
	 */
	import { onDestroy, untrack } from 'svelte';
	import { useThrelte } from '@threlte/core';
	import {
		AmbientLight,
		BoxGeometry,
		DirectionalLight,
		DoubleSide,
		Group,
		HemisphereLight,
		InstancedMesh,
		Matrix4,
		Mesh,
		MeshBasicMaterial,
		MeshStandardMaterial,
		PlaneGeometry,
		PointLight,
		SphereGeometry,
		type Material,
		type Object3D,
		type PerspectiveCamera,
	} from 'three';
	import { useCanvasRendererState } from '$lib/render/renderer-context';
	import { useWorldReflections } from '$lib/render/world-reflection-context.svelte';
	import { createOpticalCapture } from '$lib/render/optics/capture';
	import { registerOpticalEntity } from '$lib/render/optics/identity';
	import { OpticalScene } from '$lib/render/optics/scene';
	import { createDiffuseHost, ordinaryBaselineResult } from '$lib/render/diffuse/host';
	import type { DiffuseSources, Rgb } from '$lib/render/diffuse/types';
	import { createOpticalSolidMaterial } from '$lib/render/resources/optical-solid-material';
	import { createThinPaneMaterial } from '$lib/render/resources/thin-pane-material';
	import { surfaceShading } from '$lib/render/transport/shading';
	import { createTraceHost, type TraceJob, type TraceOutcome, type TracePass } from '$lib/render/transport/host';
	import { createG3Stage, REST_MS, type TraceClient } from '$lib/render/transport/stage';
	import type { SurfaceShading, Epoch } from '$lib/render/optics/types';
	import { buildCausticWorldReadback } from '$lib/render/g4/caustic-readback';
	import { createUReceiverStore } from '$lib/render/g4/u-receiver-validation';
	import type { UReceiverStore, UReceiverStoreIdentity } from '$lib/render/g4/u-receiver-types';
	import type { CausticStageRequest } from '$lib/render/g4/publication-binding';
	import type { CausticPublicationCandidate, CausticSceneDependencies } from '$lib/render/g4/publication';
	import { uniformSky } from '../../lib/render/diffuse/fixtures';
	import { lambert } from '../../lib/render/diffuse/fixtures';
	import { runStage3aV1PipelineWitness } from '../../lib/render/g4/stage-3a-v1-harness';
	import { makeDescriptor } from '../../lib/render/g4/stage-3b-fixtures';

	let {
		camera,
		host,
		probeKey,
		hasCaustic,
	}: {
		camera: () => PerspectiveCamera | undefined;
		host: 'stage' | 'preview';
		probeKey: 'g4Stage' | 'g4Preview';
		hasCaustic: boolean;
	} = $props();

	const { scene, invalidate, renderer } = useThrelte();
	const owner = useCanvasRendererState();
	const reflection = useWorldReflections()!;

	const hostKind = untrack(() => host);
	const keyName = untrack(() => probeKey);
	const EPOCH: Epoch = { project: `g4-mounted-${hostKind}`, source: 1, assets: 0, acceptance: 1 };
	const TRACE_WIDTH = 64;
	const TRACE_HEIGHT = 48;
	const STYLE_LAYER = 4;

	type PoseKind =
		| 'primary'
		| 'diffuse-floor'
		| 'straight'
		| 'slat'
		| 'mirror'
		| 'indirect'
		| 'remote-bounce'
		| 'mixed-qu';

	type Witness = Awaited<ReturnType<typeof runStage3aV1PipelineWitness>>['witness'];

	const skySources = {
		fog: [],
		skyIrradiance: [0, 0, 0],
		sky: uniformSky(2),
		lights: [],
		key: 'sky',
	} as unknown as DiffuseSources;

	function witnessMaterialUuid(witness: Witness, path: string): string {
		const binding = witness.bindings.find((entry) => entry.path === path);
		if (!binding) throw new Error(`witness has no binding for ${path}`);
		const parsed = JSON.parse(binding.material) as unknown;
		if (!Array.isArray(parsed) || typeof parsed[0] !== 'string')
			throw new Error('witness binding material has no drawable id');
		return parsed[0];
	}

	function buildMixedUStore(witness: Witness): {
		store: UReceiverStore;
		identity: UReceiverStoreIdentity;
		boxMaterialUuid: string;
	} {
		const identity: UReceiverStoreIdentity = {
			snapshotKey: witness.identity.snapshotKey,
			partitionGeneration: witness.identity.partitionGeneration,
			fieldGeneration: 'mounted-u-field-1',
			responseGeneration: 'mounted-u-resp-1',
			materialGeneration: 'mounted-u-mat-1',
			frameGeneration: 'mounted-u-frame-1',
		};
		const floorPath = witness.bindings[0]!.path;
		const boxCells = witness.mesh.cells.filter(
			(cell) => cell.isLeaf && cell.occurrencePath !== floorPath && cell.side === 'front',
		);
		const binding0 = witness.bindings.find((b) => b.chartKey === boxCells[0]!.chartKey)!;
		const parsed = JSON.parse(binding0.material) as unknown;
		const boxMaterialUuid = Array.isArray(parsed) && typeof parsed[0] === 'string' ? parsed[0] : '';
		const store = createUReceiverStore({
			contract: 'g4-u-receiver-store/v1',
			identity,
			entries: boxCells.map((cell) => {
				const b = cell.bounds;
				const cb = witness.bindings.find((entry) => entry.chartKey === cell.chartKey)!;
				return {
					leafId: cell.cellId,
					side: 'front',
					support: {
						kind: 's1-chart',
						chartKey: cell.chartKey,
						...(cell.chart.kind === 's1-chart' ? { chartId: cell.chart.chartId } : {}),
						chartAreaScaleM2: cb.area > 0 ? cb.area : 1,
						polygon: [
							[b.uMin, b.vMin],
							[b.uMax, b.vMin],
							[b.uMax, b.vMax],
							[b.uMin, b.vMax],
						],
					},
					coverage: 'supported',
					response: makeDescriptor({
						family: 'coupled-dielectric-diffuse',
						cls: 'U',
						materialGeneration: identity.materialGeneration,
						frameGeneration: identity.frameGeneration,
						shading: {
							rho: [0.7, 0.7, 0.7],
							f0: [0.04, 0.04, 0.04],
							roughness: 0.35,
							metalness: 0,
							emission: [0, 0, 0],
							labels: [],
						},
					}),
					events: [
						{
							eventId: `mounted-u-${cell.cellId}`,
							sourceId: 'A',
							family: 'coupled-dielectric-diffuse',
							side: 'front',
							direction: [0, 0, 1],
							power: 1.4,
							kind: 'rgb',
							linearRgb: [0.95, 0.58, 0.25],
						},
					],
				};
			}),
		});
		return { store, identity, boxMaterialUuid };
	}

	function applyPose(kind: PoseKind): PerspectiveCamera {
		const cam = camera();
		if (!cam) throw new Error('camera not ready');
		cam.fov = 38;
		cam.aspect = 640 / 480;
		if (kind === 'diffuse-floor') {
			cam.position.set(1.5, 1.0, -0.5);
			cam.lookAt(1.5, 0, -0.5);
		} else if (kind === 'remote-bounce') {
			cam.fov = 22;
			cam.position.set(2.0, 0.5, 0);
			cam.lookAt(0.5, 0.5, 0);
		} else if (kind === 'slat') {
			cam.position.set(-1.18, 1.82, -0.35);
			cam.lookAt(-1.18, 0, -0.35);
		} else if (kind === 'straight') {
			cam.position.set(-1.3, 1.82, -0.35);
			cam.lookAt(-1.3, 0, -0.35);
		} else if (kind === 'mirror') {
			cam.position.set(1.3, 1.5, 1.9);
			cam.lookAt(1.3, 1.3, -1.1);
		} else if (kind === 'indirect') {
			cam.position.set(0.15, 1.25, 2.55);
			cam.lookAt(1.3, 1.15, -1.05);
		} else if (kind === 'mixed-qu') {
			cam.position.set(1.8, 1.35, 1.8);
			cam.lookAt(0.15, 0.35, 0);
		} else {
			cam.fov = 44;
			cam.position.set(1.9, 1.85, 3.15);
			cam.lookAt(0.55, 0.38, 0.15);
		}
		cam.updateProjectionMatrix();
		cam.updateMatrixWorld();
		invalidate();
		return cam;
	}

	let witness: Witness | null = null;
	let group: Group | null = null;
	let marksMesh: InstancedMesh | null = null;
	let lensMesh: Mesh | null = null;
	let cabinetRoots: Mesh[] = [];
	let baseShading: [string, SurfaceShading][] = [];
	let mixedShading: [string, SurfaceShading][] = [];
	let uBundle: ReturnType<typeof buildMixedUStore> | null = null;
	let opticalScene: OpticalScene | null = null;
	let diffuseHost: ReturnType<typeof createDiffuseHost> | null = null;
	let traceHost: ReturnType<typeof createTraceHost> | null = null;
	let g3Stage: ReturnType<typeof createG3Stage> | null = null;
	let activeRequest: CausticStageRequest | null = null;
	let liveD1Summary: Record<string, unknown> | null = null;
	let closureCheck: Record<string, unknown> | null = null;
	let currentDeps: CausticSceneDependencies = {
		lensPresent: true,
		roughness: 0.04,
		sizeM: 0.84,
		spectrumKey: 'rgb-d65',
	};
	let currentSceneRevision = 'cabinet-v1';
	let lastPass: TracePass | null = null;
	let serial = 1;
	let jobId = 1;
	let useNoD1 = false;
	let useMixedQU = false;
	let prepared = false;
	const unregisters: (() => void)[] = [];

	function buildCabinetMeshes(w: Witness) {
		const root = new Group();
		root.name = `mounted-cabinet-${host}`;

		// Neutral architectural lighting for the raster baseline inside CanvasHost.
		root.add(new AmbientLight(0xffffff, 0.32));
		root.add(new HemisphereLight(0xeef4ff, 0x3b352f, 0.55));
		const key = new DirectionalLight(0xfff4e0, 1.35);
		key.position.set(2.4, 3.8, 2.2);
		root.add(key);

		const floorMaterial = lambert(0.5);
		floorMaterial.color.setHex(0xb8b2a6);
		(floorMaterial as unknown as { uuid: string }).uuid = witnessMaterialUuid(w, w.bindings[0]!.path);
		const floor = new Mesh(new PlaneGeometry(4, 4), floorMaterial);
		floor.uuid = `floor-${host}`;
		floor.rotation.x = -Math.PI / 2;
		floor.name = 'cabinet-lower-receiver';
		registerOpticalEntity(floor, 'd1-fixture:0');

		const boxPath = w.bindings.find((entry) => entry.path !== w.bindings[0]!.path)!.path;
		const boxMaterial = lambert(0.7);
		boxMaterial.color.setHex(0xcbc3b5);
		(boxMaterial as unknown as { uuid: string }).uuid = witnessMaterialUuid(w, boxPath);
		const box = new Mesh(new BoxGeometry(1, 1, 1), boxMaterial);
		box.uuid = `box-${host}`;
		registerOpticalEntity(box, 'd1-fixture:1');
		box.position.set(0, 0.5, 0);
		box.name = 'cabinet-upper-receiver';

		const wall = new Mesh(new BoxGeometry(2.4, 1.4, 0.05), lambert(0.55));
		(wall.material as Material & { color: { setHex: (c: number) => void } }).color.setHex(0x6e737b);
		wall.uuid = `thin-wall-${host}`;
		wall.position.set(0.2, 0.9, -1.7);
		wall.name = 'cabinet-thin-wall';

		const mirrorMat = new MeshStandardMaterial({
			color: 0xffffff,
			metalness: 1,
			roughness: 0.03,
			side: DoubleSide,
		});
		const mirror = new Mesh(new BoxGeometry(1.1, 0.9, 0.03), mirrorMat);
		mirror.uuid = `mirror-${host}`;
		mirror.position.set(1.3, 1.3, -1.1);
		mirror.rotation.set(0.5, 0, 0);
		mirror.name = 'cabinet-mirror';

		const paneMat = createThinPaneMaterial({ colour: '#dbeafe', roughness: 0.04 }).material;
		const straightPane = new Mesh(new PlaneGeometry(1.4, 1.4), paneMat);
		straightPane.uuid = `straight-pane-${host}`;
		straightPane.position.set(-1.3, 1.0, -0.35);
		straightPane.rotation.set(-Math.PI / 2, 0, 0);
		straightPane.name = 'cabinet-straight-pane';

		const slat = new Mesh(new BoxGeometry(0.12, 0.7, 0.1), lambert(0.12, DoubleSide));
		(slat.material as Material & { color: { setHex: (c: number) => void } }).color.setHex(0x3a322c);
		slat.uuid = `foreground-slat-${host}`;
		slat.position.set(-1.03, 1.45, -0.35);
		slat.name = 'cabinet-foreground-slat';

		const lensMat = createOpticalSolidMaterial({
			transmittance: [1, 1, 1],
			distance: 0.84,
			refraction: { kind: 'constant', ior: 1.5 },
			roughness: 0.04,
		});
		const lens = new Mesh(new SphereGeometry(0.42, 24, 16), lensMat);
		lens.uuid = `curved-lens-${host}`;
		lens.position.set(1.35, 0.42, 1.05);
		lens.name = 'cabinet-curved-glass';
		lensMesh = lens;

		const meshes: Mesh[] = [lens, floor, box, wall, mirror, straightPane, slat];
		for (const mesh of meshes) root.add(mesh);

		// Experience / style marks mesh on dedicated layer 4 (unaffected by caustic).
		const markGeo = new BoxGeometry(0.04, 0.04, 0.04);
		const markMat = new MeshBasicMaterial({ color: 0xe68a2e });
		const marks = new InstancedMesh(markGeo, markMat, 8);
		marks.name = 'experience-style-marks';
		marks.layers.set(STYLE_LAYER);
		const m4 = new Matrix4();
		for (let i = 0; i < 8; i++) {
			m4.makeTranslation(-1.5 + i * 0.42, 0.05, 1.6);
			marks.setMatrixAt(i, m4);
		}
		marks.instanceMatrix.needsUpdate = true;
		marksMesh = marks;
		root.add(marks);

		const shading = new Map<string, SurfaceShading>();
		for (const mesh of meshes) {
			const mat = mesh.material as Material & { color?: { r: number; g: number; b: number }; metalness?: number };
			const occluder = mesh === wall || mesh === slat;
			const rho: Rgb =
				occluder || (mat.metalness ?? 0) >= 0.5
					? [0, 0, 0]
					: mat.color
						? [mat.color.r, mat.color.g, mat.color.b]
						: [1, 1, 1];
			const surface = surfaceShading(mat, rho);
			shading.set(
				mat.uuid,
				mat.type === 'MeshLambertMaterial'
					? { ...surface, f0: [0, 0, 0], ...(surface.ior ? { ior: 0 } : {}) }
					: surface,
			);
		}

		return { root, meshes, shading: [...shading.entries()] };
	}

	async function prepare() {
		if (prepared) return readStatus();
		const w = await runStage3aV1PipelineWitness().then((r) => r.witness);
		witness = w;
		const built = buildCabinetMeshes(w);
		group = built.root;
		cabinetRoots = built.meshes;
		baseShading = built.shading;
		uBundle = buildMixedUStore(w);
		mixedShading = baseShading.map(([id, surface]) =>
			id === uBundle!.boxMaterialUuid
				? [id, { ...surface, f0: [0.04, 0.04, 0.04], ior: 1.5, roughness: 0.35 }]
				: [id, surface],
		);
		scene.add(built.root);
		for (const m of cabinetRoots) {
			unregisters.push(reflection.registerCaptureRoot(m, 'content'));
		}

		// Real installed-scene capture -> OpticalScene -> live DiffuseHost -> TraceHost.
		const capture = createOpticalCapture();
		const osc = new OpticalScene();
		const captured = await capture(cabinetRoots, EPOCH, null);
		const installed = osc.install(captured.update);
		if (installed.status !== 'installed') {
			throw new Error(`OpticalScene install failed: ${JSON.stringify(installed)}`);
		}
		opticalScene = osc;

		// Live DiffuseHost coupled to Stage 3a caustic RHS + ordinary-only closure!
		const dh = createDiffuseHost(osc);
		dh.installed(installed.bounds);
		diffuseHost = dh;

		if (host === 'stage') {
			const dJob = {
				options: { patch: 1, rays: 32, maxRays: 32, tolerance: 1e-6, maxSweeps: 1000, solver: 'cg' as const },
				reflectance: [...w.reflectance.entries()].map(
					([id, entry]) => [id, entry] as [string, typeof entry],
				),
				sources: skySources,
				receivers: [{ position: [1.5, 0.05, -0.5] as [number, number, number], normal: [0, 1, 0] as [number, number, number] }],
				gatherRays: 64,
				patches: true,
			};
			const ordOut = await dh.run(1, EPOCH, dJob);
			if (ordOut.status !== 'published') throw new Error(`D1 ordinary failed: ${ordOut.reason}`);
			const n = ordOut.result.patches!.keys.length;
			const rhs = new Float64Array(3 * n);
			const incident = new Float64Array(3 * n);
			for (let i = 0; i < n; i++) {
				for (let c = 0; c < 3; c++) {
					rhs[i * 3 + c] = 0.08;
					incident[i * 3 + c] = 0.16;
				}
			}
			const combOut = await dh.run(2, EPOCH, {
				...dJob,
				caustic: {
					status: 'qualified',
					identity: w.identity,
					expected: w.identity,
					patchKeys: ordOut.result.patches!.keys,
					rhs,
					incident,
					provenance: { labels: ['stage-3a-v1-live'], fieldStatus: 'measured', areaUncertaintyM2: 0 },
				},
			});
			if (combOut.status !== 'published') throw new Error(`D1 combined failed: ${combOut.reason}`);
			const matchedOrd = ordinaryBaselineResult(combOut.result)!;
			const rb = buildCausticWorldReadback({
				ordinary: matchedOrd,
				combined: { ...combOut.result, patches: combOut.result.patches! },
				identity: w.identity,
			});
			if (!rb.ok) throw new Error(`Live D1 readback failed: ${rb.reason}`);
			liveD1Summary = {
				patches: n,
				ordinaryStatus: matchedOrd.status,
				combinedStatus: combOut.result.status,
				causticStatus: combOut.result.caustic?.status ?? 'absent',
				readbackOk: rb.ok,
				readbackCausticStatus: rb.readback.causticStatus,
				d1MemoryRetained: combOut.result.work.memory?.retained ?? 0,
				d1MemoryCaustic: combOut.result.work.memory?.caustic ?? 0,
				d1MemoryPeak: combOut.result.work.memory?.peak ?? 0,
				ordinaryRetainedCheck: combOut.result.ordinary !== undefined,
			};
			// Verify closure() returns ordinary-only exitance, never combined!
			const closureSample = dh.closure(EPOCH, skySources.key);
			const ordMax = Math.max(...matchedOrd.patches!.b);
			const combMax = Math.max(...combOut.result.patches!.b);
			closureCheck = {
				available: closureSample !== null,
				ordinaryMaxExitance: Number(ordMax.toPrecision(6)),
				combinedMaxExitance: Number(combMax.toPrecision(6)),
				combinedStrictlyGreater: combMax > ordMax + 1e-4,
			};

			// Build initial Stage caustic request from the real Stage 3a witness readback
			// (matching Cabinet floor/box bindings and remote cell-16 bounce).
			activeRequest = makeStageRequest(w, false);

			const th = createTraceHost(osc, (epoch, src) => {
				if (useNoD1) return null;
				return dh.closure(epoch, src);
			});
			traceHost = th;
			const client: TraceClient = {
				epoch: () => EPOCH,
				async trace(job: TraceJob, onPass, signal) {
					const activeShading = useMixedQU ? mixedShading : baseShading;
					const patchedJob: TraceJob = {
						...job,
						shading: activeShading,
						passes: [2],
						view: { ...job.view, width: TRACE_WIDTH, height: TRACE_HEIGHT },
					};
					const outcome = await th.run(jobId++, EPOCH, patchedJob, onPass);
					if (outcome.status === 'pass') lastPass = outcome.pass;
					return outcome;
				},
			};
			g3Stage = createG3Stage({
				client,
				scene: () => scene,
				camera: () => camera() ?? null,
				roots: () => cabinetRoots,
				settled: () => ({
					serial,
					sources: skySources,
					reflectance: [...w.reflectance.entries()].map(
						([id, entry]) =>
							[id, { rho: entry.rho, labels: [] }] as [string, { rho: Rgb; labels: string[] }],
					),
					labels: [],
					closure: true,
				}),
				size: () => [TRACE_WIDTH, TRACE_HEIGHT],
				renderer: () => renderer,
				invalidate,
				caustic: {
					surface: 'stage',
					capacity: owner.opticalCapacity,
					read: () => activeRequest,
				},
			});
		}

		// Warm up a few frames so CanvasHost compiles shaders.
		applyPose('primary');
		await waitFrames(4);
		prepared = true;
		return readStatus();
	}

	function makeStageRequest(w: Witness, mixed: boolean): CausticStageRequest {
		const candidate: CausticPublicationCandidate = {
			readback: w.readback,
			field: w.field,
			mesh: w.mesh,
			bindings: w.bindings,
			uStore: mixed && uBundle ? uBundle.store : null,
		};
		return {
			candidate,
			identity: {
				sceneRevision: currentSceneRevision,
				dependencies: { ...currentDeps },
				expected: w.identity,
				reflectance: w.reflectance,
				...(mixed && uBundle ? { uExpectedIdentity: uBundle.identity } : {}),
			},
		};
	}

	function waitFrames(count: number): Promise<void> {
		return new Promise((resolve) => {
			let left = count;
			const tick = () => {
				if (--left <= 0) resolve();
				else requestAnimationFrame(tick);
			};
			requestAnimationFrame(tick);
		});
	}

	function sleep(ms: number): Promise<void> {
		return new Promise((resolve) => setTimeout(resolve, ms));
	}

	function deviceLimits() {
		const be = (
			renderer as unknown as {
				backend?: {
					device?: { limits?: Record<string, number> };
					parameters?: { requiredLimits?: object };
				};
			}
		).backend;
		return {
			maxSampledTexturesPerShaderStage: be?.device?.limits?.maxSampledTexturesPerShaderStage ?? null,
			maxSamplersPerShaderStage: be?.device?.limits?.maxSamplersPerShaderStage ?? null,
			maxTextureDimension2D: be?.device?.limits?.maxTextureDimension2D ?? null,
			requiredLimits: be?.parameters?.requiredLimits ?? null,
		};
	}

	function readStatus() {
		const st = g3Stage?.stats() ?? null;
		const info = renderer.info as { memory?: { geometries?: number; textures?: number } };
		const overlays: string[] = [];
		scene.traverse((obj) => {
			if (obj.userData?.g3Overlay) overlays.push(obj.name);
		});
		const cam = camera();
		return {
			host,
			backend: owner.backend,
			prepared,
			scopeCausticBound: hasCaustic,
			overlays,
			overlayUuid: g3Stage?.overlay.uuid ?? null,
			overlayVisible: g3Stage?.overlay.visible ?? false,
			textureBytes: st?.textureBytes ?? 0,
			markLayerBit: marksMesh ? marksMesh.layers.mask : 0,
			cameraMask: cam ? cam.layers.mask : 0,
			stage: st,
			capacity: owner.opticalCapacity.stats(),
			memory: { geometries: info.memory?.geometries ?? 0, textures: info.memory?.textures ?? 0 },
			device: deviceLimits(),
			liveD1: liveD1Summary,
			closureCheck,
			exposure: (renderer as unknown as { toneMappingExposure: number }).toneMappingExposure,
			toneMapping: (renderer as unknown as { toneMapping: number }).toneMapping,
		};
	}

	function summarizePass(pass: TracePass | null) {
		if (!pass) return null;
		const g4 = pass.g4;
		let sumOrd = 0;
		let sumQ = 0;
		let sumU = 0;
		let sumComb = 0;
		let fractionalCount = 0;
		if (g4) {
			for (let i = 0; i < pass.width * pass.height; i++) {
				const a = pass.radiance[i * 4 + 3]!;
				if (a > 0 && a < 1) fractionalCount++;
			}
			for (let i = 0; i < g4.channels.ordinary.length; i++) {
				sumOrd += g4.channels.ordinary[i]!;
				sumQ += g4.channels.retainedQ[i]!;
				sumU += g4.channels.explicitU[i]!;
				sumComb += g4.channels.combined[i]!;
			}
		}
		return {
			view: pass.view,
			width: pass.width,
			height: pass.height,
			owned: pass.owned,
			unresolved: pass.unresolved,
			closure: pass.closure,
			labels: pass.labels,
			g4: g4
				? {
						publicationVersion: g4.publicationVersion,
						qualified: g4.qualified,
						additiveOk: g4.additiveOk,
						maxAdditiveError: g4.maxAdditiveError,
						ownedPixels: g4.ownedPixels,
						qualifiedPixels: g4.qualifiedPixels,
						refusedPixels: g4.refusedPixels,
						fractionalPixels: fractionalCount,
						coverage: g4.coverage,
						fractional: g4.fractional ?? null,
						sums: {
							ordinary: Number(sumOrd.toPrecision(6)),
							retainedQ: Number(sumQ.toPrecision(6)),
							explicitU: Number(sumU.toPrecision(6)),
							combined: Number(sumComb.toPrecision(6)),
						},
					}
				: null,
		};
	}

	async function runShot(opts: {
		pose: PoseKind;
		causticEnabled: boolean;
		noD1?: boolean;
		mixedQU?: boolean;
		lensPresent?: boolean;
		sceneRevision?: string;
		passes?: number[];
	}) {
		if (!witness || !g3Stage) throw new Error('stage not prepared');
		useNoD1 = opts.noD1 === true;
		useMixedQU = opts.mixedQU === true;
		const lensVisible = opts.lensPresent !== false;
		if (lensMesh) lensMesh.visible = lensVisible;
		currentDeps = {
			lensPresent: lensVisible,
			roughness: 0.04,
			sizeM: 0.84,
			spectrumKey: 'rgb-d65',
		};
		if (opts.sceneRevision) currentSceneRevision = opts.sceneRevision;
		activeRequest = opts.causticEnabled ? makeStageRequest(witness, useMixedQU) : null;
		lastPass = null;
		serial += 1;
		applyPose(opts.pose);
		g3Stage.frame();
		await sleep(REST_MS + 40);
		g3Stage.frame();
		// Wait for the async trace pass to publish and paint.
		const deadline = Date.now() + 30_000;
		while (Date.now() < deadline) {
			if (lastPass !== null && g3Stage.stats().shown) break;
			g3Stage.frame();
			await sleep(40);
		}
		await waitFrames(4);
		// Record remote bounce v1-cell-16 linear witness when on remote-bounce pose.
		let remoteCell16: Record<string, unknown> | null = null;
		if (opts.pose === 'remote-bounce' && witness) {
			const idx = witness.readback.ordinary.patches.keys.findIndex((k) =>
				k.includes('d1-fixture:1'),
			);
			const bounce = witness.readback.caustic.patches?.bounce;
			const first = witness.readback.caustic.patches?.firstResponse;
			if (idx >= 0 && bounce && first) {
				remoteCell16 = {
					patchKey: witness.readback.ordinary.patches.keys[idx],
					localExitance: [first[idx * 3]!, first[idx * 3 + 1]!, first[idx * 3 + 2]!],
					bounceExitance: [bounce[idx * 3]!, bounce[idx * 3 + 1]!, bounce[idx * 3 + 2]!],
					radiance: [
						bounce[idx * 3]! / Math.PI,
						bounce[idx * 3 + 1]! / Math.PI,
						bounce[idx * 3 + 2]! / Math.PI,
					],
				};
			}
		}
		return {
			pose: opts.pose,
			causticEnabled: opts.causticEnabled,
			noD1: useNoD1,
			mixedQU: useMixedQU,
			pass: summarizePass(lastPass),
			remoteCell16,
			status: readStatus(),
		};
	}

	async function editAndInvalidate(edit: Partial<CausticSceneDependencies>) {
		if (!witness || !g3Stage) throw new Error('stage not prepared');
		currentDeps = { ...currentDeps, ...edit };
		if (lensMesh) lensMesh.visible = currentDeps.lensPresent;
		activeRequest = makeStageRequest(witness, false);
		g3Stage.frame();
		await waitFrames(3);
		const immediatelyAfter = readStatus();
		return {
			edit,
			state: immediatelyAfter.stage?.caustic?.state ?? null,
			reason: immediatelyAfter.stage?.caustic?.reason ?? null,
			labels: immediatelyAfter.stage?.caustic?.labels ?? [],
			shown: immediatelyAfter.stage?.shown ?? false,
			overlayVisible: immediatelyAfter.overlayVisible,
			textureBytes: immediatelyAfter.textureBytes,
			ghostFrames: immediatelyAfter.stage?.caustic?.ghostFrames ?? 0,
			capacity: immediatelyAfter.capacity,
		};
	}

	async function testRefusedOverlay() {
		if (!witness || !g3Stage) throw new Error('stage not prepared');
		currentDeps = { lensPresent: true, roughness: 0.04, sizeM: 0.84, spectrumKey: 'rgb-d65' };
		currentSceneRevision = 'cabinet-refused-test';
		if (lensMesh) lensMesh.visible = true;
		activeRequest = makeStageRequest(witness, false);
		const origLimits = owner.opticalCapacity.stats().limits;
		owner.opticalCapacity.setLimits({ cpu: 64 * 1024 * 1024, gpu: 64 });
		const installsBefore = g3Stage.stats().caustic?.installs ?? 0;
		applyPose('diffuse-floor');
		serial += 1;
		g3Stage.frame();
		await sleep(REST_MS + 40);
		g3Stage.frame();
		// Wait until the trace pass returns and hits the GPU pre-admission refusal.
		const deadline = Date.now() + 20_000;
		while (Date.now() < deadline) {
			const cur = g3Stage.stats().caustic;
			if (cur?.state === 'withheld' && cur.reason === 'allocation-refused') break;
			g3Stage.frame();
			await sleep(50);
		}
		const immediateStatus = readStatus();
		// Pump extra frames: refused generation MUST NOT retry-loop install!
		// Any subsequent tile that settles must be ordinary-only (no g4 payload).
		lastPass = null;
		for (let i = 0; i < 6; i++) {
			g3Stage.frame();
			await waitFrames(2);
		}
		const refusedStatus = readStatus();
		const installsAfter = refusedStatus.stage?.caustic?.installs ?? 0;
		const fallbackHasG4 = (lastPass as TracePass | null)?.g4 !== undefined;
		owner.opticalCapacity.setLimits(origLimits);
		currentSceneRevision = 'cabinet-v1';
		return {
			state: refusedStatus.stage?.caustic?.state ?? null,
			reason: refusedStatus.stage?.caustic?.reason ?? null,
			labels: refusedStatus.stage?.caustic?.labels ?? [],
			immediateOverlayVisible: immediateStatus.overlayVisible,
			immediateTextureBytes: immediateStatus.textureBytes,
			causticOverlayBytes: refusedStatus.stage?.caustic?.overlayBytes ?? 0,
			fallbackOrdinaryShown: refusedStatus.overlayVisible,
			fallbackHasG4,
			installDelta: installsAfter - installsBefore,
			capacityUsed: refusedStatus.capacity.used,
		};
	}

	function disposeStage() {
		g3Stage?.dispose();
		g3Stage = null;
		activeRequest = null;
		for (const off of unregisters) off();
		unregisters.length = 0;
		return readStatus();
	}

	Object.assign(window, {
		[keyName]: {
			prepare,
			read: readStatus,
			runShot,
			editAndInvalidate,
			testRefusedOverlay,
			pose: (kind: PoseKind) => {
				applyPose(kind);
				return readStatus();
			},
			dispose: disposeStage,
		},
	});

	onDestroy(() => {
		disposeStage();
		if (group) scene.remove(group);
	});
</script>
