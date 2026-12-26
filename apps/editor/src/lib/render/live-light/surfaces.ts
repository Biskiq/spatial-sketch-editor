/** Surfaces of a World as the live light tells them apart: which stand elsewhere, which are painted. */
import type { Mesh } from 'three';
import type { Vec3 } from '../atmosphere/types';
import type { Rgb } from '../diffuse/types';
import { drawableIdOf } from '../optics/drawable-id';
import { occurrencePath } from '../optics/capture';
import {
	formKey,
	uncertainCoverage,
	type participants,
	type SourceMaterial,
} from '../skylight/participants';
import { drawableKey } from './kit';
import type { LiveMove } from './engine';

type Entries = ReturnType<typeof participants>;
type Reflectance = ReadonlyMap<string, { readonly rho: Rgb }>;

export type Surface = {
	readonly mesh: Mesh;
	readonly path: string;
	/** Shape, sides and holes; not where it stands or what it is made of. */
	readonly form: string;
	readonly matrix: readonly number[];
	readonly drawables: readonly string[];
	/**
	 * What light that goes through it meets, slot by slot, and '' where none does. It is named by
	 * its values, since the World makes a material anew, or shows another for it, without a change.
	 */
	readonly through: readonly string[];
	readonly repeats: boolean;
};
export type Surfaces = ReadonlyMap<string, Surface>;

function throughOf(material: SourceMaterial): string {
	const { biskiqOpticalSolid: solid, biskiqOpticalPane: pane } = material.userData;
	if (solid) return `solid ${solid.key}`;
	if (pane) return `pane ${pane.colour} ${pane.roughness}`;
	return uncertainCoverage(material) ? drawableIdOf(material) : '';
}

/** The surfaces of a World by occurrence, or `null` when two have one name. */
export function surfacesOf(entries: Entries): Surfaces | null {
	const surfaces = new Map<string, Surface>();
	for (const entry of entries) {
		const { mesh, source } = entry;
		const { path } = occurrencePath(mesh);
		if (surfaces.has(path)) return null;
		surfaces.set(path, {
			mesh,
			path,
			form: formKey(entry),
			matrix: mesh.matrixWorld.toArray(),
			drawables: source.map(drawableIdOf),
			through: source.map(throughOf),
			repeats: 'isInstancedMesh' in mesh,
		});
	}
	return surfaces;
}

/** Farther from each other than this, two places are two, metres. */
const NEAR = 1e-7;

export type Changes = {
	readonly moves: readonly LiveMove[];
	/** What the solved surfaces reflect now, by their `drawableKey` then. */
	readonly reflectance: Reflectance;
};

/** What became of the surfaces that were solved, or why only a solve can tell their light. */
export function changesOf(then: Surfaces, now: Surfaces, table: Reflectance): Changes | string {
	if (then.size !== now.size) return 'other-surfaces';
	const moves: LiveMove[] = [];
	const reflectance = new Map<string, { readonly rho: Rgb }>();
	for (const [path, was] of then) {
		const is = now.get(path);
		if (!is || is.form !== was.form) return 'other-surfaces';
		if (is.through.join() !== was.through.join()) return 'other-glass';
		for (const [slot, drawable] of was.drawables.entries()) {
			const entry = table.get(is.drawables[slot]!);
			if (entry) reflectance.set(drawableKey(path, drawable), entry);
		}
		const way = (k: number) => is.matrix[k]! - was.matrix[k]!;
		const by: Vec3 = [way(12), way(13), way(14)];
		if (is.matrix.some((v, k) => (k < 12 || k === 15) && Math.abs(v - was.matrix[k]!) > NEAR))
			return 'turned-or-scaled';
		if (Math.hypot(...by) <= NEAR) continue;
		if (is.repeats) return 'moved-repeats';
		moves.push({ path, by });
	}
	return { moves, reflectance };
}

/** Whether nothing about the surfaces differs, nor how they are made. */
export const sameSurfaces = (a: Surfaces, b: Surfaces): boolean =>
	a.size === b.size &&
	[...a].every(([path, was]) => {
		const is = b.get(path);
		return (
			is !== undefined &&
			is.form === was.form &&
			is.drawables.join() === was.drawables.join() &&
			is.through.join() === was.through.join() &&
			is.matrix.every((v, k) => Math.abs(v - was.matrix[k]!) <= NEAR)
		);
	});
