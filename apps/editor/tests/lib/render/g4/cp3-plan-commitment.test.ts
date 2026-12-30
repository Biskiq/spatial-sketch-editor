import { describe, expect, it } from 'vitest';
import {
	createWs6ProductionPlan,
	verifyWs6PlanForm,
	type Ws6ProductionPlan,
} from '$lib/render/g4/ws6-allocation';
import { ws6CommitmentIssues } from '$lib/render/g4/ws6-plan-commitment';

const BASE = 32768;
const COMMIT = 256;

type Writable<T> = { -readonly [K in keyof T]: T[K] extends object ? Writable<T[K]> : T[K] };
type Plan = Writable<Ws6ProductionPlan>;

let seed = 7;
const pick = (n: number) =>
	Math.floor(((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32) * n);

function sample(fixed: boolean): Plan {
	const sources = Array.from({ length: 2 + pick(7) }, (_, i) => {
		const exponent = fixed ? 3 : pick(7);
		return {
			sourceId: `source-${i}`,
			exponent,
			targetRoots: BASE * 2 ** exponent,
			capRoots: BASE * 2 ** (fixed ? 3 : Math.max(exponent, pick(7))),
		};
	});
	const looks = [{}, { oneLook: true }, { twoLooks: true }][pick(3)];
	const made = createWs6ProductionPlan({ sources, replicateCount: 8, ...looks });
	if (!made.ok) throw new Error(made.message);
	return structuredClone(made.plan) as Plan;
}

/** Every way in which what is traced can leave what was committed to. */
const DAMAGE: Record<string, (plan: Plan) => void> = {
	'source dropped from the ranges': (p) => {
		const id = p.sources[0]!.sourceId;
		for (const m of p.milestones) m.ranges = m.ranges.filter((r) => r.sourceId !== id);
	},
	'roots given to another source': (p) => {
		p.milestones[0]!.ranges[0]!.sourceId = p.sources[1]!.sourceId;
	},
	'range with a gap': (p) => {
		p.milestones.at(-1)!.ranges.at(-1)!.firstOrdinal += COMMIT;
	},
	'range traced twice': (p) => {
		const ranges = p.milestones[0]!.ranges;
		ranges.push({ ...ranges[0]! });
	},
	'one replicate longer': (p) => {
		p.milestones.at(-1)!.ranges.at(-1)!.count += COMMIT;
	},
	'seven replicates': (p) => {
		for (const m of p.milestones) m.ranges = m.ranges.filter((r) => r.replicateIndex !== 7);
	},
	'target raised, ranges as they were': (p) => {
		const source = p.sources[0]!;
		source.targetRoots *= 2;
		source.targetPerReplicate *= 2;
		source.exponent++;
	},
	'source over its cap': (p) => {
		p.sources[0]!.capRoots = p.sources[0]!.targetRoots / 2;
	},
	'more work than committed': (p) => {
		p.workRoots -= BASE;
	},
	'another source of the same roots': (p) => {
		const id = p.sources[0]!.sourceId;
		for (const m of p.milestones)
			for (const entry of [...m.ranges, ...m.sources])
				if (entry.sourceId === id) entry.sourceId = 'other';
	},
};

describe('WS6 plan commitment', () => {
	it('passes sound fixed and variable plans', () => {
		for (const fixed of [true, false])
			for (let i = 0; i < 200; i++) expect(verifyWs6PlanForm(sample(fixed)).issues).toEqual([]);
	});

	it.each(Object.entries(DAMAGE))('refuses: %s', (_, harm) => {
		for (let i = 0; i < 100; i++) {
			const plan = sample(false);
			harm(plan);
			expect(ws6CommitmentIssues(plan, COMMIT)).not.toEqual([]);
			expect(verifyWs6PlanForm(plan).ok).toBe(false);
		}
	});

	it('refuses a plan whose target is over its cap', () => {
		const made = createWs6ProductionPlan({
			sources: [{ sourceId: 'a', targetRoots: 2 * BASE, capRoots: BASE, exponent: 1 }],
		});
		expect(made).toMatchObject({ ok: false, reason: 'target-over-cap' });
	});
});
