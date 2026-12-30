/** The small World of `STILL_LIFE`, or of `MISTY_LIFE`, settled on the CPU: `vite-node still-life.ts <folder> [misty|window]`. */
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
import { createThinPaneMaterial } from '$lib/render/resources/thin-pane-material';
import { gallerySources } from './gallery-sources';
import { PROFILE } from './profile';
import { MISTY_LIFE, STILL_LIFE } from './trace';

const [folder, kind] = process.argv.slice(2);
const misty = kind === 'misty' || kind === 'window';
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
const paneMaterial = createThinPaneMaterial({ colour: '#ffe0b0', roughness: 0.4 }).material;
const pane = new Mesh(new PlaneGeometry(0.8, 0.5), paneMaterial);
if (kind === 'window') {
	// Along the axes, so that daylight is gathered from it, and bounces aim at the floor that it mirrors.
	pane.position.set(0.1, 0.45, 0.1);
	pane.rotation.x = -Math.PI / 2;
} else {
	pane.position.set(0.2, 0.35, -0.45);
	pane.rotation.set(-0.9, 0.3, 0);
}
const roots = misty ? [floor, ...boxes, pane] : [floor, ...boxes];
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
if (misty) {
	const clouds = { base: 900, top: 1600, coverage: 0.4, opticalDepth: 6, seed: 7, originX: 0, originZ: 0, phaseX: 310, phaseZ: -120, precipitation: 0 };
	const { sky, skyIrradiance, lights } = await gallerySources({ clouds });
	if (!sky?.field.weather?.bodies.length) throw new Error('The clouds stand before nothing.');
	Object.assign(sources, {
		sky,
		skyIrradiance,
		lights: [
			...lights.filter((light) => light.kind === 'distant'),
			// This one has no clouds before it, but the fog that it lights has.
			{ kind: 'distant', key: 'beam', direction: [x, y, z], irradiance: [2e4, 1e4, 1e4] },
			{ kind: 'point', key: 'bulb', position: [-0.9, 0.7, 0.4], intensity: [3e3, 4e3, 5e3], range: 6, profile: PROFILE },
			{
				kind: 'rect',
				key: 'panel',
				emitter: { kind: 'rect', center: [0.9, 0.8, -0.2], u: [0, 0.15, 0.1], v: [0.1, 0.1, -0.15] },
				radiance: [5e4, 4e4, 3e4],
				shadow: true,
			},
		],
		fog: [
			{ id: 'bank', center: [0.3, 0.2, 0.1], halfSize: [0.6, 0.3, 0.4], yaw: 0.6, density: 0.9, albedo: [0.9, 0.7, 0.5], g: 0.4 },
			{ id: 'floor', center: [0, 0.1, 0], halfSize: [1.2, 0.2, 1.2], yaw: 0, density: 0.5, albedo: [0.8, 0.9, 0.9], g: 0 },
			{ id: 'thin', center: [-0.5, 0.6, 0.3], halfSize: [0.4, 0.3, 0.5], yaw: -0.3, density: 0.2, albedo: [1, 1, 1], g: -0.3 },
		],
		key: 'misty',
	});
}
const shading: [string, SurfaceShading][] = [
	[floorMaterial.uuid, { ...plain(0.5), f0: [0.04, 0.04, 0.04], roughness: 0.5 }],
	[glassMaterial.uuid, plain(0)],
	...(misty ? [[paneMaterial.uuid, plain(0)] as [string, SurfaceShading]] : []),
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
/**
 * The app withholds caustics in fog and under clouds: their D1 carries labels that `readbackQualified`
 * does not admit. That rule stands. Here two tracers of the same light are compared, whatever it is worth.
 */
const compared = (found: typeof outcome): typeof outcome =>
	misty && found.status === 'published'
		? {
				...found,
				candidate: {
					...found.candidate,
					readback: { ...found.candidate.readback, qualified: true },
				},
			}
		: found;
freeze(folder, `${kind ?? 'still'}-life`, {
	host,
	epoch,
	update,
	sources,
	shading,
	outcome: compared(outcome),
	sampling: misty ? MISTY_LIFE : STILL_LIFE,
});
