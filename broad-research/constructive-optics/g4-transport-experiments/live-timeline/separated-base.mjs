/**
 * G4 CP09A and CP09B: a base published before its fine plan, against the production order.
 *
 * Arms are made by rewriting the sources as Vite serves them, so the repository stays as it is. A
 * rewrite that no longer finds its place fails the run. It is an experiment and no controller: it
 * keeps its state on `globalThis` and its fine plan may begin only once the base is done.
 *
 *   node tools/qualification/coord.mjs run --class=gpu-timing --owner=<who> --label=separated -- \
 *     node broad-research/constructive-optics/g4-transport-experiments/live-timeline/separated-base.mjs
 *
 *   WORLD=gallery|hall     STEPS=cold,move     LIMIT=180 (seconds a step)
 *   ARM=control|one-look|control-delay-fine|separated|separated-delay-fine|separated-delay-base
 *   DELAY_MS=3000          PROBES=1|0 (linear probes at the base and the final draw)
 *   OPEN_BLOCKS=1          the extension opens the CPU's blocks for its own ranges
 *   ROOM_MIB=<n>           so much more GPU room in the worker; a probe of cause, not a setting
 *   OUT_DIR, TAG           where the record goes, by default the system's temporary folder
 */
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dir = dirname(fileURLToPath(import.meta.url));
const REPO = join(__dir, '../../../..');
const ED = join(REPO, 'apps/editor');
const req = createRequire(join(ED, 'package.json'));
const { createServer } = await import(pathToFileURL(req.resolve('vite')).href);
const { chromium } = req('playwright');
const { observeDraws, measureStep } = await import(
	pathToFileURL(join(REPO, 'broad-research/constructive-optics/g4-transport-experiments/live-timeline/timeline-clocks.mjs')).href
);

const WORLD = process.env.WORLD ?? 'gallery';
const STEPS = (process.env.STEPS ?? 'cold').split(',').filter(Boolean);
const ARM = process.env.ARM ?? 'control';
const DELAY_MS = Number(process.env.DELAY_MS ?? 3000);
const PROBES = (process.env.PROBES ?? '1') !== '0';
const LIMIT_S = Number(process.env.LIMIT ?? 180);
const OUT_DIR = process.env.OUT_DIR ?? join(tmpdir(), 'g4-separated-base');
const TAG = process.env.TAG ?? `${WORLD}-${ARM}`;

const VALID_ARMS = new Set([
	'control',
	'one-look',
	'control-delay-fine',
	'separated',
	'separated-delay-fine',
	'separated-delay-base',
]);
if (!VALID_ARMS.has(ARM)) {
	throw new Error(`Invalid ARM=${ARM}; expected one of ${[...VALID_ARMS].join(', ')}`);
}
const IS_SEPARATED = ARM.startsWith('separated');

mkdirSync(OUT_DIR, { recursive: true });

// Linear probe definitions (world points visible in the Gallery & Hall poses).
// Retained by probe ID and draw pass (base vs final) per PR #650 amendment.
const PROBE_POINTS = {
	gallery: [
		{ id: 'gallery:centre-floor-orb', position: [6.9, 0.02, 5.9] },
		{ id: 'gallery:centre-floor-south', position: [7.0, 0.02, 8.0] },
		{ id: 'gallery:matte-artwork', position: [7.5, 0.04, 3.35] },
		{ id: 'gallery:glass-orb-plinth', position: [6.2, 1.0, 4.35] },
		{ id: 'gallery:west-floor-mirror', position: [2.9, 0.02, 3.6] },
	],
	hall: [
		{ id: 'hall:nave-floor-centre', position: [12.0, 0.02, 10.0] },
		{ id: 'hall:nave-floor-orb', position: [12.0, 0.02, 8.0] },
		{ id: 'hall:nave-floor-south', position: [12.0, 0.02, 13.0] },
		{ id: 'hall:north-wall-mid', position: [12.0, 2.0, 0.3] },
		{ id: 'hall:east-aisle-floor', position: [16.5, 0.02, 10.0] },
	],
};

/** Helper for strict single/multi-match source transform so silent misses fail fast. */
function replaceExact(code, needle, replacement, label, count = 1) {
	let idx = 0;
	let found = 0;
	let out = '';
	while (true) {
		const at = code.indexOf(needle, idx);
		if (at < 0) break;
		out += code.slice(idx, at) + replacement;
		idx = at + needle.length;
		found += 1;
	}
	out += code.slice(idx);
	if (found !== count) {
		throw new Error(`[cp09a transform] Hook "${label}" matched ${found} times (expected ${count})`);
	}
	return out;
}

const MARK_HELPER = `
const __cp09Mark = (name: string, meta?: Record<string, unknown>) => {
	const g = globalThis as any;
	const arr = (g.__cp09Marks ??= []);
	arr.push({ t: performance.timeOrigin + performance.now(), name, ...(meta ? { meta } : {}) });
};
`;

const appliedTransforms = new Set();

