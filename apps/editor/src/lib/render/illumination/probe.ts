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
 *
 * The probe identity binds the incumbent V1 optical capture dependency (stable
 * occurrence identities, mesh content, local roles and world transforms) to
 * the accepted sources, reflectance, sky and probe lattice. Bounds and material
 * values alone cannot see a moved internal object or a replaced asset; the
 * capture dependency can. `generation` is the publication serial supplied by
 * the caller; it changes on every publication even when the input key is equal.
 */
import { Box3, type Object3D, type Scene } from 'three';
import type { SceneSkySource } from '@portfolio/project-model/units';
import type { Vec3 } from '../atmosphere/types';
import { participants as readParticipants } from '../skylight/participants';
import {
	PRODUCTION_DIFFUSE_OPTIONS,
	d1InputsFrom,
	type DiffuseClient,
} from '../skylight/bounce-d1';
import { siteGrid, sitePosition } from '../skylight/sampling';
import type { Site } from '../skylight/atlas';
import type { Install } from '../optics/types';
import { fieldFromDisplay } from './display-field';
import type { IlluminationField } from './field';
import { stylizedSkyOptical } from './stylized-sky';

const PROBE_BUDGET = 32;

/** The optical dependency authority a probe reads before keying its field. */
export type ProbeClient = DiffuseClient & {
	accept(): Promise<Install>;
	dependencyKey(): string | null;
};

export type ProbeInput = {
	readonly client: ProbeClient;
	readonly scene: Scene;
	readonly roots: readonly Object3D[];
	readonly sky: SceneSkySource | null;
	readonly signal: AbortSignal;
	/** Publication serial supplied by the caller's lifecycle. */
	readonly generation: number;
	/**
	 * Previously published field to reuse when the accepted capture dependency
	 * and all other probe inputs still produce the same stable key. The field is
	 * returned without a second D1 solve or a new publication generation.
	 */
	readonly reuse?: IlluminationField | null;
};

export type ProbeOutcome =
	| { readonly status: 'published'; readonly field: IlluminationField }
	| { readonly status: 'reused'; readonly field: IlluminationField }
	| { readonly status: 'cancelled'; readonly reason: string }
	| { readonly status: 'superseded'; readonly reason: string }
	| { readonly status: 'failed'; readonly reason: string };

export type PresentationProbeIdentityInput = {
	readonly stylizedKey: string;
	readonly sourcesKey: string;
	readonly reflectanceKey: string;
	readonly dependency: string;
	readonly gridKey: string;
};

/** Stable input identity of a probe field. Presentation and camera never enter. */
export function presentationProbeIdentity(input: PresentationProbeIdentityInput): string {
	return [
		'presentation-probe',
		input.stylizedKey,
		input.sourcesKey,
		input.reflectanceKey,
		input.dependency,
		input.gridKey,
	].join('|');
}

const rounded = (value: number) => Math.round(value * 1e6) / 1e6;

function prepareProbe(input: Omit<ProbeInput, 'client' | 'signal' | 'generation' | 'reuse'>) {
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
	const gridKey = [
		grid.count,
		grid.origin.map(rounded).join(','),
		grid.dimensions.map(rounded).join(','),
		rounded(grid.spacing),
	].join('|');
	return {
		grid,
		sites,
		inputs,
		identity: {
			stylizedKey: stylized.key,
			sourcesKey: inputs.sources.key,
			reflectanceKey: inputs.reflectanceKey,
			gridKey,
		} satisfies Omit<PresentationProbeIdentityInput, 'dependency'>,
	};
}

export async function solvePresentationProbe(input: ProbeInput): Promise<ProbeOutcome> {
	if (input.signal.aborted) return { status: 'cancelled', reason: 'cancelled' };
	const prepared = prepareProbe(input);
	if (prepared === null) return { status: 'superseded', reason: 'no-probe-geometry' };
	const { grid, sites, inputs, identity } = prepared;
	let install: Install;
	try {
		install = await input.client.accept();
	} catch {
		return { status: 'failed', reason: 'optical-accept-error' };
	}
	if (input.signal.aborted) return { status: 'cancelled', reason: 'cancelled' };
	if (install.status !== 'installed') {
		const pending =
			install.status === 'superseded' ||
			install.reason === 'world-not-accepted' ||
			install.reason === 'obsolete-acceptance' ||
			install.reason.startsWith('incomplete-world:');
		return pending
			? { status: 'superseded', reason: install.reason }
			: { status: 'failed', reason: install.reason };
	}
	const dependency = input.client.dependencyKey();
	if (dependency === null) return { status: 'superseded', reason: 'world-not-accepted' };
	const key = presentationProbeIdentity({ ...identity, dependency });
	if (input.reuse !== undefined && input.reuse !== null && input.reuse.key === key) {
		// The acceptance authority confirmed the optical inputs are unchanged.
		return { status: 'reused', field: input.reuse };
	}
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
	if (input.signal.aborted) return { status: 'cancelled', reason: 'cancelled' };
	if (outcome.status === 'cancelled') return { status: 'cancelled', reason: outcome.reason };
	if (outcome.status === 'superseded') return { status: 'superseded', reason: outcome.reason };
	if (outcome.status !== 'published') return { status: 'failed', reason: outcome.reason };
	const { result } = outcome;
	const product = result.display;
	if (product === null) return { status: 'failed', reason: 'display-missing' };
	if (result.quality === 'invalid' || result.quality === 'unsupported') {
		return { status: 'failed', reason: `display-${result.quality}` };
	}
	const labels = [...new Set([...result.labels, ...inputs.punctual.labels])];
	return {
		status: 'published',
		field: fieldFromDisplay({
			product,
			grid,
			sites: inputs.sites,
			charts: null,
			key,
			generation: input.generation,
			qualified: result.quality === 'qualified' && labels.length === 0,
			source: 'd1-presentation-probe',
		}),
	};
}
