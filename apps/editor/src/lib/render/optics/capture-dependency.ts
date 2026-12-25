import type { Occurrence, OpticalAperture, OpticalMaterial } from './types';

export async function digest(array: Uint8Array<ArrayBuffer>) {
	return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', array)), (byte) =>
		byte.toString(16).padStart(2, '0'),
	).join('');
}

const planeDigests = new WeakMap<Uint8Array, Promise<string>>();

function digestPlane(pixels: Uint8Array): Promise<string> {
	let cached = planeDigests.get(pixels);
	if (cached === undefined) {
		cached = digest(new Uint8Array(pixels));
		planeDigests.set(pixels, cached);
	}
	return cached;
}

type CoveragePlane = NonNullable<NonNullable<OpticalMaterial['coverage']>['map']>;

async function stableCoveragePlane(plane: CoveragePlane) {
	return {
		width: plane.width,
		height: plane.height,
		channel: plane.channel,
		matrix: plane.matrix,
		wrapS: plane.wrapS,
		wrapT: plane.wrapT,
		flipY: plane.flipY,
		nearest: plane.nearest,
		pixels: await digestPlane(plane.pixels),
	};
}

/**
 * Stable content identity of one resolved optical material. Runtime UUIDs and
 * texture resource keys never enter: equal optical content (side, interface,
 * cutoff/opacity/vertex coverage and decoded coverage pixels) yields one key,
 * and any alpha-cutout or transmission change yields another.
 */
async function stableMaterialContent(material: OpticalMaterial): Promise<string> {
	const coverage = material.coverage;
	const content = {
		side: material.side,
		blockBothSides: material.blockBothSides === true,
		surface: material.surface,
		coverage:
			coverage === null
				? null
				: {
						cutoff: coverage.cutoff,
						opacity: coverage.opacity,
						vertex: coverage.vertex,
						map: coverage.map === null ? null : await stableCoveragePlane(coverage.map),
						alpha: coverage.alpha === null ? null : await stableCoveragePlane(coverage.alpha),
					},
	};
	return digest(new TextEncoder().encode(JSON.stringify(content)));
}

/**
 * Stable SHA-256 of the accepted optical structure. It binds complete material
 * content and apertures, so a same-geometry cutout or transmission edit cannot
 * reuse a stale probe, while equivalent rebuilds keep one identity. Solved light
 * refers to surfaces by path, so two objects that change names are another structure,
 * and so is a drawable that could not be captured.
 */
export async function captureDependency(
	occurrences: readonly Occurrence[],
	materials: Iterable<OpticalMaterial>,
	apertures: readonly OpticalAperture[],
	unqualified: readonly string[],
): Promise<string> {
	const stableMaterial = new Map<string, string>();
	await Promise.all(
		[...materials].map(async (material) => {
			stableMaterial.set(material.id, await stableMaterialContent(material));
		}),
	);
	const stable = occurrences.map((entry) =>
		JSON.stringify([
			entry.path,
			entry.identity,
			entry.mesh,
			entry.materials.map((id) => (id === null ? null : (stableMaterial.get(id) ?? id))),
			entry.localRoles,
			entry.repeat ?? null,
			entry.world.map((value) => Math.round(value * 1e6) / 1e6),
		]),
	);
	stable.push(JSON.stringify(['apertures', apertures]));
	stable.push(JSON.stringify(['unqualified', [...new Set(unqualified)].sort()]));
	return digest(new TextEncoder().encode(stable.sort().join('\n')));
}
