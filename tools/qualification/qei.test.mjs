import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import * as mounted from '../../apps/editor/tests/e2e/g4-stage-6b/witnesses.mjs';
import {
	acquireHostLock,
	attemptsFor,
	cachedReference,
	computeBase,
	createRun,
	evaluateWitness,
	expectedContext,
	inventoryOf,
	need,
	planPhases,
	readRuns,
	retentionFor,
	selectWitnesses,
	storeRoot,
	voidRun,
	witnessFingerprint,
} from './qei.mjs';

let repo;
const previousStore = process.env.QEI_STORE;
const previousCoordDir = process.env.BISKIQ_COORD_DIR;
const git = (...args) =>
	execFileSync('git', [
		'-C',
		repo,
		'-c',
		'user.name=t',
		'-c',
		'user.email=t@example.invalid',
		...args,
	]);

before(() => {
	repo = mkdtempSync(join(tmpdir(), 'qei-'));
	process.env.QEI_STORE = join(repo, '.git', 'qei-test');
	process.env.BISKIQ_COORD_DIR = join(repo, '.git', 'coord-test');
	git('init', '-q');
	mkdirSync(join(repo, 'src/deep'), { recursive: true });
	mkdirSync(join(repo, 'docs'));
	writeFileSync(join(repo, 'src/a.ts'), 'a');
	writeFileSync(join(repo, 'src/deep/b.ts'), 'b');
	writeFileSync(join(repo, 'docs/x.md'), 'x');
	git('add', '-A');
	git('commit', '-qm', 'base');
});
after(() => {
	if (previousStore === undefined) delete process.env.QEI_STORE;
	else process.env.QEI_STORE = previousStore;
	if (previousCoordDir === undefined) delete process.env.BISKIQ_COORD_DIR;
	else process.env.BISKIQ_COORD_DIR = previousCoordDir;
	rmSync(repo, { recursive: true, force: true });
});

const spec = { groups: { production: ['src'] }, environment: { host: 'h' }, config: { n: 1 } };
const witness = {
	id: 'w',
	owner: 'WS1',
	lane: 'ws1',
	context: 'independent',
	phases: ['read'],
	evaluate(o, gate) {
		gate('value', () => [need(o.row?.value, 'withheld') === 1, 'value is 1']);
	},
};
const programmeFor = (name) => ({
	PROGRAMME: name,
	PHASES: [
		{ id: 'boot', effect: 'action', requires: [] },
		{ id: 'read', effect: 'read', requires: ['boot'] },
	],
	WITNESSES: [witness],
	CAPABILITIES: {},
});
async function runOnce(programme, value, { failBoot = false, during } = {}) {
	const row = {};
	const run = createRun({ repo, programme, selected: ['w'], spec, observe: () => ({ row }) });
	await run.phase('boot', () => {
		if (failBoot) throw new Error('gpu lost');
	});
	await run.phase('read', () => {
		row.value = value;
		during?.();
	});
	return run.finish();
}
const current = (overrides = {}) =>
	witnessFingerprint(computeBase(repo, { ...spec, ...overrides }));
const retained = (programme, fingerprint = current()) =>
	retentionFor(readRuns(storeRoot(repo, programme.PROGRAMME)).runs, witness, fingerprint, {
		context: expectedContext(programme.PHASES, witness),
	});

test('mounted inventory matches the reviewed snapshot', () => {
	const path = new URL('../../apps/editor/tests/e2e/g4-stage-6b/inventory.json', import.meta.url);
	const actual = Object.fromEntries(mounted.WITNESSES.map((w) => [w.id, inventoryOf(w)]));
	assert.deepEqual(actual, JSON.parse(readFileSync(path, 'utf8')));
});

test('with nothing observed every mounted gate stays visible and no witness passes', () => {
	for (const w of mounted.WITNESSES) {
		const result = evaluateWitness(w, {});
		assert.deepEqual(
			result.gates.map((g) => g.id),
			inventoryOf(w),
		);
		assert.notEqual(result.verdict, 'pass', w.id);
	}
});

