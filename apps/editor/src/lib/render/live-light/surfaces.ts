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

/** How a surface mirrors: metal by its colour, anything else by the thin coat that it has. */
export type Gloss = { readonly f0: Rgb; readonly roughness: number; readonly metal: boolean };
/** Metal rougher than this spreads light as matte surfaces do. */
const SMOOTH = 0.5;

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
	/** How it mirrors, slot by slot, where it is of metal that is even and smooth enough to focus. */
	readonly gloss: readonly (Gloss | null)[];
	readonly repeats: boolean;
};
export type Surfaces = ReadonlyMap<string, Surface>;

function glossOf(material: SourceMaterial): Gloss | null {
	const { color, metalness, roughness, map, roughnessMap, metalnessMap, normalMap } = material;
	if (typeof roughness !== 'number' || (metalness !== 0 && metalness !== 1)) return null;
	if (metalness === 0) {
		const { ior = 1.5, specularIntensity = 1 } = material as { ior?: number } & typeof material & {
				specularIntensity?: number;
			};
		const f0 = ((ior - 1) / (ior + 1)) ** 2 * specularIntensity;
		return { f0: [f0, f0, f0], roughness, metal: false };
	}
	if (roughness > SMOOTH || material.colorNode) return null;
	if (map || roughnessMap || metalnessMap || normalMap) return null;
	return { f0: [color.r, color.g, color.b], roughness, metal: true };
}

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
			gloss: source.map(glossOf),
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
	/** Bodies that focus light, by path: those of glass, and those of metal that is what it was. */
	readonly casters: readonly string[];
};

/** What became of the surfaces that were solved, or why only a solve can tell their light. */
export function changesOf(then: Surfaces, now: Surfaces, table: Reflectance): Changes | string {
	if (then.size !== now.size) return 'other-surfaces';
	const moves: LiveMove[] = [];
	const reflectance = new Map<string, { readonly rho: Rgb }>();
	const casters: string[] = [];
	for (const [path, was] of then) {
		const is = now.get(path);
		if (!is || is.form !== was.form) return 'other-surfaces';
		if (is.through.join() !== was.through.join()) return 'other-glass';
		for (const [slot, drawable] of was.drawables.entries()) {
			const entry = table.get(is.drawables[slot]!);
			if (entry) reflectance.set(drawableKey(path, drawable), entry);
		}
		const same = JSON.stringify(is.gloss) === JSON.stringify(was.gloss);
		const throws = (v: string) =>
			v.startsWith('solid') || (v.startsWith('pane') && !v.endsWith(' 0'));
		if (is.through.some(throws) || (same && is.gloss.some((own) => own?.metal))) casters.push(path);
		const way = (k: number) => is.matrix[k]! - was.matrix[k]!;
		const by: Vec3 = [way(12), way(13), way(14)];
		if (is.matrix.some((v, k) => (k < 12 || k === 15) && Math.abs(v - was.matrix[k]!) > NEAR))
			return 'turned-or-scaled';
		if (Math.hypot(...by) <= NEAR) continue;
		if (is.repeats) return 'moved-repeats';
		moves.push({ path, by });
	}
	return { moves, reflectance, casters };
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
