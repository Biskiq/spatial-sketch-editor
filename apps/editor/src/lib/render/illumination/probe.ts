/**
 * X1 · on-demand D1 illumination probes for Worlds without an LF6 display field.
 *
 * Geographic Worlds publish their LF6 D1 display product, whose read-only
 * site/chart illumination is consumed directly. A stylized or Paper World has
 * no LF6 display product, yet presentation still must read actual solved
 * transport of its lights and environment. This producer runs the same D1
 * solver on a bounded probe lattice of the accepted World's occupied bounds,
 * with no charts and no presentation input. The resulting field is read-only
 * and keyed only by optical inputs; a presentation edit never re-solves it.
 */
import { Box3, type Object3D, type Scene } from 'three';
import type { SceneSkySource } from '@portfolio/project-model/units';
import type { Vec3 } from '../atmosphere/types';
import { participants as readParticipants } from '../skylight/participants';
import { PRODUCTION_DIFFUSE_OPTIONS, d1InputsFrom, type DiffuseClient } from '../skylight/bounce-d1';
import { siteGrid, sitePosition } from '../skylight/sampling';
import type { Site } from '../skylight/atlas';
import { fieldFromDisplay } from './display-field';
import type { IlluminationField } from './field';
import { stylizedSkyOptical } from './stylized-sky';

const PROBE_BUDGET = 32;

type ProbeInput = {
	readonly client: DiffuseClient;
	readonly scene: Scene;
	readonly roots: readonly Object3D[];
	readonly sky: SceneSkySource | null;
	readonly signal: AbortSignal;
};

function prepareProbe(input: Omit<ProbeInput, 'client' | 'signal'>) {
	const roots = input.roots.filter((root) => root.visible);
	if (roots.length === 0) return null;
	const bounds = new Box3();
	for (const root of roots) bounds.expandByObject(root);
	if (bounds.isEmpty()) return null;
	const min: Vec3 = [bounds.min.x, bounds.min.y, bounds.min.z];
	const max: Vec3 = [bounds.max.x, bounds.max.y, bounds.max.z];
	const grid = siteGrid({ min, max }, PROBE_BUDGET);
	const sites: Site[] = Array.from({ length: grid.count }, (_, index) => ({
		origin: sitePosition(grid, index),
		active: true,
		depth: new Float32Array(0),
		hit: new Uint8Array(0),
	}));
	const entries = readParticipants(roots);
	const stylized = stylizedSkyOptical(input.sky);
	const inputs = d1InputsFrom(input.scene, entries, sites, grid, undefined, {
		sky: stylized.sky,
		skyIrradiance: stylized.skyIrradiance,
		key: stylized.key,
	});
	const geometryKey = `${grid.count}|${min.map((value) => value.toFixed(4)).join(',')}|${max.map((value) => value.toFixed(4)).join(',')}`;
	const key = `presentation-probe|${stylized.key}|${inputs.sources.key}|${inputs.reflectanceKey}|${geometryKey}`;
	return { grid, sites, inputs, key };
}

/** The optical identity of the probe lattice a World's presentation reads. */
export function presentationProbeKey(input: {
	readonly scene: Scene;
	readonly roots: readonly Object3D[];
	readonly sky: SceneSkySource | null;
}): string | null {
	return prepareProbe(input)?.key ?? null;
}

export async function solvePresentationProbe(input: ProbeInput): Promise<IlluminationField | null> {
	const prepared = prepareProbe(input);
	if (prepared === null) return null;
	const { grid, sites, inputs, key } = prepared;
	const outcome = await input.client.diffuse(
		{
			options: PRODUCTION_DIFFUSE_OPTIONS,
			reflectance: inputs.reflectance,
			sources: inputs.sources,
			receivers: [],
			gatherRays: 0,
			display: {
				level: 'fine',
				sites: inputs.sites,
				charts: null,
				sky: inputs.sky,
				components: true,
			},
		},
		input.signal,
	);
	if (outcome.status !== 'published') return null;
	const { result } = outcome;
	const product = result.display;
	if (product === null) return null;
	if (result.quality === 'invalid' || result.quality === 'unsupported') return null;
	const labels = [...new Set([...result.labels, ...inputs.punctual.labels])];
	return fieldFromDisplay({
		product,
		grid,
		sites: inputs.sites,
		charts: null,
		key,
		qualified: result.quality === 'qualified' && labels.length === 0,
		source: 'd1-presentation-probe',
	});
}