test('the full-scene publication gates read what was done, not what it is called', () => {
	const w = mounted.WITNESSES.find((item) => item.id === 'ws1.full-scene-g4-publication');
	const sources = ['west', 'centre', 'east', 'sun', 'moon', 'sky', 'sky-ground'];
	const replicates = Array.from({ length: 8 }, (_, i) => i);
	const good = () => ({
		labels: ['ws6-allocation', 'ws6-allocation-capped', 'ws6-launch-guide', 'limited'],
		guideKey: 'guide',
		detail: null,
		sources: [...sources],
		untransported: [],
		roots: 1_835_008,
		// Two milestones, as a real update commits them.
		rootRanges: [0, 4096].flatMap((firstOrdinal) =>
			sources.flatMap((sourceId) =>
				replicates.map((replicateIndex) => ({
					sourceId,
					replicateIndex,
					firstOrdinal,
					count: firstOrdinal ? 28_672 : 4096,
				})),
			),
		),
		gathered: [{ sourceId: 'sky', samplesPerCell: 32, flux: [0.5, 0.5, 0.5] }],
		receiverFamilies: [
			{ qualified: true, transport: 'lambert-q-rho' },
			{ qualified: false, transport: 'no-diffuse', metalness: 1 },
			{ qualified: false, transport: 'no-diffuse', metalness: 0, materialId: 'glass' },
		],
		casterAdmission: [
			{ kind: 'dielectric', admitted: true, materials: ['["glass",2,false]:[[1,1,1],0.6]'] },
		],
		memory: {
			uStoreWithheldReason: null,
			uStoreWithheldLeaves: 0,
			ledgerPeakLiveCpuBytes: 17 * 2 ** 20,
			ledgerCeilingCpuBytes: 320 * 2 ** 20,
			capacityPeakCpuBytes: 780 * 2 ** 20,
			capacityCeilingCpuBytes: 1024 * 2 ** 20,
		},
		variability: {
			replicates: 8,
			rootsPerReplicate: 32_768,
			perSource: Object.fromEntries(sources.map((id) => [id, { flux: 1 }])),
		},
		allocation: {
			status: 'allocated',
			planKey: 'plan',
			pilotReplicates: 8,
			unresolvedFlags: ['sparse-caster-support'],
			sources: sources.map((sourceId) => ({ sourceId, actualRootsPerReplicate: 32_768 })),
		},
		terminal: { casters: sources.map((sourceId) => ({ sourceId, casterId: 'orb' })), groups: [] },
	});
	const view = () => ({
		capacity: {
			limits: { cpu: 1024, gpu: 256, unified: 1024, peak: 1280 },
			peak: { cpu: 600, gpu: 116 },
			unified: { peak: 620 },
			overruns: 1,
			lastRefusal: { requiredBytes: 1100 },
		},
	});
	const failed = (change) => {
		const lastReport = good();
		const [stage, preview] = [view(), view()];
		change(lastReport, stage.capacity, preview.capacity);
		const { gates } = evaluateWitness(w, {
			row: { full: { snapshots: { stage: { ...stage, caustic: { lastReport } }, preview } } },
		});
		return [
			'labels.sky-caster-guided',
			'labels.no-refusal',
			'variability.roots-per-replicate',
			'roots.complete',
			'memory.ledger-within-ceiling',
			'memory.capacity-within-ceiling',
			'memory.views-within-budget',
		].filter((id) => gates.find((g) => g.id === `stage.${id}`).disposition !== 'pass');
	};
	const [sky, refusal, count, complete, memory, ledger, views] = [
		['labels.sky-caster-guided'],
		['labels.no-refusal'],
		['variability.roots-per-replicate'],
		['roots.complete'],
		['memory.capacity-within-ceiling'],
		['memory.ledger-within-ceiling'],
		['memory.views-within-budget'],
	];
	assert.deepEqual(
		failed(() => {}),
		[],
	);

	// The labels stay; the work behind them does not.
	assert.deepEqual(
		failed((r) => (r.gathered = [])),
		sky,
	);
	assert.deepEqual(
		failed((r) => (r.gathered[0].samplesPerCell = 0)),
		sky,
	);
	assert.deepEqual(
		failed((r) => (r.variability.perSource.sky.flux = 0)),
		sky,
	);
	assert.deepEqual(
		failed((r) => (r.guideKey = null)),
		sky,
	);
	// Only what receivers sample of the sky is left; nothing was traced from it.
	assert.deepEqual(
		failed((r) => (r.gathered[0].flux = [1, 1, 1])),
		sky,
	);
	// The sky has no guide, though other sources have one.
	assert.deepEqual(
		failed((r) => r.labels.push('ws6-launch-guide-unavailable')),
		['labels.sky-caster-guided', 'labels.no-refusal'],
	);

	for (const change of [
		(r) => (r.allocation.status = 'refused'),
		(r) => r.labels.push('ws6-allocation-untrusted'),
		(r) => r.labels.push('forward-refused'),
		(r) => r.labels.push('non-passive-transport'),
		(r) => r.untransported.push('sun'),
		(r) => (r.receiverFamilies[0].qualified = false),
		(r) => (r.memory.uStoreWithheldLeaves = 1),
		(r) => r.terminal.casters.pop(),
		(r) => (r.allocation.pilotReplicates = 0),
		(r) => r.labels.push('ws6-allocation-frozen'),
		(r) => r.labels.push('receiver-coarsened'),
		(r) => r.labels.push('capacity-limited'),
		(r) => (r.receiverFamilies = []),
		(r) => (r.receiverFamilies = [r.receiverFamilies[1]]),
		// Black cloth and a surface whose colour was lost are no pure metals.
		(r) => (r.receiverFamilies[1].metalness = 0),
		(r) => delete r.receiverFamilies[1].metalness,
		// Nor is a surface glass that no light was sent through, or a sheet, which has a matte share.
		(r) => (r.receiverFamilies[2].materialId = 'cloth'),
		(r) => (r.receiverFamilies[2].transport = 'not-wired'),
		(r) => (r.casterAdmission[0].materials = ['["glass",2,false]:rough-sheet:0.04']),
	])
		assert.deepEqual(failed(change), refusal, String(change));

	assert.deepEqual(
		failed((r) => (r.allocation.sources[2].actualRootsPerReplicate = 4096)),
		count,
	);
	assert.deepEqual(
		failed((r) => (r.variability.rootsPerReplicate = 4096)),
		count,
	);

	// One range left out and another counted twice: the total still agrees.
	assert.deepEqual(
		failed((r) => (r.rootRanges[0] = { ...r.rootRanges[1] })),
		complete,
	);
	assert.deepEqual(
		failed((r) => (r.rootRanges[0].firstOrdinal = 1)),
		complete,
	);
	assert.deepEqual(
		failed((r) => (r.roots -= 256)),
		complete,
	);

	assert.deepEqual(
		failed((r) => (r.memory.capacityPeakCpuBytes = 1025 * 2 ** 20)),
		memory,
	);
	assert.deepEqual(
		failed((r) => (r.memory.capacityPeakCpuBytes = 0)),
		memory,
	);
	assert.deepEqual(
		failed((r) => (r.memory.capacityPeakCpuBytes = Number.NaN)),
		memory,
	);
	assert.deepEqual(
		failed((r) => (r.memory.ledgerPeakLiveCpuBytes = 900 * 2 ** 20)),
		ledger,
	);
	for (const change of [
		(_, stage) => (stage.peak.gpu = 257),
		(_, stage) => (stage.peak.gpu = 0),
		(_, _stage, preview) => (preview.peak.cpu = 1025),
		(_, _stage, preview) => (preview.unified.peak = 1281),
		(_, _stage, preview) => (preview.lastRefusal.requiredBytes = 1281),
	])
		assert.deepEqual(failed(change), views, String(change));
	// A machine that was given more may use more.
	assert.deepEqual(
		failed((r) => {
			r.memory.capacityPeakCpuBytes = 1536 * 2 ** 20;
			r.memory.capacityCeilingCpuBytes = 2048 * 2 ** 20;
		}),
		[],
	);
});

