// CP3C.2 · which goals the mounted light missed, by stable physical ID, and what an independent replay
// proves of each.
// Run from apps/editor, after live-timeline.mjs wrote the captures:
//   vite-node --config vitest.config.ts <this file> <name> <production>/capture.json <salted>/capture.json...
//
// Production is one mounted cold solve. The replay is several more of the same World, whose photon,
// gather and planar streams have other random numbers (SALT) while pilots, plan and goals stay. Their
// replicates are averaged one by one, and only over runs of equal roots, so the replay has as many times the roots of every technique
// as there are salted runs. A cause is named only by `diagnoseWs6Misses`, and never changes a verdict.
import { strict as assert } from 'node:assert';
import { readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { ws6CaptureDefect, type Ws6TerminalReplicates } from '../../../../apps/editor/src/lib/render/g4/ws6-attribution';
import { diagnoseWs6Misses, ws6ReplayAdmission, ws6ReplayRefusal } from '../../../../apps/editor/src/lib/render/g4/ws6-cause-diagnostics';
import { createWs6ReplayPool } from '../../../../apps/editor/src/lib/render/g4/ws6-replay-pooling';

type Row = { objectiveId: string; family: string; status: string; cause: string; target: number; se: number; dominantTechnique: string };
type Captured = { salt: string | null; families: unknown; rows: Row[]; capture: Ws6TerminalReplicates };
const [name, first, ...more] = process.argv.slice(2);
const read = (file: string): Captured => JSON.parse(readFileSync(file, 'utf8'));
const production = read(first!);
assert.equal(production.salt, null);
assert.equal(ws6CaptureDefect(production.capture), null);

/** Of the salted runs, so that only one of the captures is held at a time. */
const pool = createWs6ReplayPool();
for (const file of more) {
	const { salt, capture } = read(file);
	assert.equal(pool.add(salt, capture), null, file);
}
const pooled = pool.read();
assert.ok(pooled);

const refusal = ws6ReplayRefusal(production.capture, pooled);
const admission = ws6ReplayAdmission(production.capture, pooled);
const found = diagnoseWs6Misses(production.capture, { replay: pooled });
// Not a finding: what the same streams would show, had somebody counted at least 32 roots behind each
// lit replicate of the slots that nobody counted. It says how much rests on the counts.
const assumed = diagnoseWs6Misses(production.capture, {
	replay: {
		...pooled,
		techniques: pooled.techniques.map((own) => ({
			...own,
			slots: own.slots.map((slot) => ({ ...slot, scoredRootsPerReplicate: slot.scoredRootsPerReplicate ?? slot.values.map((value) => (value !== 0 ? 32 : 0)) })),
		})),
	},
});
const rows = production.rows.map((row) => {
	const own = found.get(row.objectiveId);
	const cause = row.status === 'unsupported' ? row.cause : own?.bias !== undefined ? 'bias' : own?.variance !== undefined ? 'variance' : 'unproven';
	return { ...row, cause, refused: admission.get(row.objectiveId) ?? null, ratio: row.target ? row.se / row.target : null };
});
assert.equal(new Set(rows.map((row) => row.objectiveId)).size, rows.length);
const count = <T>(list: readonly T[], of: (item: T) => string) => list.reduce<Record<string, number>>((sum, item) => ({ ...sum, [of(item)]: (sum[of(item)] ?? 0) + 1 }), {});
const missed = rows.filter((row) => row.status === 'missed');
const quantile = (list: typeof rows, share: number) => list.map((row) => row.ratio!).sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(share * list.length))] ?? null;
const result = {
	contract: 'c2-mounted-causes/v2',
	name,
	designEpoch: production.capture.designEpoch,
	physicalKey: production.capture.physicalKey,
	saltedRuns: pool.runs,
	refusal,
	status: count(rows, (row) => row.status),
	causes: count(rows, (row) => `${row.status}:${row.cause}`),
	countedStreams: production.capture.techniques.filter((own) => own.slots.some((slot) => slot.scoredRootsPerReplicate !== undefined)).length,
	varianceIfUncountedHad32Roots: missed.filter((row) => assumed.get(row.objectiveId)?.variance !== undefined).length,
	refused: count(missed, (row) => row.refused ?? 'admitted'),
	byFamily: Object.fromEntries(Object.entries(Object.groupBy(rows, (row) => row.family)).map(([family, own]) => [family, count(own!, (row) => `${row.status}:${row.cause}`)])),
	dominant: count(missed, (row) => row.dominantTechnique),
	ratio: Object.fromEntries(['variance', 'unproven', 'bias'].map((cause) => { const own = missed.filter((row) => row.cause === cause); return [cause, own.length ? { median: quantile(own, 0.5), p95: quantile(own, 0.95), most: quantile(own, 1) } : null]; })),
};
const here = new URL(`./c2-mounted-causes-${name}`, import.meta.url).pathname;
writeFileSync(`${here}.json`, `${JSON.stringify(result, null, '\t')}\n`);
writeFileSync(`${here}.tsv.gz`, gzipSync(['objectiveId\tfamily\tstatus\tcause\ttarget\tse\tdominantTechnique\treplayRefused', ...rows.map((row) => [row.objectiveId, row.family, row.status, row.cause, row.target, row.se, row.dominantTechnique, row.refused ?? ''].join('\t'))].join('\n') + '\n'));
console.log(JSON.stringify(result, null, 1));
