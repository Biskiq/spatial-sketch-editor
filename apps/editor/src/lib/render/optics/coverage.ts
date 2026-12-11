import { createCoverageReader, MAX_COVERAGE_PIXELS } from '../skylight/surface-coverage';
import type { OpticalMaterial } from './types';

export type CoveragePlanes = ReadonlyMap<string, Uint8Array>;

/** A byte per decoded component, shared by all sampler views of the same source revision. */
export const MAX_OPTICAL_COVERAGE_BYTES = MAX_COVERAGE_PIXELS;

export function captureCoverage(previous?: CoveragePlanes) {
	const retained = new Map<string, Uint8Array>();
	let bytes = 0;
	const read = createCoverageReader(
		'optical-level-zero',
		({ texture, component, width, height }, decode) => {
			const { source, format, type } = texture;
			const resourceKey = JSON.stringify([
				source.uuid,
				source.version,
				format,
				type,
				component,
				width,
				height,
			]);
			const pixels = retained.get(resourceKey) ?? previous?.get(resourceKey) ?? decode();
			return pixels ? { resourceKey, pixels } : null;
		},
	);

	return {
		read,
		retained,
		keep(coverage: OpticalMaterial['coverage']) {
			for (const plane of [coverage?.map, coverage?.alpha]) {
				if (!plane?.resourceKey || retained.has(plane.resourceKey)) continue;
				bytes += plane.pixels.byteLength;
				if (bytes > MAX_OPTICAL_COVERAGE_BYTES) throw new Error('optical-coverage-budget');
				retained.set(plane.resourceKey, plane.pixels);
			}
		},
	};
}

/** Recover the pixel table from the prior lease; only current material bindings retain it. */
export function residentCoveragePlanes(materials: Iterable<OpticalMaterial>) {
	const planes = new Map<string, Uint8Array>();
	for (const { coverage } of materials) {
		for (const plane of [coverage?.map, coverage?.alpha]) {
			if (plane?.resourceKey) planes.set(plane.resourceKey, plane.pixels);
		}
	}
	return planes;
}

/** Rejoin a shared plane after structured clone has copied a material delta. */
export function internCoverage(
	material: OpticalMaterial,
	planes: Map<string, Uint8Array>,
): OpticalMaterial {
	const { coverage } = material;
	if (!coverage) return material;
	const intern = (plane: typeof coverage.map) => {
		if (!plane?.resourceKey) return plane;
		const pixels = planes.get(plane.resourceKey);
		if (!pixels) {
			planes.set(plane.resourceKey, plane.pixels);
			return plane;
		}
		if (pixels === plane.pixels) return plane;
		if (pixels.byteLength !== plane.pixels.byteLength) throw new Error('invalid-coverage-plane');
		return { ...plane, pixels };
	};
	return {
		...material,
		coverage: { ...coverage, map: intern(coverage.map), alpha: intern(coverage.alpha) },
	};
}

export function coverageByteLength(materials: Iterable<OpticalMaterial>) {
	const planes = new Set<Uint8Array>();
	for (const { coverage } of materials) {
		if (coverage?.map) planes.add(coverage.map.pixels);
		if (coverage?.alpha) planes.add(coverage.alpha.pixels);
	}
	let bytes = 0;
	for (const plane of planes) bytes += plane.byteLength;
	return bytes;
}