test('the matched picture is fitted as traced and judged again as denoised', () => {
	const w = mounted.WITNESSES.find((item) => item.id === 'ws6.matched-g4-on-qualification');
	const failed = (change) => {
		const fit = () => ({
			weights: { ordinary: 1, retainedQ: 1, explicitU: 1 },
			relativeL1: 0.001,
			meanOrdinary: 100,
			meanAttributable: 50,
			meanDisplayed: 150,
		});
		const composition = {
			ordinary: { pixels: 9, offMean: 1, onMean: 1, relativeL1: 0 },
			composition: fit(),
			asTraced: 'weights refused',
			denoised: fit(),
			cleaned: true,
			samePass: { relativeL1: 0 },
			reason: null,
		};
		change(composition);
		const { gates } = evaluateWitness(w, { row: { g4Matched: { composition } } });
		return ['linear-adds-radiance', 'denoised-keeps-light'].filter(
			(id) => gates.find((g) => g.id === `matched-on.${id}`).disposition !== 'pass',
		);
	};
	assert.deepEqual(
		failed(() => {}),
		[],
	);
	for (const change of [
		(c) => (c.asTraced = null),
		(c) => (c.samePass = null),
		(c) => (c.samePass.relativeL1 = 0.02),
		(c) => (c.composition.weights.retainedQ = 1.011),
		(c) => (c.composition.relativeL1 = 0.011),
	])
		assert.deepEqual(failed(change), ['linear-adds-radiance'], String(change));
	for (const change of [
		(c) => (c.cleaned = false),
		(c) => (c.denoised = null),
		(c) => (c.denoised.meanDisplayed = 152),
		// Retained light is under 1% of the picture: neither the total nor L1 shows its loss.
		(c) => (c.denoised.weights.retainedQ = 0),
		(c) => (c.denoised.weights.explicitU = 0.9),
		(c) => (c.denoised.weights = null),
		(c) => (c.denoised.relativeL1 = 0.011),
	])
		assert.deepEqual(failed(change), ['denoised-keeps-light'], String(change));
});

