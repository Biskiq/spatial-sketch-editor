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

/**
 * How near to a part of a grid something counts as inside it, in metres, where no coordinate is further
 * than `reach` from zero. The kernels trace and note their rays in 32 bits: a start, a box and the end
 * of a ray are each off by a few steps of their coordinates, and sixteen of them cover all of it.
 */
export const nearOf = (reach: number): number => 1e-3 + 2 ** -19 * reach;
/** The largest distance from zero of a grid and of a box beside it, along any axis. */
export function reachOf(
	grid: { readonly from: Vec3; readonly scale: Vec3; readonly cells: Vec3 },
	min: Vec3,
	max: Vec3,
): number {
	let reach = 0;
	for (let c = 0; c < 3; c++) {
		const from = grid.from[c]!;
		const to = from + grid.cells[c]! / grid.scale[c]!;
		for (const at of [from, to, min[c]!, max[c]!]) reach = Math.max(reach, Math.abs(at));
	}
	return reach;
}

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

/** Names one physical question: objects with their surfaces, lights and rules of transport. */
export function physicalKeyOf(
	scene: OpticalScene,
	shading: ReadonlyMap<string, SurfaceShading>,
	rest: readonly (string | number)[],
): string {
	const objects = [...worldObjects(scene, shading)]
		.map(([path, { is }]) => [path, is])
		.sort(([a], [b]) => (a! < b! ? -1 : 1));
	return `physical:${objects.length}:${hashString128(JSON.stringify([objects, rest]))}`;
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
				let text = looks.get(material);
				if (text === undefined) {
					const { id, drawableId, ...look } = material;
					text = JSON.stringify([look, shading.get(drawableId ?? id)]);
					looks.set(material, text);
				}
				return text;
			});
			const { min, max }: Box3 = bounds;
			return [
				path,
				{
					is: JSON.stringify([
						record.mesh,
						parity,
						solid?.status ?? '',
						...record.world,
						...surfaces,
					]),
					min: min.toArray(),
					max: max.toArray(),
				},
			];
		}),
	);
}
