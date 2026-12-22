import type { Vec3 } from '../atmosphere/types';
import type { OpticalAperture } from '../optics/types';
import type { RayRow } from './exchange';
import { rayBeer } from '../weather/bounds';
import { chordWeight } from './exchange';
import { ESCAPE, type Rgb } from './types';
import { cellIndex, cellsOf, finalizeEntry, portalCrossing } from './portal-geometry';
import {
	PORTAL_DIRECTIONS,
	apertureKey,
	contentKey,
	portalDirectionBin,
	tableKey,
} from './portal-key';
import type {
	CrossingSources,
	PortalCrossing,
	PortalEntry,
	PortalHit,
	PortalResolution,
	PortalTable,
} from './portal-types';

function tableByteCounts(portals: readonly PortalEntry[]) {
	let typedBytes = 0;
	for (const portal of portals)
		typedBytes +=
			portal.lookup.byteLength +
			portal.measured[0].byteLength +
			portal.measured[1].byteLength +
			portal.samples[0].byteLength +
			portal.samples[1].byteLength +
			portal.probability[0].byteLength +
			portal.probability[1].byteLength +
			portal.cdf[0].byteLength +
			portal.cdf[1].byteLength;
	const overhead = portals.reduce((sum, portal) => sum + portal.cells.length * 64, 0);
	return { typedBytes, bytes: typedBytes + overhead };
}

export function emptyTable(
	apertures: readonly OpticalAperture[],
	resolution: PortalResolution,
): PortalTable {
	const portals: PortalEntry[] = [];
	for (const aperture of apertures) {
		const { cells, lookup, columns, rows } = cellsOf(aperture, resolution);
		if (cells.length === 0) continue;
		let area = 0;
		for (const cell of cells) area += cell.area;
		portals.push(
			finalizeEntry({
				id: aperture.id,
				center: aperture.center,
				tangent: aperture.tangent,
				normal: aperture.normal,
				width: aperture.width,
				height: aperture.height,
				profile: aperture.profile,
				columns,
				rows,
				lookup,
				cells,
				measured: [
					new Float64Array(cells.length * PORTAL_DIRECTIONS),
					new Float64Array(cells.length * PORTAL_DIRECTIONS),
				],
				samples: [
					new Uint32Array(cells.length * PORTAL_DIRECTIONS),
					new Uint32Array(cells.length * PORTAL_DIRECTIONS),
				],
				area,
			}),
		);
	}
	const geometry = apertureKey(apertures);
	const key = tableKey(geometry, 'area', resolution, portals);
	const { typedBytes, bytes } = tableByteCounts(portals);
	return {
		geometry,
		key,
		content: '',
		typedBytes,
		canonicalCharacters: geometry.length + key.length,
		mode: 'area',
		resolution,
		portals,
		crossings: 0,
		zeroCells: portals.reduce((sum, portal) => sum + portal.cells.length * 2, 0),
		bytes,
		milliseconds: 0,
	};
}

function applyCrossings(
	table: PortalTable,
	crossings: readonly PortalCrossing[],
	mode: 'area' | 'histogram',
): PortalTable {
	const sums = table.portals.map(
		(entry) =>
			[
				new Float64Array(entry.cells.length * PORTAL_DIRECTIONS),
				new Float64Array(entry.cells.length * PORTAL_DIRECTIONS),
			] as [Float64Array, Float64Array],
	);
	const counts = table.portals.map(
		(entry) =>
			[
				new Uint32Array(entry.cells.length * PORTAL_DIRECTIONS),
				new Uint32Array(entry.cells.length * PORTAL_DIRECTIONS),
			] as [Uint32Array, Uint32Array],
	);
	for (const crossing of crossings) {
		const entry = table.portals[crossing.portal];
		if (!entry) continue;
		const cell = cellIndex(entry, crossing.u, crossing.v);
		if (cell < 0) continue;
		const direction: Vec3 = [
			-crossing.direction[0],
			-crossing.direction[1],
			-crossing.direction[2],
		];
		const bin = portalDirectionBin(entry, crossing.side, direction);
		if (bin < 0) continue;
		const at = cell * PORTAL_DIRECTIONS + bin;
		sums[crossing.portal]![crossing.side][at] += crossing.weight;
		counts[crossing.portal]![crossing.side][at] += 1;
	}
	const portals = table.portals.map((entry, index) =>
		finalizeEntry({
			...entry,
			measured: sums[index]!,
			samples: counts[index]!,
		}),
	);
	let zeroCells = 0;
	for (const entry of portals)
		for (const side of [0, 1] as const)
			for (let cell = 0; cell < entry.cells.length; cell++) {
				let measured = 0;
				for (let bin = 0; bin < PORTAL_DIRECTIONS; bin++)
					measured += entry.measured[side][cell * PORTAL_DIRECTIONS + bin]!;
				if (measured === 0) zeroCells++;
			}
	const content = contentKey(portals);
	const key = tableKey(table.geometry, mode, table.resolution, portals);
	const { typedBytes, bytes } = tableByteCounts(portals);
	return {
		...table,
		key,
		content,
		typedBytes,
		canonicalCharacters: table.geometry.length + key.length + content.length,
		mode,
		portals,
		crossings: crossings.length,
		zeroCells,
		bytes,
	};
}

