/** Plans two solves with budgeted paths and writes them down: `vite-node problem.ts <folder> <name>`. */
import { writeFileSync } from 'node:fs';
import { BoxGeometry, DoubleSide, Mesh, MeshStandardMaterial, PlaneGeometry, SphereGeometry } from 'three';
import { createDiffuseHost, type DiffuseJob } from '$lib/render/diffuse/host';
import type { DiffuseSources } from '$lib/render/diffuse/types';
import type { CausticJob } from '$lib/render/g4/caustic-producer';
import {
	allocateCausticProductionPlan,
	type ForwardTracerSetup,
} from '$lib/render/g4/ws6-caustic-continuation';
import { createOpticalCapture } from '$lib/render/optics/capture';
import { registerOpticalEntity } from '$lib/render/optics/identity';
import { OpticalScene } from '$lib/render/optics/scene';
import type { Epoch, SurfaceShading, Update } from '$lib/render/optics/types';
import { createOpticalSolidMaterial } from '$lib/render/resources/optical-solid-material';
import { lambert } from '../../../lib/render/diffuse/fixtures';
import { buildExhibitionFull } from '../../../lib/render/g4/ws5-inventory/fixtures';
import { encode } from '../gpu-parity/codec';
import { gallerySources, matteRows } from '../gpu-parity/gallery-sources';

export type PhotonProblem = { readonly update: Update; readonly setup: ForwardTracerSetup };

const [folder, name] = process.argv.slice(2);
if (!folder || !name) throw new Error('A folder and a name are needed.');

type World = {
	readonly scene: OpticalScene;
	readonly host: ReturnType<typeof createDiffuseHost>;
	readonly epoch: () => Epoch;
	readonly update: Update | null | undefined;
	readonly job: CausticJob;
};

async function gallery(): Promise<World> {
	const sources = await gallerySources();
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

/** Every kind of light and of surface that the kernels trace, in one small World. */
async function samples(): Promise<World> {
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
	const roots = [floor, wall, mirror, brushed, clear, flint, frosted];
	roots.forEach((root, i) => {
		registerOpticalEntity(root, `sample:${i}`);
		root.updateMatrixWorld(true);
	});
	const { update } = await createOpticalCapture()(roots, { project: 'samples', source: 1, assets: 0, acceptance: 1 }, null);
	const scene = new OpticalScene();
	const installed = scene.install(update);
	if (installed.status !== 'installed') throw new Error(installed.reason);
	const host = createDiffuseHost(scene);
	host.installed([...installed.bounds]);
	const down = [0.3, 0.9, 0.2].map((v) => v / Math.hypot(0.3, 0.9, 0.2)) as [number, number, number];
	const sources: DiffuseSources = {
		sky: null,
		lights: [
			{ kind: 'distant', key: 'sun', direction: down, irradiance: [10, 9, 8] },
			{ kind: 'point', key: 'bulb', position: [0.5, 1.8, 0.6], intensity: [5, 5, 5], range: 9 },
			{
				kind: 'point',
				key: 'spot',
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
		...[clear, flint, frosted].map((mesh): [string, SurfaceShading] => [idOf(mesh), surface()]),
	];
	const reflectance: DiffuseJob['reflectance'] = shading.map(([id, { rho }]) => [id, { rho: [...rho] }]);
	const options = { portals: 'auto', portalShare: 0.5, skyShare: 0 } as const;
	const epoch = () => scene.epoch()!;
	const solved = await host.run(1, epoch(), { options, reflectance, sources, receivers: [], gatherRays: 0 });
	if (solved.status !== 'published') throw new Error(`${solved.status}: ${solved.reason}`);
	const budget = { replicates: 8, rootsPerReplicate: 4096, cellSizeM: 0.25, pathBudgets: true };
	return { scene, host, epoch, update, job: { revision: 'r', sources, reflectance, options, shading, budget } };
}

const { scene, host, epoch, update, job } = await (name === 'gallery' ? gallery() : samples());
const planned = await allocateCausticProductionPlan({
	scene,
	d1: host,
	epoch: epoch(),
	job,
	stopped: () => false,
	id: 2,
});
if (!planned.ok) throw new Error(JSON.stringify(planned).slice(0, 2000));
const at = epoch();
const problem: PhotonProblem = {
	update: update!,
	setup: {
		epoch: at,
		job,
		plan: planned.plan,
		continuationId: 'photons',
		physicalKey: 'physical',
		realizationKey: 'realization',
		epochKey: `${at.project}:${at.source}:${at.assets}:${at.acceptance}`,
		captureKey: 'capture',
	},
};
const { text, bytes } = encode(problem);
writeFileSync(`${folder}/${name}.json`, text);
writeFileSync(`${folder}/${name}.bin`, bytes);
