import { BoxGeometry, Matrix4, type BufferGeometry, Mesh, MeshStandardMaterial, SphereGeometry, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { movedEntries, packScene } from '$lib/render/gpu-view/scene-pack';
import { sideBy, turnBy, wayBetween, wayBy } from '$lib/render/gpu-view/way';
import { changesOf, sameSurfaces, surfacesOf } from '$lib/render/live-light/surfaces';
import { drawableKey } from '$lib/render/live-light/kit';
import { registerOpticalEntity } from '$lib/render/optics/identity';
import { participants } from '$lib/render/skylight/participants';
import { opticalWorld } from '../diffuse/world';

const shape = new BoxGeometry(1, 1, 1);
/** What the World draws for one entity; made anew for every edit, as the Stage does. */
function drawn(id: string, x: number, material: MeshStandardMaterial, geometry: BufferGeometry = shape) {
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
		expect(changes.moves).toEqual([{ path, way: wayBy([0.5, 0, 0]) }]);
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
		expect(changes.moves).toEqual([{ path: orb, way: wayBy([0.5, 0, 0]) }]);
		expect(world.get(drum!)!.gloss[0]).toMatchObject({ metal: true, roughness: 0.1 });
	});

	it('are left to the solve when one is mirrored, flattened, of another shape or gone', () => {
		const scaled = (x: number) => {
			const mesh = drawn('a', 0, white);
			mesh.scale.x = x;
			mesh.updateMatrixWorld(true);
			return mesh;
		};
		const other = drawn('b', 3, white);
		expect(changesOf(then, surfaces(scaled(-1), other), table)).toBe('mirrored');
		expect(changesOf(then, surfaces(scaled(0), other), table)).toBe('flat');
		const wide = drawn('a', 0, white, new BoxGeometry(2, 1, 1));
		expect(changesOf(then, surfaces(wide, other), table)).toBe('other-surfaces');
		expect(changesOf(then, surfaces(other), table)).toBe('other-surfaces');
	});
});

/** Another place for the first object, turned and of another size. */
const placeOf = (x: number, turn: number, size: readonly [number, number, number]) => (mesh: Mesh) => {
	mesh.position.x = x;
	mesh.rotation.set(turn, 2 * turn, 0);
	mesh.scale.set(...size);
	mesh.updateMatrixWorld(true);
	return mesh;
};

describe('the way that an object went', () => {
	const from = placeOf(1, 0.4, [1, 2, 1])(drawn('a', 0, white)).matrixWorld;
	const to = placeOf(-2, -0.9, [2, 4, 2])(drawn('a', 0, white)).matrixWorld;

	it('leads from where it stood to where it stands, and back', () => {
		const way = wayBetween(from.elements, to.elements);
		if (way === null || typeof way === 'string') throw new Error('no way');
		const p = new Vector3(0.3, -0.2, 0.5);
		const [then, now] = [p.clone().applyMatrix4(from), p.clone().applyMatrix4(to)];
		const by = (rows: readonly number[]) => new Matrix4().fromArray([...rows, 0, 0, 0, 1]).transpose();
		expect(then.clone().applyMatrix4(by(way.to)).distanceTo(now)).toBeLessThan(1e-9);
		expect(now.clone().applyMatrix4(by(way.back)).distanceTo(then)).toBeLessThan(1e-9);
		expect(way.size).toBeCloseTo(2, 9);
		expect(Math.hypot(...turnBy(way.turn, [0, 3, 4]))).toBeCloseTo(5, 9);
		expect(wayBetween(from.elements, from.elements)).toBeNull();
	});

	it('keeps how sides face apart from how they grew', () => {
		const wide = wayBetween(new Matrix4().elements, new Matrix4().makeScale(3, 1, 1).elements);
		if (wide === null || typeof wide === 'string') throw new Error('no way');
		expect(wide.size).toBeNull();
		expect(sideBy(wide, [1, 0, 0])).toEqual({ normal: [1, 0, 0], area: 1 });
		expect(sideBy(wide, [0, 1, 0]).area).toBeCloseTo(3, 9);
		// A side that is askew faces elsewhere once the object is stretched, though it did not turn.
		const askew = [Math.SQRT1_2, Math.SQRT1_2, 0];
		expect(turnBy(wide.turn, askew)[0]).toBeCloseTo(Math.SQRT1_2, 9);
		expect(sideBy(wide, askew).normal[0]).toBeCloseTo(1 / Math.sqrt(10), 9);
	});
});

describe('the packed geometry of a World where an object moved', () => {
	const even = placeOf(0.75, 0.6, [1.5, 1.5, 1.5]);
	it.each([
		['moved', shape, placeOf(0.75, 0, [1, 1, 1])],
		['turned and scaled', shape, even],
		['stretched', shape, placeOf(0, 0.3, [1, 3, 0.5])],
		['a ball that grew', new SphereGeometry(0.5, 24, 16), even],
	])('is that of the World packed anew: %s', async (_, geometry, place) => {
		const world = async (put: (mesh: Mesh) => Mesh) => {
			const optical = opticalWorld([put(drawn('a', 0, white, geometry)), drawn('b', 3, white)]);
			await optical.install();
			const { scene } = optical;
			return { ...packScene(scene), scene };
		};
		const [then, now] = [await world((mesh) => mesh), await world(place)];
		const at = then.entries.find(({ occurrence }) => occurrence.world.elements[12] === 0)!;
		const number = then.paths.indexOf(at.path);
		const is = now.entries.find(({ path }) => path === at.path)!;
		const way = wayBetween(at.occurrence.world.elements, is.occurrence.world.elements);
		if (way === null || typeof way === 'string') throw new Error('no way');
		const all = movedEntries(then, (occurrence) => (occurrence === number ? way : undefined));
		// The boxes of what was turned are wider than they need be; what they hold is the same.
		const words = all.subarray(4 * then.at.entries);
		const [a, b] = [words, now.geometry.subarray(4 * then.at.entries)].map(
			(w) => new Float32Array(w.buffer, w.byteOffset, words.length)
		);
		for (const [k, v] of a!.entries()) {
			// References and flags are no numbers, and have to be the same bits.
			if (words[k] === now.geometry[4 * then.at.entries + k]) continue;
			expect(Math.abs(v - b![k]!)).toBeLessThan(1e-5);
		}
		expect(all).not.toEqual(then.geometry.slice(0, all.length));
	});
});
