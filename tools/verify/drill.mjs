#!/usr/bin/env node
/** Rehearse the verification lifecycle in a disposable repository. */
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { aggregateParts, admitReceipt } from './admission.mjs';
import {
	ciEnv,
	cli,
	commit,
	git,
	githubDouble,
	readJsonFile,
	runSuite,
	scratchRepository,
} from './scratch.mjs';
import { receiptDigest } from './snapshot.mjs';
import { LocalStore } from './store.mjs';
import {
	REPOSITORY,
	baseEntries,
	casesInventory,
	expectComputation,
	fixtureManifest,
	makePart,
	producerFor,
	producerRunFor,
} from './testkit.mjs';

function quarantineReceipt(root) {
	const suite = 'npm run test:fast';
	const entries = baseEntries();
	const manifest = fixtureManifest();
	const producer = producerFor();
	const { verifier, computation } = expectComputation({ entries, manifest, suite });
	const part = makePart({ computation, verifier, producer, suite });
	const { receipt } = aggregateParts([part], { suite, computation, producer, verifier });
	const store = new LocalStore(root);
	const admit = () =>
		admitReceipt({
			receipt,
			parts: [part],
			suite,
			entries,
			manifest,
			store,
			policy: { repository: REPOSITORY, verifierDigest: verifier.digest, epoch: 1 },
			currentVerifier: verifier,
			producerVerifier: verifier,
			producerRun: producerRunFor(producer),
			expectedInventory: casesInventory(),
			runner: { os: 'linux', arch: 'x64', image: 'ubuntu24' },
		});
	store.putReceipt(receipt);
	assert.equal(admit().admitted, true);
	const contradiction = {
		...receipt,
		producer: { ...producer, runId: 43 },
		outcome: { ok: false, digest: 'disagrees' },
	};
	contradiction.receiptDigest = receiptDigest(contradiction);
	assert.throws(() => store.putReceipt(contradiction), /contradictory outcomes/);
	assert.equal(store.isQuarantined(computation.id), true);
	const refused = admit();
	assert.equal(refused.code, 'A6', refused.reason);
	assert.match(refused.reason, /quarantined/);
	return { computationId: computation.id, reason: store.quarantine()[computation.id].reason };
}

