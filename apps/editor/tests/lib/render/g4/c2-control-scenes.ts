/**
 * The scenes of the three B controls: a ball under a sun, a lamp over a block, and a lamp that reaches a
 * block by way of a mirror. The truth of their cells comes from `flux/` and is handed in.
 */
import { BoxGeometry, DoubleSide, Mesh, MeshStandardMaterial, PlaneGeometry, SphereGeometry } from 'three';
import { buildEastRig } from './c2-fixture';
import { createGeometryLaunchGuide } from '$lib/render/g4/launch-guide';
import type { ForwardSourceCandidate } from '$lib/render/g4/forward-source-admission';
import { computeOpticalSceneAperture } from '$lib/render/g4/forward-aperture';
import { createOpticalCapture } from '$lib/render/optics/capture';
import { createExactSurfaceAdmission, registerExactCandidate } from '$lib/render/optics/exact-surface-admission';
import { applyExactSurface } from '$lib/render/resources/exact-surface-material';
import { OpticalScene } from '$lib/render/optics/scene';
import type { PathBudget } from '$lib/render/g4/path-budgets';
import type { SurfaceShading } from '$lib/render/optics/types';
import { createOpticalSolidMaterial } from '$lib/render/resources/optical-solid-material';

export type ControlName = 'sphere' | 'block' | 'mirror';
type V = [number, number, number];
type Truth = { cells: number[][]; coarse: number[][]; step: number; [key: string]: unknown };