function firstCrossing(table: PortalTable, origin: Vec3, direction: Vec3, limit: number) {
	let best: { entry: PortalEntry; portal: number; hit: PortalHit } | null = null;
	for (let i = 0; i < table.portals.length; i++) {
		const entry = table.portals[i]!;
		const hit = portalCrossing(entry, origin, direction);
		if (!hit || hit.t >= limit) continue;
		if (!best || hit.t < best.hit.t) best = { entry, portal: i, hit };
	}
	return best;
}

const luminance = (c: Rgb) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

/**
 * The first-crossing histogram of one batch. Every retained exchange and
 * receiver ray is tested once; its *first* opening (nearest the origin, before
 * the first surface hit) is recorded with the ray's own contribution and its
 * incoming direction. A ray whose first opening is behind a surface records
 * nothing. Rays that hit a wall instead of the opening are not proposals, but
 * their exchange contribution is retained and counted normally.
 */
export function collectCrossings(
	table: PortalTable,
	rows: readonly RayRow[],
	receivers: readonly RayRow[],
	sources: CrossingSources,
) {
	const crossings: PortalCrossing[] = [];
	const scan = (row: RayRow) => {
		for (let k = 0; k < row.cast; k++) {
			const target = row.target[k]!;
			if (target !== ESCAPE && target < 0) continue;
			const origin: Vec3 = [row.origin[k * 3]!, row.origin[k * 3 + 1]!, row.origin[k * 3 + 2]!];
			const direction: Vec3 = [
				row.direction[k * 3]!,
				row.direction[k * 3 + 1]!,
				row.direction[k * 3 + 2]!,
			];
			const limit = Number.isFinite(row.distance[k]!) ? row.distance[k]! : 1e4;
			const found = firstCrossing(table, origin, direction, limit * (1 - 1e-6));
			if (!found) continue;
			if (cellIndex(found.entry, found.hit.u, found.hit.v) < 0) continue;
			const weight = row.weight[k]! * chordWeight(row, k) * rayBeer(sources.fog, row, k);
			const contribution =
				target === ESCAPE
					? Math.PI * luminance(sources.radiance(direction, origin))
					: luminance([
							sources.x[target * 3]!,
							sources.x[target * 3 + 1]!,
							sources.x[target * 3 + 2]!,
						] as Rgb);
			const value = weight * contribution;
			if (!Number.isFinite(value) || value <= 0) continue;
			crossings.push({
				portal: found.portal,
				side: found.hit.side,
				u: found.hit.u,
				v: found.hit.v,
				direction,
				weight: value,
			});
		}
	};
	for (const row of rows) scan(row);
	for (const row of receivers) scan(row);
	return crossings;
}

/**
 * Build the next batch's table from this batch's retained rays. `auto` builds
 * the fine grid on a deterministic training split and keeps it only when it
 * predicts the held-out crossings better than the coarse grid.
 */
export function buildPortalTable(
	apertures: readonly OpticalAperture[],
	resolution: PortalResolution | 'auto',
	crossings: readonly PortalCrossing[],
): PortalTable {
	const start = performance.now();
	const coarse = applyCrossings(
		emptyTable(apertures, resolution === 8 ? 8 : 4),
		crossings,
		'histogram',
	);
	let table = coarse;
	if (resolution === 'auto' && crossings.length > 0) {
		const fine = applyCrossings(emptyTable(apertures, 8), crossings, 'histogram');
		const train = crossings.filter((_, i) => i % 3 !== 0);
		const test = crossings.filter((_, i) => i % 3 === 0);
		const score = (candidate: PortalTable) => {
			const trained = applyCrossings(candidate, train, 'histogram');
			let nll = 0;
			for (const crossing of test) {
				const entry = trained.portals[crossing.portal];
				if (!entry) continue;
				const index = cellIndex(entry, crossing.u, crossing.v);
				const cell = entry.cells[index];
				if (index < 0 || !cell) continue;
				let measured = 0;
				for (let bin = 0; bin < PORTAL_DIRECTIONS; bin++)
					measured +=
						trained.portals[crossing.portal]!.measured[crossing.side][
							index * PORTAL_DIRECTIONS + bin
						]!;
				nll -= Math.log(Math.max(measured / Math.max(1e-12, cell.area), 1e-12));
			}
			return nll / Math.max(1, test.length);
		};
		if (score(fine) < score(coarse) * 0.98) table = fine;
	}
	return { ...table, milliseconds: performance.now() - start };
}