function cp09VitePlugin() {
	return {
		name: 'cp09a-instrumentation-and-ablation',
		enforce: 'pre',
		transform(code, rawId) {
			try {
			const id = rawId.split('?')[0];

			// 1. ws6-caustic-continuation.ts
			if (id.endsWith('/src/lib/render/g4/ws6-caustic-continuation.ts')) {
				appliedTransforms.add('ws6-caustic-continuation.ts');
				let out = MARK_HELPER + '\n' + code;

				// Session-level setup markers (to dissect beginLook -> traceAhead gap)
				out = replaceExact(
					out,
					`const tResReady0 = performance.now();`,
					`__cp09Mark('session:resident-ready:start', { kind, hasSettled: Boolean(settled) }); const tResReady0 = performance.now();`,
					'session:resident-ready:start',
				);
				out = replaceExact(
					out,
					`timings['resident-ready'] =\n\t\t\t\t\t\t(timings['resident-ready'] ?? 0) + (performance.now() - tResReady0);`,
					`timings['resident-ready'] =\n\t\t\t\t\t\t(timings['resident-ready'] ?? 0) + (performance.now() - tResReady0); __cp09Mark('session:resident-ready:done', { kind, hasSettled: Boolean(settled) });`,
					'session:resident-ready:done',
				);
				out = replaceExact(
					out,
					`const gathering = createGatheredLightSteps({`,
					`__cp09Mark('session:gather-setup:start', { kind, hasSettled: Boolean(settled) }); const gathering = createGatheredLightSteps({`,
					'session:gather-setup:start',
				);
				out = replaceExact(
					out,
					`help?.gather(light.setup, {`,
					`__cp09Mark('session:gather-asked', { kind, hasSettled: Boolean(settled), sources: light.setup.sources.length }); help?.gather(light.setup, {`,
					'session:gather-asked',
				);
				out = replaceExact(
					out,
					`if (keptReceivers) {`,
					`__cp09Mark('session:receivers-check', { kind, hasSettled: Boolean(settled), kept: Boolean(keptReceivers), cached: Boolean(cached) }); if (keptReceivers) {`,
					'session:receivers-check',
				);
				out = replaceExact(
					out,
					`const base = await buildBaseReceivers(`,
					`__cp09Mark('alloc:base-receivers:start'); const base = await buildBaseReceivers(`,
					'alloc:base-receivers:start',
				);
				out = replaceExact(
					out,
					`chargeCuts(scene, capacity);`,
					`chargeCuts(scene, capacity); __cp09Mark('alloc:base-receivers:done', { ok: base.ok, leaves: base.ok ? (base.built?.mesh?.leafCount ?? 0) : 0 });`,
					'alloc:base-receivers:done',
				);
				out = replaceExact(
					out,
					`labels.add(\`resident-light-brought:\${reason}\`);`,
					`labels.add(\`resident-light-brought:\${reason}\`); { const __s = sharedCapacity?.stats?.(); __cp09Mark('cp09b:light-brought', { reason, limits: __s?.limits, used: __s?.used, refusals: __s?.refusals, lastRefusal: __s?.lastRefusal, gpuOwners: Object.fromEntries(Object.entries(__s?.owners ?? {}).filter(([, v]) => (v as any).gpu > 4e6).map(([k, v]) => [k, (v as any).gpu])), scratch: __s?.scratchOwners }); }`,
					'cp09b:light-brought',
				);
				out = replaceExact(
					out,
					`runResidentPilots({`,
					`(__cp09Mark('alloc:pilots:start'), runResidentPilots)({`,
					'alloc:pilots:start',
				);
				out = replaceExact(
					out,
					`choosePathBudget({`,
					`(__cp09Mark('alloc:aims:start'), choosePathBudget)({`,
					'alloc:aims:start',
				);
				out = replaceExact(
					out,
					`pilotCells = await endedOnStop(sums, sums.cells(WS6_ADAPTIVE_FLOOR_M));`,
					`__cp09Mark('alloc:sums-cells:start'); pilotCells = await endedOnStop(sums, sums.cells(WS6_ADAPTIVE_FLOOR_M)); __cp09Mark('alloc:sums-cells:done');`,
					'alloc:sums-cells',
				);
				out = replaceExact(
					out,
					`const pageDecisions = evaluateAdaptivePageSplits({`,
					`__cp09Mark('alloc:adaptive-splits:start'); const pageDecisions = evaluateAdaptivePageSplits({`,
					'alloc:adaptive-splits:start',
				);
				out = replaceExact(
					out,
					`if (selection.refined) {\n\t\t\t\t\tactiveMesh = selection.mesh;`,
					`__cp09Mark('alloc:adaptive-partition:done', { refined: selection.refined, leaves: selection.mesh.leafCount }); if (selection.refined) {\n\t\t\t\t\tactiveMesh = selection.mesh;`,
					'alloc:adaptive-partition:done',
				);
				out = replaceExact(
					out,
					`const words = observers.planarAhead && observers.planarHelp ? discoverOwnWords() : null;`,
					`__cp09Mark('alloc:refined-support:done', { leaves: activeMesh.leafCount }); const words = observers.planarAhead && observers.planarHelp ? discoverOwnWords() : null;`,
					'alloc:refined-support:done',
				);
				out = replaceExact(
					out,
					`observers.beginLook(look.plan);`,
					`__cp09Mark('alloc:begin-look', { sources: look.plan.sources.length }); observers.beginLook(look.plan);` +
						(ARM === 'control-delay-fine'
							? ` __cp09Mark('alloc:artificial-fine-delay:start', { delayMs: ${DELAY_MS} }); await new Promise((r) => setTimeout(r, ${DELAY_MS})); __cp09Mark('alloc:artificial-fine-delay:done');`
							: ''),
					'alloc:begin-look',
				);
				out = replaceExact(
					out,
					`const paged = await runCooperativeSteps(\n\t\t\t\t\tresidentPageDirectorySteps(activeMesh),`,
					`__cp09Mark('alloc:fine-plan:start'); const paged = await runCooperativeSteps(\n\t\t\t\t\tresidentPageDirectorySteps(activeMesh),`,
					'alloc:fine-plan:start',
				);
				out = replaceExact(
					out,
					`const displayFootprints = fpInc.footprints;`,
					`const displayFootprints = fpInc.footprints; __cp09Mark('alloc:footprints:done');`,
					'alloc:footprints:done',
				);
				out = replaceExact(
					out,
					`const regions = regionRun.value;`,
					`const regions = regionRun.value; __cp09Mark('alloc:regions:done', { count: regions.length });`,
					'alloc:regions:done',
				);
				out = replaceExact(
					out,
					`spread = await endedOnStop(sums, sums.spread(regions, activeMesh));`,
					`__cp09Mark('alloc:spread:start'); spread = await endedOnStop(sums, sums.spread(regions, activeMesh)); __cp09Mark('alloc:spread:done', { hasSpread: Boolean(spread), stopped: designStopped() });`,
					'alloc:spread',
				);
				out = replaceExact(
					out,
					`ws6ValidationAllocationSteps({`,
					`(__cp09Mark('alloc:validation-alloc:start'), ws6ValidationAllocationSteps)({`,
					'alloc:validation-alloc:start',
				);
				out = replaceExact(
					out,
					`const sealing = ws6ProductionPlanSteps({`,
					`__cp09Mark('alloc:seal-plan:start'); const sealing = ws6ProductionPlanSteps({`,
					'alloc:seal-plan:start',
					2,
				);
				out = replaceExact(
					out,
					`const allocatedPlan = created.plan;`,
					`const allocatedPlan = created.plan; __cp09Mark('alloc:seal-plan:done', { milestones: allocatedPlan.milestones.length, sources: allocatedPlan.sources.map((s) => ({ id: s.sourceId, target: s.targetPerReplicate, base: s.milestones[0]?.cumulativePerReplicate })) });`,
					'alloc:seal-plan:done',
				);

				// Optional ARM=one-look: force full-only (no first look milestone)
				if (ARM === 'one-look') {
					out = replaceExact(
						out,
						`: recorded || observers.paths\n\t\t\t\t\t\t\t? { twoLooks: true }`,
						`: recorded || observers.paths\n\t\t\t\t\t\t\t? { oneLook: true }`,
						'one-look-override',
					);
				}

				// Look session markers
				out = replaceExact(
					out,
					`traceAhead(look.milestones[0]!.ranges, look.replicateCount);`,
					`__cp09Mark('look:trace-ahead-0:start'); traceAhead(look.milestones[0]!.ranges, look.replicateCount);` +
						(IS_SEPARATED ? ` (globalThis as any).__cp09BaseBusy = false;` : '') +
						` aheadDone.then(() => __cp09Mark('look:trace-ahead-0:all-done'));`,
					'look:trace-ahead-0:start',
				);
				out = replaceExact(
					out,
					`const whole = await untilHalted(settled);`,
					`__cp09Mark('look:until-halted:enter'); const whole = await untilHalted(settled); __cp09Mark('look:until-halted:exit', { adopted: Boolean(whole?.value) });`,
					'look:until-halted',
				);
				out = replaceExact(
					out,
					`scoring = await openScoringOfPlan();\n\t\t\tchargeScoring();`,
					`__cp09Mark('look:admit-plan:done'); scoring = await openScoringOfPlan(); chargeScoring(); __cp09Mark('look:open-scoring:done', { hasScoring: Boolean(scoring) });`,
					'look:open-scoring',
				);

				// Per-source traceAhead completion marker
				out = replaceExact(
					out,
					`const traced = aheadDone.then(async () => {\n\t\t\t\t\tif (over() || !residentSources.has(sourceId)) return null;`,
					`const traced = aheadDone.then(async () => {\n\t\t\t\t\tif (over() || !residentSources.has(sourceId)) return null;\n\t\t\t\t\t__cp09Mark('trace-ahead:source-start', { sourceId, firstOrdinal, count });`,
					'trace-ahead:source-start',
				);

				// traceResidentSource markers (wait vs countTraced)
				out = replaceExact(
					out,
					`const found = tracedAhead.get(aheadKey(sourceId, firstOrdinal, rootsPerReplicate));`,
					`__cp09Mark('step:trace-source:start', { sourceId, firstOrdinal, rootsPerReplicate, hadAhead: tracedAhead.has(aheadKey(sourceId, firstOrdinal, rootsPerReplicate)) }); const found = tracedAhead.get(aheadKey(sourceId, firstOrdinal, rootsPerReplicate));`,
					'step:trace-source:start',
				);
				out = replaceExact(
					out,
					`if (scoring && residentScored.get(sourceId) !== null) {\n\t\t\t\tconst counted = await countTraced(scoring.table, sourceId, res.scored, replicates);`,
					`__cp09Mark('step:trace-source:gpu-done', { sourceId, firstOrdinal, rootsPerReplicate, hasNotes: Boolean(res.scored?.notes), looseCount: res.scored?.loose?.length ?? 0 }); if (scoring && residentScored.get(sourceId) !== null) { __cp09Mark('step:count-traced:start', { sourceId }); const counted = await countTraced(scoring.table, sourceId, res.scored, replicates); __cp09Mark('step:count-traced:done', { sourceId });`,
					'step:count-traced',
				);

				// finishGathering markers (planar vs gather)
				out = replaceExact(
					out,
					`const finishGathering = async (): Promise<CausticContinuationRefusal | null> => {\n\t\t\tif (planarPromise) {`,
					`const finishGathering = async (): Promise<CausticContinuationRefusal | null> => {\n\t\t\t__cp09Mark('step:finish-gathering:start', { hasPlanar: Boolean(planarPromise), hasGather: Boolean(gatheredLight) });\n\t\t\tif (planarPromise) {`,
					'step:finish-gathering:start',
				);
				out = replaceExact(
					out,
					`if (!gatheredLight) return null;\n\t\t\tconst tGf0 = performance.now();`,
					`__cp09Mark('step:planar:done'); if (!gatheredLight) return null;\n\t\t\tconst tGf0 = performance.now();`,
					'step:planar:done',
				);
				out = replaceExact(
					out,
					`timings['gather-finish'] = (timings['gather-finish'] ?? 0) + (performance.now() - tGf0);`,
					`timings['gather-finish'] = (timings['gather-finish'] ?? 0) + (performance.now() - tGf0); __cp09Mark('step:gather:done', { waitMs: +(performance.now() - tGf0).toFixed(1) });`,
					'step:gather:done',
				);

				// Step enter / traceAhead(next) / executeStep / D1 / RHS / coupled-D1 / pub-prepare markers
				out = replaceExact(
					out,
					`const next = plan.milestones[stepInput.step + 1];\n\t\t\t\t\t\tif (next && !relightMode) traceAhead(next.ranges, plan.replicateCount);\n\t\t\t\t\t\tphase('forward');\n\t\t\t\t\t\tconst outcome = await executeStep(!stepInput.finalSeal);`,
					`const next = plan.milestones[stepInput.step + 1];\n\t\t\t\t\t\tif (next && !relightMode) { __cp09Mark('step:trace-ahead-next', { nextStep: stepInput.step + 1 }); traceAhead(next.ranges, plan.replicateCount); }\n\t\t\t\t\t\tphase('forward');\n\t\t\t\t\t\t__cp09Mark('step:execute:start', { step: stepInput.step, finalSeal: stepInput.finalSeal });\n\t\t\t\t\t\tconst outcome = await executeStep(!stepInput.finalSeal);\n\t\t\t\t\t\t__cp09Mark('step:execute:done', { step: stepInput.step, finalSeal: stepInput.finalSeal, status: outcome.status });`,
					'step:execute',
				);
				out = replaceExact(
					out,
					`if (d1.waitUntilIdle) {\n\t\t\t\t\tsliceClock.endUnit();\n\t\t\t\t\tconst ready = await d1.waitUntilIdle(halted);`,
					`__cp09Mark('step:d1-idle:start', { holdScratch }); if (d1.waitUntilIdle) {\n\t\t\t\t\tsliceClock.endUnit();\n\t\t\t\t\tconst ready = await d1.waitUntilIdle(halted); __cp09Mark('step:d1-idle:done', { holdScratch, ready });`,
					'step:d1-idle',
				);
				out = replaceExact(
					out,
					`phase('rhs');`,
					`phase('rhs'); __cp09Mark('step:rhs:done', { holdScratch });`,
					'step:rhs:done',
				);
				out = replaceExact(
					out,
					`phase('coupled-d1');`,
					`phase('coupled-d1'); __cp09Mark('step:coupled-d1:done', { holdScratch });`,
					'step:coupled-d1:done',
				);
				out = replaceExact(
					out,
					`sliceClock.beginUnit('publication-prepare');`,
					`__cp09Mark('step:pub-prepare:start', { holdScratch }); sliceClock.beginUnit('publication-prepare');`,
					'step:pub-prepare:start',
				);
				out = replaceExact(
					out,
					`phase('reconstruction');`,
					`phase('reconstruction'); __cp09Mark('step:reconstruction:done', { holdScratch });`,
					'step:reconstruction:done',
				);
				out = replaceExact(
					out,
					`sliceClock.beginUnit('ws6-terminal-checks');`,
					`__cp09Mark('step:terminal-checks:start'); sliceClock.beginUnit('ws6-terminal-checks');`,
					'step:terminal-checks:start',
				);
				out = replaceExact(
					out,
					`if (!holdScratch) releaseStore();`,
					`if (!holdScratch) { __cp09Mark('step:terminal-checks:done'); releaseStore(); }`,
					'step:terminal-checks:done',
				);

				// ================================================================
				// ARM=separated / separated-delay-fine / separated-delay-base
				// Common-plan ablation: publish base `look.plan` IMMEDIATELY when
				// base trace + gather + planar finish, without waiting for Phase C
				// fine planning (validation regions, spread, allocation, sealing,
				// openScoringOfPlan, countTraced), and without traceAhead(step 1)
				// contending ahead of base executeStep(true). Then run Phase C +
				// deferred countTraced + step 1 on the SAME continuation!
				// ================================================================
				if (IS_SEPARATED) {
					// 1) In allocateCausticProductionPlan: split right after beginLook!
					//    Wrap Phase C (lines 3472-3640) in `__cp09PhaseC` and Phase C sealing (lines 3720-3902)
					//    in `__cp09FinishAll`, storing the combined promise on globalThis.__cp09FinePlan and
					//    returning `{ ok: true, plan: look.plan, ... }` immediately!
					out = replaceExact(
						out,
						`let design: {`,
						`let __cp09BasePlan: Ws6ProductionPlan | null = null;
			let __cp09BaseAlloc: CausticAllocationReport | null = null;
			let __cp09PhaseC: (() => Promise<any>) | null = null;
			let design: {`,
						'separated-decls',
					);
					out = replaceExact(
						out,
						`if (look.ok) {\n\t\t\t\t\t\tif (selection.refined) designs?.fitted(activeMesh);\n\t\t\t\t\t\t__cp09Mark('alloc:begin-look', { sources: look.plan.sources.length }); observers.beginLook(look.plan);\n\t\t\t\t\t}\n\t\t\t\t}\n\t\t\t\t// The same pilot supplies every allocation mean, variance and cost, read on\n\t\t\t\t// the selected mesh. It never enters the estimate, so choosing cells and\n\t\t\t\t// root counts from one block biases neither.\n\t\t\t\t__cp09Mark('alloc:fine-plan:start');`,
						`if (look.ok) {
						if (selection.refined) designs?.fitted(activeMesh);
						(globalThis as any).__cp09BaseBusy = true;
						__cp09Mark('alloc:begin-look', { sources: look.plan.sources.length }); observers.beginLook(look.plan);
						__cp09BasePlan = look.plan;
						__cp09BaseAlloc = {
							status: 'allocated',
							reason: null,
							planKey: __cp09BasePlan.planKey,
							pilotReplicates: WS6_REPLICATE_COUNT,
							pilotRootsPerReplicate: 1024,
							sources: __cp09BasePlan.sources.map((s) => ({
								sourceId: s.sourceId,
								allocatedRoots: s.targetRoots,
								actualRootsPerReplicate: s.targetPerReplicate,
								budgetCapped: false,
								sparse: false,
								unresolvedFlags: [],
							})),
							unresolvedFlags: [],
							budgetCapped: false,
							receiver: { leaves: activeMesh.leafCount, bytes: receiverAccountedBytes },
						};
					}
				}
				__cp09PhaseC = async () => {
					await new Promise((r) => setTimeout(r, 0));
					while ((globalThis as any).__cp09BaseBusy) await new Promise((r) => setTimeout(r, 4));
					${
						ARM === 'separated-delay-fine'
							? `__cp09Mark('alloc:artificial-fine-delay:start', { delayMs: ${DELAY_MS} }); await new Promise((r) => setTimeout(r, ${DELAY_MS})); __cp09Mark('alloc:artificial-fine-delay:done');`
							: ''
					}
					__cp09Mark('alloc:fine-plan:start');`,
						'separated-split-start',
					);

					out = replaceExact(
						out,
						`design = { allocation, pilotPerReplicate };\n\t\t\t}`,
						`design = { allocation, pilotPerReplicate };
					return null;
				};
			}`,
						'separated-phase-c-end',
					);

					out = replaceExact(
						out,
						`} else if (kind === 'allocate') {\n\t\t\t\tconst allocated = design!.allocation.result;`,
						`} else if (kind === 'allocate') {
				const __cp09FinishAll = async () => {
					try {
						const phaseCErr = __cp09PhaseC ? await __cp09PhaseC() : null;
						if (phaseCErr) return phaseCErr;
						while ((globalThis as any).__cp09BaseBusy) await new Promise((r) => setTimeout(r, 4));
						const allocated = design!.allocation.result;`,
						'separated-seal-wrap-start',
					);

					out = replaceExact(
						out,
						`return {\n\t\t\t\t\tok: true,\n\t\t\t\t\tplan: allocatedPlan,\n\t\t\t\t\tmesh: activeMesh,\n\t\t\t\t\tallocation: allocationReport,\n\t\t\t\t\tguideKey,\n\t\t\t\t\tlabels: Object.freeze([...labels].sort()),\n\t\t\t\t};\n\t\t\t} else {`,
						`return {
							ok: true,
							plan: allocatedPlan,
							mesh: activeMesh,
							allocation: allocationReport,
							guideKey,
							labels: Object.freeze([...labels].sort()),
						};
					} catch (err) {
						return failOpen(refuse('withheld', 'cp09-fine-plan-error', err instanceof Error ? err.message : String(err)));
					}
				};
				if (__cp09BasePlan && __cp09BaseAlloc) {
					const __cp09SavedEndPilotSums = endPilotSums;
					endPilotSums = undefined;
					const __cp09FinePromise = __cp09FinishAll().finally(() => __cp09SavedEndPilotSums?.());
					(globalThis as any).__cp09FinePlan = {
						epoch,
						basePlanKey: __cp09BasePlan.planKey,
						promise: __cp09FinePromise,
					};
					__cp09Mark('alloc:base-plan-ready', { planKey: __cp09BasePlan.planKey });
					return {
						ok: true,
						plan: __cp09BasePlan,
						mesh: activeMesh,
						allocation: { ...__cp09BaseAlloc, cp09BaseOnly: true } as any,
						guideKey,
						labels: Object.freeze([...labels, 'cp09-separated-base'].sort()),
					};
				}
				return await __cp09FinishAll();
			} else {`,
						'separated-split-end',
					);

					// 2) Keep deferred base notes when scoring is null on step 0, and add `upgradePlan(fullIdentity)` on continuation!
					out = replaceExact(
						out,
						`const residentScored = new Map<string, ScoredRoots | null>();`,
						`const residentScored = new Map<string, ScoredRoots | null>();
		const __cp09DeferredNotes = new Map<string, { scored: ScoredOfLight | undefined; replicates: number }[]>();`,
						'separated-deferred-notes-decl',
					);

					// Save res.scored when scoring is null during step 0
					out = replaceExact(
						out,
						`if (scoring && residentScored.get(sourceId) !== null) { __cp09Mark('step:count-traced:start', { sourceId }); const counted = await countTraced(scoring.table, sourceId, res.scored, replicates); __cp09Mark('step:count-traced:done', { sourceId });\n\t\t\t\tif (halted()) return false;\n\t\t\t\tresidentScored.set(sourceId, counted);\n\t\t\t\tif (!counted) releaseNumericHolding(\`scored:\${sourceId}\`);\n\t\t\t}`,
						`if (scoring && residentScored.get(sourceId) !== null) { __cp09Mark('step:count-traced:start', { sourceId }); const counted = await countTraced(scoring.table, sourceId, res.scored, replicates); __cp09Mark('step:count-traced:done', { sourceId });
				if (halted()) return false;
				residentScored.set(sourceId, counted);
				if (!counted) releaseNumericHolding(\`scored:\${sourceId}\`);
			} else if (!scoring && res.scored) {
				const arr = __cp09DeferredNotes.get(sourceId) ?? [];
				arr.push({ scored: res.scored, replicates });
				__cp09DeferredNotes.set(sourceId, arr);
				__cp09Mark('step:deferred-notes-kept', { sourceId, hasNotes: Boolean(res.scored.notes), loose: res.scored.loose.length });
			}`,
						'separated-defer-notes-store',
					);

					// Optional Falsifying Control B: delay a genuinely required base source trace!
					if (ARM === 'separated-delay-base') {
						out = replaceExact(
							out,
							`__cp09Mark('step:trace-source:gpu-done',`,
							`if (firstOrdinal === 0 && !(globalThis as any).__cp09BaseDelayed) { (globalThis as any).__cp09BaseDelayed = true; __cp09Mark('step:artificial-base-delay:start', { sourceId, delayMs: ${DELAY_MS} }); await new Promise((r) => setTimeout(r, ${DELAY_MS})); __cp09Mark('step:artificial-base-delay:done', { sourceId }); } __cp09Mark('step:trace-source:gpu-done',`,
							'separated-delay-base',
						);
					}

					// In continuation `runStep`:
					// - Allow `stepInput.step === 0 && !stepInput.finalSeal` even when `plan.milestones.length === 1` (`cp09BaseOnly`).
					// - Expose `(continuation as any).upgradePlan(fullPlan, fullIdentity)` to upgrade from base `look.plan` to `fullPlan`,
					//   admit `fullPlan`, open `scoring`, and score all deferred base notes right before step 1!
					out = replaceExact(
						out,
						`if (stepInput.finalSeal !== (stepInput.step === lastStep))`,
						`const __cp09AllowBase = stepInput.step === 0 && !stepInput.finalSeal && (stepInput as any).cp09BaseStep === true;\n\t\t\t\t\t\tif (!__cp09AllowBase && stepInput.finalSeal !== (stepInput.step === lastStep))`,
						'separated-allow-base-nonfinal',
					);
					out = replaceExact(
						out,
						`const plan = sessionPlan!;\n\t\t\tconst continuation: CausticContinuation = {`,
						`let plan = sessionPlan!;\n\t\t\tconst continuation: CausticContinuation = {`,
						'separated-mutable-plan',
					);
					out = replaceExact(
						out,
						`__cp09Mark('step:execute:start', { step: stepInput.step, finalSeal: stepInput.finalSeal });\n\t\t\t\t\t\tconst outcome = await executeStep(!stepInput.finalSeal);`,
						`if (stepInput.step === 0) (globalThis as any).__cp09BaseBusy = true;\n\t\t\t\t\t\t__cp09Mark('step:execute:start', { step: stepInput.step, finalSeal: stepInput.finalSeal });\n\t\t\t\t\t\tconst outcome = await executeStep(!stepInput.finalSeal);\n\t\t\t\t\t\tif (stepInput.step === 0) (globalThis as any).__cp09BaseBusy = false; __cp09Mark('cp09b:step-outcome', { step: stepInput.step, status: outcome.status, reason: (outcome as any).reason ?? null, labels: [...labels], staying, residentSources: [...residentSources], keptLights: [...keptLights.keys()], session: Boolean(residentSession), gathered: gatheredLight ? { kept: gatheredLight.kept, away: gatheredLight.away } : null, capacity: sharedCapacity?.stats?.() ?? null });`,
						'separated-base-busy-flag',
					);
					out = replaceExact(
						out,
						`release(reason: string) {\n\t\t\t\t\tvoid reason;\n\t\t\t\t\trelease();\n\t\t\t\t},`,
						`async upgradePlan(nextIdentity: OpenCausticContinuationInput): Promise<CausticOutcome | null> {
					__cp09Mark('step1:upgrade-plan:start');
					const baseLook = plan;
					const refused = await admitPlan(nextIdentity);
					if (refused) return refused;
					plan = nextIdentity.plan;
					if (!startsWithLook(plan, baseLook)) {
						return refuse('withheld', 'ws6-look-of-another-plan');
					}
					${
						process.env.OPEN_BLOCKS === '1'
							? `if (residentSources.size < contexts.length) { openStoreBlocks(plan.milestones.slice(1).flatMap(({ ranges }) => bySource(ranges).flatMap(([, own]) => own)).filter(({ sourceId }) => !residentSources.has(sourceId))); __cp09Mark('cp09b:blocks-opened', { resident: residentSources.size, of: contexts.length }); }`
							: ''
					}
					job = nextIdentity.job;
					if (job.ws6Allocation?.sliceTelemetry) sliceClock.absorb(job.ws6Allocation.sliceTelemetry);
					reportPlan?.();
					__cp09Mark('step1:admit-plan:done');
					scoring = await openScoringOfPlan();
					chargeScoring();
					__cp09Mark('step1:open-scoring:done', { hasScoring: Boolean(scoring) });
					if (scoring) {
						for (const [sId, entries] of __cp09DeferredNotes) {
							for (const e of entries) {
								if (residentScored.get(sId) === null) continue;
								__cp09Mark('step1:deferred-count:start', { sourceId: sId });
								const counted = await countTraced(scoring.table, sId, e.scored, e.replicates);
								__cp09Mark('step1:deferred-count:done', { sourceId: sId });
								if (halted()) return cancelled();
								residentScored.set(sId, counted);
								if (!counted) releaseNumericHolding(\`scored:\${sId}\`);
							}
						}
						__cp09DeferredNotes.clear();
					}
					__cp09Mark('step1:upgrade-plan:done', { staying, released, residentSources: [...residentSources], session: Boolean(residentSession), labels: [...labels], capacity: sharedCapacity?.stats?.() ?? null });
					return null;
				},
				release(reason: string) {
					void reason;
					release();
				},`,
						'separated-upgrade-plan-method',
					);
				}

				return { code: out, map: null };
			}

			// 2. scene-host.ts
			if (id.endsWith('/src/lib/render/optics/scene-host.ts')) {
				appliedTransforms.add('scene-host.ts');
				let out = MARK_HELPER + '\n' + code;
				const roomMiB = Number(process.env.ROOM_MIB ?? 0);
				if (roomMiB) {
					const more = `gpu: Math.max(0, initialLimits.gpu) + ${roomMiB * 2 ** 20}`;
					out = replaceExact(out, `createOpticalCapacity(initialLimits, {`, `createOpticalCapacity({ ...initialLimits, ${more} }, {`, 'cp09b:room-initial');
					out = replaceExact(
						out,
						`capacity.setLimits(sync.limits, sync.reach ?? null);`,
						`{ const more = ${roomMiB * 2 ** 20}; const up = (l: any) => l && { ...l, gpu: l.gpu + more, ...(l.unified === undefined ? {} : { unified: l.unified + more }), ...(l.peak === undefined ? {} : { peak: l.peak + more }) }; capacity.setLimits(up(sync.limits), up(sync.reach ?? null)); __cp09Mark('cp09b:limits', { gpu: capacity.stats().limits.gpu, asked: sync.limits.gpu, reach: sync.reach?.gpu ?? null }); }`,
						'cp09b:room',
					);
				}

				out = replaceExact(
					out,
					`async function causticAllocateProduct(context: BoundedProductContext): Promise<void> {`,
					`async function causticAllocateProduct(context: BoundedProductContext): Promise<void> {\n\t\t__cp09Mark('host:alloc:enter', { id: context.token.id });`,
					'host:alloc:enter',
				);
				out = replaceExact(
					out,
					`emit(context, counted({ reply }) satisfies CausticAllocateOutput, true);`,
					`__cp09Mark('host:alloc:emit', { ok: Boolean(reply?.ok), baseOnly: Boolean((reply as any)?.allocation?.cp09BaseOnly) }); emit(context, counted({ reply }) satisfies CausticAllocateOutput, true);`,
					'host:alloc:emit',
				);
				out = replaceExact(
					out,
					`async function causticMilestoneProduct(context: BoundedProductContext): Promise<void> {\n\t\t// It brings the whole plan, which takes long enough to copy that others get a turn meanwhile.\n\t\tconst requestInput = await inputInTurns<CausticMilestoneInput>(context);`,
					`async function causticMilestoneProduct(context: BoundedProductContext): Promise<void> {\n\t\t__cp09Mark('host:milestone:enter', { id: context.token.id });\n\t\tconst requestInput = await inputInTurns<CausticMilestoneInput>(context);\n\t\t__cp09Mark('host:milestone:decoded', { step: requestInput?.request?.step, finalSeal: requestInput?.request?.finalSeal });`,
					'host:milestone:enter',
				);
				out = replaceExact(
					out,
					`installed = generations.installAtomic(effective, produced.epoch, { capacity });`,
					`installed = generations.installAtomic(effective, produced.epoch, { capacity }); __cp09Mark('host:install-atomic', { generationId: installed.ok ? installed.generationId : null });`,
					'host:install-atomic',
				);

				if (IS_SEPARATED) {
					// Do not destroy the active step-0 continuation when fetching the completed Phase C fine plan!
					out = replaceExact(
						out,
						`const { epoch, job, key, capacitySync } = input<CausticAllocateInput>(context);\n\t\tsyncExternalCapacity(capacitySync);\n\t\treleaseAllContinuations('superseded');`,
						`const { epoch, job, key, capacitySync } = input<CausticAllocateInput>(context);\n\t\tsyncExternalCapacity(capacitySync);\n\t\tif (!(job as any)?.cp09FinishFine) releaseAllContinuations('superseded');`,
						'host:separated-keep-continuation',
					);
					// Handle `cp09FinishFine` second allocate call by awaiting globalThis.__cp09FinePlan.promise
					out = replaceExact(
						out,
						`const result = planning.stopped()\n\t\t\t\t\t\t? null\n\t\t\t\t\t\t: planned && !refused\n\t\t\t\t\t\t\t? planned\n\t\t\t\t\t\t\t: await allocateCausticProductionPlan({`,
						`const __cp09FinishFine = (job as any)?.cp09FinishFine === true;
					const result = planning.stopped()
						? null
						: __cp09FinishFine
							? await ((globalThis as any).__cp09FinePlan?.promise ?? Promise.resolve(null))
							: planned && !refused
								? planned
								: await allocateCausticProductionPlan({`,
						'host:separated-finish-fine',
					);

					// When step 1 arrives with upgraded `fullPlan` on the same continuationId, upgrade entry.plan & entry.continuation!
					out = replaceExact(
						out,
						`const identityMismatch =\n\t\t\t\trequest.expectedContinuationId !== entry.continuationId ||\n\t\t\t\trequest.step !== entry.step ||\n\t\t\t\trequest.planKey !== entry.planKey ||`,
						`const __cp09Upgrading = request.step === 1 && (request as any).cp09UpgradeFromPlanKey === entry.planKey;
			if (__cp09Upgrading) {
				const up = await (entry.continuation as any).upgradePlan({
					scene,
					d1: diffuse,
					id,
					epoch,
					job,
					stopped: () => entry!.stopped || context.signal.aborted,
					observers: producing,
					continuationId: request.continuationId,
					plan,
					physicalKey: request.physicalKey,
					realizationKey: request.realizationKey,
					epochKey: request.epochKey,
					captureKey: request.captureKey,
				});
				if (up) {
					releaseEntry(entry, 'upgrade-failed');
					protocolFailure('upgrade-failed');
					if (!context.signal.aborted) emit(context, { reply } satisfies CausticMilestoneOutput, true);
					return;
				}
				(entry as any).plan = plan;
				(entry as any).planKey = plan.planKey;
				(entry as any).realizationKey = request.realizationKey;
			}
			const identityMismatch =
				request.expectedContinuationId !== entry.continuationId ||
				request.step !== entry.step ||
				request.planKey !== entry.planKey ||`,
						'host:separated-upgrade-entry',
					);

					// Pass `cp09BaseStep` through to `entry.continuation.runStep`
					out = replaceExact(
						out,
						`outcome = await entry.continuation.runStep({\n\t\t\t\t\t\t\tstep: request.step,`,
						`outcome = await entry.continuation.runStep({\n\t\t\t\t\t\t\t...((request as any).cp09BaseStep ? { cp09BaseStep: true } : {}),\n\t\t\t\t\t\t\tstep: request.step,`,
						'host:separated-pass-base-step',
					);

					// Don't drop `look` or `planarAhead` if allocate returned base-only reply!
					// (Already safe because `reply.ok === true`, so `if (over || !reply?.ok) await endLook()` does NOT drop look!)
				}

				return { code: out, map: null };
			}

			// 3. caustic-controller.ts
			if (id.endsWith('/src/lib/render/g4/caustic-controller.ts')) {
				appliedTransforms.add('caustic-controller.ts');
				let out = MARK_HELPER + '\n' + code;

				out = replaceExact(
					out,
					`const requestAllocation = (): void => {`,
					`const requestAllocation = (): void => {\n\t\t\t__cp09Mark('ctrl:alloc-sent');`,
					'ctrl:alloc-sent',
				);
				out = replaceExact(
					out,
					`invalid = validateWs6AllocationReply(reply, degradedBudget);`,
					`__cp09Mark('ctrl:alloc-reply', { baseOnly: Boolean((reply.allocation as any)?.cp09BaseOnly), milestones: reply.plan.milestones.length }); invalid = validateWs6AllocationReply(reply, degradedBudget); __cp09Mark('ctrl:alloc-validated', { invalid });`,
					'ctrl:alloc-validated',
				);
				out = replaceExact(
					out,
					`if (reply.allocation.reason !== 'relight-reused') await takeTurn();`,
					`if (reply.allocation.reason !== 'relight-reused') await takeTurn(); __cp09Mark('ctrl:turn-acquired');`,
					'ctrl:turn-acquired',
				);
				out = replaceExact(
					out,
					`return options.client.causticMilestone(`,
					`__cp09Mark('ctrl:milestone-sent', { step: request.step, finalSeal: request.finalSeal }); return options.client.causticMilestone(`,
					'ctrl:milestone-sent',
				);
				out = replaceExact(
					out,
					`lastReport = labeled.report;`,
					`lastReport = labeled.report; __cp09Mark('ctrl:milestone-installed', { provisional: !meta.final, generationId: built.generation.generationId });`,
					'ctrl:milestone-installed',
				);

				if (IS_SEPARATED) {
					// When `reply.allocation.cp09BaseOnly` is true:
					// Run a clean 2-step separated flow using the exact same `installAtomic` & `causticMilestone` path:
					// Step 0: send `causticMilestone` for `basePlan` (`step: 0, finalSeal: false, cp09BaseStep: true`),
					//         install base atomically (`provisional: true`) -> G3 renders base draw!
					// Step 1: await `causticAllocate({ ...job, cp09FinishFine: true })` to get `fullPlan`,
					//         validate `fullPlan`, send `causticMilestone` for `fullPlan.milestones[1]`
					//         (`step: 1, finalSeal: true, cp09UpgradeFromPlanKey: basePlan.planKey`) on the SAME continuationId,
					//         install final atomically (`provisional: false`) -> G3 renders final draw!
					out = replaceExact(
						out,
						`beginTransaction(reply.plan, reply.allocation);`,
						`if ((reply.allocation as any)?.cp09BaseOnly) {
							void (async () => {
								try {
									const basePlan = reply.plan;
									const baseAlloc = reply.allocation;
									const epoch = options.client.epoch();
									const contId = \`cp09:\${tokenId}\`;
									const baseRealizationKey = \`ws6:\${nextKey}:\${route}:\${basePlan.planKey}\`;
									const baseJob: CausticJob = {
										...job,
										ws6Allocation: baseAlloc,
										budget: degradedBudget,
									};
									const req0: any = {
										contract: 'g4-ws6-milestone-request/v1',
										continuationId: contId,
										step: 0,
										planKey: basePlan.planKey,
										physicalKey: nextKey,
										realizationKey: baseRealizationKey,
										epochKey: epochKey(epoch),
										captureKey: dependencies.capture,
										ranges: basePlan.milestones[0]!.ranges,
										finalSeal: false,
										cp09BaseStep: true,
									};
									__cp09Mark('ctrl:milestone-sent', { step: 0, finalSeal: false });
									const rep0 = await options.client.causticMilestone!(
										baseJob,
										req0,
										basePlan,
										nextKey,
										controller.signal,
										{ purpose: 'first-valid' },
									);
									if (stale() || !rep0 || rep0.outcome !== 'publication' || !rep0.candidate) {
										console.error('[cp09-separated] rep0 failed:', rep0);
										return;
									}
									// Install base generation atomically (provisional = true) through production binding!
									{
										const candidate = rep0.candidate;
										const labels = [...new Set([...candidate.report.labels, 'provisional'])].sort();
										const labeled: CausticResidentPublished = { ...candidate, report: { ...candidate.report, labels } };
										const residency = options.client.residencyKey?.();
										const built = requestOf(labeled, sceneRevision, residency, job.dispersiveReplay, replayDigest);
										if (current?.token) { current.token.live = false; current.token.reason = 'superseded'; }
										current = {
											key: nextKey, residency, request: built.request, token: built.token,
											generation: built.generation, replayDigest: built.generation.replayDigest ?? '',
											dependencies, route, serial, provisional: true,
										};
										lastDependencyProof = bindCausticProductDependencies(dependencies);
										sawUnsettled = false;
										clearOutcome();
										lastStatus = 'published';
										lastReason = null;
										lastReport = labeled.report;
										ws6Milestones += 1;
										published += 1;
										emit('published', nextKey, labels.join(','), built.token ? { generationId: built.token.id, residentBytes: built.token.bytes } : undefined);
										__cp09Mark('ctrl:milestone-installed', { provisional: true, generationId: built.generation.generationId });
										options.invalidate();
									}
									// Now await the fine plan from Phase C!
									__cp09Mark('ctrl:fine-alloc-sent');
									const fineReply = await options.client.causticAllocate!(
										{ ...job, cp09FinishFine: true } as any,
										nextKey,
										controller.signal,
										{ purpose: 'settled' },
									);
									if (stale() || !fineReply || !fineReply.ok) {
										console.error('[cp09-separated] fineReply failed:', fineReply);
										return;
									}
									__cp09Mark('ctrl:fine-alloc-reply', { milestones: fineReply.plan.milestones.length });
									const inv = validateWs6AllocationReply(fineReply, degradedBudget);
									__cp09Mark('ctrl:fine-alloc-validated', { invalid: inv });
									if (inv) { console.error('[cp09-separated] fineReply invalid:', inv); return; }
									const fullPlan = fineReply.plan;
									const fullJob: CausticJob = {
										...job,
										ws6Allocation: fineReply.allocation,
										budget: {
											...degradedBudget,
											replicates: fullPlan.replicateCount,
											rootsPerReplicate: Math.max(...fullPlan.sources.map((s) => s.targetPerReplicate)),
										},
									};
									const fullRealizationKey = \`ws6:\${nextKey}:\${route}:\${fullPlan.planKey}\`;
									const req1: any = {
										contract: 'g4-ws6-milestone-request/v1',
										continuationId: contId,
										expectedContinuationId: contId,
										step: 1,
										planKey: fullPlan.planKey,
										physicalKey: nextKey,
										realizationKey: fullRealizationKey,
										epochKey: epochKey(epoch),
										captureKey: dependencies.capture,
										ranges: fullPlan.milestones[1]!.ranges,
										finalSeal: true,
										cp09UpgradeFromPlanKey: basePlan.planKey,
									};
									__cp09Mark('ctrl:milestone-sent', { step: 1, finalSeal: true });
									const rep1 = await options.client.causticMilestone!(
										fullJob,
										req1,
										fullPlan,
										nextKey,
										controller.signal,
										{ purpose: 'settled' },
									);
									if (stale() || !rep1 || rep1.outcome !== 'publication' || !rep1.candidate) {
										__cp09Mark('ctrl:rep1-failed', { outcome: rep1?.outcome ?? null, reason: (rep1 as any)?.reason ?? null, detail: String((rep1 as any)?.detail ?? '').slice(0, 1500), flags: (rep1 as any)?.flags ?? null, keys: rep1 ? Object.keys(rep1) : null });
										return;
									}
									{
										const candidate = rep1.candidate;
										const labels = [...new Set([...candidate.report.labels, 'terminal'])].sort();
										const labeled: CausticResidentPublished = { ...candidate, report: { ...candidate.report, labels } };
										const residency = options.client.residencyKey?.();
										const built = requestOf(labeled, sceneRevision, residency, job.dispersiveReplay, replayDigest);
										if (current?.token) { current.token.live = false; current.token.reason = 'superseded'; }
										current = {
											key: nextKey, residency, request: built.request, token: built.token,
											generation: built.generation, replayDigest: built.generation.replayDigest ?? '',
											dependencies, route, serial, provisional: false,
										};
										lastDependencyProof = bindCausticProductDependencies(dependencies);
										sawUnsettled = false;
										clearOutcome();
										lastStatus = 'published';
										lastReason = null;
										lastReport = labeled.report;
										ws6Milestones += 1;
										finishRunning(controller);
										emit('published', nextKey, labels.join(','), built.token ? { generationId: built.token.id, residentBytes: built.token.bytes } : undefined);
										__cp09Mark('ctrl:milestone-installed', { provisional: false, generationId: built.generation.generationId });
										options.invalidate();
									}
								} catch (e) {
									console.error('[cp09-separated-error]', e);
								} finally {
									endTurn(controller);
									finishRunning(controller);
								}
							})();
						} else beginTransaction(reply.plan, reply.allocation);`,
						'ctrl:separated-driver',
					);
				}

				return { code: out, map: null };
			}

			// 4. skylight/bounce-d1.ts
			if (id.endsWith('/src/lib/render/skylight/bounce-d1.ts')) {
				appliedTransforms.add('bounce-d1.ts');
				let out = MARK_HELPER + '\n' + code;
				out = replaceExact(
					out,
					`ahead = solveAhead(optical, inputs, ends.signal, options.meter)`,
					`__cp09Mark('d1:solve-ahead:start'); ahead = solveAhead(optical, inputs, ends.signal, options.meter)`,
					'd1:solve-ahead:start',
				);
				out = replaceExact(
					out,
					`settledFor = direct;\n\t\t\t\t\toptions.publish();`,
					`settledFor = direct;\n\t\t\t\t\t__cp09Mark('d1:solve-ahead:settled');\n\t\t\t\t\toptions.publish();`,
					'd1:solve-ahead:settled',
				);
				return { code: out, map: null };
			}

			// 5. transport/stage.ts (includes canonical observeDraws from timeline-clocks.mjs!)
			if (id.endsWith('/src/lib/render/transport/stage.ts')) {
				appliedTransforms.add('transport/stage.ts');
				let out = MARK_HELPER + '\n' + observeDraws(code);
				out = replaceExact(
					out,
					`start(key, settled, camera, size, inputs, shading, updating, activeCaustic?.trace);`,
					`__cp09Mark('stage:g3-start', { interim: updating, causticVersion }); start(key, settled, camera, size, inputs, shading, updating, activeCaustic?.trace);`,
					'stage:g3-start',
				);
				return { code: out, map: null };
			}

			return null;
			} catch (err) {
				console.error('[cp09a-transform-error]', rawId, err);
				throw err;
			}
		},
	};
}

