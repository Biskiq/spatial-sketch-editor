/** Plans two solves with budgeted paths and writes them down: `vite-node problem.ts <folder> <name>`. */
import { PROFILE } from '../gpu-parity/profile';
import { writeFileSync } from 'node:fs';
import { BoxGeometry, DoubleSide, Mesh, MeshStandardMaterial, PlaneGeometry, SphereGeometry } from 'three';
import { createDiffuseHost, type DiffuseJob } from '$lib/render/diffuse/host';
import type { DiffuseSources } from '$lib/render/diffuse/types';
import type { CausticJob } from '$lib/render/g4/caustic-producer';
import {
	allocateCausticProductionPlan,
	openForwardTracer,
	type ForwardTracerSetup,
} from '$lib/render/g4/ws6-caustic-continuation';
import { compareCodeUnits } from '$lib/render/g4/contract';
import { causticDesignKey, createDesignStore } from '$lib/render/g4/kept-design';
import { createOpticalCapacity } from '$lib/render/optics/capacity';
import { createOpticalCapture } from '$lib/render/optics/capture';
import { registerOpticalEntity } from '$lib/render/optics/identity';
import { OpticalScene } from '$lib/render/optics/scene';
import type { Epoch, SurfaceShading, Update } from '$lib/render/optics/types';
import { createOpticalSolidMaterial } from '$lib/render/resources/optical-solid-material';
import { lambert } from '../../../lib/render/diffuse/fixtures';
import { buildExhibitionFull } from '../../../lib/render/g4/ws5-inventory/fixtures';
import { encode } from '../gpu-parity/codec';
import { PANES } from './panes';
import { gallerySources, matteRows } from '../gpu-parity/gallery-sources';

type Planned = { readonly update: Update; readonly setup: ForwardTracerSetup };
export type PhotonProblem = Planned & {
	/** The same World after one edit after another, each planned as the app would. */
	readonly edits: readonly (Planned & { readonly name: string })[];
};

const [folder, name] = process.argv.slice(2);
if (!folder || !name) throw new Error('A folder and a name are needed.');

type World = {
	readonly scene: OpticalScene;
	readonly host: ReturnType<typeof createDiffuseHost>;
	readonly epoch: () => Epoch;
	readonly update: Update | null | undefined;
	readonly job: CausticJob;
};

/** Mist over the floor, a bank of fog that stands askew before the windows, and a thin one far from all lamps. */
const FOG = [
	{ id: 'bank', center: [4, 1.4, 4.5], halfSize: [2.5, 1.2, 1.5], yaw: 0.6, density: 0.25 },
	{ id: 'floor', center: [7, 0.2, 4.5], halfSize: [7, 0.4, 4.5], yaw: 0, density: 0.4 },
	{ id: 'thin', center: [11, 1.5, 3], halfSize: [1, 1.5, 2], yaw: -0.3, density: 0.05 },
].map((volume) => ({ ...volume, albedo: [0.9, 0.9, 0.9], g: 0.2 })) as unknown as NonNullable<DiffuseSources['fog']>;

const CLOUDS = {
	base: 900,
	top: 1600,
	coverage: 0.4,
	opticalDepth: 6,
	seed: 7,
	originX: 0,
	originZ: 0,
	phaseX: 310,
	phaseZ: -120,
	precipitation: 0,
};

/** `misty`: with fog in its rooms and clouds before its sun. */
async function gallery(misty = false): Promise<World> {
	const sources = misty ? { ...(await gallerySources({ clouds: CLOUDS })), fog: FOG } : await gallerySources();
	if (misty && !sources.sky?.field.weather?.bodies.length) throw new Error('The clouds stand before nothing.');
	const { scene, host, epoch, d1Job, update, ...tables } = await buildExhibitionFull(true);
	const matte = matteRows(tables.shading);
	const shading = matte(tables.shading);
	const reflectance = matte(tables.reflectance);
	const { options } = d1Job();
	const solved = await host.run(1, epoch(), { ...d1Job(), reflectance, sources });
	if (solved.status !== 'published') throw new Error(`${solved.status}: ${solved.reason}`);
	const budget = { replicates: 8, rootsPerReplicate: 8192, cellSizeM: 0.25, pathBudgets: true };
	return { scene, host, epoch, update, job: { revision: 'r', sources, reflectance, options, shading, budget } };
}

