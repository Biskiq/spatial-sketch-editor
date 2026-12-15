import type { OpticalScene } from '../optics/scene';
import type { SkySampler } from '../transport/sky-sampler';
import type { RayRow } from './exchange';
import {
	apertureKey,
	buildPortalTable,
	collectCrossings,
	emptyTable,
	PortalGuide,
	type PortalStats,
	type PortalTable,
} from './portal';
import type { DiffuseOptions } from './types';
import type { Vec3 } from '../atmosphere/types';
import type { Rgb } from './types';

export type PortalGuides = {
	guide: PortalGuide | null;
	exchangeGuide: PortalGuide | null;
	gatherGuide: PortalGuide | null;
};

/**
 * Build the pinned proposal for this batch. Adaptive histograms reuse the
 * committed table only when its exact canonical geometry matches; every
 * histogram measurement batch gets a fresh committed epoch domain so training
 * rays and measurement rays use distinct CP randomizations.
 */
export function preparePortalGuides(args: {
	scene: OpticalScene;
	options: DiffuseOptions;
	previousPortal: PortalTable | null;
	sampler: SkySampler | null;
	sourceKey: string;
	stats: PortalStats;
	epoch: number;
}): PortalGuides {
	const { scene, options: o, previousPortal, sampler, sourceKey, stats, epoch } = args;
	const start = performance.now();
	let guide: PortalGuide | null = null;
	if (o.portals !== 'off' && scene.apertures.length > 0) {
		const resolution = o.portalResolution === 'auto' ? 4 : o.portalResolution;
		const geometry = apertureKey(scene.apertures);
		const reusable =
			o.portals === 'histogram' &&
			previousPortal !== null &&
			previousPortal.mode === 'histogram' &&
			previousPortal.geometry === geometry &&
			(o.portalResolution === 'auto' || previousPortal.resolution === resolution);
		// `area` and `auto` are pure shape proposals: they never read a measured
		// table. The measured histogram is explicit and keeps its own epoch.
		const table =
			o.portals === 'histogram' && reusable
				? previousPortal
				: emptyTable(scene.apertures, resolution);
		const streamDomain = table.mode === 'histogram' ? `h${epoch}` : '';
		guide = new PortalGuide(
			table,
			{ portal: o.portalShare, sky: o.skyShare },
			o.skyShare > 0 ? sampler : null,
			stats,
			/* sourceKey is only active when skyShare > 0 */ o.skyShare > 0 ? sourceKey : '',
			streamDomain,
		);
	}
	stats.guideMilliseconds = performance.now() - start;
	return {
		guide,
		exchangeGuide: o.portalExchange ? guide : null,
		gatherGuide: o.portalGather ? guide : null,
	};
}

/**
 * Epoch of the newly committed histogram table. An unchanged exact table key
 * keeps the committed epoch and row domain; a changed key advances it so the
 * next measurement batch recasts into a fresh stream domain. Area mode commits
 * no table and resets the epoch.
 */
export function committedPortalEpoch(
	previous: PortalTable | null,
	previousEpoch: number,
	next: PortalTable | null,
): number {
	if (!next) return 0;
	if (previous && previous.key === next.key) return previousEpoch;
	return previousEpoch + 1;
}

/** Measure crossings from this batch for the next pinned histogram table. */
export function measurePortalTable(args: {
	guide: PortalGuide | null;
	options: DiffuseOptions;
	apertures: OpticalScene['apertures'];
	rows: readonly RayRow[];
	gathered: readonly { row: RayRow }[];
	set: { patches: readonly { key: string }[] };
	x: Float64Array;
	radiance: (direction: Vec3, origin: Vec3) => Rgb;
	fog: import('../weather/bounds').Fog;
	stats: PortalStats;
}): { portal: PortalTable; stats: PortalStats } | null {
	if (!args.guide || args.options.portals !== 'histogram') return null;
	const crossings = collectCrossings(
		args.guide.table,
		args.rows,
		args.gathered.map((entry) => entry.row),
		{ set: args.set, x: args.x, radiance: args.radiance, fog: args.fog },
	);
	const portal = buildPortalTable(args.apertures, args.options.portalResolution, crossings);
	const stats: PortalStats = {
		...args.stats,
		mode: args.guide.table.mode,
		cells: portal.portals.reduce((sum, entry) => sum + entry.cells.length, 0),
		portals: portal.portals.length,
		crossings: portal.crossings,
		zeroCells: portal.zeroCells,
		tableMilliseconds: portal.milliseconds,
		bytes: portal.bytes,
		typedBytes: portal.typedBytes,
		canonicalCharacters: portal.canonicalCharacters,
	};
	return { portal, stats };
}