test('a Preview without its own light fails WS8 publication', () => {
	const w = mounted.WITNESSES.find((item) => item.id === 'ws8.spectral-first-publication');
	const disposition = (caustic = {}, g3 = {}, shown = {}) => {
		const { gates } = evaluateWitness(w, {
			row: {
				full: {
					snapshots: {
						preview: {
							caustic: {
								lastStatus: 'published',
								running: false,
								transmissionFallback: null,
								...caustic,
							},
							g3: {
								caustic: { version: 'v1' },
								denoiser: { cleaned: 5, skipped: null },
								...shown,
							},
						},
					},
					g3: {
						preview: {
							final: true,
							epochCurrent: true,
							g4: {
								qualified: true,
								ownedPixels: 9,
								qualifiedPixels: 9,
								publicationVersion: 'v1',
							},
							...g3,
						},
					},
				},
			},
		});
		return gates.find((g) => g.id === 'ws8.spectral.preview.published').disposition;
	};
	assert.equal(disposition(), 'pass');
	assert.equal(
		disposition({ lastStatus: 'withheld', lastReason: 'forward-commit-refused' }),
		'fail',
	);
	assert.equal(disposition({ transmissionFallback: 'preview-approx-transmission' }), 'fail');
	assert.equal(disposition({}, { g4: null }), 'fail');
	assert.equal(disposition({}, { epochCurrent: false }), 'fail');
	assert.equal(disposition({}, {}, { caustic: { version: 'v2' } }), 'fail');
	assert.equal(disposition({}, {}, { denoiser: { cleaned: 0, skipped: null } }), 'fail');
	assert.equal(disposition({}, {}, { denoiser: { cleaned: 5, skipped: 'lost' } }), 'fail');
});

