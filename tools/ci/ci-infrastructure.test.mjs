import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { explain, explainJob, INFRA_PREFIX } from './explain-failures.mjs';
import { mirrorImage, mirrorTag, pinnedReference, readImages } from './mirror-images.mjs';

const WORKFLOWS = new URL('../../.github/workflows/', import.meta.url);
const workflows = readdirSync(WORKFLOWS)
	.filter((name) => /\.ya?ml$/.test(name))
	.map((name) => ({ name, text: readFileSync(new URL(name, WORKFLOWS), 'utf8') }));

/** Every step as its raw text; steps are the only six-space list items here. */
function stepsOf(text) {
	return text
		.split(/^(?= {6}- )/m)
		.slice(1)
		.map((chunk) => chunk.split(/^(?! {6,}|$)/m)[0]);
}

function stepName(step) {
	return /^ {6}- name: (['"]?)(.+)\1$/m.exec(step)?.[2] ?? null;
}

test('every workflow image is a digest declared in the mirror manifest', () => {
	const declared = new Set(readImages().map(pinnedReference));
	const used = workflows.flatMap(({ text }) =>
		[...text.matchAll(/^\s+(?:image|container):\s+(\S+)$/gm)].map((match) => match[1]),
	);
	assert.equal(used.length, 2, 'the api and nightly jobs each declare one service image');
	for (const image of used) assert.ok(declared.has(image), `${image} is not a mirrored digest`);
	for (const image of declared) assert.ok(used.includes(image), `${image} is mirrored but unused`);
	for (const { name, text } of workflows) {
		assert.doesNotMatch(text, /docker:\/\//, `${name} must not use an unmirrored docker action`);
	}
});

test('every action is pinned to a commit with its release named', () => {
	for (const { name, text } of workflows) {
		for (const [line] of text.matchAll(/^.*\buses:.*$/gm)) {
			assert.match(
				line,
				/uses: [\w./-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/,
				`${name}: ${line.trim()}`,
			);
		}
	}
});

test('preparation steps, and only those, carry the infrastructure prefix', () => {
	const prepares = /\buses: |\bnpm ci\b|\bgit fetch\b|\bplaywright install\b/;
	const verifies = /\bnpm (?:test|run)\b|api-shards|\bnpx vitest\b|\bgit diff --check\b/;
	for (const { name, text } of workflows) {
		const steps = stepsOf(text);
		assert.ok(steps.length > 0, `${name} has steps`);
		for (const step of steps) {
			const infra = stepName(step)?.startsWith(INFRA_PREFIX) ?? false;
			if (prepares.test(step)) assert.ok(infra, `${name} must label as infra:\n${step}`);
			if (verifies.test(step)) assert.ok(!infra, `${name} must not label as infra:\n${step}`);
		}
	}
});

test('retries wrap only git fetch and no step ignores a failure', () => {
	for (const { name, text } of workflows) {
		for (const [line] of text.matchAll(/^.*retry\.sh.*$/gm)) {
			assert.match(line, /run: tools\/ci\/retry\.sh git fetch /, `${name}: ${line.trim()}`);
		}
		assert.doesNotMatch(text, /continue-on-error|\|\| true/, `${name} must not suppress failures`);
	}
});

test('the bounded retry stops on success and keeps the final exit status', () => {
	const script = fileURLToPath(new URL('./retry.sh', import.meta.url));
	assert.equal(spawnSync(script, ['true']).status, 0);
	// `sleep` is stubbed so three attempts take no time.
	const run = spawnSync(
		'bash',
		['-c', 'sleep() { :; }; export -f sleep; exec "$0" bash -c "echo attempt; exit 7"', script],
		{ encoding: 'utf8' },
	);
	assert.equal(run.status, 7);
	assert.equal(run.stdout.match(/^attempt$/gm).length, 3);
	assert.match(run.stdout, /::error::.*after 3 attempts \(exit 7\)/);
});

const step = (name, conclusion) => ({ name, conclusion });

test('a failed image pull reads as infrastructure and a failed suite as verification', () => {
	const pull = explainJob({
		name: 'api',
		conclusion: 'failure',
		steps: [
			step('Set up job', 'success'),
			step('Initialize containers', 'failure'),
			step('Run the DB shards', 'skipped'),
		],
	});
	assert.equal(pull.kind, 'infrastructure');
	assert.equal(pull.step, 'Initialize containers');
	assert.equal(
		explainJob({
			name: 'api',
			conclusion: 'failure',
			steps: [step('Initialize containers', 'success'), step('Run the DB shards', 'failure')],
		}).kind,
		'verification',
	);
});

test('unknown steps are never excused and lost runners or cancellations give no verdict', () => {
	const kind = (conclusion, steps) => explainJob({ name: 'fast', conclusion, steps }).kind;
	assert.equal(kind('failure', [step('something new', 'failure')]), 'verification');
	assert.equal(kind('failure', [step(`${INFRA_PREFIX}check out`, 'failure')]), 'infrastructure');
	assert.equal(kind('failure', [step(`Post ${INFRA_PREFIX}cache`, 'failure')]), 'infrastructure');
	assert.equal(kind('failure', []), 'infrastructure');
	assert.equal(kind('cancelled', [step('Run npm run test:fast', 'cancelled')]), 'cancelled');
	// A test that failed before the job was cancelled is still a test failure.
	assert.equal(kind('cancelled', [step('Run npm run test:fast', 'failure')]), 'verification');
	assert.deepEqual(
		explain([
			{ name: 'arch', conclusion: 'success', steps: [] },
			{ name: 'docs', conclusion: 'skipped', steps: [] },
			{ name: 'merge gate', conclusion: null, steps: [] },
		]),
		[],
	);
});

const RAW = Buffer.from('{"index":true}');
const IMAGE = {
	name: 'postgres',
	version: '16.16',
	digest: `sha256:${createHash('sha256').update(RAW).digest('hex')}`,
	mirror: 'ghcr.io/biskiq/spatial-sketch-editor/postgres',
	upstreams: ['public.ecr.aws/docker/library/postgres', 'docker.io/library/postgres'],
};

/** A registry double: `present` is what the mirror serves, `copies` each copy's exit status. */
function registry({ present = null, copies = [], served = RAW }) {
	const calls = [];
	const run = (args) => {
		if (args[0] === 'copy') {
			calls.push(args.at(-2));
			const status = copies.shift();
			if (status === 0) present = served;
			return { status };
		}
		return present ? { status: 0, stdout: present } : { status: 1, stdout: Buffer.alloc(0) };
	};
	return { calls, run };
}

test('an image already in the mirror is verified without contacting upstream', () => {
	const { calls, run } = registry({ present: RAW });
	assert.equal(
		mirrorImage(IMAGE, run, () => {}),
		'already mirrored',
	);
	assert.deepEqual(calls, []);
});

test('a refused upstream falls back to the same digest and a wrong digest is rejected', () => {
	const { calls, run } = registry({ copies: [1, 0] });
	assert.equal(
		mirrorImage(IMAGE, run, () => {}),
		`copied from ${IMAGE.upstreams[1]}`,
	);
	assert.deepEqual(
		calls,
		IMAGE.upstreams.map((upstream) => `docker://${upstream}@${IMAGE.digest}`),
	);
	assert.throws(
		() => mirrorImage(IMAGE, registry({ copies: [1, 1] }).run, () => {}),
		/no upstream could supply/,
	);
	assert.throws(
		() => mirrorImage(IMAGE, registry({ copies: [0], served: Buffer.from('x') }).run, () => {}),
		/does not serve/,
	);
});

test('the manifest refuses tags, short digests and foreign mirrors', () => {
	const read = (change) => readImages(JSON.stringify({ images: [{ ...IMAGE, ...change }] }));
	assert.equal(read({}).length, 1);
	assert.throws(() => read({ digest: 'sha256:abc' }), /full sha256/);
	assert.throws(() => read({ mirror: 'ghcr.io/other/postgres' }), /mirror must be inside/);
	assert.throws(() => read({ upstreams: ['docker.io/library/postgres:16'] }), /without a tag/);
	assert.match(mirrorTag(IMAGE), /^16\.16-[0-9a-f]{12}$/);
});
