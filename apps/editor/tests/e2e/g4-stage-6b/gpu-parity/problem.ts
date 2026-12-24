/** Settles the light of the gallery on the CPU and writes it down: `vite-node problem.ts <folder>`. */
import { writeFileSync } from 'node:fs';
import { Scene } from 'three';
import { isGeographicSky, prepareUnitRuntime } from '@portfolio/project-model/units';
import { prepareWorldDirectional } from '$lib/render/atmosphere/spectral/world';
import { punctualSources } from '$lib/render/diffuse/binding';
import type { DiffuseSources } from '$lib/render/diffuse/types';
import { produceCaustic } from '$lib/render/g4/caustic-producer';
import { buildCausticPublication } from '$lib/render/g4/publication';
import { traceShareParts } from '$lib/render/g4/trace-share';
import { earthRecipeOf } from '$lib/render/geographic-environment';
import { createLightStore } from '$lib/render/resources/light-store';
import { describeSceneLights } from '$lib/render/scene-light-description';
import { createSceneLightRepresentation } from '$lib/render/scene-light-representation';
import { resolveSkyMoon, resolveSkySun, worldEnvironmentLook } from '$lib/render/world-environment';
import { buildExhibitionFull } from '../../../lib/render/g4/ws5-inventory/fixtures';
import { exhibitionEnvelope } from '../exhibition';
import { encode } from './codec';
import { SAMPLING, type ParityProblem } from './trace';

const [folder] = process.argv.slice(2);
if (!folder) throw new Error('A folder is needed.');

/** The sun, moon, sky and lamps of the gallery, as the editor resolves them. */
async function gallerySources(): Promise<DiffuseSources> {
	const runtime = prepareUnitRuntime(await exhibitionEnvelope({ variant: 'full' }));
	if (runtime.kind !== 'ready') throw new Error('The gallery is refused.');
	const { runtimeScene } = runtime;
	const sky = runtimeScene.environment?.sky;
	if (!sky || !isGeographicSky(sky)) throw new Error('The gallery has no geographic sky.');
	prepareWorldDirectional(earthRecipeOf(sky));
	const look = worldEnvironmentLook(sky);
	if (!look || !('field' in look)) throw new Error('The sky of the gallery has no field.');
	const bounds = { min: [-0.2, -0.3, -0.2], max: [14.2, 3.2, 9.2] } as const;
	const frame = { bounds, shadowBounds: bounds, groundY: 0, flatGround: false };
	const store = createLightStore();
	const world = new Scene();
	for (const spec of [resolveSkySun(look, frame), resolveSkyMoon(look, frame)]) {
		if (!spec) continue;
		const { light } = store.acquire(spec);
		light.name ||= spec.kind;
		world.add(light);
		if ('target' in light) world.add(light.target as Scene);
	}
	const lamps = createSceneLightRepresentation({ lights: store });
	lamps.update(describeSceneLights(runtimeScene));
	world.add(lamps.object3d);
	world.updateMatrixWorld(true);
	const { sample: _, ...field } = look.field;
	return {
		sky: { field },
		skyIrradiance: look.skyIrradiance,
		lights: punctualSources(world).lights,
		key: 'parity',
	} as DiffuseSources;
}

const sources = await gallerySources();
const { scene, host, epoch, d1Job, update, ...tables } = await buildExhibitionFull(true);
/** Metal scatters nothing below its surface. */
const metalness = new Map(tables.shading.map(([id, row]) => [id, row.metalness ?? 0]));
const matte = <T extends { readonly rho: readonly number[] }>(rows: readonly [string, T][]) =>
	rows.map(([id, row]): [string, T] => [
		id,
		{ ...row, rho: row.rho.map((value) => value * (1 - (metalness.get(id) ?? 0))) },
	]);
const shading = matte(tables.shading);
const reflectance = matte(tables.reflectance);
const { options } = d1Job();
const solved = await host.run(1, epoch(), { ...d1Job(), reflectance, sources });
if (solved.status !== 'published') throw new Error(`${solved.status}: ${solved.reason}`);
const outcome = await produceCaustic(
	scene,
	host,
	2,
	epoch(),
	{
		revision: 'parity',
		sources,
		reflectance,
		options,
		shading,
		budget: { replicates: 8, rootsPerReplicate: 2048, cellSizeM: 0.25 },
	},
	() => false,
);
if (outcome.status !== 'published')
	throw new Error(
		`${outcome.reason}: ${'report' in outcome ? JSON.stringify(outcome.report?.labels) : ''}`,
	);
const built = buildCausticPublication(outcome.candidate, {
	sceneRevision: 'parity',
	dependencies: {
		lensPresent: true,
		roughness: outcome.maxCasterRoughness,
		sizeM: outcome.report.cellSizeM ?? 0.25,
		spectrumKey: outcome.sourcesKey,
		casterKey: outcome.casterKey,
	},
	expected: outcome.identity,
	reflectance: new Map(outcome.reflectance),
	surface: 'stage',
	viewKey: 'parity',
	width: SAMPLING.width,
	height: SAMPLING.height,
});
if (!built.ok) throw new Error(built.reason);
const closure = host.closure(epoch(), sources.key);
if (!closure || !update) throw new Error('Nothing was solved.');
const problem: ParityProblem = {
	update,
	closure: [...closure.closure.parts!()],
	trace: [...traceShareParts(built.publication.trace)],
	sources,
	shading,
};
const { text, bytes } = encode(problem);
/** Three gives some materials a random name; the same World must read the same every time. */
const names = new Map<string, string>();
const steady = text.replace(/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/g, (id) => {
	const known = names.get(id) ?? `material-${names.size}`;
	names.set(id, known);
	return known;
});
writeFileSync(`${folder}/problem.json`, steady);
writeFileSync(`${folder}/problem.bin`, bytes);