test('re-enabled caustics keep their guides and leave nothing out', () => {
	const w = mounted.WITNESSES.find((item) => item.id === 'ws0.full-g4-toggle');
	const disposition = (labels) =>
		evaluateWitness(w, {
			row: { fullCausticToggle: { onOutcome: { settled: true, state: { labels } } } },
		}).gates.find((g) => g.id === 'toggle.reenabled-labels').disposition;
	const labels = ['dielectric-caster-active', 'ws6-launch-guide'];
	assert.equal(disposition(labels), 'pass');
	for (const label of labels) assert.equal(disposition(labels.filter((l) => l !== label)), 'fail');
	assert.equal(disposition([...labels, 'ws6-launch-guide-unavailable']), 'fail');
	assert.equal(disposition([...labels, 'ws6-allocation-untrusted']), 'fail');
});

test('a brighter sky brings its own light times its gain and leaves the others alone', () => {
	const w = mounted.WITNESSES.find((item) => item.phases?.includes('journey-ws8-u-gain'));
	const disposition = (sky, sun, skyError = 3, sunError = 2) => {
		const view = (flux, u, error = [2, 2]) => ({
			caustic: {
				stage: {
					lastReport: {
						variability: {
							perSource: {
								sky: { flux: flux[0], standardError: error[0] },
								sun: { flux: flux[1], standardError: error[1] },
							},
						},
					},
				},
			},
			g3: {
				stage: {
					g4: { channels: { explicitU: { sum: u, nonzero: 9 }, combined: { sum: 9 + u } } },
				},
			},
		});
		const { gates } = evaluateWitness(w, {
			row: { ws8U: view([100, 100], 1), ws8UGain: view([sky, sun], 1.2, [skyError, sunError]) },
		});
		return gates.find((g) => g.id === 'ws8.gain.explicit-u-scales').disposition;
	};
	assert.equal(disposition(150, 100), 'pass');
	assert.equal(disposition(150 * (1 + 2e-8), 100), 'pass');
	// Another set of draws would agree within its noise; this light has the same ones.
	assert.equal(disposition(151, 99), 'fail');
	assert.equal(disposition(150, 150), 'fail');
	// The variance goes with the square of the gain, and only where there is one.
	assert.equal(disposition(150, 100, 2), 'fail');
	assert.equal(disposition(150, 100, 3, 3), 'fail');
});

test('kept light is recombined for a brighter sky, and nothing else changes its strength', () => {
	const w = mounted.WITNESSES.find((item) => item.phases?.includes('journey-ws8-u-gain'));
	const dispositions = (relight, labels = ['relight-reused', 'u-store-relit'], memory = {}) => {
		const kept = {
			uStoreEntries: 6,
			uStoreEvents: 40,
			uStoreWithheldReason: null,
			uStoreWithheldLeaves: 0,
		};
		const view = (lastReport) => ({ caustic: { stage: { lastReport } } });
		const { gates } = evaluateWitness(w, {
			row: {
				ws8U: view({ labels: ['u-store-built'], memory: kept }),
				ws8UGain: view({
					labels,
					memory: { ...kept, ...memory },
					lifecycle: {
						relight: {
							mode: 'recombined',
							outcome: 'recombined',
							forwardSkipped: true,
							statisticsRecomputed: true,
							missReason: null,
							gains: { sky: 1.5, sun: 1 },
							...relight,
						},
					},
				}),
			},
		});
		return ['relight-report', 'store-relit'].map(
			(id) => gates.find((g) => g.id === `ws8.gain.${id}`).disposition,
		);
	};
	assert.deepEqual(dispositions({}), ['pass', 'pass']);
	assert.deepEqual(dispositions({ gains: { sky: 1.5, sun: 1.5 } }), ['fail', 'pass']);
	assert.deepEqual(dispositions({ gains: { sun: 1 } }), ['fail', 'pass']);
	assert.deepEqual(dispositions({ mode: 'traced', outcome: 'retained', forwardSkipped: false }), [
		'fail',
		'pass',
	]);
	assert.deepEqual(dispositions({}, ['relight-reused', 'u-store-built']), ['pass', 'fail']);
	assert.deepEqual(dispositions({}, undefined, { uStoreEvents: 41 }), ['pass', 'fail']);
});