async function far(): Promise<World> {
	const [x, y, z] = PANES.at;
	const plain: SurfaceShading = { rho: [0, 0, 0], f0: [0, 0, 0], roughness: 1, metalness: 0, emission: [0, 0, 0], labels: [] };
	const floor = new Mesh(new PlaneGeometry(2, 2), lambert(0.5, DoubleSide));
	floor.rotation.x = -Math.PI / 2;
	floor.position.set(x, y, z);
	const glass = createOpticalSolidMaterial({ transmittance: [1, 1, 1], distance: 1, refraction: { kind: 'constant', ior: 1.5 }, roughness: 0 });
	const panes = Array.from({ length: PANES.count }, (_, i) => {
		const pane = new Mesh(new BoxGeometry(PANES.thick, PANES.size, PANES.size), glass);
		pane.position.set(x + (i - (PANES.count - 1) / 2) * PANES.pitch, y + 0.5, z);
		return pane;
	});
	const roots = [floor, ...panes];
	for (const [i, root] of roots.entries()) {
		registerOpticalEntity(root, `far:${i}`);
		root.updateMatrixWorld(true);
	}
	const sources: DiffuseSources = {
		sky: null,
		lights: [
			// Down onto the edges of the panes, which is where a wrong border weighs the most.
			{ kind: 'distant', key: 'sun', direction: [0.02, Math.sqrt(1 - 0.0004), 0], irradiance: [10, 9, 8] },
			{ kind: 'point', key: 'bulb', position: [x + 0.01, y + 1.5, z], intensity: [5, 5, 5], range: 9 },
		],
		key: 'far',
	};
	const { update } = await createOpticalCapture()(roots, { project: 'far', source: 1, assets: 0, acceptance: 1 }, null);
	const scene = new OpticalScene();
	const installed = scene.install(update);
	if (installed.status !== 'installed') throw new Error(installed.reason);
	const host = createDiffuseHost(scene);
	host.installed([...installed.bounds]);
	const idOf = (mesh: Mesh) => (mesh.material as { uuid: string }).uuid;
	const shading: [string, SurfaceShading][] = [
		[idOf(floor), { ...plain, rho: [0.5, 0.5, 0.5] }],
		[idOf(panes[0]!), plain],
	];
	const reflectance: DiffuseJob['reflectance'] = shading.map(([id, { rho }]) => [id, { rho: [...rho] }]);
	const options = { portals: 'auto', portalShare: 0.5, skyShare: 0 } as const;
	const epoch = () => scene.epoch()!;
	const solved = await host.run(1, epoch(), { options, reflectance, sources, receivers: [], gatherRays: 0 });
	if (solved.status !== 'published') throw new Error(`${solved.status}: ${solved.reason}`);
	const budget = { replicates: 8, rootsPerReplicate: 16384, cellSizeM: 0.25, pathBudgets: true };
	return { scene, host, epoch, update, job: { revision: 'r', sources, reflectance, options, shading, budget } };
}

