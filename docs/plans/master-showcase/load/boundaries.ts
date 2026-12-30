import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { freezePlainJsonSubgraph, type ProjectEnvelope } from '@portfolio/project-model/units';
import { evaluateObjectDefinition } from '@portfolio/project-model/scene';
import { groupTemplateFromCluster } from '@portfolio/project-model/scene-planning';
import { replaceUnitData, normalizeUnitEnvelope } from '@portfolio/project-model/units';
import { fixture, loads, shell, definition } from './workload';
import { boot, now } from './author';
import { report } from './meta';

const base = await fixture(loads.beds, shell());
const scene = base.units.scene.data;
const groups = [];
for (const n of [24, 64, 65, 96, 288]) {
	const ids = scene.entities
		.filter((e) => e.id.startsWith(n === 24 ? 'place-' : 'case-'))
		.slice(0, n)
		.map((e) => e.id);
	const group = { id: 'set', name: 'Working set', memberIds: ids };
	const env = await normalizeUnitEnvelope(
		replaceUnitData(base, 'scene', { ...scene, clusters: [group] }),
	);
	const { host, accept, move } = await boot(env);
	const { source, sourceContentId } = host.current();
	const result = groupTemplateFromCluster({
		scene: source.units.scene.data,
		layout: source.units.layout.data,
		sourceContentId,
		clusterId: 'set',
	});
	if (n <= 64) assert.equal(result.kind, 'template');
	else assert(result.kind === 'rejected' && result.message.includes('64'));
	const samples = [];
	for (let j = 0; j < 6; j++) {
		const before = host.current();
		const intent = move(true);
		const depth = host.history().depth;
		const timing = await accept(intent);
		const after = host.current();
		assert.equal(host.history().depth, depth + 1);
		const expected = before.source.units.scene.data.entities.map((e) =>
			ids.includes(e.id)
				? { ...e, position: [e.position[0] + (j % 2 ? -0.01 : 0.01), e.position[1], e.position[2]] }
				: e,
		);
		assert.deepEqual(after.source.units.scene.data.entities, expected);
		const refused = await host.accept(move(true, true));
		assert(refused.kind === 'rejected' && refused.reason === 'missing-contact-metadata');
		assert.equal(host.current(), after);
		assert.equal(host.history().depth, depth + 1);
		assert.equal((await host.undo()).kind, 'restored');
		assert.equal(host.current().canonicalJson, before.canonicalJson);
		assert.equal((await host.redo()).kind, 'restored');
		assert.equal(host.current().canonicalJson, after.canonicalJson);
		samples.push({ ...timing, refusal: refused.reason });
	}
	groups.push({ n, template: result.kind === 'template' ? 'template' : result.message, samples });
	console.log(groups.at(-1));
}

const slots = [];
for (const n of [96, 128, 129]) {
	const d = definition('case', Math.ceil(n / 16));
	const repeats = d.repeats!.map((r, i) => ({
		...r,
		members: r.members.slice(0, n - 16 * i).map((m) => ({ ...m, suppressed: i >= 8 })),
	}));
	const result = evaluateObjectDefinition({ ...d, repeats });
	if (n <= 128) assert.equal(result.kind, 'evaluated');
	else assert(result.kind === 'invalid' && result.code === 'component-count');
	slots.push({
		n,
		active: Math.min(128, n),
		outcome: result.kind === 'invalid' ? result.code : result.kind,
	});
}

// Retained JS heap samples, no concurrent Stage or retained measurement snapshots.
function heap() {
	assert(global.gc);
	global.gc();
	global.gc();
	return process.memoryUsage().heapUsed;
}
// Lab arm only. Retain the previous frozen record after full admission and exact
// comparison. Keep full JSON. The stock adapter may have to re-admit on Undo.
function share(next: ProjectEnvelope, before: ProjectEnvelope) {
	const scene = next.units.scene;
	const entities = scene.data.entities.map((e, i) => {
		const old = before.units.scene.data.entities[i];
		return isDeepStrictEqual(e, old) ? old : e;
	});
	const equivalent = freezePlainJsonSubgraph(
		replaceUnitData(next, 'scene', { ...scene.data, entities }),
	);
	assert.deepStrictEqual(equivalent, next);
	return equivalent;
}
async function history(name: string, experimental: 'stock' | 'records' | 'recaptured') {
	const { host, move, accept } = await boot(await fixture(loads[name], base.units.layout.data), {
		experimentalShare: experimental === 'stock' ? undefined : share,
		register: experimental === 'recaptured',
	});
	const samples = [];
	const bytes: number[] = [];
	const states: string[] = [];
	const timings = [];
	for (let i = 0; i <= 120; i++) {
		if (i > 0) timings.push((await accept(move())).accept);
		bytes.push(Buffer.byteLength(host.current().canonicalJson));
		states.push(host.current().sourceContentId);
		if (bytes.length > 100) {
			bytes.shift();
			states.shift();
		}
		if ([0, 10, 25, 50, 75, 99, 110, 120].includes(i)) {
			const { depth } = host.history();
			assert.equal(depth, bytes.length);
			samples.push({ edits: i, depth, jsonBytes: bytes.reduce((x, y) => x + y), heap: heap() });
		}
	}
	const last = host.current().canonicalJson;
	let t = now();
	for (let i = 98; i >= 0; i--) {
		assert.equal((await host.undo()).kind, 'restored');
		assert.equal(host.current().sourceContentId, states[i]);
	}
	const reverse = now() - t;
	assert(!host.canUndo());
	t = now();
	for (let i = 1; i <= 99; i++) {
		assert.equal((await host.redo()).kind, 'restored');
		assert.equal(host.current().sourceContentId, states[i]);
	}
	const forward = now() - t;
	const postRestore = heap();
	assert(!host.canRedo());
	assert.equal(host.current().canonicalJson, last);
	return { name, experimental, samples, reverse, forward, postRestore, timings };
}
const histories = [];
for (const arm of ['stock', 'records', 'recaptured'] as const) {
	for (const name of arm === 'stock' ? ['shell', 'beds', 'form', 'repeat'] : ['form', 'beds']) {
		const result = await history(name, arm);
		histories.push(result);
		console.log(name, arm, result.samples);
		report('/tmp/house-boundaries.json', { groups, slots, histories });
	}
}