test('an unfinished or early-withheld Preview job does not pass the refusal gates', () => {
	const w = mounted.WITNESSES.find((item) => item.id === 'ws1.preview-initial-publication');
	const ids = ['root-history-valid', 'forward-commit-accepted', 'no-transmission-fallback'].map(
		(id) => `preview.initial-g4.${id}`,
	);
	const dispositions = (state) => {
		const { gates } = evaluateWitness(w, {
			row: {
				initialPreviewCausticOutcome: {
					state: { running: false, transmissionFallback: null, labels: [], ...state },
				},
			},
		});
		return ids.map((id) => gates.find((g) => g.id === id).disposition);
	};
	assert.deepEqual(
		dispositions({ lastStatus: 'withheld', lastReason: 'ordinary-partition-unqualified' }),
		['not-observed', 'not-observed', 'not-observed'],
	);
	assert.deepEqual(
		dispositions({
			lastStatus: 'withheld',
			lastReason: 'forward-commit-refused',
			detail: 'invalid-root-history',
		}),
		['fail', 'fail', 'not-observed'],
	);
	assert.deepEqual(dispositions({ lastStatus: 'published', lastReason: null }), [
		'pass',
		'pass',
		'pass',
	]);
	assert.deepEqual(dispositions({ lastStatus: 'published', running: true }), [
		'not-observed',
		'not-observed',
		'not-observed',
	]);
});

test('conditionally emitted and undeclared gates fail', () => {
	const conditional = {
		id: 'c',
		evaluate(o, gate) {
			if (!o.hide) gate('declared', () => [true, '']);
			if (o.hide) gate('extra', () => [true, '']);
		},
	};
	const { gates } = evaluateWitness(conditional, { hide: true });
	assert.deepEqual(
		gates.map((g) => [g.id, g.disposition]),
		[
			['declared', 'fail'],
			['extra', 'fail'],
		],
	);
});

test('the Preview witness runs without Stage convergence or journeys', () => {
	const pick = (id) => mounted.WITNESSES.find((w) => w.id === id);
	assert.deepEqual(planPhases(mounted.PHASES, [pick('ws1.preview-initial-publication')]), [
		'boot',
		'load',
		'caustic-terminal-preview',
		'preview-post-g4-settle',
		'collect-full',
	]);
	// A canonical witness runs every action up to its own last phase.
	const order = mounted.PHASES.map((p) => p.id);
	const last = Math.max(...pick('ws4.lifecycle').phases.map((id) => order.indexOf(id)));
	assert.equal(order[last], 'interaction-burst');
	const actions = mounted.PHASES.slice(0, last + 1)
		.filter((p) => p.effect === 'action')
		.map((p) => p.id);
	const lifecycle = planPhases(mounted.PHASES, [pick('ws4.lifecycle')]);
	for (const id of actions) assert.ok(lifecycle.includes(id), id);
	for (const id of [
		'journey-ws8-u',
		'journey-ws8-u-gain',
		'journey-ws8-dielectric',
		'journey-ws8-medium-edit',
	]) {
		assert.ok(!lifecycle.includes(id), `${id} is appended after the canonical lifecycle history`);
	}
});

test('the WS1 lane has no witness waiting on WS6 or WS8', () => {
	for (const id of selectWitnesses(mounted, mounted.LANES, { lane: 'ws1' })) {
		assert.deepEqual(mounted.WITNESSES.find((w) => w.id === id).capabilities ?? [], []);
	}
});

