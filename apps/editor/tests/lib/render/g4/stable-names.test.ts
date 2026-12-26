/**
 * WS10 · an edit leaves everything it does not touch its name. Paths are seeded by names and results
 * are stored under them, so an exact repair depends on it.
 */
import { BoxGeometry, CanvasTexture, DoubleSide, Mesh, PlaneGeometry } from 'three';
import { describe, expect, it } from 'vitest';
import { createProducerLaunchGuide, producerCasterBoxes } from '$lib/render/g4/caustic-producer';
import { buildV1ReceiverGeometry } from '$lib/render/g4/receiver-v1-geometry';
import { nameDrawable } from '$lib/render/optics/drawable-id';
import { createThinPaneMaterial } from '$lib/render/resources/thin-pane-material';
import { lambert } from '../diffuse/fixtures';
import { opticalWorld } from '../diffuse/world';
import { mirrorScene } from './stage-6a-fixtures';

function room() {
	const floor = new Mesh(new PlaneGeometry(4, 4), lambert(0.5, DoubleSide));
	floor.rotation.x = -Math.PI / 2;
	const plinth = new Mesh(new BoxGeometry(0.5, 0.5, 0.5), lambert(0.4));
	plinth.position.set(-1.2, 0.25, 0.3);
	const bench = new Mesh(new BoxGeometry(0.6, 0.4, 0.4), lambert(0.3));
	bench.position.set(0.8, 0.2, 0.2);
	return { floor, plinth, bench, world: opticalWorld([bench, floor, plinth]) };
}

function cellsOf(world: ReturnType<typeof opticalWorld>) {
	const built = buildV1ReceiverGeometry({
		scene: world.scene,
		partitionGeneration: 'p',
		coverageRevision: 'c',
		contactRevision: 'c',
		patchSizeM: 0.5,
		cellSizeM: 0.125,
	});
	if (!built.ok) throw new Error(built.message);
	return new Map(
		built.mesh.cells.map((cell) => [cell.cellId, JSON.stringify([cell.occurrencePath, cell.side, cell.bounds, cell.coveredAreaM2.toPrecision(9)])]),
	);
}

describe('names after an edit', () => {
	it('stay with every cell that is where it was', async () => {
		const { world, bench } = room();
		await world.install();
		const before = cellsOf(world);
		bench.position.x += 0.5;
		await world.install();
		const after = cellsOf(world);
		// No name means one place before and another place after.
		for (const [id, place] of after) if (before.has(id)) expect(before.get(id)).toBe(place);
		const places = new Map([...after].map(([id, place]) => [place, id]));
		const stayed = [...before].filter(([, place]) => places.has(place));
		expect(stayed.length).toBeGreaterThan(0.8 * before.size);
		for (const [id, place] of stayed) expect(places.get(place)).toBe(id);
	});

	it('stay with a surface that is drawn anew with another reflection, and is not reported as changed', async () => {
		const { world, plinth, bench } = room();
		await world.install();
		world.take();
		const twin = lambert(0.4);
		twin.map = new CanvasTexture(null as never);
		nameDrawable(twin, plinth.material.uuid);
		plinth.material = twin;
		bench.position.x += 0.5;
		const { bounds } = await world.install();
		expect(bounds.map(({ path }) => path)).toEqual([expect.stringContaining('d1-fixture:0')]);
	});
});

describe('the box of a flat mirror', () => {
	it('has no thickness, whatever rounding its turn left', async () => {
		const { world } = await mirrorScene();
		const [mirror] = [...world.scene.occurrences.values()].filter(
			({ bounds }) => bounds.max.x - bounds.min.x < 1e-9,
		);
		expect(mirror!.bounds.max.x - mirror!.bounds.min.x).toBeGreaterThan(0);
		const path = mirror!.record.path;
		const boxes = producerCasterBoxes(world.scene, [
			{ kind: 'dielectric', caster: 'mirror', occurrencePath: path, admitted: true, revision: '', materials: [], reason: null },
		]);
		expect(boxes).toHaveLength(1);
		expect(boxes[0]!.max[0]).toBe(boxes[0]!.min[0]);
	});
});

describe('the box of a pane', () => {
	it('is as deep as its opening for light from outside, and never reaches past the scene', async () => {
		const wall = new Mesh(new BoxGeometry(4, 3, 0.2), lambert(0.8));
		const pane = new Mesh(new PlaneGeometry(1, 1), createThinPaneMaterial({ colour: '#ffffff', roughness: 0 }).material);
		pane.position.set(0, 0, 0.05);
		const world = opticalWorld([wall, pane]);
		await world.install();
		const [path] = [...world.scene.occurrences].find(([, { materials }]) =>
			materials.some((material) => material?.surface.kind === 'thin-sheet'),
		)!;
		const guide = (openingsWithin?: { min: [number, number, number]; max: [number, number, number] }) =>
			createProducerLaunchGuide({
				scene: world.scene,
				admission: [
					{ kind: 'dielectric', caster: 'pane', occurrencePath: path, admitted: true, revision: '', materials: [], reason: null },
				],
				supportKey: 'k',
				...(openingsWithin ? { openingsWithin } : {}),
			})!.boxes[0]!;
		expect(guide().max[2] - guide().min[2]).toBe(0);
		const deep = guide({ min: [-2, -1.5, -0.1], max: [2, 1.5, 0.1] });
		expect(deep.min[2]).toBeCloseTo(-0.1, 9);
		expect(deep.max[2]).toBeCloseTo(0.1, 9);
		expect([deep.min[0], deep.max[0], deep.min[1], deep.max[1]]).toEqual([
			guide().min[0], guide().max[0], guide().min[1], guide().max[1],
		]);
	});
});
