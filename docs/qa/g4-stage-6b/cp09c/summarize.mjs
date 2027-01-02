/**
 * Reads the records of `compare.sh` and says of each World, measure and arm the median and range.
 *
 *   node docs/qa/g4-stage-6b/cp09c/summarize.mjs <folder given as OUT>
 *
 * A record that is not of committed sources, has a fault other than the arm's own, says errors or
 * misses a mark is named, and nothing of it is counted.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const OUT = process.argv[2];
if (!OUT) throw new Error('the folder of the records is needed');
const read = (folder) =>
	readdirSync(join(OUT, folder))
		.filter((name) => name.endsWith('.json'))
		.sort()
		.map((name) => ({ name, ...JSON.parse(readFileSync(join(OUT, folder, name), 'utf8')) }));

const table = new Map();
const put = (world, measure, arm, value) => {
	const key = `${world}\t${measure}`;
	if (!table.has(key)) table.set(key, { control: [], noahead: [], candidate: [] });
	table.get(key)[arm].push(value ?? null);
};
const armOf = (name) => name.split('-')[1];
const worldOf = (name) => name.split('-')[0];
const longest = (gaps) => (gaps ? Math.max(0, ...gaps.map((gap) => gap.ms)) : null);
const refused = [];

for (const record of read('light')) {
	const { name, identity, errors, steps } = record;
	const arm = armOf(name);
	const why = [
		identity.dirty && 'dirty',
		identity.fault !== (arm === 'noahead' ? 'no-ahead' : null) &&
			!(arm !== 'noahead' && !identity.fault) &&
			`fault ${identity.fault}`,
		errors.length && `errors: ${errors[0].slice(0, 120)}`,
		steps.length !== identity.steps.length && 'steps missing',
		...steps.map((step) => step.missing.length && `${step.step} misses ${step.missing}`),
	].filter(Boolean);
	if (why.length) {
		refused.push(`light/${name}: ${why.join('; ')}`);
		continue;
	}
	const world = worldOf(name);
	for (const step of steps) {
		const own = step.installs.filter((install) => install.current);
		const first = own.find((install) => install.drawn !== undefined);
		const final = [...own].reverse().find((install) => install.finalDrawn !== undefined);
		put(world, `${step.step}: first current light drawn, s`, arm, first && first.drawn / 1000);
		put(world, `${step.step}: final light drawn, s`, arm, final && final.finalDrawn / 1000);
		put(world, `${step.step}: settled, s`, arm, step.clocks.settled / 1000);
		put(world, `${step.step}: longest worker gap, ms`, arm, longest(step.gaps.worker));
		put(world, `${step.step}: longest page gap, ms`, arm, longest(step.gaps.page));
	}
}

for (const record of read('input')) {
	const { name, dirty, errors, steps } = record;
	const wanted = name.startsWith('publish/') ? 2 : 3;
	if (dirty || errors.length || steps.length !== wanted) {
		refused.push(
			`input/${name}: ${[dirty && 'dirty', errors.length && errors[0].slice(0, 120), steps.length !== 3 && 'steps missing'].filter(Boolean).join('; ')}`,
		);
		continue;
	}
	const arm = armOf(name);
	const world = worldOf(name);
	for (const step of steps) {
		const at = `hand, ${step.name}`;
		if (step.name === 'edit') {
			put(world, `${at}: edit to frame p50, ms`, arm, step.edits?.inputToDone.p50);
			put(world, `${at}: edit to frame p95, ms`, arm, step.edits?.inputToDone.p95);
		} else {
			put(world, `${at}: input to frame p50, ms`, arm, step.inputToDone.p50);
			put(world, `${at}: input to frame p95, ms`, arm, step.inputToDone.p95);
		}
		put(world, `${at}: presentation gap p99, ms`, arm, step.presentGap.p99);
		put(world, `${at}: longest presentation gap, ms`, arm, step.presentGap.most);
	}
}

const middle = (values) => {
	const held = values.filter((value) => value !== null).sort((a, b) => a - b);
	if (!held.length) return '–';
	const at = (held.length - 1) / 2;
	const median = (held[Math.floor(at)] + held[Math.ceil(at)]) / 2;
	const say = (value) => (Math.abs(value) < 100 ? value.toFixed(1) : value.toFixed(0));
	const unseen = values.length - held.length;
	return `${say(median)} (${say(held[0])}–${say(held.at(-1))}) n${held.length}${unseen ? `, ${unseen} without` : ''}`;
};
console.log('| World | Measure | Control | No trace-ahead | Candidate |');
console.log('| --- | --- | --- | --- | --- |');
for (const [key, arms] of [...table].sort(([a], [b]) => a.localeCompare(b)))
	console.log(
		`| ${key.replace('\t', ' | ')} | ${middle(arms.control)} | ${middle(arms.noahead)} | ${middle(arms.candidate)} |`,
	);
if (refused.length) console.log(`\nNot counted:\n${refused.map((line) => `- ${line}`).join('\n')}`);
