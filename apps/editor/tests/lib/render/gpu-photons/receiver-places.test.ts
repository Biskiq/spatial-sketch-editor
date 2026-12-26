/** G4 · the table in which the GPU finds the cell that a photon lands on, and how that cell reflects. */
import { describe, expect, it } from 'vitest';
import { buildV1ReceiverGeometry } from '$lib/render/g4/receiver-v1-geometry';
import { packReceiverPlacesSteps } from '$lib/render/gpu-photons/receiver-places';
import { packScene } from '$lib/render/gpu-view/scene-pack';
import { mirrorScene } from '../g4/stage-6a-fixtures';

describe('the places of receivers', () => {
	it('name the response of each cell by the material of its surface, not by the one it is drawn with', async () => {
		const { world } = await mirrorScene();
		const built = buildV1ReceiverGeometry({
			scene: world.scene,
			partitionGeneration: 'p',
			coverageRevision: 'c',
			contactRevision: 'c',
			patchSizeM: 0.5,
			cellSizeM: 0.125,
		});
		if (!built.ok) throw new Error(built.message);
		const materials = [...world.scene.occurrences.values()].flatMap((o) => o.materials);
		expect(materials.length).toBeGreaterThan(1);
		for (const material of materials) expect(material!.id).not.toBe(material!.drawableId);
		const rowOf = new Map(materials.map((material, n) => [material!.id, 100 + n]));
		const steps = packReceiverPlacesSteps({
			scene: packScene(world.scene),
			mesh: built.mesh,
			bindings: built.patchBindings,
			leafPatchKeys: built.leafPatchKeys,
			uMatRowByMaterial: rowOf,
		});
		let step = steps.next();
		while (!step.done) step = steps.next();
		const places = step.value!;
		const materialOf = new Map(built.patchBindings.map((b) => [b.patchKey, b.material]));
		expect(places.leafCount).toBeGreaterThan(10);
		places.leafIds.forEach((id, leaf) => {
			const row = places.table[4 * (places.leafMetaRow + 2 * leaf + 1)];
			expect(row).toBe(rowOf.get(materialOf.get(built.leafPatchKeys[id]!)!));
		});
	});
});