export async function buildControl(name: ControlName, truths: { readonly absorption: number; readonly [name: string]: unknown }, pathBudget?: (designEpoch: string, rootsPerReplicate: number) => PathBudget, /** Gives the ball a floor of just its patch, in cells of the truth, for light that is only known by cell. */ onlyPatch = false) {
	const truth = truths[name] as Truth;
	const STEP = truth.step;

	/* The scene, with the light travelling down: flux z is `-y` here. */
	const glass = () =>
		createOpticalSolidMaterial({
			transmittance: [1, 1, 1].map(() => Math.exp(-truths.absorption)) as V,
			distance: 1,
			refraction: { kind: 'cauchy', a: 1.49, b: 0.005 },
			roughness: 0,
		});
	const plaster = new MeshStandardMaterial({ side: DoubleSide, roughness: 1, metalness: 0 });
	const mirrorMaterial = new MeshStandardMaterial({ side: DoubleSide, roughness: 0, metalness: 1 });
	const place = (mesh: Mesh, id: string, x: number, y: number, z: number) => {
		mesh.name = mesh.uuid = id;
		mesh.position.set(x, y, z);
		mesh.updateMatrixWorld(true);
		return mesh;
	};
	const lampAt = (y: number, down: boolean) => {
		const [a, b] = truth.lamp as [number, number];
		return { kind: 'rect' as const, center: [0, y, 0] as V, u: [a, 0, 0] as V, v: [0, 0, down ? b : -b] as V };
	};
	const slab = truth as unknown as { air: number; thick: number; front: number; x: number; width: number; height: number; target: number; mirror: number };
	const meshes: Mesh[] = [];
	let floorY: number;
	const ballFloor = onlyPatch ? truth.cells.length * STEP : 2;
	let patchX = 0;
	let candidate: ForwardSourceCandidate;
	if (name === 'sphere') {
		const r = truth.radius as number;
		floorY = -(truth.plane as number);
		const ball = new Mesh(new SphereGeometry(0.5, 32, 24), glass());
		ball.scale.setScalar(2 * r);
		const undo = registerExactCandidate(ball, {
			kind: 'sphere',
			material: () => ball.material,
			bind: (exact) => applyExactSurface(ball.material as never, exact!),
		});
		const admission = createExactSurfaceAdmission(() => true);
		admission.sync([ball]);
		if (admission.stats().exact !== 1) throw new Error('the ball is not exact');
		undo();
		meshes.push(place(ball, 'glass', 0, 0, 0), place(new Mesh(new PlaneGeometry(ballFloor, ballFloor).rotateX(-Math.PI / 2), plaster), 'floor', 0, floorY, 0));
		candidate = {
			kind: 'distant', sourceId: 'light', storedGain: 1, irradiance: [1, 1, 1],
			cone: { kind: 'cone', direction: [0, 1, 0], angularRadius: truth.alpha as number }, calibration: 'exact-normal-irradiance',
		};
	} else {
		patchX = slab.target;
		const lampY = 0;
		// Behind a mirror everything after it is turned over: the lamp shines up, the light comes down.
		const turned = name === 'mirror' ? 2 * slab.mirror : 0;
		const at = (z: number) => turned - z;
		floorY = at(slab.air + slab.thick);
		const pane = new Mesh(new BoxGeometry(2 * slab.width, slab.thick, 2 * slab.height), glass());
		meshes.push(place(pane, 'glass', slab.x, at(slab.front + slab.thick / 2), 0));
		// 60 cells of 4 cm, twelve to each patch of a chart. Half a cell aside, some of them are ours.
		meshes.push(place(new Mesh(new PlaneGeometry(60 * STEP, 60 * STEP).rotateX(-Math.PI / 2), plaster), 'floor', patchX + STEP / 2, floorY, STEP / 2));
		if (name === 'mirror')
			meshes.push(place(new Mesh(new PlaneGeometry(0.54, 0.5).rotateX(Math.PI / 2), mirrorMaterial), 'mirror', 0.51, slab.mirror, 0));
		candidate = { kind: 'rect', sourceId: 'light', storedGain: 1, emitter: lampAt(lampY, name === 'block'), radiance: [1, 1, 1], shadow: true } as ForwardSourceCandidate;
	}
	const install = async (roots: Mesh[]) => {
		const captured = await createOpticalCapture()(roots, { project: 'p', source: 1, assets: 0, acceptance: 1 }, null);
		const scene = new OpticalScene();
		const installed = scene.install(captured.update);
		if (installed.status !== 'installed') throw new Error(JSON.stringify(installed));
		return scene;
	};
	const scene = await install(meshes);
	const pathOf = (part: string) => [...scene.occurrences.keys()].find((path) => path.includes(part))!;
	const surface = (f: number, metal: number): SurfaceShading => ({ rho: [0.5, 0.5, 0.5].map((v) => v * (1 - metal)) as V, f0: [f, f, f], roughness: metal ? 0 : 1, metalness: metal, emission: [0, 0, 0], labels: [] });
	const shading = new Map<string, SurfaceShading>();
	for (const [path, occurrence] of scene.occurrences)
		for (const material of occurrence.materials)
			if (material?.surface.kind === 'opaque') {
				// A floor that mirrors nothing: what comes after it is no part of these controls.
				const own = path.includes('mirror') ? surface(0.91, 1) : surface(0, 0);
				shading.set(material.id, own);
				if (material.drawableId) shading.set(material.drawableId, own);
			}
	const boxOf = (part: string) => {
		const { min, max } = scene.occurrences.get(pathOf(part))!.bounds;
		const flat = part === 'mirror' ? { min: [min.x, slab.mirror, min.z] as V, max: [max.x, slab.mirror, max.z] as V } : { min: min.toArray() as V, max: max.toArray() as V };
		return { targetId: part, occurrencePath: pathOf(part), ...flat };
	};
	const guide = createGeometryLaunchGuide({ supportKey: 'b', boxes: ['glass', ...(name === 'mirror' ? ['mirror'] : [])].map(boxOf) });
	if (!guide.ok) throw new Error(JSON.stringify(guide));
	// A little over the cell, so that rounding of the floor's edge adds none.
	const cellSizeM = name === 'sphere' && !onlyPatch ? 0.5 : STEP * 1.01;
	const general = buildEastRig(scene, 'spectral-first', { source: candidate, shading, cellSizeM, launchGuide: guide.value, ...(pathBudget ? { pathBudget } : {}), words: { lamps: false } });
	return { name, truth, scene, meshes, shading, candidate, cellSizeM, general, guide: guide.value, slab, patchX, lampAt, install };
}