if (process.env.DRY_RUN === '1') {
	const esbuild = req('esbuild');
	const plugin = cp09VitePlugin();
	const files = [
		'src/lib/render/g4/ws6-caustic-continuation.ts',
		'src/lib/render/optics/scene-host.ts',
		'src/lib/render/g4/caustic-controller.ts',
		'src/lib/render/skylight/bounce-d1.ts',
		'src/lib/render/transport/stage.ts',
	];
	for (const rel of files) {
		const full = join(ED, rel);
		const src = readFileSync(full, 'utf8');
		const transformed = plugin.transform(src, full);
		if (transformed?.code) {
			esbuild.transformSync(transformed.code, { loader: 'ts', sourcefile: rel });
		}
	}
	console.log(`DRY_RUN + ESBUILD OK for ARM=${ARM}: ${[...appliedTransforms].join(', ')}`);
	process.exit(0);
}

// Start Vite server using the g4-stage-6b harness vite config (same as responsive.mjs)
const server = await createServer({
	root: ED,
	configFile: join(ED, 'tests/e2e/g4-stage-6b/vite.config.ts'),
	plugins: [cp09VitePlugin()],
	server: { port: 0, host: '127.0.0.1', hmr: false, watch: null },
	logLevel: 'error',
});
await server.listen();
const baseUrl = server.resolvedUrls.local[0];
const url = `${baseUrl}tests/e2e/g4-stage-6b/mounted.html?backend=webgpu`;

