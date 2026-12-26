import { BoxGeometry, Mesh, MeshStandardMaterial } from 'three';
import { describe, expect, it } from 'vitest';
import { movedEntries, packScene } from '$lib/render/gpu-view/scene-pack';
import { changesOf, sameSurfaces, surfacesOf } from '$lib/render/live-light/surfaces';
import { drawableKey } from '$lib/render/live-light/kit';
import { registerOpticalEntity } from '$lib/render/optics/identity';
import { participants } from '$lib/render/skylight/participants';
import { opticalWorld } from '../diffuse/world';

const shape = new BoxGeometry(1, 1, 1);
/** What the World draws for one entity; made anew for every edit, as the Stage does. */
function drawn(id: string, x: number, material: MeshStandardMaterial, geometry = shape) {
	const mesh = new Mesh(geometry, material);
	mesh.position.x = x;
	registerOpticalEntity(mesh, id);
	mesh.updateMatrixWorld(true);
	return mesh;
}
const surfaces = (...meshes: Mesh[]) => surfacesOf(participants(meshes))!;
const [white, red] = [new MeshStandardMaterial(), new MeshStandardMaterial({ color: 'red' })];
const table = new Map([
	[white.uuid, { rho: [0.8, 0.8, 0.8] as const }],
	[red.uuid, { rho: [0.8, 0, 0] as const }],
]) as never;

describe('surfaces of a World that is edited', () => {
	const then = surfaces(drawn('a', 0, white), drawn('b', 3, white));
	const path = [...then.keys()][0]!;

	it('are known again when other meshes draw them', () => {
		const now = surfaces(drawn('a', 0, white), drawn('b', 3, white));
		expect(sameSurfaces(then, now)).toBe(true);
		expect(changesOf(then, now, table)).toMatchObject({ moves: [] });
	});

	it('tell which of them moved and which were painted', () => {
		const now = surfaces(drawn('a', 0.5, red), drawn('b', 3, white));
		expect(sameSurfaces(then, now)).toBe(false);
		const changes = changesOf(then, now, table);
		if (typeof changes === 'string') throw new Error(changes);
		expect(changes.moves).toEqual([{ path, by: [0.5, 0, 0] }]);
		// The patches of the solve are named by what they were made of.
		expect(changes.reflectance.get(drawableKey(path, white.uuid))?.rho).toEqual([0.8, 0, 0]);
	});

	it('know glass by what it does to light, not by the material that shows it', () => {
		const glass = (key: string) => {
			const material = new MeshStandardMaterial();
			material.userData.biskiqOpticalSolid = { key };
			return drawn('orb', 1, material);
		};
		const clear = surfaces(glass('clear'));
		expect(changesOf(clear, surfaces(glass('clear')), table)).toMatchObject({ moves: [] });
		expect(changesOf(clear, surfaces(glass('amber')), table)).toBe('other-glass');
	});

	it('name the bodies that throw light: solids, and metal as polished as it was solved', () => {
		const glass = new MeshStandardMaterial();
		glass.userData.biskiqOpticalSolid = { key: 'clear' };
		const brass = new MeshStandardMaterial({ metalness: 1, roughness: 0.1 });
		const world = surfaces(drawn('orb', 1, glass), drawn('drum', 2, brass), drawn('wall', 4, white));
		const [orb, drum] = [...world.keys()];
		const changes = changesOf(world, surfaces(drawn('orb', 1.5, glass), drawn('drum', 2, brass), drawn('wall', 4, white)), table);
		if (typeof changes === 'string') throw new Error(changes);
		expect([...changes.casters].sort()).toEqual([orb, drum].sort());
		expect(changes.moves).toEqual([{ path: orb, by: [0.5, 0, 0] }]);
		expect(world.get(drum!)!.gloss[0]).toMatchObject({ metal: true, roughness: 0.1 });
	});

	it('are left to the solve when one is turned, of another shape or gone', () => {
		const turned = drawn('a', 0, white);
		turned.rotation.y = 0.1;
		turned.updateMatrixWorld(true);
		const other = drawn('b', 3, white);
		expect(changesOf(then, surfaces(turned, other), table)).toBe('turned-or-scaled');
		const wide = drawn('a', 0, white, new BoxGeometry(2, 1, 1));
		expect(changesOf(then, surfaces(wide, other), table)).toBe('other-surfaces');
		expect(changesOf(then, surfaces(other), table)).toBe('other-surfaces');
	});
});

describe('the packed geometry of a World where an object moved', () => {
	it('is that of the World packed anew', async () => {
		const world = async (x: number) => {
			const optical = opticalWorld([drawn('a', x, white), drawn('b', 3, white)]);
			await optical.install();
			return packScene(optical.scene);
		};
		const [then, now] = [await world(0), await world(0.75)];
		const at = then.entries.find(({ occurrence }) => occurrence.world.elements[12] === 0)!;
		const number = then.paths.indexOf(at.path);
		const words = movedEntries(then, (occurrence) => (occurrence === number ? [0.75, 0, 0] : undefined));
		const [a, b] = [words, now.geometry].map((w) => new Float32Array(w.buffer, w.byteOffset, words.length));
		for (const [k, v] of a!.entries()) {
			// References and flags are no numbers, and have to be the same bits.
			if (Object.is(words[k], now.geometry[k])) continue;
			expect(Math.abs(v - b![k]!)).toBeLessThan(1e-5);
		}
		expect(words).not.toEqual(then.geometry.slice(0, words.length));
	});
});
