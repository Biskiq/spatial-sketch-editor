import { BoxGeometry, Mesh, PlaneGeometry, SphereGeometry } from 'three';
import { describe, expect, it } from 'vitest';
import { occurrencePatches, occurrencePatchesCooperative } from '$lib/render/diffuse/patches';
import { solidOf, solidOfCooperative } from '$lib/render/diffuse/contact';
import { createSliceClock } from '$lib/render/optics/cooperative';
import { DoubleSide, lambert } from './fixtures';
import { opticalWorld } from './world';

// The cooperative receiver-geometry path (G4 WS5) and D1's synchronous patcher
// must produce identical patch keys: the caustic RHS binds D1 patches to V1
// receiver charts by key, so any drift refuses publication with
// `rhs-patch-binding-missing`.
function mesh(geometry: Mesh['geometry'], uuid: string, x: number) {
	const m = new Mesh(geometry, lambert(0.5, DoubleSide));
	m.uuid = uuid;
	m.position.set(x, 0.5, 0);
	return m;
}

describe('cooperative occurrence patches parity', () => {
	it('matches occurrencePatches exactly across small-chart clustering cases', async () => {
		const floor = mesh(new PlaneGeometry(4, 4), 'parity-floor', 0);
		floor.rotation.x = -Math.PI / 2;
		const roots = [
			floor,
			// Several single-patch charts below h²/4 → clustering applies.
			mesh(new BoxGeometry(0.1, 0.1, 0.1), 'parity-small-box', 6),
			// One small single-patch chart only → clustering must not apply.
			mesh(new BoxGeometry(0.6, 0.6, 0.05), 'parity-slab', 8),
			// Multi-patch charts with small remainders → never clustered.
			mesh(new BoxGeometry(0.6, 0.35, 0.3), 'parity-odd-box', 10),
			mesh(new SphereGeometry(0.2, 12, 8), 'parity-sphere', 12),
		];
		const world = opticalWorld(roots);
		await world.install();
		const occurrences = [...world.scene.occurrences.values()];
		expect(occurrences.length).toBe(roots.length);
		let clustered = 0;
		for (const h of [0.25, 0.125]) {
			for (const occurrence of occurrences) {
				const sync = occurrencePatches(occurrence, h);
				const coop = await occurrencePatchesCooperative(
					occurrence,
					h,
					createSliceClock({ softBudgetMs: 0.5 }),
				);
				expect(coop).not.toBeNull();
				expect(coop!.patches.map((p) => p.key)).toEqual(sync.patches.map((p) => p.key));
				expect(coop!.patches).toEqual(sync.patches);
				expect([...coop!.lookup]).toEqual([...sync.lookup]);
				expect(coop!.signature).toBe(sync.signature);
				expect(coop!.closed).toBe(sync.closed);
				expect(coop!.solid).toEqual(sync.solid);
				if (sync.solid) {
					const solid = await solidOfCooperative(
						sync.path,
						sync.solid,
						createSliceClock({ softBudgetMs: 0.5 }),
					);
					expect(solid).toEqual(solidOf(sync.path, sync.solid));
				}
				clustered += sync.patches.filter((p) => p.key.includes('+')).length;
			}
		}
		// The fixture must actually exercise cross-chart clustering.
		expect(clustered).toBeGreaterThan(0);
	});
});
