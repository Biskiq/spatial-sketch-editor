/**
 * Shared CP3C.2 development fixture: the real exhibition east cohort and its
 * frozen forward producer rig. Used by focused tests and offline probes; no
 * production code imports this module.
 */
import {
	BoxGeometry,
	DoubleSide,
	Mesh,
	MeshStandardMaterial,
	PlaneGeometry,
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { discoverPlanarWords } from '$lib/render/g4/planar-words';
import { admitForwardSources, type ForwardSourceCandidate } from '$lib/render/g4/forward-source-admission';
import { computeOpticalSceneAperture, type SceneAperture, type SkyCasterGuide } from '$lib/render/g4/forward-aperture';
import type { LaunchGuide } from '$lib/render/g4/launch-guide';
import type { PathBudget } from '$lib/render/g4/path-budgets';
import {
	deriveForwardProducerRecipe,
	type ForwardProducerRecipe,
	type ForwardTransportContext,
} from '$lib/render/g4/forward-surface-address';
import { admitForwardSurfaceResolver, type ForwardPlanarChart, type ForwardSurfaceResolverRule } from '$lib/render/g4/forward-receiver-resolver';
import { acceptedDomainSteps, type AcceptedDomain } from '$lib/render/g4/domain';
import { buildV1ReceiverGeometry } from '$lib/render/g4/receiver-v1-geometry';
import { buildProducerSnapshot, causticLanesFor, mergeRects, planForSource } from '$lib/render/g4/caustic-producer';
import { chartTriangles } from '$lib/render/g4/q-receiver';
import { acceptedSnapshotKey } from '$lib/render/g4/snapshot';
import { DEFAULT_SPECTRAL_BASIS, SPECTRAL_MEASURE_TAG } from '$lib/render/g4/spectral-contract';
import { SPECTRAL_BUNDLE_LANES } from '$lib/render/g4/wavelength-lanes';
import { drainSteps } from '$lib/render/optics/cooperative';
import { createOpticalCapture } from '$lib/render/optics/capture';
import { OpticalScene } from '$lib/render/optics/scene';
import type { SurfaceShading } from '$lib/render/optics/types';
import { createOpticalSolidMaterial } from '$lib/render/resources/optical-solid-material';
import { createThinPaneMaterial } from '$lib/render/resources/thin-pane-material';
import type { Vec3 } from '$lib/render/atmosphere/types';

/** Three marks `uuid` readonly in its types, but the fixture pins it for repeatable plan draws. */
function stableUuid<T extends { readonly uuid: string }>(material: T, uuid: string): T {
	(material as { uuid: string }).uuid = uuid;
	return material;
}

export type EastCohortOptions = {
	readonly blockRoughness?: number;
	readonly blockerAt?: readonly [number, number, number] | null;
	readonly pane?: false;
	readonly paneRoughness?: number;
	readonly lid?: true;
	readonly ceiling?: true;
	readonly plinthShift?: number;
	/** Room between the block and its plinth, metres. They touch otherwise. */
	readonly blockLift?: number;
	readonly floorWall?: true;
};

/** Real exhibition east-cohort geometry: `pane-east`, rotated `exhibit-glass-block`,
 * `plinth-glass-block`, `gallery-ground-floor`, plus optional blocker/ceiling/floor-wall. */
export async function buildEastCohortScene(options: EastCohortOptions = {}) {
	const blockRoughness = options.blockRoughness ?? 0.03;
	const capture = createOpticalCapture();
	const paneRecipe = createThinPaneMaterial({
		colour: '#a9d6ea',
		roughness: options.paneRoughness ?? 0.04,
	});
	const paneMat = stableUuid(paneRecipe.material, 'c2-pane-east-material');
	const paneMesh = new Mesh(new PlaneGeometry(2.6, 1.8), paneMat);
	paneMesh.position.set(14, 1.75, 4.5);
	paneMesh.rotation.set(0, Math.PI / 2, 0);
	paneMesh.name = 'pane-east';
	paneMesh.uuid = 'pane-east';
	paneMesh.updateMatrixWorld(true);

	const blockMat = createOpticalSolidMaterial({
		transmittance: [0.96, 0.72, 0.36],
		distance: 0.8,
		refraction: { kind: 'cauchy', a: 1.49, b: 0.008 },
		roughness: blockRoughness,
	});
	stableUuid(blockMat, 'c2-glass-block-material');
	const blockMesh = new Mesh(new BoxGeometry(0.5, 0.8, 0.42), blockMat);
	blockMesh.position.set(11.4, 1.0 + (options.blockLift ?? 0), 4.4);
	blockMesh.rotation.set(0, 0.18, 0);
	blockMesh.name = 'exhibit-glass-block';
	blockMesh.uuid = 'exhibit-glass-block';
	blockMesh.updateMatrixWorld(true);

	const plasterMat = stableUuid(
		new MeshStandardMaterial({ color: '#c8c0b2', roughness: 0.85, metalness: 0 }),
		'c2-plaster-material',
	);
	const plinthMesh = new Mesh(new BoxGeometry(0.9, 0.6, 0.9), plasterMat);
	plinthMesh.position.set(11.4 + (options.plinthShift ?? 0), 0.3, 4.4);
	plinthMesh.name = 'plinth-glass-block';
	plinthMesh.uuid = 'plinth-glass-block';
	plinthMesh.updateMatrixWorld(true);

	const floorMat = stableUuid(
		new MeshStandardMaterial({
			color: '#c8c0b2',
			roughness: 0.85,
			metalness: 0,
			side: DoubleSide,
		}),
		'c2-floor-material',
	);
	const floorGeometry = new PlaneGeometry(14, 9);
	const wall = new BoxGeometry(0.2, 9, 5).translate(6.5, 0, 2.5);
	const floorMesh = new Mesh(
		options.floorWall ? mergeGeometries([floorGeometry, wall])! : floorGeometry,
		floorMat,
	);
	floorMesh.position.set(7, 0, 4.5);
	floorMesh.rotation.set(-Math.PI / 2, 0, 0);
	floorMesh.name = 'gallery-ground-floor';
	floorMesh.uuid = 'gallery-ground-floor';
	floorMesh.updateMatrixWorld(true);

	const roots: Mesh[] = [blockMesh, plinthMesh, floorMesh];
	if (options.pane !== false) roots.push(paneMesh);
	const lidMat = stableUuid(
		new MeshStandardMaterial({ color: '#c8c0b2', roughness: 0.85, metalness: 0 }),
		'c2-lid-material',
	);
	if (options.lid) {
		const lid = new Mesh(new PlaneGeometry(40, 40), lidMat);
		lid.position.set(11, 3, 4);
		lid.rotation.set(Math.PI / 2, 0, 0);
		lid.name = lid.uuid = 'lid';
		lid.updateMatrixWorld(true);
		roots.push(lid);
	}
	if (options.ceiling) {
		const ceiling = new Mesh(new PlaneGeometry(13.9, 9), lidMat);
		ceiling.position.set(6.95, 3, 4.5);
		ceiling.rotation.set(Math.PI / 2, 0, 0);
		ceiling.name = ceiling.uuid = 'ceiling';
		ceiling.updateMatrixWorld(true);
		roots.push(ceiling);
	}
	if (options.blockerAt) {
		const blockerMesh = new Mesh(new BoxGeometry(0.4, 1.4, 0.6), plasterMat);
		blockerMesh.position.set(options.blockerAt[0], options.blockerAt[1], options.blockerAt[2]);
		blockerMesh.name = 'moved-blocker';
		blockerMesh.uuid = 'moved-blocker';
		blockerMesh.updateMatrixWorld(true);
		roots.push(blockerMesh);
	}

	const epoch = { project: 'p', source: 1, assets: 0, acceptance: 1 };
	const captured = await capture(roots, epoch, null);
	const scene = new OpticalScene();
	scene.install(captured.update);
	const panePath = [...scene.occurrences.keys()].find((k) => k.includes('pane-east'))!;
	const blockPath = [...scene.occurrences.keys()].find((k) => k.includes('exhibit-glass-block'))!;
	const plinthPath = [...scene.occurrences.keys()].find((k) => k.includes('plinth-glass-block'))!;
	const floorPath = [...scene.occurrences.keys()].find((k) => k.includes('gallery-ground-floor'))!;
	return {
		scene,
		panePath,
		blockPath,
		plinthPath,
		floorPath,
		/** For whoever solves it as a World of its own. */
		meshes: roots,
		dispose: () => {
			for (const m of roots) m.geometry.dispose();
			paneMat.dispose();
			blockMat.dispose();
			plasterMat.dispose();
			floorMat.dispose();
			lidMat.dispose();
		},
	};
}

export const EAST_SUN_TOWARD: Vec3 = (() => {
	const length = Math.hypot(0.86, 0.48, -0.17);
	return [0.86 / length, 0.48 / length, -0.17 / length];
})();

export function eastShading(scene: OpticalScene): Map<string, SurfaceShading> {
	const shading = new Map<string, SurfaceShading>();
	for (const occ of scene.occurrences.values()) {
		for (const mat of occ.materials) {
			if (!mat || mat.surface.kind !== 'opaque') continue;
			const s: SurfaceShading = {
				rho: [0.7, 0.65, 0.58],
				f0: [0.04, 0.04, 0.04],
				roughness: 0.85,
				metalness: 0,
				emission: [0, 0, 0],
				labels: [],
			};
			shading.set(mat.id, s);
			if (mat.drawableId) shading.set(mat.drawableId, s);
		}
	}
	return shading;
}

/** Build the receiver mesh, resolver, admitted sun, spectral config and planar dispatch. */
export function buildEastRig(
	scene: OpticalScene,
	mode: 'spectral-first' | 'rgb-control' = 'spectral-first',
	light: {
		/** What lights it; the east sun otherwise. */
		readonly source?: ForwardSourceCandidate;
		readonly skyCasterGuide?: SkyCasterGuide;
		/** For scenes of another kind: their surfaces, cells, words and aims. */
		readonly shading?: ReadonlyMap<string, SurfaceShading>;
		readonly cellSizeM?: number;
		readonly words?: Parameters<typeof discoverPlanarWords>[2];
		readonly aperture?: SceneAperture;
		readonly launchGuide?: LaunchGuide;
		/** Aims the roots of one design epoch at the boxes of the guide, as production does. */
		readonly pathBudget?: (designEpoch: string, rootsPerReplicate: number) => PathBudget;
	} = {},
) {
	const shading = light.shading ?? eastShading(scene);
	const lanes = causticLanesFor(mode);
	const snapshot = buildProducerSnapshot(
		scene,
		{ project: 'p', source: 1, assets: 0, acceptance: 1 },
		'rev-c2',
		lanes,
	);
	const v1 = buildV1ReceiverGeometry({
		scene,
		partitionGeneration: 'gen-c2',
		coverageRevision: snapshot.coverage.revision,
		contactRevision: snapshot.coverage.contactRevision,
		cellSizeM: light.cellSizeM ?? 0.5,
	});
	if (!v1.ok) throw new Error(v1.message);
	const domain = drainSteps(
		acceptedDomainSteps(snapshot, {
			identityVersion: 1,
			snapshotKey: acceptedSnapshotKey(snapshot),
			partitionGeneration: v1.mesh.partitionGeneration,
			coverageRevision: v1.mesh.coverageRevision,
			contactRevision: v1.mesh.contactRevision,
			leaves: v1.mesh.cells
				.filter((cell) => cell.isLeaf)
				.map((cell) => ({
					leafId: cell.cellId,
					domainKey: cell.domainKey,
					occurrencePath: cell.occurrencePath,
					meshRevision: cell.meshRevision,
					side: cell.side,
					component: cell.component,
					chart: cell.chart,
					bounds: cell.bounds,
					geometricAreaM2: cell.geometricAreaM2,
					coveredAreaM2: cell.coveredAreaM2,
					supportErrorM2: cell.supportErrorM2,
					coverageStatus: cell.coverageStatus,
				})),
		}),
	) as AcceptedDomain;
	const frameByChart = new Map<string, (typeof v1.patchBindings)[number]>();
	const outlines = new Map<string, number[]>();
	for (const b of v1.patchBindings) {
		if (!frameByChart.has(b.chartKey)) frameByChart.set(b.chartKey, b);
		if (!b.underDielectric) continue;
		const outline = outlines.get(b.chartKey) ?? [];
		outlines.set(b.chartKey, outline);
		for (const val of chartTriangles(b)) outline.push(val);
	}
	const byPath = new Map<
		string,
		{ domainKey: string; charts: Map<string, ForwardPlanarChart & { rects: [number, number, number, number][] }> }
	>();
	for (const cell of v1.mesh.cells) {
		if (!cell.isLeaf || cell.chart.kind !== 's1-chart') continue;
		const binding = frameByChart.get(cell.chartKey);
		if (!binding) continue;
		let entry = byPath.get(cell.occurrencePath);
		if (!entry) {
			entry = { domainKey: cell.domainKey, charts: new Map() };
			byPath.set(cell.occurrencePath, entry);
		}
		let chart = entry.charts.get(cell.chartKey);
		if (!chart) {
			const f = binding.frame;
			chart = {
				chartId: cell.chart.chartId,
				side: cell.side,
				component: cell.component,
				origin: [f.origin[0]!, f.origin[1]!, f.origin[2]!],
				uAxis: [f.uAxis[0]!, f.uAxis[1]!, f.uAxis[2]!],
				vAxis: [f.vAxis[0]!, f.vAxis[1]!, f.vAxis[2]!],
				normal: [f.normal[0]!, f.normal[1]!, f.normal[2]!],
				planeToleranceM: 1e-4,
				rects: [],
				...(outlines.has(cell.chartKey) ? { outline: outlines.get(cell.chartKey)! } : {}),
			};
			entry.charts.set(cell.chartKey, chart);
		}
		chart.rects.push([cell.bounds.uMin, cell.bounds.uMax, cell.bounds.vMin, cell.bounds.vMax]);
	}
	const rules: ForwardSurfaceResolverRule[] = [...byPath.entries()].map(([occurrencePath, entry]) => ({
		match: { occurrencePath },
		result: {
			kind: 's1-planar-charts',
			domainKey: entry.domainKey,
			charts: [...entry.charts.values()].map((ch) => ({
				...ch,
				rects: mergeRects(ch.rects),
			})),
		},
	}));
	const resolveSurfaceAddress = admitForwardSurfaceResolver({
		coverageRevision: snapshot.coverage.revision,
		default: { kind: 'excluded', reason: 'non-receiver-surface' },
		rules,
	});
	const sun = admitForwardSources([
		light.source ?? {
			kind: 'distant',
			sourceId: 'sun',
			storedGain: 1,
			irradiance: [120, 105, 85],
			cone: { kind: 'cone', direction: EAST_SUN_TOWARD, angularRadius: 0.00465 },
			calibration: 'exact-normal-irradiance',
		},
	]).admitted[0]!;
	const aperture = light.aperture ?? computeOpticalSceneAperture(scene);
	const spectral =
		mode === 'rgb-control'
			? { mode: 'rgb-control' as const }
			: {
					mode: 'hero-wavelength-bundle' as const,
					laneCount: SPECTRAL_BUNDLE_LANES,
					spectralBasisId: DEFAULT_SPECTRAL_BASIS.basisId,
					measureTag: SPECTRAL_MEASURE_TAG,
				};
	const dispatch = discoverPlanarWords(scene, [sun], light.words);
	const ownedPlanarWords = dispatch.entries.map((e) => ({
		sheetPath: e.sheet ? e.sheet.path : null,
		solidPath: e.solid.occurrencePath,
	}));
	const makeContext = (
		designEpoch: string,
		replicates: number,
		rootsPerReplicate: number,
		withGuard: boolean,
		/** Whether receivers gather the light of the pane, directly and after a reflection. */
		gathers: { readonly sheets?: boolean; readonly reflected?: boolean } = {},
	): { ctx: ForwardTransportContext; recipe: ForwardProducerRecipe } => {
		const gatheredSheets =
			(gathers.sheets ?? dispatch.entries.some((e) => e.sheet))
				? [...scene.occurrences.keys()].filter((k) => k.includes('pane-east'))
				: [];
		const own = {
			gatheredSheets,
			...(gathers.reflected ? { gathersReflected: true } : {}),
			...(light.skyCasterGuide ? { skyCasterGuide: light.skyCasterGuide } : {}),
			...(light.launchGuide ? { launchGuide: light.launchGuide } : {}),
			...(light.pathBudget ? { pathBudget: light.pathBudget(designEpoch, rootsPerReplicate) } : {}),
			...(withGuard ? { ownedPlanarWords } : {}),
		};
		const recipe = deriveForwardProducerRecipe({
			source: sun,
			aperture,
			spectral,
			scene,
			shading,
			resolveSurfaceAddress,
			...own,
		});
		const plan = planForSource(
			lanes,
			domain.snapshotKey,
			sun,
			recipe,
			{ replicates, rootsPerReplicate },
			designEpoch,
			light.launchGuide,
		);
		return {
			recipe,
			ctx: {
				scene,
				domain,
				plan,
				source: sun,
				aperture,
				shading,
				coverageRevision: v1.mesh.coverageRevision,
				resolveSurfaceAddress,
				spectral,
				...own,
			},
		};
	};
	return {
		shading,
		lanes,
		snapshot,
		v1,
		domain,
		resolveSurfaceAddress,
		sun,
		aperture,
		spectral,
		dispatch,
		ownedPlanarWords,
		makeContext,
	};
}
