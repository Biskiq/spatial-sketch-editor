/**
 * G4 Stage 6b · WS5-inventory heap attribution.
 *
 * Builds the Cabinet receiver mesh at 31.25 mm, forces GC, takes a V8 heap
 * snapshot before and after dropping the wrapper, and writes the self-size
 * delta by node type and constructor/property name. The raw snapshots stay in
 * the OS temp directory and are removed after parsing.
 *
 * Usage (from apps/editor):
 *   NODE_OPTIONS="--expose-gc --max-old-space-size=6144" \
 *     ../../node_modules/.bin/vite-node --config vitest.config.ts \
 *     tests/e2e/g4-stage-6b-ws5-inventory/heap-attribution.ts \
 *     docs/qa/g4-stage-6b/ws5-inventory/heap-attribution-after.json
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { writeHeapSnapshot } from 'node:v8';
import { buildV1ReceiverGeometry } from '$lib/render/g4/receiver-v1-geometry';
import type { ReceiverMesh } from '$lib/render/g4/receiver-coverage';
import { mirrorScene } from '../../lib/render/g4/stage-6a-fixtures';

const gc = (globalThis as { gc?: () => void }).gc;
if (!gc) throw new Error('Run with NODE_OPTIONS=--expose-gc');
const settle = (): void => {
	for (let i = 0; i < 8; i++) gc();
};
const cellSizeM = Number(process.env.WS5_CELL_SIZE_M ?? 0.03125);
const outFile = resolve(process.argv[2] ?? 'heap-attribution.json');
const temp = mkdtempSync(join(tmpdir(), 'ws5-heap-'));

function git(args: readonly string[]): string | null {
	try {
		return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
	} catch {
		return null;
	}
}
const commit = process.env.WS5_GIT_COMMIT ?? git(['rev-parse', 'HEAD']);
const branch = process.env.WS5_GIT_BRANCH ?? git(['branch', '--show-current']);
const dirty = git(['status', '--porcelain', '--untracked-files=no']);

function buildMesh(scene: Awaited<ReturnType<typeof mirrorScene>>['world']['scene']): ReceiverMesh {
	const built = buildV1ReceiverGeometry({
		scene,
		partitionGeneration: `ws5-heap:${cellSizeM}`,
		coverageRevision: 'ws5-heap',
		contactRevision: 'ws5-heap',
		patchSizeM: 0.5,
		cellSizeM,
	});
	if (!built.ok) throw new Error(`${built.reason}: ${built.message}`);
	return built.mesh;
}

const fixture = await mirrorScene();
settle();
const beforeFile = join(temp, 'before.heapsnapshot');
const afterFile = join(temp, 'after.heapsnapshot');
writeHeapSnapshot(beforeFile);
const mesh = buildMesh(fixture.world.scene);
settle();
writeHeapSnapshot(afterFile);

type Snapshot = {
	snapshot: { meta: { node_fields: string[]; node_types: string[][] } };
	nodes: number[];
	strings: string[];
};
const load = (file: string): Snapshot => JSON.parse(readFileSync(file, 'utf8')) as Snapshot;
const a = load(beforeFile);
const b = load(afterFile);
rmSync(temp, { recursive: true, force: true });

const fields = a.snapshot.meta.node_fields;
const types = a.snapshot.meta.node_types[0]!;
const stride = fields.length;
const typeIndex = fields.indexOf('type');
const nameIndex = fields.indexOf('name');
const sizeIndex = fields.indexOf('self_size');

type Tally = { count: number; bytes: number };
const empty = (): Tally => ({ count: 0, bytes: 0 });
const aggregate = (snapshot: Snapshot) => {
	const byType = new Map<string, Tally>();
	const byName = new Map<string, Tally>();
	let nodes = 0;
	let bytes = 0;
	for (let i = 0; i < snapshot.nodes.length; i += stride) {
		const type = types[snapshot.nodes[i + typeIndex]!]!;
		const rawName = snapshot.strings[snapshot.nodes[i + nameIndex]!]!;
		const name =
			rawName.length > 60
				? `${type}:<long-string:${rawName.slice(0, 16)}>`
				: `${type}:${rawName}`;
		const size = snapshot.nodes[i + sizeIndex]!;
		nodes += 1;
		bytes += size;
		const t = byType.get(type) ?? empty();
		t.count += 1;
		t.bytes += size;
		byType.set(type, t);
		const n = byName.get(name) ?? empty();
		n.count += 1;
		n.bytes += size;
		byName.set(name, n);
	}
	return { byType, byName, nodes, bytes };
};
const aggA = aggregate(a);
const aggB = aggregate(b);
const roundMiB = (bytes: number): number => +(bytes / 1048576).toFixed(3);
const roundKiB = (bytes: number): number => +(bytes / 1024).toFixed(1);

const typeDeltas: Record<string, { count: number; KiB: number }> = {};
for (const [type, bVal] of aggB.byType) {
	const aVal = aggA.byType.get(type) ?? empty();
	const count = bVal.count - aVal.count;
	const bytes = bVal.bytes - aVal.bytes;
	if (count !== 0 || bytes !== 0) typeDeltas[type] = { count, KiB: roundKiB(bytes) };
}
const topNameDeltas: [string, { count: number; KiB: number }][] = [];
for (const [name, bVal] of aggB.byName) {
	const aVal = aggA.byName.get(name) ?? empty();
	const count = bVal.count - aVal.count;
	const bytes = bVal.bytes - aVal.bytes;
	if (count !== 0 || Math.abs(bytes) >= 1024) topNameDeltas.push([name, { count, KiB: roundKiB(bytes) }]);
}
topNameDeltas.sort((x, y) => y[1].KiB - x[1].KiB);

const report = {
	contract: 'g4-stage-6b-ws5-heap-attribution/v1',
	generatedAt: new Date().toISOString(),
	provenance: {
		commit,
		branch,
		trackedSourceDirty: dirty === null ? null : dirty.length > 0,
		command:
			'NODE_OPTIONS=--expose-gc --max-old-space-size=6144 vite-node --config apps/editor/vitest.config.ts apps/editor/tests/e2e/g4-stage-6b-ws5-inventory/heap-attribution.ts',
	},
	fixture: 'Cabinet (Stage 6a mirror fixture), receiver mesh only (wrapper dropped), patched 0.5 m, cell 0.03125 m',
	cellSizeM,
	totals: {
		beforeMiB: roundMiB(aggA.bytes),
		afterMiB: roundMiB(aggB.bytes),
		deltaMiB: roundMiB(aggB.bytes - aggA.bytes),
		deltaNodes: aggB.nodes - aggA.nodes,
	},
	typeDeltas,
	topNameDeltas: topNameDeltas.slice(0, 40),
};
mkdirSync(dirname(outFile), { recursive: true });
writeFileSync(outFile, `${JSON.stringify(report, null, 2)}\n`);
process.stderr.write(`[ws5-heap] wrote ${outFile} (delta ${report.totals.deltaMiB} MiB)\n`);
void mesh;
