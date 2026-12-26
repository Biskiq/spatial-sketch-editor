import { describe, expect, it } from 'vitest';
import { DirectionalLight, Mesh, MeshBasicMaterial, PlaneGeometry, Scene } from 'three';
import { createGlassShade } from '$lib/render/skylight/glass-shade';

function thing(mark: string | null, castShadow: boolean) {
	const material = new MeshBasicMaterial();
	if (mark) material.userData[mark] = { colour: '#fff', roughness: 0 };
	return Object.assign(new Mesh(new PlaneGeometry(), material), { castShadow });
}

describe('the shadow of glass', () => {
	it('stops the light of the renderer only while the light that went through is shown', () => {
		const pane = thing('biskiqOpticalPane', false);
		const block = thing('biskiqOpticalSolid', false);
		const orb = thing('biskiqOpticalSolid', true);
		const sheer = thing(null, false);
		const sun = Object.assign(new DirectionalLight(), { castShadow: true });
		const scene = new Scene().add(pane, block, orb, sheer, sun);
		const casts = () => [pane, block, orb, sheer].map(({ castShadow }) => castShadow);
		const redrawn = () => {
			const { needsUpdate } = sun.shadow;
			sun.shadow.needsUpdate = false;
			return needsUpdate;
		};
		const shade = createGlassShade();
		redrawn();

		shade.update(scene, false);
		expect([casts(), redrawn()]).toEqual([[false, false, true, false], false]);
		shade.update(scene, true);
		expect([casts(), redrawn()]).toEqual([[true, true, true, false], true]);
		shade.update(scene, true);
		expect(redrawn()).toBe(false);

		// Glass that arrives meanwhile casts one too; that which leaves is as its author made it.
		const other = thing('biskiqOpticalPane', false);
		scene.add(other);
		scene.remove(block);
		shade.update(scene, true);
		expect([other.castShadow, block.castShadow, redrawn()]).toEqual([true, false, true]);

		shade.update(scene, false);
		expect([...casts(), other.castShadow, redrawn()]).toEqual([false, false, true, false, false, true]);
	});
});
