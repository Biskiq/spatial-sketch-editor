/**
 * G4 Stage 6b · WS6-measure isolated V1 receiver-geometry memory probe.
 *
 * Builds the Cabinet V1 receiver mesh alone (fresh process, no earlier rungs) at each
 * cell size and reports leaves, live JS heap retained by the mesh (forced GC before and
 * after), heap growth with no GC right after the build (transient lower bound), wall time
 * and the mesh's own `estimatedBytes`. Measurement only.
 *
 * Run from the repository root:
 *   NODE_OPTIONS="--expose-gc --max-old-space-size=6144" npx vite-node \
 *     --config apps/editor/vitest.config.ts apps/editor/tests/e2e/g4-stage-6b-ws6-measure/v1-heap-probe.ts 0.03125
 */
import { buildV1ReceiverGeometry } from '../../../src/lib/render/g4/receiver-v1-geometry';
import { mirrorScene } from '../../lib/render/g4/stage-6a-fixtures';

const gc = (globalThis as { gc?: () => void }).gc;
if (!gc) throw new Error('Run with NODE_OPTIONS=--expose-gc');
const settle = (): number => {
	for (let i = 0; i < 4; i++) gc();
	return process.memoryUsage().heapUsed;
};

const MiB = 1024 * 1024;
const sizes = process.argv.slice(2).map(Number).filter((x) => x > 0);
const fixture = await mirrorScene();
const scene = fixture.world.scene;
for (const cellSizeM of sizes.length > 0 ? sizes : [0.0625, 0.03125]) {
	const before = settle();
	const t0 = performance.now();
	const built = buildV1ReceiverGeometry({
		scene,
		partitionGeneration: `probe:${cellSizeM}`,
		coverageRevision: 'probe',
		contactRevision: 'probe',
		patchSizeM: 0.5,
		cellSizeM,
	});
	const ms = performance.now() - t0;
	// Live + not-yet-collected garbage immediately after the build (no GC): a lower bound on
	// the transient peak the build needs.
	const postBuildNoGc = process.memoryUsage().heapUsed - before;
	if (!built.ok) {
		console.log(JSON.stringify({ cellSizeM, ok: false, reason: built.reason }));
		continue;
	}
	const after = settle();
	const leaves = built.mesh.cells.filter((c) => c.isLeaf).length;
	const retained = after - before;
	console.log(
		JSON.stringify({
			cellSizeM,
			ok: true,
			cells: built.mesh.cells.length,
			leaves,
			buildSeconds: +(ms / 1000).toFixed(2),
			retainedHeapMiB: +(retained / MiB).toFixed(1),
			postBuildHeapNoGcMiB: +(postBuildNoGc / MiB).toFixed(1),
			postBuildNoGcOverEstimate: +(postBuildNoGc / built.mesh.estimatedBytes).toFixed(1),
			estimatedBytesMiB: +(built.mesh.estimatedBytes / MiB).toFixed(2),
			heapOverEstimate: +(retained / built.mesh.estimatedBytes).toFixed(1),
			retainedKiBPerLeaf: +(retained / leaves / 1024).toFixed(2),
		}),
	);
	// Keep `built` alive until after measurement.
	void built.mesh.cells.length;
}
