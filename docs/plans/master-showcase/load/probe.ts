// Measurements are deliberately separate from the correctness and perf:spot lanes.
import assert from 'node:assert/strict';
import { loadavg } from 'node:os';
import {
	createLayoutDocumentCompileSession,
	compileLayoutDocumentFreshly,
} from '@portfolio/layout-core/geometry';
import { setWorkObserver } from '@portfolio/layout-core/kernel';
import {
	captureUnitSave,
	readUnitEnvelopeForSave,
	computeEnvelopeSourceContentId,
	validateProjectEnvelope,
	prepareValidatedUnitRuntime,
	type ProjectEnvelope,
} from '@portfolio/project-model/units';
import { describeSceneRender } from '$lib/render/scene-render-description';
import { sceneFormSupport } from '$lib/render/scene-form-support';
import { createSceneEntityRepresentation } from '$lib/render/scene-entity-representation';
import { createMaterialStore } from '$lib/render/resources/material-store';
import { createGeometryStore } from '$lib/render/resources/geometry-store';
import { createScenePickSource } from '$lib/authoring/scene/scene-pick-source';
import { buildPlanSceneFootprintProjection } from '$lib/authoring/scene/plan-scene-footprint';
import { clearFormEvaluationCache } from '$lib/content/form-evaluation';
import { clearDefinitionEvaluationCache } from '$lib/content/definition-evaluation';
import { boot, now } from './author';
import { fixture, loads, shell, ray, folio } from './workload';
import { report, digest } from './meta';

function valid(env: ProjectEnvelope) {
	const result = validateProjectEnvelope(env);
	assert(result.success && !result.closure.length);
	return result;
}

function compile(k: number) {
	const baseline = shell(k);
	const samples = [];
	for (let i = 0; i < 7; i++) {
		const session = createLayoutDocumentCompileSession();
		let t = now();
		const first = session.compile(baseline);
		const cold = now() - t;
		assert.deepEqual(first.issues, []);
		t = now();
		const same = session.compile(baseline);
		const hot = now() - t;
		assert(same.levels.every((l) => l.wholeReused));
		const walls = [...baseline.walls];
		walls[0] = { ...walls[0], height: 3.05 };
		const candidate = { ...baseline, walls };
		t = now();
		const changed = session.compile(candidate);
		const edit = now() - t;
		t = now();
		const oracle = compileLayoutDocumentFreshly(candidate);
		const fresh = now() - t;
		assert.deepEqual(changed.issues, []);
		assert.equal(changed.generationId, oracle.generationId);
		assert.notEqual(first.generationId, changed.generationId);
		assert.deepEqual(changed.geometry, oracle.geometry);
		assert(changed.levels[1].wholeReused);
		assert.equal(changed.levels[1].generation, first.levels[1].generation);
		samples.push({ cold, hot, edit, fresh, upperReused: changed.levels[1].wholeReused });
		session.dispose();
	}
	return { walls: baseline.walls.length, rooms: baseline.rooms.length, samples };
}

