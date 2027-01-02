// Same 576 members. Only the grouping changes. No Layout root, paper, CSS or GPU.
import assert from 'node:assert/strict';
import { prepareUnitRuntime } from '@portfolio/project-model/units';
import { planBodyReading } from '@portfolio/layout-core/world';
import { planSceneFootprintsFor } from '$lib/authoring/scene/plan-scene-footprint';
import { pickPlanSceneSubject } from '$lib/authoring/scene/plan-scene-hit';
import { createScenePickSource } from '$lib/authoring/scene/scene-pick-source';
import { createSceneEntityRepresentation } from '$lib/render/scene-entity-representation';
import { describeSceneRender } from '$lib/render/scene-render-description';
import { sceneFormSupport } from '$lib/render/scene-form-support';
import { createGeometryStore } from '$lib/render/resources/geometry-store';
import { createMaterialStore } from '$lib/render/resources/material-store';
import { fixture, shell, ray } from './workload';
import { report } from './meta';

const layout = shell();
const rows = [];
for (const size of [0, 1, 2, 3, 6] as const) {
	const env = await fixture(
		size ? { cases: 6, kind: 'repeat', rowsPerRoot: size } : { cases: 6, kind: 'form' },
		layout,
	);
	const runtime = prepareUnitRuntime(env);
	assert(runtime.kind === 'ready' && !runtime.issues.length);
	const scene = runtime.runtimeScene;
	const { footprints } = planSceneFootprintsFor(scene);
	assert.equal(footprints.length, 577);
	const picker = createScenePickSource();
	picker.setSource(scene);
	const geometry = createGeometryStore(),
		store = createMaterialStore();
	const view = createSceneEntityRepresentation({
		geometry,
		store,
		onRoot: (id, root) => picker.register(id, root),
	});
	view.update(describeSceneRender(scene, sceneFormSupport));
	await Promise.resolve();
	const upper = planBodyReading(runtime.geometry, {
		datumMeters: 5,
		cutElevationMeters: 6.2,
		depthMeters: 2,
	});
	const lower = planBodyReading(runtime.geometry, {
		datumMeters: 0,
		cutElevationMeters: 1.2,
		depthMeters: 2,
	});
	assert(upper && lower);
	const read = (id: string) => picker.bounds(id, scene);
	function query(memo: boolean, datum: number, x: number, z: number) {
		const t = performance.now();
		let calls = 0,
			probes = 0;
		const cache = new Map<string, ReturnType<typeof read>>();
		const hit = pickPlanSceneSubject({
			footprints,
			reading: datum ? upper : lower,
			bounds(id) {
				if (memo && cache.has(id)) return cache.get(id)!;
				calls++;
				const result = read(id);
				if (memo) cache.set(id, result);
				return result;
			},
			point: [x, z],
			edgeHaloMeters: 0,
			datumMeters: datum,
			datumDistanceMeters: 10 - datum,
			pixelsPerMeter: 32,
			ray: { origin: [x, 10, z], direction: [0, -1, 0] },
			pickScene: (r) => {
				probes++;
				return picker.pick(r, scene);
			},
			projectWorld: () => assert.fail('no halo'),
			rayAtCss: () => assert.fail('no halo'),
		});
		return { ms: performance.now() - t, hit, calls, probes };
	}
	const samples = [];
	for (let i = 0; i < 10; i++) {
		const a = query(!!(i % 2), 0, -1, -1);
		const b = query(!(i % 2), 0, -1, -1);
		assert.equal(a.hit, null);
		assert.deepStrictEqual(a.hit, b.hit);
		const [ordinary, local] = i % 2 ? [b, a] : [a, b];
		assert.equal(ordinary.calls, 577);
		assert.equal(local.calls, scene.entities.length);
		samples.push({ ordinary: ordinary.ms, local: local.ms });
	}
	// Off-level and in-level occlusion, same XZ. A new query must see the current root transform.
	function compare(datum: number, x: number, z: number) {
		const a = query(false, datum, x, z);
		const b = query(true, datum, x, z);
		assert.deepStrictEqual(a.hit, b.hit);
		assert.equal(a.probes, b.probes);
		return a;
	}
	const x = ray.origin[0];
	const book = compare(5, x, 1);
	assert.equal(book.hit?.componentId ?? book.hit?.entityId, 'case-2-5-4');
	const below = compare(0, x, 1);
	assert.equal(below.hit, null);
	assert.equal(compare(0, 9, 9).hit?.entityId, 'chair-0');
	const chair = picker.entityObject('chair-0')!;
	chair.position.y += 5;
	assert.equal(compare(0, 9, 9).hit, null);
	assert.equal(compare(5, 9, 9).hit?.entityId, 'chair-0');
	rows.push({ membersPerRoot: size * 16 || 1, roots: scene.entities.length, samples, book, below });
	console.log(size, samples[4], book.hit);
	view.dispose();
	geometry.dispose();
	store.dispose();
}
report('/tmp/house-selection.json', rows);
