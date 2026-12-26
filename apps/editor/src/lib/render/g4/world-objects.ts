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

export function worldObjects(
	scene: OpticalScene,
	shading: ReadonlyMap<string, SurfaceShading>,
): WorldObjects {
	const looks = new Map<object, string>();
	return new Map(
		Array.from(scene.occurrences, ([path, { record, materials, bounds }]) => {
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
					is: [record.mesh, ...record.world, ...surfaces].join(),
					min: min.toArray(),
					max: max.toArray(),
				},
			];
		}),
	);
}