async function study(name: string, env: ProjectEnvelope) {
	clearFormEvaluationCache();
	clearDefinitionEvaluationCache();
	const { host, move, accept } = await boot(env);
	const base = host.current();
	const session = createLayoutDocumentCompileSession();
	const store = createMaterialStore(),
		geometry = createGeometryStore();
	const picker = createScenePickSource();
	const view = createSceneEntityRepresentation({
		store,
		geometry,
		onRoot: (id, root) => picker.register(id, root),
	});
	let runtime = prepareValidatedUnitRuntime(valid(base.source), {}, session);
	assert(runtime.kind === 'ready' && !runtime.issues.length);
	let scene = runtime.runtimeScene;
	picker.setSource(scene);
	const initial = describeSceneRender(scene, sceneFormSupport);
	const count = 1 + loads[name].cases * 96 + (loads[name].extras ? 53 : 0) + (name === 'beds' ? 392 : 0);
	assert.equal(initial.items.length, count);
	const stats = view.update(initial);
	assert.equal(stats.built, count);
	assert.equal(stats.textured, 0);
	const live = { geometry: geometry.stats(), materials: store.stats() };
	await Promise.resolve(); // allow the pick source's queued bounds refresh
	const samples = [];
	const first = loads[name].cases >= 3 ? folio : 'case-0-2-4';
	const target = name === 'repeat' ? 'case-2' : first;
	const hitRay =
		loads[name].cases >= 3
			? ray
			: { ...ray, origin: [1 + 4 * 0.048, ray.origin[1], 2] as [number, number, number] };
	const miss = { ...ray, origin: [0, 5, 2] as [number, number, number] };
	for (let step = 0; step < 7; step++) {
		const before = host.current();
		const intent = move();
		const op = await accept(intent);
		const current = host.current();
		const source = current.source;
		assert.equal(source.units.scene.data.entities[0].position[0], step % 2 ? 9 : 9.01);
		assert.equal(before.source.units.layout, source.units.layout);
		assert.equal(before.source.units.resources, source.units.resources);
		const checked = valid(source);
		let t = now();
		const next = prepareValidatedUnitRuntime(checked, {}, session, runtime);
		const resolve = now() - t;
		assert(next.kind === 'ready' && !next.issues.length);
		const prior = scene;
		runtime = next;
		scene = runtime.runtimeScene;
		const sharedSource = source.units.scene.data.entities.filter(
			(e, i) => e === before.source.units.scene.data.entities[i],
		).length;
		const kept = scene.entities.filter((e, i) => e === prior.entities[i]).length;
		picker.setSource(scene);
		t = now();
		const desc = describeSceneRender(scene, sceneFormSupport);
		const describe = now() - t;
		t = now();
		const patch = view.update(desc);
		const reconcile = now() - t;
		assert.equal(patch.items, count);
		assert.equal(patch.retained, count - 1);
		assert.equal(patch.built, 1);
		await Promise.resolve();
		const picks = [];
		for (const mode of ['hit', 'miss', 'only']) {
			const start = now();
			const hit = picker.pick(
				mode === 'miss' ? miss : hitRay,
				scene,
				mode === 'only' ? { only: target } : {},
			);
			picks.push(now() - start);
			if (mode === 'miss' || !loads[name].cases) assert.equal(hit, null);
			else {
				assert.equal(hit?.entityId, target);
				if (name === 'repeat') assert.equal(hit?.componentId, folio);
			}
		}
		t = now();
		const projection = buildPlanSceneFootprintProjection(scene);
		const planFootprints = now() - t;
		assert.equal(projection.footprints.length, count);
		t = now();
		const saved = await captureUnitSave({
			snapshot: host.acceptedSnapshot(),
			operationId: 'save-' + step,
			precondition: { kind: 'create-only' },
		});
		const save = now() - t;
		assert(saved.kind === 'captured');
		assert.equal(saved.capture.sourceContentId, current.sourceContentId);
		t = now();
		const read = await readUnitEnvelopeForSave(saved.capture.canonicalJson);
		const reopen = now() - t;
		assert(read.kind === 'read');
		assert.deepEqual(read.envelope.acceptedRevision, current.revision);
		assert.equal(await computeEnvelopeSourceContentId(read.envelope), current.sourceContentId);
		t = now();
		const undone = await host.undo();
		const undo = now() - t;
		assert.equal(undone.kind, 'restored');
		assert.equal(host.current().canonicalJson, before.canonicalJson);
		t = now();
		const redone = await host.redo();
		const redo = now() - t;
		assert.equal(redone.kind, 'restored');
		assert.equal(host.current().canonicalJson, current.canonicalJson);
		const depth = host.history();
		const stale = await host.accept(intent);
		assert(stale.kind === 'rejected' && stale.code === 'stale-revision');
		assert.deepEqual(host.history(), depth);
		samples.push({
			...op,
			resolve,
			describe,
			reconcile,
			planFootprints,
			hit: picks[0],
			miss: picks[1],
			only: picks[2],
			save,
			reopen,
			undo,
			redo,
			sharedSource,
			kept,
			bytes: Buffer.byteLength(saved.capture.canonicalJson),
		});
	}
	const work: Record<string, number> = {};
	const previous = setWorkObserver({
		count: (k, n) => {
			work[k] = (work[k] ?? 0) + n;
		},
		span: () => {},
	});
	try {
		await accept(move());
	} finally {
		setWorkObserver(previous);
	}
	const after = { geometry: geometry.stats(), materials: store.stats() };
	view.dispose();
	session.dispose();
	for (const owner of [store, geometry]) {
		assert.equal(owner.stats().live, 0);
		assert.equal(owner.stats().created, owner.stats().disposed);
		owner.dispose();
	}
	return {
		name,
		load: loadavg(),
		sha256: digest(base.canonicalJson),
		entities: base.source.units.scene.data.entities.length,
		items: count,
		live,
		after,
		work,
		samples,
	};
}
const compilation = [2, 3, 5].map(compile);
const layout = shell();
const rows = [];
for (const [name, load] of Object.entries(loads)) {
	const row = await study(name, await fixture(load, layout));
	console.log(name, row.samples[3]);
	rows.push(row);
	report('/tmp/house-probe.json', { compilation, rows });
}
