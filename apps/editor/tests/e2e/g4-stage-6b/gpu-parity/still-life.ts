/** The small World of `STILL_LIFE`, settled on the CPU: `vite-node still-life.ts <folder>`. */
import { BoxGeometry, DoubleSide, Mesh, PlaneGeometry } from 'three';
import { createDiffuseHost } from '$lib/render/diffuse/host';
import type { DiffuseSources } from '$lib/render/diffuse/types';
import { produceCaustic } from '$lib/render/g4/caustic-producer';
import { createOpticalCapture } from '$lib/render/optics/capture';
import { registerOpticalEntity } from '$lib/render/optics/identity';
import { OpticalScene } from '$lib/render/optics/scene';
import type { SurfaceShading } from '$lib/render/optics/types';
import { createOpticalSolidMaterial } from '$lib/render/resources/optical-solid-material';
import { lambert } from '../../../lib/render/diffuse/fixtures';
import { freeze } from './freeze';
import { STILL_LIFE } from './trace';

const [folder] = process.argv.slice(2);
if (!folder) throw new Error('A folder is needed.');

const plain = (rho: number): SurfaceShading => ({
	rho: [rho, rho, rho],
	f0: [0, 0, 0],
	roughness: 1,
	metalness: 0,
	emission: [0, 0, 0],
	labels: [],
});
const floorMaterial = lambert(0.5, DoubleSide);
const floor = new Mesh(new PlaneGeometry(3, 3), floorMaterial);
floor.rotation.x = -Math.PI / 2;
const glassMaterial = createOpticalSolidMaterial({
	transmittance: [1, 1, 1],
	distance: 1,
	refraction: { kind: 'constant', ior: 1.5 },
	roughness: 0,
});
const boxes = [
	[-0.35, 0.5],
	[0.35, 1.1],
].map(([x, turn]) => {
	const box = new Mesh(new BoxGeometry(0.4, 0.2, 0.4), glassMaterial);
	box.position.set(x!, 0.1, 0);
	box.rotation.y = turn!;
	return box;
});
const roots = [floor, ...boxes];
roots.forEach((root, i) => {
	registerOpticalEntity(root, `still-life:${i}`);
	root.updateMatrixWorld(true);
});
const { update } = await createOpticalCapture()(
	roots,
	{ project: 'still-life', source: 1, assets: 0, acceptance: 1 },
	null,
);
const scene = new OpticalScene();
const installed = scene.install(update);
if (installed.status !== 'installed') throw new Error(installed.reason);
const epoch = () => scene.epoch()!;
const host = createDiffuseHost(scene);
host.installed([...installed.bounds]);
const [x, y, z] = [0.2, 1, 0.1].map((v) => v / Math.hypot(0.2, 1, 0.1));
const sources: DiffuseSources = {
	sky: null,
	lights: [{ kind: 'distant', key: 'sun', direction: [x!, y!, z!], irradiance: [10, 10, 10] }],
	key: 'sun',
};
const shading: [string, SurfaceShading][] = [
	[floorMaterial.uuid, { ...plain(0.5), f0: [0.04, 0.04, 0.04], roughness: 0.5 }],
	[glassMaterial.uuid, plain(0)],
];
const reflectance = shading.map(([id, { rho }]): [string, { rho: [number, number, number] }] => [
	id,
	{ rho: [...rho] },
]);
const options = { portals: 'auto', portalShare: 0.5, skyShare: 0 } as const;
const solved = await host.run(1, epoch(), {
	options,
	reflectance,
	sources,
	receivers: [],
	gatherRays: 0,
});
if (solved.status !== 'published') throw new Error(`${solved.status}: ${solved.reason}`);
const outcome = await produceCaustic(
	scene,
	host,
	2,
	epoch(),
	{
		revision: 'still-life',
		sources,
		reflectance,
		options,
		shading,
		budget: { replicates: 8, rootsPerReplicate: 1024, cellSizeM: 0.1 },
	},
	() => false,
);
freeze(folder, 'still-life', { host, epoch, update, sources, shading, outcome, sampling: STILL_LIFE });
