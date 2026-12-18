<script lang="ts">
	/**
	 * Mounted G4 Stage 3c Cabinet probe inside real `<CanvasHost>` and
	 * `<WorldReflectionScope>`.
	 *
	 * One physical Cabinet scene shared across raster, V1, D1, G3, G4, and the
	 * independent CPU Snell/Fresnel reference:
	 * - Live `DiffuseHost` receives the ACTUAL Cabinet material reflectance
	 *   table keyed by `material.uuid` (`ordinaryMaxExitance > 0`,
	 *   `combinedMaxExitance > ordinaryMaxExitance`, ordinary-only `closure()`).
	 * - Real `buildV1ReceiverGeometry` + refined floor sub-cells + real 3D
	 *   Snell/Fresnel curved-sphere & blue straight-pane field -> conservative
	 *   D1 RHS restriction -> `buildCausticWorldReadback` -> `activeRequest`.
	 * - `runScopeSeamTest()` routes `activeRequest` directly through the real
	 *   `<WorldReflectionScope {caustic}>` -> `provideG3Stage` -> `scene.worker.ts`
	 *   seam while `CabinetProbe`'s local stage is inactive.
	 * - Controlled `DiffuseHost`-closed (`closure: true`) captures support
	 *   arbitrary `(width, height, spp)` for the 2×2 Primary Caustic convergence
	 *   check and matched ON/OFF witnesses.
	 */
	import { onDestroy, untrack } from 'svelte';
	import { useThrelte } from '@threlte/core';
	import {
		AmbientLight,
		BoxGeometry,
		Color,
		DirectionalLight,
		DoubleSide,
		Group,
		InstancedMesh,
		Matrix4,
		Mesh,
		MeshBasicMaterial,
		MeshStandardMaterial,
		PlaneGeometry,
		SphereGeometry,
		type Material,
		type PerspectiveCamera,
	} from 'three';
	import { useCanvasRendererState } from '$lib/render/renderer-context';
	import { useWorldReflections } from '$lib/render/world-reflection-context.svelte';
	import { createOpticalCapture } from '$lib/render/optics/capture';
	import { registerOpticalEntity } from '$lib/render/optics/identity';
	import { OpticalScene } from '$lib/render/optics/scene';
	import { createDiffuseHost, ordinaryBaselineResult } from '$lib/render/diffuse/host';
	import type { DiffuseCausticIdentity } from '$lib/render/diffuse/engine-types';
	import type { DiffuseSources, Rgb } from '$lib/render/diffuse/types';
	import { createOpticalSolidMaterial } from '$lib/render/resources/optical-solid-material';
	import { createThinPaneMaterial } from '$lib/render/resources/thin-pane-material';
	import { surfaceShading } from '$lib/render/transport/shading';
	import {
		createTraceHost,
		type TraceJob,
		type TraceOutcome,
		type TracePass,
	} from '$lib/render/transport/host';
	import { createG3Stage, REST_MS, type TraceClient } from '$lib/render/transport/stage';
	import type { Epoch, SurfaceShading } from '$lib/render/optics/types';
	import { buildCausticWorldReadback, type CausticWorldLabReadback } from '$lib/render/g4/caustic-readback';
	import {
		buildV1ReceiverGeometry,
		type V1PatchChartBinding,
	} from '$lib/render/g4/receiver-v1-geometry';
	import type { ReceiverMesh } from '$lib/render/g4/receiver-coverage';
	import type { ReconstructedReceiverField } from '$lib/render/g4/receiver-reconstruction';
	import { createUReceiverStore } from '$lib/render/g4/u-receiver-validation';
	import type { UReceiverStore, UReceiverStoreIdentity } from '$lib/render/g4/u-receiver-types';
	import type { CausticStageRequest } from '$lib/render/g4/publication-binding';
	import type {
		CausticPublicationCandidate,
		CausticSceneDependencies,
	} from '$lib/render/g4/publication';
	import { lambert } from '../../lib/render/diffuse/fixtures';
	import { makeDescriptor } from '../../lib/render/g4/stage-3b-fixtures';
	import {
		CABINET_SKY_FILL,
		CABINET_SPHERE,
		CABINET_STRAIGHT_PANE,
		CABINET_SUN_DIR,
		CABINET_SUN_IRRADIANCE,
		buildCabinetCausticField,
		buildCabinetSources,
		compareRetainedQToReference,
		computeIndependentSphereReference,
		refineFloorReceiverMesh,
		restrictFieldToD1Rhs,
	} from './cabinet-caustics';

	let {
		camera,
		host,
		probeKey,
		hasCaustic,
		setScopePaused,
		setScopeRequest = undefined,
		getScopeStats = undefined,
	}: {
		camera: () => PerspectiveCamera | undefined;
		host: 'stage' | 'preview';
		probeKey: 'g4Stage' | 'g4Preview' | 'g4PreviewCaustic';
		hasCaustic: boolean;
		setScopePaused: (paused: boolean) => void;
		setScopeRequest?: (next: CausticStageRequest | null) => void;
		getScopeStats?: () => {
			surface: string;
			reads: number;
			nonNullReads: number;
			hasRequest: boolean;
		};
	} = $props();

	const { scene, invalidate, renderer } = useThrelte();
	const owner = useCanvasRendererState();
	const reflection = useWorldReflections()!;

	const hostKind = untrack(() => host);
	const keyName = untrack(() => probeKey);
	const hasScopeBinding = untrack(() => hasCaustic);
	const EPOCH: Epoch = { project: `g4-mounted-${keyName}`, source: 1, assets: 0, acceptance: 1 };
	const DEFAULT_W = 64;
	const DEFAULT_H = 48;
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

	type CabinetBundle = {
		readonly readback: CausticWorldLabReadback;
		readonly field: ReconstructedReceiverField;
		readonly mesh: ReceiverMesh;
		readonly bindings: readonly V1PatchChartBinding[];
		readonly identity: DiffuseCausticIdentity;
		readonly opticalReflectance: ReadonlyMap<string, { readonly rho: Rgb }>;
		readonly diffuseReflectance: [string, { readonly rho: Rgb; readonly labels: string[] }][];
		readonly floorPath: string;
		readonly floorRho: Rgb;
		readonly sphereFlux: Rgb;
		readonly paneFlux: Rgb;
		readonly peakIrradiance: Rgb;
		readonly causticCentroid: readonly [number, number];
		readonly floorLeafCount: number;
	};

	const cabinetSources: DiffuseSources = buildCabinetSources();

	function buildMixedUStore(bundle: CabinetBundle): {
		store: UReceiverStore;
		identity: UReceiverStoreIdentity;
		boxMaterialUuid: string;
	} {
		const identity: UReceiverStoreIdentity = {
			snapshotKey: bundle.identity.snapshotKey,
			partitionGeneration: bundle.identity.partitionGeneration,
			fieldGeneration: 'mounted-u-field-1',
			responseGeneration: 'mounted-u-resp-1',
			materialGeneration: 'mounted-u-mat-1',
			frameGeneration: 'mounted-u-frame-1',
		};
		const boxCells = bundle.mesh.cells.filter(
			(cell) => cell.isLeaf && cell.occurrencePath !== bundle.floorPath && cell.side === 'front',
		);
		const binding0 = bundle.bindings.find((b) => b.chartKey === boxCells[0]!.chartKey)!;
		const parsed = JSON.parse(binding0.material) as unknown;
		const boxMaterialUuid = Array.isArray(parsed) && typeof parsed[0] === 'string' ? parsed[0] : '';
		const store = createUReceiverStore({
			contract: 'g4-u-receiver-store/v1',
			identity,
			entries: boxCells.map((cell) => {
				const b = cell.bounds;
				const cb = bundle.bindings.find((entry) => entry.chartKey === cell.chartKey)!;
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
					// Declared Stage 3c U-receiver fixture (explicitly NOT from the sphere caustic).
					events: [
						{
							eventId: `mounted-u-${cell.cellId}`,
							sourceId: 'A',
							family: 'coupled-dielectric-diffuse',
							side: 'front',
							direction: [0, 0, 1],
							power: 2.2,
							kind: 'rgb',
							linearRgb: [1.0, 0.56, 0.16],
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
		cam.fov = 42;
		cam.aspect = 640 / 480;
		if (kind === 'diffuse-floor') {
			cam.fov = 42;
			cam.position.set(1.26, 1.45, 1.12);
			cam.lookAt(1.26, 0, 1.12);
		} else if (kind === 'remote-bounce') {
			// Directly faces the self-shadowed +Z face of the Cabinet box (z = +0.5, L·n = -0.31 < 0).
			cam.fov = 34;
			cam.position.set(0.0, 0.52, 2.25);
			cam.lookAt(0.0, 0.5, 0.5);
		} else if (kind === 'slat') {
			cam.fov = 42;
			cam.position.set(-1.18, 1.85, -0.35);
			cam.lookAt(-1.18, 0, -0.35);
		} else if (kind === 'straight') {
			cam.fov = 44;
			cam.position.set(-1.42, 1.95, -0.25);
			cam.lookAt(-1.42, 0, -0.25);
		} else if (kind === 'mirror') {
			// Angled cleanly at the tilted mirror (1.25, 1.05, -0.85) so the reflection
			// shows the curved glass sphere, focused caustic spot, floor, and box corner.
			cam.fov = 38;
			cam.position.set(1.25, 1.25, 2.35);
			cam.lookAt(1.25, 1.05, -0.85);
		} else if (kind === 'indirect') {
			cam.fov = 44;
			cam.position.set(-0.25, 1.55, 2.85);
			cam.lookAt(0.95, 0.65, -0.15);
		} else if (kind === 'mixed-qu') {
			// Frames both the coupled-dielectric U box (left) and Lambert Q floor caustic (right).
			cam.fov = 46;
			cam.position.set(1.65, 1.65, 2.95);
			cam.lookAt(0.55, 0.35, 0.55);
		} else {
			// Primary curved-glass caustic: sphere at (1.35, 0.42, 1.05), focused spot at ≈ (1.17, 0, 1.20).
			cam.fov = 42;
			cam.position.set(1.9, 1.85, 3.15);
			cam.lookAt(0.9, 0.3, 0.75);
		}
		cam.updateProjectionMatrix();
		cam.updateMatrixWorld();
		invalidate();
		return cam;
	}

	let bundle: CabinetBundle | null = null;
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
	let fieldSummary: Record<string, unknown> | null = null;
	let currentDeps: CausticSceneDependencies = {
		lensPresent: true,
		roughness: CABINET_SPHERE.roughness,
		sizeM: CABINET_SPHERE.radius * 2,
		spectrumKey: 'rgb-d65',
	};
	let currentSceneRevision = 'cabinet-v2';
	let currentWidth = DEFAULT_W;
	let currentHeight = DEFAULT_H;
	let currentSpp = 2;
	let lastPass: TracePass | null = null;
	let serial = 1;
	let jobId = 1;
	let useNoD1 = false;
	let useMixedQU = false;
	let prepared = false;
	const storedPasses = new Map<string, TracePass>();
	const unregisters: (() => void)[] = [];

	function setMaterialUuid(mat: Material, uuid: string) {
		(mat as unknown as { uuid: string }).uuid = uuid;
	}

	function buildCabinetMeshes() {
		const root = new Group();
		root.name = `mounted-cabinet-${keyName}`;

		// Matched raster lighting: directional key matching CABINET_SUN_DIR & CABINET_SUN_IRRADIANCE
		// plus very dim ambient fill approximating CABINET_SKY_FILL.
		const sun = new DirectionalLight(
			new Color(CABINET_SUN_IRRADIANCE[0], CABINET_SUN_IRRADIANCE[1], CABINET_SUN_IRRADIANCE[2]),
			1,
		);
		sun.position.set(CABINET_SUN_DIR[0] * 10, CABINET_SUN_DIR[1] * 10, CABINET_SUN_DIR[2] * 10);
		sun.name = 'cabinet-sun';
		root.add(sun);
		const fill = new AmbientLight(0xffffff, CABINET_SKY_FILL * Math.PI);
		fill.name = 'cabinet-sky-fill';
		root.add(fill);

		const floorMaterial = lambert(0.5);
		floorMaterial.color.setHex(0xb8b2a6);
		setMaterialUuid(floorMaterial, `cabinet-floor-mat-${keyName}`);
		const floor = new Mesh(new PlaneGeometry(4, 4), floorMaterial);
		floor.uuid = `floor-${keyName}`;
		floor.rotation.x = -Math.PI / 2;
		floor.name = 'cabinet-lower-receiver';
		registerOpticalEntity(floor, 'd1-fixture:0');

		const boxMaterial = lambert(0.7);
		boxMaterial.color.setHex(0xcbc3b5);
		setMaterialUuid(boxMaterial, `cabinet-box-mat-${keyName}`);
		const box = new Mesh(new BoxGeometry(1, 1, 1), boxMaterial);
		box.uuid = `box-${keyName}`;
		registerOpticalEntity(box, 'd1-fixture:1');
		box.position.set(0, 0.5, 0);
		box.name = 'cabinet-upper-receiver';

		const wallMat = lambert(0.55);
		wallMat.color.setHex(0x6e737b);
		setMaterialUuid(wallMat, `cabinet-wall-mat-${keyName}`);
		const wall = new Mesh(new BoxGeometry(2.4, 1.4, 0.05), wallMat);
		wall.uuid = `thin-wall-${keyName}`;
		wall.position.set(-0.6, 0.9, -1.7);
		wall.name = 'cabinet-thin-wall';

		const mirrorMat = new MeshStandardMaterial({
			color: 0xffffff,
			metalness: 1,
			roughness: 0.03,
			side: DoubleSide,
		});
		setMaterialUuid(mirrorMat, `cabinet-mirror-mat-${keyName}`);
		const mirror = new Mesh(new BoxGeometry(1.5, 1.1, 0.04), mirrorMat);
		mirror.uuid = `mirror-${keyName}`;
		// Tilted forward toward (1.25, 0, 1.05) so the mirror reflects the curved glass sphere,
		// focused floor caustic spot, and Cabinet box cleanly from the mirror camera pose.
		mirror.position.set(1.25, 1.05, -0.85);
		mirror.rotation.set(0.22, 0, 0);
		mirror.name = 'cabinet-mirror';

		const paneMat = createThinPaneMaterial({
			colour: CABINET_STRAIGHT_PANE.colourHex,
			roughness: CABINET_STRAIGHT_PANE.roughness,
		}).material;
		setMaterialUuid(paneMat, `cabinet-pane-mat-${keyName}`);
		const straightPane = new Mesh(
			new PlaneGeometry(CABINET_STRAIGHT_PANE.width, CABINET_STRAIGHT_PANE.depth),
			paneMat,
		);
		straightPane.uuid = `straight-pane-${keyName}`;
		straightPane.position.set(
			CABINET_STRAIGHT_PANE.center[0],
			CABINET_STRAIGHT_PANE.center[1],
			CABINET_STRAIGHT_PANE.center[2],
		);
		straightPane.rotation.set(-Math.PI / 2, 0, 0);
		straightPane.name = 'cabinet-straight-pane';

		const slatMat = lambert(0.12, DoubleSide);
		slatMat.color.setHex(0x3a322c);
		setMaterialUuid(slatMat, `cabinet-slat-mat-${keyName}`);
		const slat = new Mesh(new BoxGeometry(0.12, 0.7, 0.1), slatMat);
		slat.uuid = `foreground-slat-${keyName}`;
		slat.position.set(-1.03, 1.45, -0.35);
		slat.name = 'cabinet-foreground-slat';

		const lensMat = createOpticalSolidMaterial({
			transmittance: [1, 1, 1],
			distance: CABINET_SPHERE.radius * 2,
			refraction: { kind: 'constant', ior: CABINET_SPHERE.ior },
			roughness: CABINET_SPHERE.roughness,
		});
		setMaterialUuid(lensMat, `cabinet-lens-mat-${keyName}`);
		const lens = new Mesh(new SphereGeometry(CABINET_SPHERE.radius, 32, 24), lensMat);
		lens.uuid = `curved-lens-${keyName}`;
		lens.position.set(CABINET_SPHERE.center[0], CABINET_SPHERE.center[1], CABINET_SPHERE.center[2]);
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
		const diffuseReflectance: [string, { readonly rho: Rgb; readonly labels: string[] }][] = [];
		for (const mesh of meshes) {
			const mat = mesh.material as Material & {
				color?: { r: number; g: number; b: number };
				metalness?: number;
			};
			const occluder = mesh === wall || mesh === slat;
			const rho: Rgb =
				occluder || (mat.metalness ?? 0) >= 0.5 || mesh === lens || mesh === straightPane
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
			diffuseReflectance.push([mat.uuid, { rho: [rho[0], rho[1], rho[2]], labels: [] }]);
		}

		const floorRho: Rgb = [floorMaterial.color.r, floorMaterial.color.g, floorMaterial.color.b];
		return { root, meshes, shading: [...shading.entries()], diffuseReflectance, floorRho };
	}

	async function prepare() {
		if (prepared) return readStatus();
		const built = buildCabinetMeshes();
		group = built.root;
		cabinetRoots = built.meshes;
		baseShading = built.shading;
		scene.add(built.root);
		for (const m of cabinetRoots) {
			unregisters.push(reflection.registerCaptureRoot(m, 'content'));
		}

		// Real installed-scene capture -> OpticalScene.
		const capture = createOpticalCapture();
		const osc = new OpticalScene();
		const captured = await capture(cabinetRoots, EPOCH, null);
		const installed = osc.install(captured.update);
		if (installed.status !== 'installed') {
			throw new Error(`OpticalScene install failed: ${JSON.stringify(installed)}`);
		}
		opticalScene = osc;

		// Build REAL V1 ReceiverMesh on the Cabinet floor & box (patchSizeM = 1 matches D1 patch: 1).
		const occEntries = [...osc.occurrences.entries()];
		const idOf = (o: (typeof occEntries)[number][1]) =>
			o.record.identity?.kind === 'scene-entity' ? o.record.identity.id : '';
		const floorPath = occEntries.find(([, o]) => idOf(o) === 'd1-fixture:0')?.[0];
		const boxPath = occEntries.find(([, o]) => idOf(o) === 'd1-fixture:1')?.[0];
		if (!floorPath || !boxPath) throw new Error('missing floor/box occurrence paths');

		const v1 = buildV1ReceiverGeometry({
			scene: osc,
			partitionGeneration: 'cabinet-v2-part',
			coverageRevision: 'cabinet-v2-cov',
			contactRevision: 'cabinet-v2-contact',
			patchSizeM: 1,
			occurrencePaths: [floorPath, boxPath],
		});
		if (!v1.ok) throw new Error(`buildV1ReceiverGeometry failed: ${v1.reason}: ${v1.message}`);

		// Optical reflectance table keyed by OpticalMaterial.id (for Stage 3b Q provider).
		const opticalReflectance = new Map<string, { readonly rho: Rgb }>();
		const diffuseByUuid = new Map(built.diffuseReflectance);
		for (const mat of captured.update.materials) {
			const entry = mat.drawableId ? diffuseByUuid.get(mat.drawableId) : undefined;
			opticalReflectance.set(mat.id, {
				rho: entry ? [entry.rho[0], entry.rho[1], entry.rho[2]] : [0, 0, 0],
			});
		}

		// Refine floor leaves into 0.0625 m cells around the curved glass sphere & 0.125 m under straight pane.
		const refinedMesh = refineFloorReceiverMesh({
			baseMesh: v1.mesh,
			bindings: v1.patchBindings,
			floorPath,
		});

		const basisKey = 'cabinet-rgb-linear/v1';
		const fieldBuilt = buildCabinetCausticField({
			mesh: refinedMesh,
			bindings: v1.patchBindings,
			floorPath,
			basisKey,
			sphereGrid: 120,
			paneGrid: 40,
			includePane: true,
		});
		fieldSummary = {
			floorLeafCount: fieldBuilt.floorLeafCount,
			sphereFlux: fieldBuilt.sphereFlux.map((v) => Number(v.toFixed(4))),
			paneFlux: fieldBuilt.paneFlux.map((v) => Number(v.toFixed(4))),
			peakIrradiance: fieldBuilt.peakIrradiance.map((v) => Number(v.toFixed(4))),
			causticCentroid: fieldBuilt.causticCentroid.map((v) => Number(v.toFixed(4))),
		};

		// Live DiffuseHost on the diffuse/occluder/mirror/pane subset (excluding the
		// dielectric sphere, because D1's diffuse-only incident query returns
		// `uncertain-rays` on dielectric solids while G3/G4 transports them).
		const d1Meshes = cabinetRoots.filter((m) => m !== lensMesh);
		const d1Scene = new OpticalScene();
		const d1Captured = await capture(d1Meshes, EPOCH, null);
		const d1Installed = d1Scene.install(d1Captured.update);
		if (d1Installed.status !== 'installed') {
			throw new Error(`D1 OpticalScene install failed: ${JSON.stringify(d1Installed)}`);
		}
		const dh = createDiffuseHost(d1Scene);
		dh.installed(d1Installed.bounds);
		diffuseHost = dh;

		if (hasScopeBinding) {
			const dJob = {
				options: {
					patch: 1,
					rays: 64,
					maxRays: 256,
					tolerance: 1e-5,
					maxSweeps: 2000,
					solver: 'cg' as const,
				},
				reflectance: built.diffuseReflectance,
				sources: cabinetSources,
				receivers: [
					{
						position: [1.2, 0.05, 1.15] as [number, number, number],
						normal: [0, 1, 0] as [number, number, number],
					},
				],
				gatherRays: 64,
				patches: true,
			};
			const ordOut = await dh.run(1, EPOCH, dJob);
			if (ordOut.status !== 'published') throw new Error(`D1 ordinary failed: ${ordOut.reason}`);
			const patchKeys = ordOut.result.patches!.keys;
			const identity: DiffuseCausticIdentity = {
				snapshotKey: 'cabinet-v2-snap',
				partitionGeneration: refinedMesh.partitionGeneration,
				coverageRevision: refinedMesh.coverageRevision,
				contactRevision: refinedMesh.contactRevision,
				basisKey,
			};
			const restricted = restrictFieldToD1Rhs({
				mesh: refinedMesh,
				field: fieldBuilt.field,
				bindings: v1.patchBindings,
				patchKeys,
				floorRho: built.floorRho,
				floorPath,
			});
			const combOut = await dh.run(2, EPOCH, {
				...dJob,
				caustic: {
					status: 'qualified',
					identity,
					expected: identity,
					patchKeys,
					rhs: restricted.rhs,
					incident: restricted.incident,
					provenance: {
						labels: ['stage-3a-v1-live', 'snell-fresnel-sphere-caustic'],
						fieldStatus: 'measured',
						areaUncertaintyM2: 0,
					},
				},
			});
			if (combOut.status !== 'published') throw new Error(`D1 combined failed: ${combOut.reason}`);
			const matchedOrd = ordinaryBaselineResult(combOut.result)!;
			const rb = buildCausticWorldReadback({
				ordinary: matchedOrd,
				combined: { ...combOut.result, patches: combOut.result.patches! },
				identity,
			});
			if (!rb.ok) throw new Error(`Live D1 readback failed: ${rb.reason}`);

			const ordArr = matchedOrd.patches!.b;
			const combArr = combOut.result.patches!.b;
			let ordMax = 0;
			let combMax = 0;
			let ordSum = 0;
			let combSum = 0;
			let maxDelta = 0;
			for (let i = 0; i < ordArr.length; i++) {
				ordMax = Math.max(ordMax, ordArr[i]!);
				combMax = Math.max(combMax, combArr[i]!);
				ordSum += ordArr[i]!;
				combSum += combArr[i]!;
				maxDelta = Math.max(maxDelta, combArr[i]! - ordArr[i]!);
			}
			const boxIdx = patchKeys.findIndex((k) => k.includes('d1-fixture:1'));
			const bounceArr = rb.readback.caustic.patches?.bounce;
			const maxBounce = bounceArr ? Math.max(...bounceArr) : 0;

			liveD1Summary = {
				patches: patchKeys.length,
				ordinaryStatus: matchedOrd.status,
				combinedStatus: combOut.result.status,
				combinedQuality: combOut.result.quality,
				combinedLabels: combOut.result.labels,
				causticStatus: combOut.result.caustic?.status ?? 'absent',
				readbackOk: rb.ok,
				readbackQualified: rb.readback.qualified,
				readbackCausticStatus: rb.readback.causticStatus,
				d1MemoryRetained: combOut.result.work.memory?.retained ?? 0,
				d1MemoryCaustic: combOut.result.work.memory?.caustic ?? 0,
				d1MemoryPeak: combOut.result.work.memory?.peak ?? 0,
				ordinaryRetainedCheck: combOut.result.ordinary !== undefined,
				maxBounceExitance: Number(maxBounce.toPrecision(6)),
				boxPatchIndex: boxIdx,
			};
			const closureSample = dh.closure(EPOCH, cabinetSources.key);
			closureCheck = {
				available: closureSample !== null,
				ordinaryMaxExitance: Number(ordMax.toPrecision(6)),
				combinedMaxExitance: Number(combMax.toPrecision(6)),
				ordinarySumExitance: Number(ordSum.toPrecision(6)),
				combinedSumExitance: Number(combSum.toPrecision(6)),
				maxPatchIncrease: Number(maxDelta.toPrecision(6)),
				ordinaryStrictlyPositive: ordMax > 1e-4,
				combinedStrictlyGreater: combSum > ordSum + 1e-4 && maxDelta > 1e-4,
				bounceStrictlyPositive: maxBounce > 1e-6,
			};

			bundle = {
				readback: rb.readback,
				field: fieldBuilt.field,
				mesh: refinedMesh,
				bindings: v1.patchBindings,
				identity,
				opticalReflectance,
				diffuseReflectance: built.diffuseReflectance,
				floorPath,
				floorRho: built.floorRho,
				sphereFlux: fieldBuilt.sphereFlux,
				paneFlux: fieldBuilt.paneFlux,
				peakIrradiance: fieldBuilt.peakIrradiance,
				causticCentroid: fieldBuilt.causticCentroid,
				floorLeafCount: fieldBuilt.floorLeafCount,
			};
			uBundle = buildMixedUStore(bundle);
			mixedShading = baseShading.map(([id, surface]) =>
				id === uBundle!.boxMaterialUuid
					? [id, { ...surface, f0: [0.04, 0.04, 0.04], ior: 1.5, roughness: 0.35 }]
					: [id, surface],
			);

			// Build initial Stage caustic request directly from the LIVE DiffuseHost readback!
			activeRequest = makeStageRequest(bundle, false);

			const th = createTraceHost(osc, (epoch, src) => {
				if (useNoD1) return null;
				return dh.closure(epoch, src);
			});
			traceHost = th;
			const client: TraceClient = {
				epoch: () => EPOCH,
				async trace(job: TraceJob, onPass) {
					const activeShading = useMixedQU ? mixedShading : baseShading;
					const patchedJob: TraceJob = {
						...job,
						shading: activeShading,
						passes: [currentSpp],
						view: { ...job.view, width: currentWidth, height: currentHeight },
					};
					const t0 = performance.now();
					console.log(`[trace:start] id=${jobId} ${currentWidth}x${currentHeight}@${currentSpp} caustic=${Boolean(job.caustic)}`);
					const outcome = await th.run(jobId++, EPOCH, patchedJob, onPass);
					console.log(`[trace:end] status=${outcome.status} ms=${(performance.now() - t0).toFixed(0)} ${outcome.status === 'pass' ? `owned=${outcome.pass.owned} spp=${outcome.pass.spp}` : `reason=${outcome.reason}`}`);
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
					sources: cabinetSources,
					reflectance: built.diffuseReflectance,
					labels: [],
					closure: true,
				}),
				size: () => [currentWidth, currentHeight],
				renderer: () => renderer,
				invalidate,
				caustic: {
					surface: hostKind,
					capacity: owner.opticalCapacity,
					read: () => activeRequest,
				},
			});
		}

		applyPose('primary');
		await waitFrames(4);
		prepared = true;
		return readStatus();
	}

	function makeStageRequest(b: CabinetBundle, mixed: boolean): CausticStageRequest {
		const candidate: CausticPublicationCandidate = {
			readback: b.readback,
			field: b.field,
			mesh: b.mesh,
			bindings: b.bindings,
			uStore: mixed && uBundle ? uBundle.store : null,
		};
		return {
			candidate,
			identity: {
				sceneRevision: currentSceneRevision,
				dependencies: { ...currentDeps },
				expected: b.identity,
				reflectance: b.opticalReflectance,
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
			host: hostKind,
			probeKey: keyName,
			backend: owner.backend,
			prepared,
			scopeCausticBound: hasScopeBinding,
			scopeStats: getScopeStats?.() ?? null,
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
			fieldSummary,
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
			spp: pass.spp,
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

	/**
	 * Exercise the REAL `<WorldReflectionScope {caustic}>` -> `provideG3Stage` ->
	 * `createCausticPublicationBinding` -> `scene.worker.ts` seam directly.
	 * Temporarily hides `CabinetProbe`'s local stage so only the scope's own
	 * production `provideG3Stage` overlay renders.
	 */
	async function runScopeSeamTest() {
		if (!bundle || !setScopeRequest || !getScopeStats) {
			throw new Error('scope binding not configured on this surface');
		}
		const prevVisible = g3Stage ? g3Stage.overlay.visible : false;
		if (g3Stage) g3Stage.overlay.visible = false;
		activeRequest = null;

		const perfRecords = (globalThis as { __BISKIQ_PERF_RECORDS__?: Array<{ name: string; detail?: Record<string, unknown> }> }).__BISKIQ_PERF_RECORDS__ ?? [];
		const perfBefore = perfRecords.length;
		const before = getScopeStats();
		applyPose('primary');
		currentDeps = {
			lensPresent: true,
			roughness: CABINET_SPHERE.roughness,
			sizeM: CABINET_SPHERE.radius * 2,
			spectrumKey: 'rgb-d65',
		};
		currentSceneRevision = 'cabinet-scope-seam-v1';
		setScopeRequest(makeStageRequest(bundle, false));
		setScopePaused(false);
		await sleep(REST_MS + 120);
		// Wait for WorldReflectionScope's real provideG3Stage to admit residency & run scene.worker.ts.
		const deadline = Date.now() + 20_000;
		let peakGpu = 0;
		let peakCpu = 0;
		let sawG4Owner = false;
		let workerPass: Record<string, unknown> | null = null;
		while (Date.now() < deadline) {
			invalidate();
			await waitFrames(2);
			const cap = owner.opticalCapacity.stats();
			peakGpu = Math.max(peakGpu, cap.used.gpu);
			peakCpu = Math.max(peakCpu, cap.used.cpu);
			if (Object.keys(cap.owners).some((k) => k.startsWith('g4-caustic-publication'))) {
				sawG4Owner = true;
			}
			const recent = perfRecords.slice(perfBefore);
			const g3Rec = recent.findLast((r) => r.name === 'g3:pass');
			if (g3Rec) {
				workerPass = g3Rec.detail ?? null;
				break;
			}
			await sleep(80);
		}
		const activeStats = getScopeStats();
		const capWhileActive = owner.opticalCapacity.stats();

		// Edit dependency -> lens removed -> scope binding must drop residency synchronously!
		currentDeps = { ...currentDeps, lensPresent: false };
		setScopeRequest(makeStageRequest(bundle, false));
		invalidate();
		await waitFrames(4);
		const capAfterInvalidate = owner.opticalCapacity.stats();

		// Clear request and re-pause scope so controlled DiffuseHost-closed shots take over cleanly.
		setScopeRequest(null);
		setScopePaused(true);
		currentDeps = { ...currentDeps, lensPresent: true };
		currentSceneRevision = 'cabinet-v2';
		invalidate();
		await waitFrames(3);
		const capAfterClear = owner.opticalCapacity.stats();
		if (g3Stage) g3Stage.overlay.visible = prevVisible;

		return {
			surface: activeStats.surface,
			readsDelta: activeStats.reads - before.reads,
			nonNullReadsDelta: activeStats.nonNullReads - before.nonNullReads,
			sawG4CapacityOwner: sawG4Owner,
			peakCpuWhileActive: peakCpu,
			peakGpuWhileActive: peakGpu,
			activeOwners: Object.keys(capWhileActive.owners),
			workerPass,
			afterInvalidateHasG4Owner: Object.keys(capAfterInvalidate.owners).some((k) =>
				k.startsWith('g4-caustic-publication'),
			),
			afterClearCapacityUsed: capAfterClear.used,
			nonGeoSkyClosureNote:
				'provideG3Stage sets closure: false for sky === null; controlled DiffuseHost-closed shots run via CabinetProbe local createG3Stage on the same CanvasHost.',
		};
	}

	async function runShot(opts: {
		pose: PoseKind;
		causticEnabled: boolean;
		noD1?: boolean;
		mixedQU?: boolean;
		lensPresent?: boolean;
		sceneRevision?: string;
		width?: number;
		height?: number;
		spp?: number;
		storeAs?: string;
	}) {
		if (!bundle || !g3Stage) throw new Error('stage not prepared');
		useNoD1 = opts.noD1 === true;
		useMixedQU = opts.mixedQU === true;
		currentWidth = opts.width ?? DEFAULT_W;
		currentHeight = opts.height ?? DEFAULT_H;
		currentSpp = opts.spp ?? 2;
		const lensVisible = opts.lensPresent !== false;
		if (lensMesh) lensMesh.visible = lensVisible;
		currentDeps = {
			lensPresent: lensVisible,
			roughness: CABINET_SPHERE.roughness,
			sizeM: CABINET_SPHERE.radius * 2,
			spectrumKey: 'rgb-d65',
		};
		if (opts.sceneRevision) currentSceneRevision = opts.sceneRevision;
		activeRequest = opts.causticEnabled ? makeStageRequest(bundle, useMixedQU) : null;
		lastPass = null;
		serial += 1;
		applyPose(opts.pose);
		g3Stage.frame();
		await sleep(REST_MS + 40);
		g3Stage.frame();
		const deadline = Date.now() + 420_000;
		const readLast = (): TracePass | null => lastPass;
		while (Date.now() < deadline) {
			const cur = readLast();
			if (
				cur !== null &&
				cur.spp === currentSpp &&
				cur.width === currentWidth &&
				cur.height === currentHeight &&
				g3Stage.stats().shown
			) {
				break;
			}
			g3Stage.frame();
			await sleep(50);
		}
		await waitFrames(4);
		const finalPass = readLast();
		if (opts.storeAs) {
			if (!finalPass || finalPass.spp !== currentSpp || finalPass.width !== currentWidth) {
				throw new Error(
					`runShot(${opts.storeAs}) timed out or mismatched: got ${finalPass ? `${finalPass.width}x${finalPass.height}@${finalPass.spp}` : 'null'} expected ${currentWidth}x${currentHeight}@${currentSpp} (caustic=${JSON.stringify(g3Stage.stats().caustic)})`,
				);
			}
			storedPasses.set(opts.storeAs, finalPass);
		}
		let remoteBouncePatch: Record<string, unknown> | null = null;
		if (opts.pose === 'remote-bounce' && bundle) {
			const idx = bundle.readback.ordinary.patches.keys.findIndex((k) =>
				k.includes('d1-fixture:1'),
			);
			const bounce = bundle.readback.caustic.patches?.bounce;
			const first = bundle.readback.caustic.patches?.firstResponse;
			if (idx >= 0 && bounce && first) {
				// Pick the highest-bounce d1-fixture:1 patch (the +Z face facing the caustic).
				let bestIdx = idx;
				let bestMag = -1;
				bundle.readback.ordinary.patches.keys.forEach((k, i) => {
					if (!k.includes('d1-fixture:1')) return;
					const mag = bounce[i * 3]! + bounce[i * 3 + 1]! + bounce[i * 3 + 2]!;
					if (mag > bestMag) {
						bestMag = mag;
						bestIdx = i;
					}
				});
				remoteBouncePatch = {
					patchKey: bundle.readback.ordinary.patches.keys[bestIdx],
					localExitance: [
						Number(first[bestIdx * 3]!.toPrecision(5)),
						Number(first[bestIdx * 3 + 1]!.toPrecision(5)),
						Number(first[bestIdx * 3 + 2]!.toPrecision(5)),
					],
					bounceExitance: [
						Number(bounce[bestIdx * 3]!.toPrecision(5)),
						Number(bounce[bestIdx * 3 + 1]!.toPrecision(5)),
						Number(bounce[bestIdx * 3 + 2]!.toPrecision(5)),
					],
					radiance: [
						Number((bounce[bestIdx * 3]! / Math.PI).toPrecision(5)),
						Number((bounce[bestIdx * 3 + 1]! / Math.PI).toPrecision(5)),
						Number((bounce[bestIdx * 3 + 2]! / Math.PI).toPrecision(5)),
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
			remoteBouncePatch,
			status: readStatus(),
		};
	}

	/**
	 * Produce a base64 PNG visualizing linear `|ON − OFF|` (amplified by `gain`)
	 * plus exact linear RGB diff stats between two stored `TracePass` captures.
	 */
	function linearDiff(onKey: string, offKey: string, gain = 1.0) {
		const on = storedPasses.get(onKey);
		const off = storedPasses.get(offKey);
		if (!on || !off || on.width !== off.width || on.height !== off.height) {
			throw new Error(`linearDiff missing matching passes: ${onKey}, ${offKey}`);
		}
		const { width, height } = on;
		const canvas = document.createElement('canvas');
		canvas.width = width;
		canvas.height = height;
		const ctx = canvas.getContext('2d')!;
		const img = ctx.createImageData(width, height);
		let maxDiff = 0;
		let sumDiff = 0;
		let countPositive = 0;
		const pixels = width * height;
		for (let i = 0; i < pixels; i++) {
			const aO = on.radiance[i * 4 + 3]!;
			const aF = off.radiance[i * 4 + 3]!;
			const dr = Math.max(0, on.radiance[i * 4]! * aO - off.radiance[i * 4]! * aF);
			const dg = Math.max(0, on.radiance[i * 4 + 1]! * aO - off.radiance[i * 4 + 1]! * aF);
			const db = Math.max(0, on.radiance[i * 4 + 2]! * aO - off.radiance[i * 4 + 2]! * aF);
			const m = Math.max(dr, dg, db);
			maxDiff = Math.max(maxDiff, m);
			sumDiff += (dr + dg + db) / 3;
			if (m > 1e-4) countPositive++;
			const enc = (v: number) => Math.round(Math.min(1, Math.pow(Math.max(0, v * gain), 1 / 2.2)) * 255);
			img.data[i * 4] = enc(dr);
			img.data[i * 4 + 1] = enc(dg);
			img.data[i * 4 + 2] = enc(db);
			img.data[i * 4 + 3] = 255;
		}
		ctx.putImageData(img, 0, 0);
		return {
			width,
			height,
			gain,
			maxLinearDelta: Number(maxDiff.toPrecision(5)),
			meanLinearDelta: Number((sumDiff / pixels).toPrecision(5)),
			positivePixels: countPositive,
			pngBase64: canvas.toDataURL('image/png').split(',')[1]!,
		};
	}

	/**
	 * Compare a stored mounted `retainedQ` channel against the independent
	 * CPU Snell/Fresnel reference (separate denser stratified offset grid).
	 */
	function compareStoredPassToReference(storeKey: string) {
		const pass = storedPasses.get(storeKey);
		if (!pass || !pass.g4 || !bundle) throw new Error(`missing G4 pass: ${storeKey}`);
		const cam = applyPose('primary');
		const ref = computeIndependentSphereReference(180);
		const comparison = compareRetainedQToReference({
			width: pass.width,
			height: pass.height,
			retainedQ: pass.g4.channels.retainedQ,
			inverseProjection: cam.projectionMatrixInverse.elements,
			world: cam.matrixWorld.elements,
			floorRho: bundle.floorRho,
			ref,
		});
		return { reference: ref, comparison };
	}

	async function editAndInvalidate(edit: Partial<CausticSceneDependencies>) {
		if (!bundle || !g3Stage) throw new Error('stage not prepared');
		currentDeps = { ...currentDeps, ...edit };
		if (lensMesh) lensMesh.visible = currentDeps.lensPresent;
		activeRequest = makeStageRequest(bundle, false);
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
		if (!bundle || !g3Stage) throw new Error('stage not prepared');
		currentWidth = DEFAULT_W;
		currentHeight = DEFAULT_H;
		currentSpp = 2;
		currentDeps = {
			lensPresent: true,
			roughness: CABINET_SPHERE.roughness,
			sizeM: CABINET_SPHERE.radius * 2,
			spectrumKey: 'rgb-d65',
		};
		currentSceneRevision = 'cabinet-refused-test';
		if (lensMesh) lensMesh.visible = true;
		activeRequest = makeStageRequest(bundle, false);
		const origLimits = owner.opticalCapacity.stats().limits;
		owner.opticalCapacity.setLimits({ cpu: 64 * 1024 * 1024, gpu: 64 });
		const installsBefore = g3Stage.stats().caustic?.installs ?? 0;
		applyPose('diffuse-floor');
		serial += 1;
		g3Stage.frame();
		await sleep(REST_MS + 40);
		g3Stage.frame();
		const deadline = Date.now() + 20_000;
		while (Date.now() < deadline) {
			const cur = g3Stage.stats().caustic;
			if (cur?.state === 'withheld' && cur.reason === 'allocation-refused') break;
			g3Stage.frame();
			await sleep(50);
		}
		const immediateStatus = readStatus();
		lastPass = null;
		for (let i = 0; i < 6; i++) {
			g3Stage.frame();
			await waitFrames(2);
		}
		const refusedStatus = readStatus();
		const installsAfter = refusedStatus.stage?.caustic?.installs ?? 0;
		const fallbackHasG4 = (lastPass as TracePass | null)?.g4 !== undefined;
		owner.opticalCapacity.setLimits(origLimits);
		currentSceneRevision = 'cabinet-v2';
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
		setScopeRequest?.(null);
		setScopePaused(true);
		g3Stage?.dispose();
		g3Stage = null;
		activeRequest = null;
		storedPasses.clear();
		for (const off of unregisters) off();
		unregisters.length = 0;
		return readStatus();
	}

	Object.assign(window, {
		[keyName]: {
			prepare,
			read: readStatus,
			runScopeSeamTest,
			runShot,
			linearDiff,
			compareStoredPassToReference,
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