const browser = await chromium.launch({
	args: [
		'--enable-unsafe-webgpu',
		'--enable-features=Metal',
		'--use-angle=metal',
	],
});

const workers = new Map();
const logs = [];
const results = {
	tag: TAG,
	world: WORLD,
	arm: ARM,
	delayMs: DELAY_MS,
	steps: [],
	transforms: [],
	errors: [],
};

try {
	const context = await browser.newContext({ viewport: { width: 1920, height: 600 } });
	const page = await context.newPage();
	page.on('console', (m) => {
		if (m.type() === 'error' || /cp09|destroy|validation|invalid/i.test(m.text())) {
			logs.push(`[${m.type()}] ${m.text().slice(0, 400)}`);
		}
	});
	page.on('pageerror', (e) => logs.push(`[pageerror] ${String(e).slice(0, 400)}`));

	// Attach CDP to page & workers so we can read worker-side __cp09Marks and holds()
	const cdp = await context.newCDPSession(page);
	const send = (method, params = {}, sessionId) =>
		sessionId ? cdp.send(method, params, sessionId) : cdp.send(method, params);
	// Actually Playwright CDPSession doesn't take sessionId directly; use browser-level CDP!
	await cdp.detach();
	const browserCdp = await browser.newBrowserCDPSession();
	const sessions = new Map();
	browserCdp.on('Target.attachedToTarget', ({ sessionId, targetInfo }) => {
		sessions.set(sessionId, { id: sessionId, type: targetInfo.type, url: targetInfo.url });
		if (targetInfo.type === 'worker') {
			workers.set(sessionId, { url: targetInfo.url });
		}
	});
	browserCdp.on('Target.detachedFromTarget', ({ sessionId }) => {
		sessions.delete(sessionId);
		workers.delete(sessionId);
	});

	// Attach to page target and enable auto-attach for workers
	const { targetInfos } = await browserCdp.send('Target.getTargets');
	const pageTarget = targetInfos.find((t) => t.type === 'page');
	const { sessionId: pageSessionId } = await browserCdp.send('Target.attachToTarget', {
		targetId: pageTarget.targetId,
		flatten: true,
	});
	// Helper to send on flattened session via raw CDP connection
	const evalInWorker = async (urlRe, expression) => {
		// Playwright's CDPSession supports flattened sessionId via browser.newBrowserCDPSession?
		// Wait: let's check using page.workers()! Playwright exposes page.workers() directly!
		for (const w of page.workers()) {
			if (!urlRe.test(w.url())) continue;
			try {
				return await w.evaluate(expression);
			} catch {
				// ignore
			}
		}
		return null;
	};

	await page.goto(url, { waitUntil: 'domcontentloaded' });
	await page.waitForFunction(() => Boolean(window.g4Exhibition?.load), null, { timeout: 60000 });

	// Install rAF draw observer on page (matches live-timeline.mjs / timeline-clocks.mjs fields)
	await page.evaluate(() => {
		const log = (window.__cp09Draws = []);
		let last = '';
		const tick = () => {
			const v = window.__biskiqWorldQualification?.stage?.snapshot();
			if (v?.g3) {
				const g = v.g3;
				const c = v.caustic ?? {};
				const now = {
					epoch: v.epochKey,
					canvasId: g.canvasId ?? null,
					shown: g.shown ?? false,
					version: g.caustic?.version ?? null,
					presented: g.presented ?? null,
					viewFailure: g.viewFailure ?? null,
					wrong: g.wrongEpochPresentations ?? 0,
					spp: g.shown ? (g.last?.spp ?? 0) : 0,
					finals: g.finals ?? 0,
					published: g.published ?? 0,
					generation: c.generationId ?? null,
					provisional: c.provisional ?? null,
					running: c.running ?? false,
					status: c.lastStatus ?? null,
					reason: c.lastReason ?? null,
					terminal: Boolean(c.lastReport?.terminal),
				};
				const key = JSON.stringify(now);
				if (key !== last) {
					last = key;
					log.push({ t: performance.timeOrigin + performance.now(), ...now });
				}
			}
			requestAnimationFrame(tick);
		};
		requestAnimationFrame(tick);
	});

	const readStage = () =>
		page.evaluate(() => {
			const v = window.__biskiqWorldQualification?.stage?.snapshot();
			if (!v) return null;
			const g = v.g3 ?? {};
			const c = v.caustic ?? {};
			return {
				t: performance.timeOrigin + performance.now(),
				epoch: v.epochKey,
				canvasId: g.canvasId ?? null,
				shown: g.shown ?? false,
				version: g.caustic?.version ?? null,
				presented: g.presented ?? null,
				viewFailure: g.viewFailure ?? null,
				wrong: g.wrongEpochPresentations ?? 0,
				spp: g.shown ? (g.last?.spp ?? 0) : 0,
				finals: g.finals ?? 0,
				published: g.published ?? 0,
				generation: c.generationId ?? null,
				provisional: c.provisional ?? null,
				running: c.running ?? false,
				status: c.lastStatus ?? null,
				reason: c.lastReason ?? null,
				terminal: Boolean(c.lastReport?.terminal),
			};
		});

	const captureLinearProbes = async (drawPassLabel) => {
		if (!PROBES) return null;
		const probes = PROBE_POINTS[WORLD] ?? PROBE_POINTS.gallery;
		return await page.evaluate(
			async ({ probes, drawPassLabel }) => {
				const qual = window.__biskiqWorldQualification?.stage;
				const capture = window.__biskiqCanvasCapture;
				const v = qual?.snapshot();
				const points = probes.map((p) => p.position);
				let linear = null;
				if (typeof capture === 'function') {
					try {
						linear = await capture('stage', { mode: 'linear', points });
					} catch (e) {
						linear = { error: String(e) };
					}
				}
				let g3rb = null;
				if (typeof qual?.g3Readback === 'function') {
					try {
						const raw = qual.g3Readback(probes.map((p) => ({ name: p.id, position: p.position })));
						g3rb = raw
							? {
									available: raw.available,
									spp: raw.spp,
									final: raw.final,
									epochCurrent: raw.epochCurrent,
									samples: raw.samples ?? null,
								}
							: null;
					} catch (e) {
						g3rb = { error: String(e) };
					}
				}
				const byProbe = probes.map((p, i) => ({
					probeId: p.id,
					drawPass: drawPassLabel,
					position: p.position,
					linearCapture: linear?.points?.[i] ?? null,
					g3Readback: g3rb?.samples?.[i] ?? null,
				}));
				return {
					drawPass: drawPassLabel,
					capturedAt: performance.timeOrigin + performance.now(),
					generationId: v?.caustic?.generationId ?? null,
					presented: v?.g3?.presented ?? null,
					spp: v?.g3?.last?.spp ?? 0,
					provisional: v?.caustic?.provisional ?? null,
					probes: byProbe,
				};
			},
			{ probes, drawPassLabel },
		);
	};

	const worldOpts = WORLD === 'hall' ? { variant: 'hall' } : {};
	const moveTarget = WORLD === 'hall' ? 'hall-column-0' : 'gallery-bench-centre';
	const poseName = WORLD === 'hall' ? 'hall' : 'gallery';

	for (const stepName of STEPS) {
		// Clear marks on page and scene.worker before step
		await page.evaluate(() => {
			window.__cp09Marks = [];
			window.__cp09Draws = [];
		});
		await evalInWorker(/scene\.worker/, 'globalThis.__cp09Marks = []; globalThis.__cp09BaseDelayed = false; true');

		const before = await readStage();
		const t0 = await page.evaluate(() => performance.timeOrigin + performance.now());

		if (stepName === 'cold') {
			await page.evaluate(
				async ([opts, pose]) => {
					window.g4Exhibition.setTurn('stage');
					await window.g4Exhibition.load({ revisionId: 'cp09a-cold', preview: false, ...opts });
					window.g4Exhibition.setNamedPose(pose);
				},
				[worldOpts, poseName],
			);
		} else if (stepName === 'move') {
			await page.evaluate(
				async ([opts, id]) => {
					await window.g4Exhibition.load({
						revisionId: 'cp09a-move',
						preview: false,
						edit: true,
						moved: { id, by: [0.5, 0, 0] },
						...opts,
					});
				},
				[worldOpts, moveTarget],
			);
		} else {
			throw new Error(`Unsupported step: ${stepName}`);
		}

		// Poll using canonical measureStep (timeline-clocks.mjs)
		const clocks = { firstMs: null, tracedMs: null, litMs: null, settledMs: null, failure: null };
		const linearProbes = {};
		let baseCaptured = false;
		const deadline = Date.now() + LIMIT_S * 1000;
		let fresh = !before;

		while (Date.now() < deadline) {
			const s = await readStage();
			if (s) {
				if (!fresh && (!s.shown || s.epoch !== before.epoch || s.canvasId !== before.canvasId ||
					s.published !== before.published || s.generation !== before.generation)) {
					fresh = true;
				}
				if (fresh) {
					const m = measureStep(stepName, before, s);
					const elapsed = +(s.t - t0).toFixed(1);
					if (m.failure) {
						clocks.failure = m.failure;
						if (m.failure === 'wrong-epoch') break;
					}
					if (m.first && clocks.firstMs === null) clocks.firstMs = elapsed;
					if (m.traced && clocks.tracedMs === null) {
						clocks.tracedMs = elapsed;
						clocks.tracedPass = s.presented;
						if (PROBES && !baseCaptured) {
							baseCaptured = true;
							linearProbes.base = await captureLinearProbes('base');
						}
					}
					if (m.lit && clocks.litMs === null) {
						clocks.litMs = elapsed;
						clocks.litPass = s.presented;
					}
					if (m.settled) {
						clocks.settledMs = elapsed;
						clocks.finalPass = s.presented;
						if (PROBES) {
							linearProbes.final = await captureLinearProbes('final');
						}
						break;
					}
				}
			}
			await page.waitForTimeout(30);
		}

		// Collect page marks, draw log, worker marks, report, and holds
		const pageData = await page.evaluate(() => {
			const v = window.__biskiqWorldQualification?.stage?.snapshot();
			const r = v?.caustic?.lastReport ?? null;
			return {
				marks: window.__cp09Marks ?? [],
				draws: window.__cp09Draws ?? [],
				report: r
					? {
							timingsMs: r.timingsMs ?? null,
							milestones: r.milestones ?? null,
							labels: r.labels ?? null,
							cells: { largestM: r.cellSizeM, count: r.memory?.receiverLeaves },
							terminal: r.terminal
								? {
										groups: r.terminal.groups,
										fieldNoise: r.terminal.fieldNoise,
										casterCount: r.terminal.casters?.length ?? 0,
									}
								: null,
							allocation: r.allocation
								? {
										planKey: r.allocation.planKey,
										sources: r.allocation.sources?.map((s) => ({
											id: s.sourceId,
											allocatedRoots: s.allocatedRoots,
											actualRootsPerReplicate: s.actualRootsPerReplicate,
											capped: s.budgetCapped,
										})),
									}
								: null,
							sliceTelemetry: r.sliceTelemetry
								? {
										sliceCount: r.sliceTelemetry.sliceCount,
										longestUnitMs: r.sliceTelemetry.longestUnitMs,
										watchdogBreaches: r.sliceTelemetry.watchdogBreaches,
									}
								: null,
						}
					: null,
				wrongEpochDraws: v?.g3?.wrongEpochPresentations ?? 0,
				generationId: v?.caustic?.generationId ?? null,
				status: v?.caustic?.lastStatus ?? null,
				reason: v?.caustic?.lastReason ?? null,
			};
		});

		const workerMarks =
			(await evalInWorker(/scene\.worker/, 'globalThis.__cp09Marks ?? []')) ?? [];
		const holds = await evalInWorker(
			/scene\.worker/,
			`globalThis.__generations ? {
				generations: globalThis.__generations.stats(),
				continuations: globalThis.__continuations?.size ?? null,
				capacity: globalThis.__capacity?.stats() ?? null,
			} : null`,
		);

		// Merge and sort timeline marks relative to t0
		const allMarks = [
			...pageData.marks.map((m) => ({ ...m, where: 'page', ms: +(m.t - t0).toFixed(1) })),
			...workerMarks.map((m) => ({ ...m, where: 'worker', ms: +(m.t - t0).toFixed(1) })),
		].sort((a, b) => a.t - b.t);

		// Compute canonical rAF clocks via measureStep on the 16ms rAF draw log!
		const rafClocks = { firstMs: null, tracedMs: null, litMs: null, settledMs: null };
		let rafFresh = !before;
		for (const d of pageData.draws) {
			if (!rafFresh && (!d.shown || d.epoch !== before.epoch || d.canvasId !== before.canvasId ||
				d.published !== before.published || d.generation !== before.generation)) {
				rafFresh = true;
			}
			if (!rafFresh) continue;
			const m = measureStep(stepName, before, d);
			const ms = +(d.t - t0).toFixed(1);
			if (m.first && rafClocks.firstMs === null) rafClocks.firstMs = ms;
			if (m.traced && rafClocks.tracedMs === null) rafClocks.tracedMs = ms;
			if (m.lit && rafClocks.litMs === null) rafClocks.litMs = ms;
			if (m.settled && rafClocks.settledMs === null) rafClocks.settledMs = ms;
		}

		const stepOut = {
			step: stepName,
			t0,
			clocks: {
				poll: clocks,
				raf: rafClocks,
			},
			marks: allMarks,
			report: pageData.report,
			wrongEpochDraws: pageData.wrongEpochDraws,
			status: pageData.status,
			reason: pageData.reason,
			holds,
			linearProbes,
		};
		results.steps.push(stepOut);

		console.log(`\n=== [${TAG}] step=${stepName} ===`);
		console.log('poll clocks (ms):', JSON.stringify(stepOut.clocks.poll));
		console.log('status:', stepOut.status, 'reason:', stepOut.reason, 'wrongEpoch:', stepOut.wrongEpochDraws);
		console.log('marks:');
		for (const m of allMarks) {
			const metaStr = m.meta ? ` ${JSON.stringify(m.meta)}` : '';
			console.log(`  ${String(m.ms).padStart(7)} ms  [${m.where.padEnd(6)}]  ${m.name}${metaStr}`);
		}
		if (stepOut.report?.timingsMs) {
			console.log('report.timingsMs:', JSON.stringify(stepOut.report.timingsMs));
		}
		if (stepOut.holds) {
			console.log('holds:', JSON.stringify(stepOut.holds));
		}
	}
} finally {
	results.transforms = [...appliedTransforms];
	results.errors = logs;
	writeFileSync(join(OUT_DIR, `${TAG}.json`), JSON.stringify(results, null, 2));
	if (logs.length) {
		console.log('\nConsole/Page errors:', logs.slice(0, 10));
	}
	await browser.close();
	await server.close();
}
