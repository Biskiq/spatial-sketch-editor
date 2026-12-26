/**
 * G4 Stage 6b WS5 · §5.4 Step 3 value-curve analysis.
 *
 * Usage (from apps/editor):
 *   NODE_OPTIONS="--expose-gc --max-old-space-size=6144" \
 *     ../../node_modules/.bin/vite-node --config vitest.config.ts \
 *     tests/e2e/g4-stage-6b-ws5/value-curves.ts <out.json>
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import * as os from 'node:os';
import {
	buildCabinet,
	buildExhibitionNoDielectric,
	buildGrandHall,
	buildHall,
	type ProductionFixture,
} from '../../lib/render/g4/ws5-inventory/fixtures';
import { buildV1ReceiverGeometry } from '$lib/render/g4/receiver-v1-geometry';
import { progressiveRootStages } from '$lib/render/g4/caustic-producer';
import {
	receiverGeometryCache,
	receiverGeometrySceneDigest,
} from '$lib/render/g4/receiver-geometry-cache';
import { createOpticalCapacity } from '$lib/render/optics/capacity';

function git(args: readonly string[]): string | null {
	try {
		return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
	} catch {
		return null;
	}
}

function provenance() {
	const lines = (git(['status', '--porcelain']) ?? '').split('\n').filter(Boolean);
	const trackedDirty = lines.filter((l) => !l.startsWith('??'));
	return {
		capturedAt: new Date().toISOString(),
		gitCommit: git(['rev-parse', 'HEAD']),
		gitBranch: git(['rev-parse', '--abbrev-ref', 'HEAD']),
		worktreeDirty: lines.length > 0,
		trackedSourceDirty: trackedDirty.length > 0,
		host: {
			platform: process.platform,
			arch: process.arch,
			cpus: os.cpus().length,
			memBytes: os.totalmem(),
			node: process.version,
		},
	};
}

async function measureCacheReuse(name: string, fixture: ProductionFixture, cellSizeM: number) {
	const scene = fixture.scene;
	const cap = createOpticalCapacity({ gpu: 64 * 1024 * 1024, cpu: 256 * 1024 * 1024 });
	const cache = receiverGeometryCache(scene, cap);
	const opts = {
		scene,
		partitionGeneration: `vc-${name}`,
		coverageRevision: 'vc-cov',
		contactRevision: 'vc-cnt',
		patchSizeM: 0.5,
		cellSizeM,
		maxLeaves: 8192,
	};
	const t0 = performance.now();
	const built = buildV1ReceiverGeometry(opts);
	const coldBuildMs = performance.now() - t0;
	if (!built.ok) {
		return {
			scene: name,
			cellSizeM,
			ok: false as const,
			reason: built.reason,
			coldBuildMs,
		};
	}
	const deps = {
		epoch: `vc:${name}`,
		sceneDigest: receiverGeometrySceneDigest(scene),
		partitionGeneration: opts.partitionGeneration,
		coverageRevision: opts.coverageRevision,
		contactRevision: opts.contactRevision,
		patchSizeM: opts.patchSizeM,
		cellSizeM: opts.cellSizeM,
		maxLeaves: opts.maxLeaves,
	};
	cache.store(deps, built, { sizeM: cellSizeM, coarser: [] }, { buildCostMs: coldBuildMs });
	const t1 = performance.now();
	const hit = cache.lookup(deps);
	const hitLookupMs = performance.now() - t1;
	const leafCount = built.mesh.leafCount;
	const accountedBytes = built.accountedBytes;
	const bytesPerLeaf = accountedBytes / Math.max(1, leafCount);
	const chargedBytes = cache.chargedBytes();
	cache.release();
	return {
		scene: name,
		cellSizeM,
		ok: true as const,
		leafCount,
		faceLinks: built.mesh.faceLinks.length,
		meshEstimatedBytes: built.mesh.estimatedBytes,
		wrapperAccountedBytes: built.wrapperAccountedBytes,
		accountedBytes,
		bytesPerLeaf,
		coldBuildMs,
		hitLookupMs,
		storedInCache: chargedBytes > 0,
		cacheHit: hit !== null,
		chargedBytes,
		capacityLeasedAfterClear: cache.chargedBytes(),
	};
}

function computeAdaptiveFocusCurve() {
	// Grounded in WS6-measure README: 768-1,056 adaptive leaves per sharp focus.
	// Combine with measured bytes/leaf (~1,720-2,000 B/leaf on Hall/Cabinet after WS5-inventory compaction).
	const bytesPerLeafMeasured = 1850;
	const focusLeafLow = 768;
	const focusLeafHigh = 1056;
	return [1, 2, 4, 8, 12].map((foci) => ({
		focusCount: foci,
		extraLeavesLow: foci * focusLeafLow,
		extraLeavesHigh: foci * focusLeafHigh,
		extraBytesLowMiB: Number(((foci * focusLeafLow * bytesPerLeafMeasured) / (1024 * 1024)).toFixed(2)),
		extraBytesHighMiB: Number(((foci * focusLeafHigh * bytesPerLeafMeasured) / (1024 * 1024)).toFixed(2)),
	}));
}

function computeRelightableStorageCurve() {
	// WS4b input: per-source linear fields & replicate stats (Float64 vs Float32 + top-K/residual break-even).
	const leaves = 8192;
	const channels = 3;
	const bytesPerEntryF64 = channels * 8; // 24 B
	const bytesPerEntryF32 = channels * 4; // 12 B
	return [1, 2, 4, 8, 16, 32].map((sources) => {
		const f64Bytes = leaves * sources * bytesPerEntryF64;
		const f32Bytes = leaves * sources * bytesPerEntryF32;
		const replicateStatsF64 = leaves * sources * 8 * bytesPerEntryF64; // R=8 replicates
		const replicateStatsF32 = leaves * sources * 8 * bytesPerEntryF32;
		const topKPlusResidualSources = Math.min(sources, 5); // top-4 + 1 residual
		const topKF32Bytes = leaves * topKPlusResidualSources * bytesPerEntryF32;
		return {
			sources,
			perSourceF64MiB: Number((f64Bytes / (1024 * 1024)).toFixed(3)),
			perSourceF32MiB: Number((f32Bytes / (1024 * 1024)).toFixed(3)),
			r8ReplicatesF64MiB: Number((replicateStatsF64 / (1024 * 1024)).toFixed(3)),
			r8ReplicatesF32MiB: Number((replicateStatsF32 / (1024 * 1024)).toFixed(3)),
			top4ResidualF32MiB: Number((topKF32Bytes / (1024 * 1024)).toFixed(3)),
			topKBreakEven: sources > 5,
		};
	});
}

function computeProgressiveAndReplicateCurve() {
	const targetRoots = 4096;
	const schedules = [0.125, 0.25, 0.5].map((firstShare) => ({
		firstShare,
		stages: progressiveRootStages(targetRoots, firstShare),
		firstPassWorkFraction: progressiveRootStages(targetRoots, firstShare)[0]! / targetRoots,
	}));
	const replicates = [4, 8, 16].map((r) => ({
		replicates: r,
		relativeSeReductionVsR8: Number((Math.sqrt(8 / r)).toFixed(3)),
		momentBufferBytes8192Leaves: 8192 * r * 2 * 3 * 8,
		momentBufferMiB8192Leaves: Number(((8192 * r * 2 * 3 * 8) / (1024 * 1024)).toFixed(2)),
	}));
	return { targetRoots, schedules, replicates };
}

function computeD1FinePagesCurve() {
	// Grounded in WS5-inventory D1 amplification measurements (1.67x - 3.31x).
	const d1PhysicalAmp = 2.0;
	return [64, 128, 256, 512, 1024].map((pages) => {
		const pageBytesModeled = pages * 64 * 1024; // 64 KiB modeled per fine page slice
		const pageBytesCalibrated = pageBytesModeled * d1PhysicalAmp;
		return {
			finePages: pages,
			modeledMiB: Number((pageBytesModeled / (1024 * 1024)).toFixed(2)),
			calibratedMiB: Number((pageBytesCalibrated / (1024 * 1024)).toFixed(2)),
		};
	});
}

async function main() {
	const outPath = resolve(process.argv[2] ?? '../docs/qa/g4-stage-6b/ws5/value-curves.json');
	const cabinet = await buildCabinet();
	const hall = await buildHall(3);
	const exhibition = await buildExhibitionNoDielectric();
	const grandHall = await buildGrandHall();

	const receiverCurves = [
		await measureCacheReuse('cabinet', cabinet, 0.125),
		await measureCacheReuse('cabinet', cabinet, 0.0625),
		await measureCacheReuse('hall', hall, 0.25),
		await measureCacheReuse('exhibition-no-dielectric', exhibition, 0.5),
		await measureCacheReuse('grand-hall', grandHall, 0.5),
	];

	const report = {
		contract: 'g4-stage-6b-ws5-value-curves/v2',
		provenance: provenance(),
		measuredReceiverCurves: {
			source: 'measured-runtime',
			rows: receiverCurves,
		},
		analyticalDownstreamModels: {
			source: 'analytical-downstream-model',
			note: 'Analytical sizing inputs grounded in WS5-inventory and WS6-measure empirical bytes/leaf; not measured end-to-end value curves (WS4b relightable storage and WS6-correct adaptive focus subdivision are downstream).',
			adaptiveFocusCurve: computeAdaptiveFocusCurve(),
			relightableStorageCurve: computeRelightableStorageCurve(),
			progressiveAndReplicateCurve: computeProgressiveAndReplicateCurve(),
			d1FinePagesCurve: computeD1FinePagesCurve(),
		},
		recommendations: {
			adaptiveLeafBaseline: 8192,
			adaptiveFocusReserveLeaves: 2 * 1056,
			progressiveFirstShare: 0.125,
			replicatesDefault: 8,
			religtableFloat32SavingsRatio: 0.5,
			topKBreakEvenSources: 6,
			d1PreflightMultiplier: 2.0,
		},
	};

	mkdirSync(dirname(outPath), { recursive: true });
	writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n');
	console.log(`Wrote ${outPath}`);
	for (const row of receiverCurves) {
		if (row.ok) {
			console.log(
				`  ${row.scene} (${row.cellSizeM}m): ${row.leafCount} leaves, ${(row.accountedBytes / (1024 * 1024)).toFixed(2)} MiB (${Math.round(row.bytesPerLeaf)} B/leaf), cold=${row.coldBuildMs.toFixed(1)}ms hit=${row.hitLookupMs.toFixed(3)}ms`,
			);
		} else {
			console.log(`  ${row.scene} (${row.cellSizeM}m): refused (${row.reason})`);
		}
	}
}

await main();
