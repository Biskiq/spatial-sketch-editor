// Variable-budget plans against a contract that is derived here from the commitment alone, not from the planner.
//
//   node plan-contract.mjs            from the repository root, or with ED=<apps/editor>
//
// A commitment says, before anything is traced: the replicates, each source once with its roots, the cap of every
// source, and the whole work. A plan keeps the contract when the ranges it would trace, read one by one, are exactly
// those of the commitment. Random plans have to pass, and every kind of damage has to be refused. The last column says
// whether production's own verifyWs6PlanForm refuses that damage too.
import { build } from 'esbuild';
import { resolve } from 'node:path';
const ED = process.env.ED ?? resolve('apps/editor');
const out = await build({ entryPoints: [`${ED}/src/lib/render/g4/ws6-allocation.ts`], bundle: true, write: false, format: 'esm', platform: 'node', logLevel: 'silent' });
const { createWs6ProductionPlan, verifyWs6PlanForm } = await import('data:text/javascript;base64,' + Buffer.from(out.outputFiles[0].contents).toString('base64'));
const R = 8, BASE = 32768, COMMIT = 256;

/** Everything wrong with the roots that a plan traces, against the commitment. */
export function contractIssues(plan, { roots, caps, work }) {
	const issues = new Set();
	const ids = Object.keys(roots);
	if (plan.replicateCount !== R) issues.add('replicates');
	const named = plan.sources.map((s) => s.sourceId);
	if (named.length !== ids.length || new Set(named).size !== named.length || ids.some((id) => !named.includes(id))) issues.add('sources');
	let total = 0;
	const next = new Map();
	const wholes = [];
	for (const { ranges, sources } of plan.milestones) {
		for (const { sourceId, replicateIndex, firstOrdinal, count } of ranges) {
			if (!(sourceId in roots)) issues.add('foreign range');
			if (!(Number.isSafeInteger(replicateIndex) && replicateIndex >= 0 && replicateIndex < R)) issues.add('replicate index');
			if (!(Number.isSafeInteger(count) && count > 0 && count % COMMIT === 0)) issues.add('count');
			const key = `${sourceId}/${replicateIndex}`;
			// Contiguous from zero: no gap, no root twice, no order in which a prefix is not a prefix.
			if (firstOrdinal !== (next.get(key) ?? 0)) issues.add('range not contiguous');
			next.set(key, firstOrdinal + count);
			total += count;
		}
		// At every look the replicates of a source are of one length: the spread over them is its error.
		for (const id of ids) {
			const lengths = new Set(Array.from({ length: R }, (_, r) => next.get(`${id}/${r}`) ?? 0));
			if (lengths.size !== 1) issues.add('replicates of unequal length');
			const said = sources.find((s) => s.sourceId === id)?.cumulativePerReplicate;
			if (said !== [...lengths][0]) issues.add('milestone says other roots');
		}
		wholes.push(total);
	}
	for (const id of ids) {
		const own = Array.from({ length: R }, (_, r) => next.get(`${id}/${r}`) ?? 0).reduce((a, b) => a + b, 0);
		if (own !== roots[id]) issues.add('roots of a source');
		if (own > caps[id]) issues.add('over the cap');
		if (plan.sources.find((s) => s.sourceId === id)?.targetRoots !== own) issues.add('target is not what is traced');
	}
	if (total !== work) issues.add('total work');
	return [...issues];
}
/** What a relight may trace: kept light is recombined, so nothing, whatever the gains. */
export const relightIssues = (kept, traced) => (traced.length ? ['relight traces roots'] : kept.some((r) => r <= 0) ? ['nothing kept'] : []);

let seed = 7;
const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32);
const pick = (n) => Math.floor(random() * n);
function sample(fixed) {
	const roots = {}, caps = {};
	for (let i = 0, n = 2 + pick(7); i < n; i++) {
		const e = fixed ? 3 : pick(7);
		roots[`source-${i}`] = BASE * 2 ** e;
		caps[`source-${i}`] = fixed ? BASE * 8 : BASE * 2 ** Math.max(e, pick(7));
	}
	const looks = [{}, { oneLook: true }, { twoLooks: true }][pick(3)];
	const made = createWs6ProductionPlan({ sources: Object.entries(roots).map(([sourceId, targetRoots]) => ({ sourceId, targetRoots, exponent: Math.log2(targetRoots / BASE) })), replicateCount: R, ...looks });
	if (!made.ok) throw new Error(made.message);
	return { plan: structuredClone(made.plan), commitment: { roots, caps, work: Object.values(roots).reduce((a, b) => a + b, 0) } };
}
const DAMAGE = {
	'source dropped from the ranges': (p) => { const id = p.sources[0].sourceId; for (const m of p.milestones) m.ranges = m.ranges.filter((r) => r.sourceId !== id); },
	'roots given to another source': (p) => { const m = p.milestones[0]; m.ranges[0].sourceId = p.sources[1].sourceId; },
	'range with a gap': (p) => { p.milestones.at(-1).ranges.at(-1).firstOrdinal += COMMIT; },
	'range traced twice': (p) => { const m = p.milestones[0]; m.ranges.push({ ...m.ranges[0] }); },
	'one replicate longer': (p) => { p.milestones.at(-1).ranges.at(-1).count += COMMIT; },
	'seven replicates': (p) => { for (const m of p.milestones) m.ranges = m.ranges.filter((r) => r.replicateIndex !== 7); },
	'target raised, ranges as they were': (p) => { p.sources[0].targetRoots *= 2; p.sources[0].targetPerReplicate *= 2; p.sources[0].exponent++; },
	'source over its cap': (p, c) => { c.caps[p.sources[0].sourceId] = p.sources[0].targetRoots / 2; },
	'more work than committed': (p, c) => { c.work -= BASE; },
	'another source of the same roots': (p) => { const id = p.sources[0].sourceId; for (const m of p.milestones) for (const x of [...m.ranges, ...m.sources]) if (x.sourceId === id) x.sourceId = 'other'; },
};
let bad = 0;
for (const fixed of [true, false]) for (let i = 0; i < 400; i++) {
	const { plan, commitment } = sample(fixed);
	const issues = contractIssues(plan, commitment);
	if (issues.length || !verifyWs6PlanForm(plan).ok) { bad++; console.log('refused a sound plan', issues, verifyWs6PlanForm(plan).issues); }
}
console.log(`800 sound plans, half of them of the fixed budget: ${bad} refused`);
for (const [name, harm] of Object.entries(DAMAGE)) {
	let mine = 0, theirs = 0; const n = 200;
	for (let i = 0; i < n; i++) {
		const { plan, commitment } = sample(false);
		harm(plan, commitment);
		if (contractIssues(plan, commitment).length) mine++;
		if (!verifyWs6PlanForm(plan).ok) theirs++;
	}
	if (mine !== n) bad++;
	console.log(`${name.padEnd(38)} refused here ${mine}/${n}   by production's form check ${theirs}/${n}`);
}
if (relightIssues([BASE], []).length || !relightIssues([BASE], [{ count: 256 }]).length) bad++;
process.exitCode = bad ? 1 : 0;
