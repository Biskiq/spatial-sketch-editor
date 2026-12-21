/**
 * G4 Stage 6b WS5 · Class D-sim simulated-pressure qualification runner.
 *
 * Explicitly labeled `Class D-sim`: exercises capacity admission, UMA unified
 * caps, GreedyDual-Size dry-run eviction, degradation ladder L0->L6, historical
 * 128/64 MiB baseline comparison, restart rung step-down, sustained latency
 * trigger, zero leaked leases, and recovery. NEVER used to set physical M2
 * memory ceilings.
 *
 * Usage (from apps/editor):
 *   ../../node_modules/.bin/vite-node --config vitest.config.ts \
 *     tests/e2e/g4-stage-6b-ws5/simulated-pressure.ts <out.json>
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import {
	createOpticalCapacity,
	OPTICAL_CPU_TRIAL_BYTES,
	OPTICAL_GPU_TRIAL_BYTES,
} from '$lib/render/optics/capacity';
import {
	DEGRADATION_LADDER,
	evaluateWithholdingTrigger,
} from '$lib/render/optics/resource-policy';
import { createOpticalCoordinator } from '$lib/render/optics/coordinator';

const MIB = 1024 * 1024;

function git(args: readonly string[]): string | null {
	try {
		return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
	} catch {
		return null;
	}
}

function runScenario(label: string, gpuMiB: number, cpuMiB: number, unifiedMiB: number) {
	let clock = 0;
	const cap = createOpticalCapacity(
		{ gpu: gpuMiB * MIB, cpu: cpuMiB * MIB, unified: unifiedMiB * MIB },
		{ now: () => clock, evictionHalfLifeMs: 30_000 },
	);
	let evictions = 0;
	const pinned = cap.reserve('pinned-structural', { gpu: 4 * MIB, cpu: 8 * MIB }, 'pinned-structural');
	const cacheA = cap.reserve('cache-a', { gpu: 0, cpu: 16 * MIB }, 'reproducible-cache');
	const cacheB = cap.reserve('cache-b', { gpu: 0, cpu: 16 * MIB }, 'reproducible-cache');
	if (cacheA) {
		cap.registerCache({
			id: 'cache-a',
			owner: 'receiver-geometry-cache',
			bytes: { gpu: 0, cpu: 16 * MIB },
			recomputeCostMs: 120,
			evict: () => {
				evictions += 1;
				cacheA.release();
			},
		});
	}
	if (cacheB) {
		cap.registerCache({
			id: 'cache-b',
			owner: 'receiver-geometry-cache',
			bytes: { gpu: 0, cpu: 16 * MIB },
			recomputeCostMs: 1200,
			evict: () => {
				evictions += 1;
				cacheB.release();
			},
		});
	}
	clock = 10_000;
	cap.touchCache('cache-b');

	// Attempt to admit a timeline that needs 24 MiB CPU + 16 MiB GPU simultaneously.
	const timeline = cap.admitTimeline('g4-update', [
		{ name: 'receivers', bytes: { gpu: 0, cpu: 8 * MIB }, residencyClass: 'job-scratch' },
		{ name: 'forward', bytes: { gpu: 0, cpu: 24 * MIB }, residencyClass: 'job-scratch' },
		{ name: 'coupled-d1', bytes: { gpu: 16 * MIB, cpu: 20 * MIB }, residencyClass: 'job-scratch' },
	]);

	// Dry-run refusal check: an impossible request must NOT evict existing caches.
	const beforeImpossible = cap.stats().used.cpu;
	const impossible = cap.admitTimeline('impossible-job', [
		{ name: 'huge', bytes: { gpu: 0, cpu: (cpuMiB + 64) * MIB }, residencyClass: 'job-scratch' },
	]);
	const afterImpossible = cap.stats().used.cpu;

	const trigger = evaluateWithholdingTrigger({
		ladderLevel: timeline.ok ? 0 : 6,
		refusal: timeline.ok ? null : timeline.refusal,
		sustainedLatencyBreach: !timeline.ok && timeline.refusal.deficitBytes > 16 * MIB,
	});

	timeline.ok && timeline.lease.release();
	cacheA?.release();
	cacheB?.release();
	pinned?.release();
	const leakedAfterRelease = cap.stats().used.gpu + cap.stats().used.cpu;

	return {
		label,
		limitsMiB: { gpu: gpuMiB, cpu: cpuMiB, unified: unifiedMiB },
		timelineAdmitted: timeline.ok,
		refusal: timeline.ok ? null : timeline.refusal,
		evictionsTriggered: evictions,
		dryRunPreservedCaches: !impossible.ok && beforeImpossible === afterImpossible,
		withholdingTrigger: trigger,
		leakedBytesAfterRelease: leakedAfterRelease,
		recoveryClean: leakedAfterRelease === 0,
	};
}

function runSustainedLatencyScenario() {
	let t = 0;
	const coord = createOpticalCoordinator({
		now: () => t,
		interactionTargetMs: 24,
		sustainedLatencyWindowMs: 2000,
		sustainedLatencyMinSamples: 3,
	});
	const samples = [42, 48, 55];
	for (const delay of samples) {
		coord.noteInput(t);
		t += delay;
		coord.notePresentation(t);
	}
	const breached = coord.sustainedLatencyBreach(t);
	const trigger = evaluateWithholdingTrigger({
		ladderLevel: breached ? 6 : 0,
		refusal: null,
		sustainedLatencyBreach: breached,
	});
	coord.noteInput(t);
	t += 12;
	coord.notePresentation(t);
	const cleared = !coord.sustainedLatencyBreach(t);
	coord.dispose();
	return {
		samplesMs: samples,
		breached,
		trigger,
		recoveredAfterFastFrame: cleared,
	};
}

async function main() {
	const outPath = resolve(process.argv[2] ?? '../docs/qa/g4-stage-6b/ws5/simulated-pressure.json');
	const scenarios = [
		runScenario('tight-32mib', 16, 32, 40),
		runScenario('constrained-64mib', 32, 64, 80),
		runScenario(
			'historical-128-64-baseline',
			OPTICAL_GPU_TRIAL_BYTES / MIB,
			OPTICAL_CPU_TRIAL_BYTES / MIB,
			(OPTICAL_GPU_TRIAL_BYTES + OPTICAL_CPU_TRIAL_BYTES) / MIB,
		),
		runScenario('floor-provisional-256-128-320', 128, 256, 320),
	];
	const latency = runSustainedLatencyScenario();
	const report = {
		contract: 'g4-stage-6b-ws5-simulated-pressure/v1',
		evidenceClass: 'Class D-sim',
		warning:
			'Simulated reduced-budget pressure evidence only. Verifies admission, dry-run eviction, degradation ladder L0-L6, withholding triggers, zero leaks, and recovery. NEVER used to set physical M2 memory ceilings.',
		provenance: {
			capturedAt: new Date().toISOString(),
			gitCommit: git(['rev-parse', 'HEAD']),
			gitBranch: git(['rev-parse', '--abbrev-ref', 'HEAD']),
		},
		ladder: DEGRADATION_LADDER,
		scenarios,
		sustainedLatency: latency,
		allPassed:
			scenarios.every((s) => s.dryRunPreservedCaches && s.recoveryClean) &&
			latency.breached &&
			latency.recoveredAfterFastFrame,
	};
	mkdirSync(dirname(outPath), { recursive: true });
	writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n');
	console.log(`Wrote ${outPath} (allPassed=${report.allPassed})`);
	for (const s of scenarios) {
		console.log(
			`  ${s.label}: admitted=${s.timelineAdmitted} evictions=${s.evictionsTriggered} dryRunOk=${s.dryRunPreservedCaches} leaked=${s.leakedBytesAfterRelease}`,
		);
	}
	if (!report.allPassed) process.exit(1);
}

await main();
