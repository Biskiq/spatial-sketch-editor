// Experimental upper bound on avoidable *description* work in a closed, mapless scene.
// No other inputs may change: no project Finish, material/frame, texture, light,
// linked emission, new definitions, visibility/filter changes or asynchronous arrivals.
import assert from 'node:assert/strict';
import { prepareValidatedUnitRuntime, validateProjectEnvelope } from '@portfolio/project-model/units';
import { createLayoutDocumentCompileSession } from '@portfolio/layout-core/geometry';
import { describeSceneRender } from '$lib/render/scene-render-description';
import { sceneFormSupport } from '$lib/render/scene-form-support';
import type { RuntimeScene } from '@portfolio/project-model/scene';
import type { SceneRenderDescription } from '$lib/render/resources/scene-render-item';
import { fixture, loads, shell } from './workload';
import { boot, now } from './author';
import { report } from './meta';

const describe = (scene: RuntimeScene) => describeSceneRender(scene, sceneFormSupport);
function reuse(scene: RuntimeScene, prior: RuntimeScene, previous: SceneRenderDescription) {
	// Restricted to one item per root. Match by object identity in the resolved Scene.
	assert(!scene.objectDefinitions && !scene.materials.length && !scene.textures.length);
	const items = scene.entities.map((e, i) => {
		assert(e.kind === 'primitive' || e.kind === 'form');
		if (prior.entities[i] === e) return previous.items[i];
		return describe({ ...scene, entities: [e] }).items[0];
	});
	return { items, artworks: [], models: [] };
}

const rows = [];
const layout = shell();
for (const name of ['pair', 'beds', 'form', 'distinct']) {
	const { host, move, accept } = await boot(await fixture(loads[name], layout));
	const session = createLayoutDocumentCompileSession();
	function resolve(previous?: ReturnType<typeof prepareValidatedUnitRuntime>) {
		const input = validateProjectEnvelope(host.current().source);
		assert(input.success);
		const next = prepareValidatedUnitRuntime(
			input,
			{},
			session,
			previous?.kind === 'ready' ? previous : undefined,
		);
		assert(next.kind === 'ready');
		return next;
	}
	let prior = resolve();
	let previous = describe(prior.runtimeScene);
	const trials = [];
	for (let j = 0; j < 12; j++) {
		await accept(move());
		const next = resolve(prior);
		const scene = next.runtimeScene;
		// A new runtime wrapper per arm prevents the whole-Scene cache from doing the experiment.
		const full = () => describe({ ...scene });
		const partial = () => reuse(scene, prior.runtimeScene, previous);
		const t = now();
		const a = j % 2 ? partial() : full();
		const mid = now();
		const b = j % 2 ? full() : partial();
		const end = now();
		assert.deepStrictEqual(a, b);
		assert.notDeepStrictEqual(previous.items[0], a.items[0]);
		const retained = scene.entities.filter((e, i) => prior.runtimeScene.entities[i] === e).length;
		assert.equal(retained, scene.entities.length - 1);
		trials.push({ full: j % 2 ? end - mid : mid - t, partial: j % 2 ? mid - t : end - mid, retained });
		previous = j % 2 ? a : b;
		prior = next;
	}
	// Keep identity, change a second body. A cache keyed on id alone must lose.
	const scene = prior.runtimeScene;
	const entities = scene.entities.slice();
	const e = entities.at(-1)!;
	assert(e.kind === 'primitive' || e.kind === 'form');
	entities[entities.length - 1] = { ...e, materialId: 'velvet-dark' };
	const adverse = { ...scene, entities };
	assert.notDeepStrictEqual(previous, describe(adverse));
	assert.deepStrictEqual(reuse(adverse, scene, previous), describe(adverse));
	session.dispose();
	rows.push({ name, trials });
	console.log(name, trials[5]);
}
report('/tmp/house-locality.json', rows);