test('unlanded capability is outstanding, not pass', () => {
	assert.equal(
		evaluateWitness(witness, { row: { value: 1 } }, { pendingCapabilities: ['x'] }).verdict,
		'outstanding',
	);
});

test('unrelated changes keep evidence; relevant, transitive and unknown inputs do not', async () => {
	const programme = programmeFor('invalidation');
	assert.equal((await runOnce(programme, 1)).evidenceTier, 'acceptance');
	writeFileSync(join(repo, 'docs/x.md'), 'changed');
	assert.ok(retained(programme).retained);
	writeFileSync(join(repo, 'src/deep/b.ts'), 'changed');
	const stale = retained(programme);
	assert.equal(stale.retained, null);
	assert.deepEqual(stale.explain[0].reasons, ['changed: group:production']);
	git('checkout', '-q', '--', '.');
	assert.ok(retained(programme).retained);
	assert.equal(retained(programme, current({ environment: { host: 'other' } })).retained, null);
	const unknown = retained(programme, current({ groups: { ...spec.groups, added: ['docs'] } }));
	assert.match(unknown.explain[0].reasons.join(), /unknown: group:added/);
});

test('an unresolvable dependency group is reported unknown', () => {
	assert.equal(computeBase(repo, { ...spec, groups: { gone: ['missing'] } }).unknown.length, 1);
});

test('a source change during a run invalidates its evidence', async () => {
	const programme = programmeFor('midrun');
	const manifest = await runOnce(programme, 1, {
		during: () => writeFileSync(join(repo, 'src/a.ts'), 'mid'),
	});
	assert.equal(manifest.evidenceTier, 'diagnostic');
	assert.equal(retained(programme).retained, null);
	git('checkout', '-q', '--', '.');
	assert.equal(retained(programme).retained, null);
});

test('a failed prerequisite blocks its witness; voiding needs a reason', async () => {
	const programme = programmeFor('blocked');
	const manifest = await runOnce(programme, 1, { failBoot: true });
	assert.equal(manifest.status, 'aborted');
	assert.equal(manifest.witnesses[0].verdict, 'blocked');
	const root = storeRoot(repo, 'blocked');
	assert.throws(() => voidRun(root, manifest.runId, ''));
	voidRun(root, manifest.runId, 'gpu process killed by host');
	assert.equal(retained(programme).retained, null);
});

test('a rerun never hides an earlier compatible failure', async () => {
	const programme = programmeFor('rerun');
	await runOnce(programme, 0);
	assert.equal(retained(programme).retained.record.verdict, 'fail');
	await new Promise((resolve) => setTimeout(resolve, 1100));
	await runOnce(programme, 1);
	const { runs } = readRuns(storeRoot(repo, 'rerun'));
	assert.deepEqual(
		attemptsFor(runs, 'w', current()).map((a) => a.verdict),
		['fail', 'pass'],
	);
});

test('references are reused only for identical provenance and intact content', async () => {
	const root = storeRoot(repo, 'references');
	const provenance = {
		problem: 'p',
		algorithm: 'v1',
		precision: 1e-3,
		sampling: 's',
		generator: 'g',
	};
	let calls = 0;
	const get = (extra) => cachedReference(root, { ...provenance, ...extra }, () => ({ n: ++calls }));
	const first = await get();
	assert.equal((await get()).reused, true);
	assert.equal((await get({ algorithm: 'v2' })).reused, false);
	writeFileSync(join(root, 'references', first.key, 'artifact.json'), '{"n":99}');
	assert.equal((await get()).reused, false);
	await assert.rejects(
		cachedReference(root, { problem: 'p' }, () => 1),
		/lacks algorithm/,
	);
});

test('the host lock is exclusive and released', () => {
	const root = storeRoot(repo, 'lock');
	const release = acquireHostLock(root, { owner: 'a' });
	assert.throws(() => acquireHostLock(root, { owner: 'b' }), { code: 'QEI_LOCKED' });
	release();
	acquireHostLock(root, { owner: 'b' })();
});
