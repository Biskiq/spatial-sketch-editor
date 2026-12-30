// node read.mjs [directory containing the eight uncompressed house-*.json files]
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';

const repeat =
	process.argv[2] === '--repeat'
		? JSON.parse(gunzipSync(readFileSync(new URL('samples/node-repeat.json.gz', import.meta.url))))
		: undefined;
let head;
function read(name) {
	const path = 'house-' + name + '.json';
	const source = repeat
		? undefined
		: process.argv[2]
			? readFileSync(join(process.argv[2], path))
			: gunzipSync(readFileSync(new URL('samples/' + path + '.gz', import.meta.url)));
	const run = repeat ? repeat[name] : JSON.parse(source);
	head ??= run.head;
	assert.equal(run.head, head);
	return run.data;
}
function mid(list) {
	assert(list.length && list.every(Number.isFinite));
	const v = list.toSorted((a, b) => a - b);
	return (v[Math.floor(v.length / 2)] + v[Math.floor((v.length - 1) / 2)]) / 2;
}
const fmt = (n) => Number(n.toFixed(3));
const med = (list) => fmt(mid(list));
const fields = (list, names) =>
	Object.fromEntries(names.split(' ').map((k) => [k, med(list.map((s) => s[k]))]));
const mib = (n) => fmt(n / 1048576);
const { rows, compilation } = read('probe');
console.log(head, 'Median ms unless indicated');
assert.equal(rows.length, 9);
assert(
	compilation.length === 3 &&
		compilation.every((r) => r.samples.length === 7 && r.samples.every((s) => s.upperReused)),
);
for (const r of rows) {
	assert(
		r.samples.length === 7 && r.samples.every((s) => s.sharedSource === 0 && s.kept === r.entities - 1),
	);
	assert.equal(r.live.materials.live, 1);
}

for (const { walls, rooms, samples } of compilation)
	console.log(walls, rooms, fields(samples, 'cold hot edit fresh'));
for (const r of rows)
	console.log(
		r.name,
		r.live.geometry.live,
		JSON.stringify(
			fields(
				r.samples,
				'plan admit accept resolve describe reconcile planFootprints hit miss only save reopen undo redo bytes sharedSource kept',
			),
		),
	);
const members = read('member');
assert.equal(members.length, 5);
for (const r of members) {
	if (r.n === 6) assert.equal(r.sha256, rows.find((s) => s.name === 'repeat').sha256);
	assert(
		r.samples.length === 8 &&
			r.samples.every((s) => s.retained === r.initialItems - 1 && s.built === Number(!s.suppressed)),
	);
	console.log(
		'toggle',
		r.initialItems,
		(r.n || 6) * 16,
		fields(r.samples, 'plan admit accept'),
		Math.max(...r.samples.map((s) => s.accept)),
	);
}
for (const r of read('selection'))
	console.log('members/root', r.membersPerRoot, fields(r.samples, 'ordinary local'));
for (const r of read('locality')) console.log(r.name, fields(r.trials, 'full partial'));
const { samples, scans } = read('sharing');
for (const r of samples) console.log('stamps', r.n, r.liveSources, r.decodedBytes);
for (const r of scans) console.log('keys', r.n, r.ordered, fields(r.passes.slice(1), 'newMeshes ms'));
const { groups, histories, slots } = read('boundaries');
for (const r of groups) console.log('move', r.n, r.template, fields(r.samples, 'accept'));
console.log(slots);
assert.equal(histories.length, 8);
assert(groups.length === 5 && groups.every((g) => g.samples.length === 6));
assert(histories.every((r) => r.timings.length === 120 && r.samples.at(-1).depth === 100));
for (const r of histories) {
	const base = r.samples[0].heap;
	console.log(
		'history',
		r.name,
		r.experimental,
		JSON.stringify({
			heapDeltaMiB: r.samples.map((s) => mib(s.heap - base)),
			afterRestoreMiB: mib(r.postRestore - base),
			jsonMiB: mib(r.samples.at(-1).jsonBytes),
			accept: med(r.timings),
			undo99: r.reverse,
			redo99: r.forward,
		}),
	);
}
for (const mode of repeat ? [] : ['stage', 'profile']) {
	const contexts = read(mode);
	assert.equal(contexts.length, mode === 'stage' ? 10 : 4);
	for (const r of contexts) {
		assert(!r.failure && !r.errors.length && r.version === head && r.renderer.webgpu);
		assert.equal(r.sha256, rows.find((v) => v.name === r.name).sha256);
		assert(
			r.pick.resolved &&
				r.motion.events.length === 8 &&
				Math.abs(r.motion.to.x - r.motion.from.x - 64) < 1,
		);
		assert(r.misses.length === 4 && r.misses.every((a) => a.length === 1 && a[0].outcome === 'none'));
		assert.equal(r.commits.length, 3);
		assert(
			r.motion.frames.length > 1 &&
				r.motion.frames.every((f) => f.sourceContentId === r.open.sourceContentId && f.triangles > 0),
		);
		assert(r.commits.every((c, i) => Math.abs(c.next - (6 + (i + 1) * 0.05)) < 1e-6));
		assert.equal(new Set([r.open, ...r.commits].map((c) => c.sourceContentId)).size, 4);
		assert(
			r.commits.every((c) => c.operationId && c.presented >= c.rendered && c.rendered >= c.accepted),
		);
	}
	for (const name of new Set(contexts.map((r) => r.name))) {
		const group = contexts.filter((r) => r.name === name);
		const later = group.flatMap((r) => r.commits.slice(1));
		if (mode === 'profile') {
			for (const key of [
				'scene-pick-source',
				'stage-selection-view',
				'floor-support/',
				'skylight/participants',
				'diffuse/',
				'renderer-backend',
				'(idle)',
				'',
			]) {
				console.log(
					name,
					key || 'all',
					later.map((c) =>
						Object.entries(c.samples)
							.filter(([k]) => k.includes(key))
							.reduce((sum, [, v]) => sum + v, 0),
					),
				);
			}
			continue;
		}
		assert.equal(group.length, 2);
		const frames = group.map((r) => r.motion.frames);
		const gaps = frames.flatMap((seq) => seq.slice(1).map((v, i) => v.start - seq[i].start));
		const motions = group.flatMap((r) => r.motion.events.map((e) => e.presented - e.received));
		console.log(
			'Stage',
			name,
			JSON.stringify({
				open: group.map((r) => r.open.presentedMs),
				first: group.map((r) => r.commits[0].presentedMs),
				later: fields(later, 'editorMs renderedMs presentedMs'),
				range: [
					Math.min(...later.map((c) => c.presentedMs)),
					Math.max(...later.map((c) => c.presentedMs)),
				],
				compile: med(later.map((c) => c.work.spans.compile)),
				wall: group.map((r) => r.pick.elapsedMs),
				empty: med(group.flatMap((r) => r.misses.flat().map((m) => m.elapsedMs))),
				tick: med(group.flatMap((r) => r.intervals)),
				motion: med(motions),
				maxMotion: fmt(Math.max(...motions)),
				frames: frames.map((seq) => seq.length),
				maxRenderGap: fmt(Math.max(...gaps)),
				triangles: [...new Set(frames.flat().map((v) => v.triangles))],
				tasks: group.map((r) => r.commits.map((c) => c.longTasks.map((t) => t.duration))),
			}),
		);
	}
}
