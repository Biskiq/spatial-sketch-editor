/**
 * Node harness: Three roots → V1 capture → OpticalScene, with the accepted bounds
 * changes accumulated for the D1 engine and a reflectance table read from the
 * drawn materials (linear colour of Lambert/standard materials).
 */
import { Color, Mesh, type Material, type Object3D } from 'three';
import { createOpticalCapture, type CaptureLease } from '$lib/render/optics/capture';
import { opticalIdentityOf, registerOpticalEntity } from '$lib/render/optics/identity';
import { OpticalScene } from '$lib/render/optics/scene';
import type { OccurrenceBoundsChange, OpticalMaterial } from '$lib/render/optics/types';
import type { Rgb } from '$lib/render/diffuse/types';

/** `allowUnqualified`: install a World V1 marks unqualified (every query then reports uncertainty). */
export function opticalWorld(roots: Object3D[], { allowUnqualified = false } = {}) {
	// A stable identity, as authored World objects carry. Without one, capture keys
	// meshes by their random UUID, so patch keys and every ray stream reseed per run.
	roots.forEach((root, i) => {
		if (!opticalIdentityOf(root)) registerOpticalEntity(root, `d1-fixture:${i}`);
	});
	const read = createOpticalCapture();
	const scene = new OpticalScene();
	let lease: CaptureLease | null = null;
	let acceptance = 0;
	let pending: OccurrenceBoundsChange[] = [];
	const materials = new Map<string, OpticalMaterial>();
	return {
		scene,
		async install() {
			for (const root of roots) root.updateMatrixWorld(true);
			const prepared = await read(roots, { project: 'd1', source: acceptance, assets: 0, acceptance: acceptance++ }, lease);
			const result = scene.install(prepared.update);
			if (result.status !== 'installed') throw new Error(JSON.stringify(result));
			if (prepared.update.unqualified.length && !allowUnqualified) throw new Error('unqualified ' + prepared.update.unqualified.join());
			lease = prepared.lease;
			for (const m of prepared.update.materials) materials.set(m.id, m);
			pending.push(...result.bounds);
			return result;
		},
		/** Changes accepted since the last call (what a host hands the engine). */
		take() {
			const out = pending;
			pending = [];
			return out;
		},
		/** Reflectance by optical material id from the live Three materials. */
		reflectance(override?: (material: Material) => Rgb | undefined) {
			const byUuid = new Map<string, Material>();
			for (const root of roots)
				root.traverse((o) => {
					if (!(o instanceof Mesh)) return;
					for (const m of Array.isArray(o.material) ? o.material : [o.material]) byUuid.set(m.uuid, m);
				});
			const table = new Map<string, { rho: Rgb }>();
			for (const [id, m] of materials) {
				const material = byUuid.get(m.drawableId ?? '');
				if (!material) continue;
				const color = (material as Material & { color?: Color }).color ?? new Color(1, 1, 1);
				table.set(id, { rho: override?.(material) ?? [color.r, color.g, color.b] });
			}
			return table;
		},
	};
}