export async function runDrill(out) {
	const { root, head, remove } = scratchRepository({ prefix: 'biskiq-drill-' });
	const results = [];
	const report = (kind, name) => {
		results.push({ kind, name });
		console.log(`${kind}  ${name}`);
	};
	const verify = '.harness/verify';
	const write = (path, data) => writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`);
	const get = (name) => readJsonFile(join(root, verify, name));
	const call = async (args, env, expected = 0) => {
		const result = await cli(root, args, env);
		assert.equal(result.status, expected, result.stdout + result.stderr);
	};
	const run = (id, sha, event, conclusion, minute) => ({
		id,
		event,
		status: 'completed',
		head_branch: 'main',
		conclusion,
		head_sha: sha,
		created_at: `2026-10-01T01:${minute}:00Z`,
	});
	async function postsubmit(base, sha, id, expected) {
		const group = await githubDouble({
			runs: { [id]: run(id, sha, 'merge_group', 'success', '00') },
		});
		try {
			const evidence = join(root, '.harness', `fresh-${id}`);
			const directory = `${verify}/${id}`;
			const env = ciEnv({
				event: 'push',
				sha,
				runId: id + 100,
				evidence,
				extra: { GITHUB_API_URL: group.url },
			});
			await call(
				[
					'postsubmit',
					'--base',
					base,
					'--head',
					sha,
					'--group-run',
					String(id),
					'--verify-dir',
					directory,
					'--group-dir',
					`.harness/group-${id}`,
				],
				env,
			);
			for (const suite of ['npm run check', 'docs-check']) {
				const result = await runSuite(root, suite, env);
				assert.equal(result.status, suite === 'npm run check' ? expected : 0, result.stderr);
			}
			const record = `${directory}/postsubmit-certification.json`;
			await call(
				[
					'postsubmit',
					'--certify',
					'--head',
					sha,
					'--evidence',
					evidence,
					'--verify-dir',
					directory,
					'--out',
					record,
				],
				env,
				expected,
			);
			return record;
		} finally {
			await group.close();
		}
	}
	try {
		const start = head();
		const good = commit(root, { 'src/good.ts': 'export const healthy = true;\n' }, 'last green');
		const complete = await postsubmit(start, good, 10, 0);
		const green = readJsonFile(join(root, complete));
		assert.equal(green.status, 'complete');
		git(root, 'switch', '-c', 'red-change');
		commit(root, { 'state/check.txt': 'fail\n' }, 'break the consequential producer');
		git(root, 'switch', 'main');
		git(root, 'merge', '--no-ff', 'red-change', '-m', 'merge a red change');
		const firstRed = head();
		const red = commit(root, { 'src/later.ts': 'export const later = true;\n' }, 'later change');
		const failed = await postsubmit(firstRed, red, 20, 1);
		assert.equal(readJsonFile(join(root, failed)).cause, 'obligation');
		const redEnv = ciEnv({ event: 'push', sha: red, runId: 120 });
		write(join(root, verify, 'history.json'), {
			good,
			commits: git(root, 'rev-list', '--first-parent', '--reverse', red).split('\n'),
		});
		const routeArgs = [
			'red-main',
			'--head',
			red,
			'--conclusion',
			'failure',
			'--certification',
			failed,
			'--history',
			`${verify}/history.json`,
		];
		await call(routeArgs, redEnv);
		const route = get('red-main.json');
		assert.deepEqual(route.domains, [{ id: 'checks', state: 'paused' }]);
		assert.equal(route.revert.authorized, false);
		assert.equal(route.bisect.next, firstRed);
		report('EXECUTED', 'red commit, fresh postsubmit miss and consequential routing');
		assert.match(route.issue.body, /fixture\.checks/);
		assert.match(route.revert.title, /^Revert /);
		report('RENDERED', 'red-main issue and revert PR');

		git(root, 'bisect', 'start', '--first-parent', red, good);
		const bisect = git(root, 'bisect', 'run', process.execPath, 'scripts/result.mjs', 'check');
		assert.ok(bisect.length > 0);
		const bisected = git(root, 'rev-parse', 'refs/bisect/bad');
		assert.equal(bisected, firstRed);
		git(root, 'bisect', 'reset');
		report('EXECUTED', 'first-parent git bisect identified the red merge');
		git(root, 'revert', '--no-edit', '-m', '1', firstRed);
		assert.equal(
			(await runSuite(root, 'npm run check', ciEnv({ event: 'push', sha: head(), runId: 130 })))
				.status,
			0,
		);
		report('EXECUTED', 'git revert -m 1 restored the failing producer');

		git(root, 'switch', '--detach', good);
		const candidate = commit(
			root,
			{ 'src/candidate.ts': 'export const candidate = true;\n' },
			'new candidate',
		);
		const integrationEnv = ciEnv({
			event: 'merge_group',
			sha: candidate,
			runId: 140,
			extra: { VERIFY_INTEGRATION_DOMAINS: 'checks' },
		});
		const plan = `${verify}/candidate-plan.json`;
		await call(['plan', '--base', good, '--head', candidate, '--out', plan], integrationEnv);
		const verifyAgainst = async (record) => {
			const server = await githubDouble({
				runs: {
					110: run(110, good, 'push', 'success', '01'),
					120: run(120, red, 'push', 'failure', '02'),
				},
				artifacts: {
					110: { 'verify-postsubmit': { 'postsubmit-certification.json': JSON.stringify(green) } },
					120: { 'verify-red-main': { 'red-main.json': JSON.stringify(record) } },
				},
			});
			try {
				await call(['safety-net', '--base', good], {
					...integrationEnv,
					GITHUB_API_URL: server.url,
				});
				assert.equal(get('safety-net.json').operational, true);
				await call(
					[
						'integration',
						'--base',
						good,
						'--head',
						candidate,
						'--plan',
						plan,
						'--safety-net',
						`${verify}/safety-net.json`,
					],
					integrationEnv,
				);
				return get('integration-plan.json');
			} finally {
				await server.close();
			}
		};
		const paused = await verifyAgainst(route);
		assert.deepEqual(paused.paused, ['checks']);
		assert.deepEqual(paused.selected, []);
		assert.ok(paused.forcedFull.includes('fixture.checks'));
		report('EXECUTED', 'integration consumed the red-main domain pause');

		const contradiction = quarantineReceipt(root);
		write(join(root, verify, 'contradiction.json'), contradiction);
		await call([...routeArgs, '--contradiction', `${verify}/contradiction.json`], redEnv);
		const quarantined = get('red-main.json');
		assert.equal(quarantined.quarantine[0].computationId, contradiction.computationId);
		const fallback = await verifyAgainst(quarantined);
		assert.equal(fallback.mode, 'full');
		assert.equal(fallback.code, 'quarantine');
		report(
			'EXECUTED',
			'contradictory receipt quarantined, admission refused A6 and integration used Full',
		);

		const promote = (sha, record, expected) =>
			call(
				['promotion', '--sha', sha, '--certification', record, '--verifier-ref', good],
				integrationEnv,
				expected,
			);
		await promote(good, complete, 0);
		assert.equal(get('promotion.json').action, 'promote');
		await promote(red, complete, 1);
		assert.equal(get('promotion.json').action, 'keep-previous');
		await promote(red, failed, 1);
		assert.equal(get('promotion.json').action, 'keep-previous');
		await promote(good, `${verify}/missing.json`, 1);
		report(
			'EXECUTED',
			'promotion admitted the green commit and refused missing, failed and wrong-commit evidence',
		);

		mkdirSync(out, { recursive: true });
		write(join(out, 'results.json'), results);
		write(join(out, 'red-main.json'), quarantined);
		writeFileSync(join(out, 'issue.md'), `${quarantined.issue.body}\n`);
		writeFileSync(join(out, 'revert-pr.md'), `${route.revert.body}\n`);
		return results;
	} finally {
		remove();
	}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	await runDrill(join(process.cwd(), '.harness/drill'));
}
