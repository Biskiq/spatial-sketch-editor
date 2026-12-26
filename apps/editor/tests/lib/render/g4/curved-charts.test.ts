/** G4 · light on a curved surface lands on the patch it met, though the patch's chart is flat. */
import { Mesh, SphereGeometry } from 'three';
import { describe, expect, it } from 'vitest';
import { produceCaustic } from '$lib/render/g4/caustic-producer';
import { placeOnCurved } from '$lib/render/g4/curved-charts';
import { findCausticQBindingForHit } from '$lib/render/g4/q-receiver';
import { buildV1ReceiverGeometry } from '$lib/render/g4/receiver-v1-geometry';
import type { OpticalHit } from '$lib/render/optics/types';
import { ANALYTIC_CAUSTIC_FLUX, MIRROR_F45, mirrorScene, SUN_E } from './stage-6a-fixtures';

const RADIUS = 0.2;

/** A matte ball in the middle of what the mirror throws. */
async function withBall() {
	const fixture = await mirrorScene();
	const ball = new Mesh(new SphereGeometry(RADIUS, 32, 16), fixture.floor.material);
	ball.uuid = 'ball';
	// In the axes of the floor, whose z points up.
	ball.position.set(-0.5, 0, 0.5);
	fixture.floor.add(ball);
	await fixture.world.install();
	fixture.host.installed(fixture.world.take());
	const path = [...fixture.world.scene.occurrences.keys()].find((key) =>
		fixture.world.scene.occurrences.get(key)!.mesh.data.index!.length > 1000,
	)!;
	return { ...fixture, path };
}

describe('a curved receiver', () => {
	it('gets all the light that a mirror throws on it, and leaves the rest to the floor', async () => {
		const fixture = await withBall();
		await fixture.host.run(1, fixture.epoch(), fixture.d1Job());
		const outcome = await produceCaustic(
			fixture.world.scene,
			fixture.host,
			2,
			fixture.epoch(),
			fixture.causticJob({ replicates: 4, rootsPerReplicate: 8192 }),
			() => false,
		);
		if (outcome.status !== 'published') throw new Error(JSON.stringify(outcome).slice(0, 1000));
		const { field, mesh } = outcome.candidate;
		let [ball, floor] = [0, 0];
		for (const { cellId, isLeaf, occurrencePath, coveredAreaM2 } of mesh.cells) {
			if (!isLeaf) continue;
			const flux = field.cells[cellId]!.combinedValues[1]! * coveredAreaM2;
			if (occurrencePath === fixture.path) ball += flux;
			else floor += flux;
		}
		// The faces of the mesh lie a little within the ball.
		const met = SUN_E * MIRROR_F45 * Math.PI * RADIUS * RADIUS;
		expect(ball / met).toBeGreaterThan(0.94);
		expect(ball / met).toBeLessThan(1.03);
		expect((ball + floor) / ANALYTIC_CAUSTIC_FLUX).toBeGreaterThan(0.97);
		expect((ball + floor) / ANALYTIC_CAUSTIC_FLUX).toBeLessThan(1.03);
	});

	it('has a place in the patch that owns the face, wherever on a face it is met', async () => {
		const { world, path } = await withBall();
		const built = buildV1ReceiverGeometry({
			scene: world.scene,
			partitionGeneration: 'p',
			coverageRevision: 'c',
			contactRevision: 'c',
			patchSizeM: 0.5,
			cellSizeM: 0.125,
		});
		if (!built.ok) throw new Error(built.message);
		const own = built.patchBindings.filter((binding) => binding.path === path);
		expect(own.length).toBeGreaterThan(1);
		let points = 0;
		for (const binding of own) {
			const t = binding.triangles;
			for (let at = 0; at < t.length; at += 9)
				for (const [a, b] of [[1 / 3, 1 / 3], [0.1, 0.8], [0.02, 0.02]] as const) {
					const position = [0, 1, 2].map(
						(k) => (1 - a - b) * t[at + k]! + a * t[at + 3 + k]! + b * t[at + 6 + k]!,
					) as [number, number, number];
					const hit = {
						instancePath: path,
						side: binding.side === 0 ? 'front' : 'back',
						materialId: binding.material,
						position,
						normal: binding.frame.normal,
					} as unknown as OpticalHit;
					expect(findCausticQBindingForHit(built.patchBindings, hit)?.binding.patchKey).toBe(binding.patchKey);
					points++;
				}
		}
		expect(points).toBeGreaterThan(1000);
	});

	it('has none for a point off its surface', () => {
		const frame = { origin: [0, 0, 0], uAxis: [1, 0, 0], vAxis: [0, 1, 0], normal: [0, 0, 1] };
		const roof = [-1, 0, 0, 1, 0, 0, 0, 1, 0.1];
		expect(placeOnCurved(frame, roof, 0.1, [0, 0.5, 0.05])).toMatchObject({ distance: 0 });
		expect(placeOnCurved(frame, roof, 0.1, [0, 0.5, 0.2])).toBeNull();
		expect(placeOnCurved(frame, roof, 0.1, [3, 0.5, 0.05])).toBeNull();
	});
});
