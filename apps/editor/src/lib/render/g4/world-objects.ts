/** G4 WS10 · what light can meet in a World, object by object, whatever the ids of its materials. */
import type { Box3 } from 'three';
import type { OpticalScene } from '../optics/scene';
import type { SurfaceShading } from '../optics/types';
import { hashString128 } from './measure-stage';

type Vec3 = readonly [number, number, number];
export type WorldObjects = ReadonlyMap<
	string,
	{
		/** Its shape, place and materials. An object that is built anew alike is the same. */
		readonly is: string;
		readonly min: Vec3;
		readonly max: Vec3;
	}
>;

const worldKeys = new WeakMap<OpticalScene, { readonly epoch: object; readonly key: string }>();

/**
 * Names the accepted World by what is in it, so that one that comes back, as after an undo, has its
 * old name. Whether a product still belongs to the accepted World is for its epoch to say.
 */
export function worldKeyOf(scene: OpticalScene): string {
	const epoch = scene.epoch();
	const known = worldKeys.get(scene);
	if (epoch && known?.epoch === epoch) return known.key;
	const objects = Array.from(
		scene.occurrences,
		([path, { record, parity, materials }]) =>
			[
				path,
				record.mesh,
				[...record.world],
				parity,
				materials.map((m) => m && [m.id, m.drawableId]),
			] as const,
	).sort(([a], [b]) => (a < b ? -1 : 1));
	const key = `world:${objects.length}:${hashString128(
		JSON.stringify([epoch?.project, objects, scene.unqualified, scene.apertures]),
	)}`;
	if (epoch) worldKeys.set(scene, { epoch, key });
	return key;
}

export function worldObjects(
	scene: OpticalScene,
	shading: ReadonlyMap<string, SurfaceShading>,
): WorldObjects {
	const looks = new Map<object, string>();
	return new Map(
		Array.from(scene.occurrences, ([path, { record, parity, solid, materials, bounds }]) => {
			const surfaces = materials.map((material) => {
				if (!material) return '';
				const { id, drawableId, ...look } = material;
				if (!looks.has(material))
					looks.set(material, hashString128(JSON.stringify([look, shading.get(drawableId ?? id)])));
				return looks.get(material)!;
			});
			const { min, max }: Box3 = bounds;
			return [
				path,
				{
					is: [record.mesh, parity, solid?.status ?? '', ...record.world, ...surfaces].join(),
					min: min.toArray(),
					max: max.toArray(),
				},
			];
		}),
	);
}