/** Every kind of light and of surface that the kernels trace, in one small World. */
/** `profiled`: its near lamps have a measured profile, one of them within a cone. */
async function* samples(profiled = false): AsyncGenerator<World & { readonly name: string }> {
	const surface = (over: Partial<SurfaceShading> = {}): SurfaceShading => ({
		rho: [0, 0, 0],
		f0: [0, 0, 0],
		roughness: 1,
		metalness: 0,
		emission: [0, 0, 0],
		labels: [],
		...over,
	});
	const solid = (refraction: Parameters<typeof createOpticalSolidMaterial>[0]['refraction'], roughness: number) =>
		createOpticalSolidMaterial({ transmittance: [0.8, 0.9, 0.7], distance: 0.3, refraction, roughness });
	const floor = new Mesh(new PlaneGeometry(4, 4), lambert(0.5, DoubleSide));
	floor.rotation.x = -Math.PI / 2;
	const wall = new Mesh(new PlaneGeometry(4, 2), lambert(0.5, DoubleSide));
	wall.position.set(0, 1, -2);
	const mirror = new Mesh(new PlaneGeometry(1, 1), new MeshStandardMaterial({ metalness: 1, roughness: 0 }));
	mirror.position.set(-1.2, 0.6, 0);
	mirror.rotation.y = Math.PI / 2;
	const brushed = new Mesh(new SphereGeometry(0.25, 32, 16), new MeshStandardMaterial({ metalness: 1 }));
	brushed.position.set(-0.4, 0.3, 0.9);
	const clear = new Mesh(new BoxGeometry(0.4, 0.4, 0.4), solid({ kind: 'constant', ior: 1.5 }, 0));
	clear.position.set(0.9, 0.5, 0);
	const flint = new Mesh(new BoxGeometry(0.4, 0.4, 0.4), solid({ kind: 'cauchy', a: 1.6, b: 0.012 } as never, 0));
	flint.position.set(0.1, 0.5, 0.2);
	flint.rotation.set(0.4, 0.6, 0);
	const frosted = new Mesh(new BoxGeometry(0.3, 0.3, 0.3), solid({ kind: 'constant', ior: 1.5 }, 0.3));
	frosted.position.set(0.8, 0.4, 0.9);
	const box = new Mesh(new BoxGeometry(0.3, 0.3, 0.3), lambert(0.7));
	box.position.set(0.5, 1.2, 0.3);
	const roots = [floor, wall, mirror, brushed, clear, flint, frosted];
	for (const [i, root] of [...roots, box].entries()) registerOpticalEntity(root, `sample:${i}`);
	const down = [0.3, 0.9, 0.2].map((v) => v / Math.hypot(0.3, 0.9, 0.2)) as [number, number, number];
	const sources: DiffuseSources = {
		sky: null,
		lights: [
			{ kind: 'distant', key: 'sun', direction: down, irradiance: [10, 9, 8] },
			{ kind: 'point', key: 'bulb', position: [0.5, 1.8, 0.6], intensity: [5, 5, 5], range: 9, ...(profiled && { profile: PROFILE }) },
			{
				kind: 'point',
				key: 'spot',
				...(profiled && { profile: PROFILE }),
				position: [-0.6, 1.8, 0.4],
				intensity: [8, 7, 6],
				cone: { axis: [0, -1, 0], cosOuter: 0.6, cosInner: 0.8 },
			},
			{
				kind: 'rect',
				key: 'panel',
				emitter: { kind: 'rect', center: [0, 1.95, 0], u: [0.4, 0, 0], v: [0, 0, 0.3] } as never,
				radiance: [6, 6, 6],
				shadow: true,
			},
		],
		key: 'samples',
	};
	const idOf = (mesh: Mesh) => (mesh.material as { uuid: string }).uuid;
	const shading: [string, SurfaceShading][] = [
		[idOf(floor), surface({ rho: [0.5, 0.4, 0.3], f0: [0.04, 0.04, 0.04], roughness: 0.4 })],
		[idOf(wall), surface({ rho: [0.6, 0.6, 0.6] })],
		[idOf(mirror), surface({ f0: [0.9, 0.9, 0.9], metalness: 1, roughness: 0 })],
		[idOf(brushed), surface({ f0: [0.9, 0.7, 0.3], metalness: 1, roughness: 0.2 })],
		[idOf(box), surface({ rho: [0.7, 0.7, 0.7] })],
		...[clear, flint, frosted].map((mesh): [string, SurfaceShading] => [idOf(mesh), surface()]),
	];
	const options = { portals: 'auto', portalShare: 0.5, skyShare: 0 } as const;
	const budget = { replicates: 8, rootsPerReplicate: 4096, cellSizeM: 0.25, pathBudgets: true };
	let source = 0;
	const now = async (name: string) => {
		for (const root of roots) root.updateMatrixWorld(true);
		const at = { project: 'samples', source: ++source, assets: 0, acceptance: 1 };
		const { update } = await createOpticalCapture()(roots, at, null);
		const scene = new OpticalScene();
		const installed = scene.install(update);
		if (installed.status !== 'installed') throw new Error(installed.reason);
		const host = createDiffuseHost(scene);
		host.installed([...installed.bounds]);
		const looks = shading.filter(([id]) => roots.some((root) => idOf(root) === id));
		const reflectance: DiffuseJob['reflectance'] = looks.map(([id, { rho }]) => [id, { rho: [...rho] }]);
		const epoch = () => scene.epoch()!;
		const solved = await host.run(1, epoch(), { options, reflectance, sources, receivers: [], gatherRays: 0 });
		if (solved.status !== 'published') throw new Error(`${solved.status}: ${solved.reason}`);
		const job = { revision: 'r', sources, reflectance, options, shading: looks, budget };
		return { name, scene, host, epoch, update, job };
	};
	yield now('before');
	roots.push(box);
	yield now('a box where only air was');
	box.position.set(0.9, 0.95, 0.1);
	yield now('the box in front of a glass');
	box.position.set(0.9, 0.15, 0.9);
	yield now('the box within a glass');
	roots.pop();
	yield now('the box gone');
	frosted.position.z += 0.2;
	yield now('a glass moved');
	flint.material = solid({ kind: 'cauchy', a: 1.7, b: 0.012 } as never, 0);
	shading.push([idOf(flint), surface()]);
	yield now('a glass that bends more');
	const paint = shading.find(([id]) => id === idOf(wall))![1];
	shading[1] = [idOf(wall), { ...paint, rho: [0.2, 0.3, 0.6] }];
	yield now('a wall painted');
	const rough = shading.find(([id]) => id === idOf(brushed))![1];
	const at = shading.findIndex(([id]) => id === idOf(brushed));
	shading[at] = [idOf(brushed), { ...rough, roughness: 0.35 }];
	yield now('a ball rougher');
	shading[at] = [idOf(brushed), rough];
	yield now('a ball rougher, undone');
	shading[at] = [idOf(brushed), { ...rough, roughness: rough.roughness + 0.01 }];
	yield now('a ball a little rougher');
	shading[at] = [idOf(brushed), rough];
	// Two glasses that share a face, where the GPU cannot always tell which one light is in: it leaves
	// such roots to the CPU.
	const touching = new Mesh(new BoxGeometry(0.4, 0.4, 0.4), clear.material);
	registerOpticalEntity(touching, 'sample:touching');
	touching.position.set(0.9, 0.5, -0.4);
	roots.push(touching);
	yield now('a glass against a glass');
	box.position.set(-1.5, 1.4, -1.2);
	roots.push(box);
	yield now('a box beside them');
	roots.pop();
	yield now('no box beside them');
	box.position.set(-1.2, 0.15, 1.2);
	box.rotation.y = 0.4;
	roots.push(box);
	yield now('a box set down');
	box.position.y = 0.1;
	box.rotation.x = 0.3;
	yield now('a box sunk into the floor');
}

