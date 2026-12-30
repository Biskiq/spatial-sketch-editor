/**
 * Stage 6a · a real-V1 production scene: a Lambert floor, a vertical metal
 * mirror and a 45° sun. The sun light reflected by the mirror lands on the
 * floor; its analytic flux is E·cos 45°·A·F(45°), with F the Schlick Fresnel
 * of the mirror's f0 (roughness 0, so a delta lobe).
 */
import { BoxGeometry, Mesh, MeshStandardMaterial, PlaneGeometry, DoubleSide } from 'three';
import { createDiffuseHost, type DiffuseJob } from '$lib/render/diffuse/host';
import type { DiffuseLight, DiffuseSources } from '$lib/render/diffuse/types';
import type { SurfaceShading } from '$lib/render/optics/types';
import type { Epoch } from '$lib/render/optics/types';
import type { CausticJob } from '$lib/render/g4/caustic-producer';
import type { OpticalSolidDescriptor } from '$lib/render/resources/material-descriptor';
import { createOpticalSolidMaterial } from '$lib/render/resources/optical-solid-material';
import { lambert } from '../diffuse/fixtures';
import { opticalWorld } from '../diffuse/world';

export const SUN_E = 10;
export const MIRROR_F0 = 0.9;
export const MIRROR_AREA = 1;
const COS45 = Math.SQRT1_2;
/** Schlick Fresnel at 45° incidence on the mirror. */
export const MIRROR_F45 = MIRROR_F0 + (1 - MIRROR_F0) * (1 - COS45) ** 5;
/** Analytic caustic flux on the floor (W, per channel). */
export const ANALYTIC_CAUSTIC_FLUX = SUN_E * COS45 * MIRROR_AREA * MIRROR_F45;

export const PRODUCTION_OPTIONS = { portals: 'auto', portalShare: 0.5, skyShare: 0 } as const;

export const opaqueShading = (over: Partial<SurfaceShading> = {}): SurfaceShading => ({
	rho: [0, 0, 0],
	f0: [0, 0, 0],
	roughness: 1,
	metalness: 0,
	emission: [0, 0, 0],
	labels: [],
	...over,
});

export type MirrorSceneOptions = {
	/** Replace the mirror by a refractive glass block (dielectric caster). */
	readonly dielectric?: boolean;
	/** Optional dielectric medium recipe; defaults to constant IOR 1.5 glass. */
	readonly dielectricRecipe?: OpticalSolidDescriptor;
	/** Make the mirror rough (no longer a caster). */
	readonly rough?: boolean;
	/** Remove the mirror altogether. */
	readonly noMirror?: boolean;
	/** A second distant source from the opposite side. */
	readonly twoSources?: boolean;
	/** Edge length of the square mirror in metres (default 1). */
	readonly mirrorSize?: number;
	/** Height of the mirror's centre (default 1). Under the floor no light finds it. */
	readonly mirrorHeight?: number;
};

/** Stable material ids, so shading tables are fixed across fixtures. */
const setUuid = (material: object, uuid: string) => {
	(material as { uuid: string }).uuid = uuid;
};

export async function mirrorScene(options: MirrorSceneOptions = {}) {
	const floorMaterial = lambert(0.5, DoubleSide);
	setUuid(floorMaterial, 'floor-material');
	const floor = new Mesh(new PlaneGeometry(4, 4), floorMaterial);
	floor.uuid = 'floor';
	floor.rotation.x = -Math.PI / 2;
	const mirrorMaterial = new MeshStandardMaterial({ metalness: 1, roughness: 0 });
	setUuid(mirrorMaterial, 'mirror-material');
	const mirrorSize = options.mirrorSize ?? 1;
	const mirror = new Mesh(new PlaneGeometry(mirrorSize, mirrorSize), mirrorMaterial);
	mirror.uuid = 'mirror';
	mirror.position.set(-1, options.mirrorHeight ?? 1, 0);
	mirror.rotation.y = Math.PI / 2; // normal +x, toward the sun side
	const roots: Mesh[] = [floor];
	if (!options.noMirror) roots.push(mirror);
	let glassMaterialUuid: string | null = null;
	let glassBlock: Mesh | null = null;
	if (options.dielectric) {
		const glass = createOpticalSolidMaterial(
			options.dielectricRecipe ?? {
				transmittance: [1, 1, 1],
				distance: 1,
				refraction: { kind: 'constant', ior: 1.5 },
				roughness: 0,
			},
		);
		setUuid(glass, 'glass-material');
		glassMaterialUuid = glass.uuid;
		const block = new Mesh(new BoxGeometry(0.5, 0.5, 0.5), glass);
		block.uuid = 'glass';
		block.position.set(1, 0.75, 0);
		glassBlock = block;
		roots.push(block);
	}
	const world = opticalWorld(roots);
	await world.install();
	const host = createDiffuseHost(world.scene);
	host.installed(world.take());
	const shading: [string, SurfaceShading][] = [
		[floorMaterial.uuid, opaqueShading({ rho: [0.5, 0.5, 0.5] })],
		[
			mirrorMaterial.uuid,
			opaqueShading({
				f0: [MIRROR_F0, MIRROR_F0, MIRROR_F0],
				metalness: 1,
				roughness: options.rough ? 0.6 : 0,
			}),
		],
	];
	if (glassMaterialUuid) shading.push([glassMaterialUuid, opaqueShading()]);
	const lights: DiffuseLight[] = [
		{ kind: 'distant', key: 'sun', direction: [COS45, COS45, 0], irradiance: [SUN_E, SUN_E, SUN_E] },
	];
	if (options.twoSources)
		lights.push({
			kind: 'distant',
			key: 'moon',
			direction: [-COS45, COS45, 0],
			irradiance: [SUN_E / 4, SUN_E / 4, SUN_E / 4],
		});
	const sources: DiffuseSources = {
		sky: null,
		lights,
		key: lights.map((l) => l.key).join('+'),
	};
	const reflectance: DiffuseJob['reflectance'] = [
		[floorMaterial.uuid, { rho: [0.5, 0.5, 0.5] }],
		[mirrorMaterial.uuid, { rho: [0, 0, 0] }],
	];
	const epoch = (): Epoch => {
		const current = world.scene.epoch();
		if (!current) throw new Error('scene not installed');
		return current;
	};
	const d1Job = (): DiffuseJob => ({
		options: PRODUCTION_OPTIONS,
		reflectance,
		sources,
		receivers: [],
		gatherRays: 0,
	});
	const causticJob = (budget: CausticJob['budget'] = {}): CausticJob => ({
		revision: 'rev-1',
		sources,
		reflectance,
		options: PRODUCTION_OPTIONS,
		shading,
		budget: { replicates: 8, rootsPerReplicate: 512, ...budget },
	});
	return {
		world,
		host,
		sources,
		shading,
		reflectance,
		epoch,
		d1Job,
		causticJob,
		floor,
		mirror,
		glassBlock,
	};
}