const designs = createDesignStore(createOpticalCapacity());
async function plan({ scene, host, epoch, update, job }: World): Promise<Planned> {
	const input = { scene, d1: host, epoch: epoch(), job, stopped: () => false, observers: { designs } };
	const planned = await allocateCausticProductionPlan({ ...input, id: 2 });
	if (!planned.ok) throw new Error(JSON.stringify(planned).slice(0, 2000));
	const at = epoch();
	const setup = {
		epoch: at,
		job,
		plan: planned.plan,
		continuationId: 'photons',
		physicalKey: 'physical',
		realizationKey: 'realization',
		epochKey: `${at.project}:${at.source}:${at.assets}:${at.acceptance}`,
		captureKey: 'capture',
	};
	const key = causticDesignKey(scene, job);
	// A solve keeps the design that it used.
	if (!designs.find(key)) {
		const { domain } = (await openForwardTracer(scene, setup)).transportOf(planned.plan.sources[0]!.sourceId);
		const cellIds = [...domain.listLeafIds()].sort(compareCodeUnits);
		designs.keep({ key, plan: planned.plan, allocation: planned.allocation, cellIds });
	}
	return { update: update!, setup };
}
const [first, ...edits] = await (async () => {
	const states: (Planned & { name: string })[] = [];
	if (name === 'gallery') return [{ name, ...(await plan(await gallery())) }];
	if (name === 'misty') return [{ name, ...(await plan(await gallery(true))) }];
	if (name === 'far') return [{ name, ...(await plan(await far())) }];
	for await (const world of samples(name === 'profiled')) {
		states.push({ name: world.name, ...(await plan(world)) });
		if (name === 'profiled') break;
	}
	return states;
})();
const problem: PhotonProblem = { ...first!, edits };
const { text, bytes } = encode(problem);
writeFileSync(`${folder}/${name}.json`, text);
writeFileSync(`${folder}/${name}.bin`, bytes);
