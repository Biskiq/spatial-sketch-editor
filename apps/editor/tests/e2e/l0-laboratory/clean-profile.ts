/**
 * L0 · clean-profile Study reproduction (development/test only).
 *
 *   npm run dev:local            # the per-worktree stack, in another terminal
 *   npm run lab:l0:clean-profile -- --out <dir>
 *
 * Registers a fresh owner (a clean profile: no prior projects, sessions or
 * cache), recreates the LF1 Study through the same authenticated create-only
 * Save path the LF1 seeder and the editor use, reloads it cold, replays the L0
 * edit sequence through the real F4 coordinator from that reloaded source, and
 * saves every accepted revision with the expected-saved-base precondition. Each
 * save is read back and re-identified; the final reloaded revision must
 * reproduce the in-memory candidate readings bit for bit. No credential is
 * written to the evidence.
 */
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { SAVE_ACCEPTED_SOURCE_VERSION, SAVE_CONTENT_IDENTITY_SCHEME } from '@portfolio/project-model/save';
import {
	computeEnvelopeSourceContentId,
	serializeProjectEnvelope,
	UNIT_SOURCE_KIND,
	UNIT_SOURCE_VERSION,
	type ProjectEnvelope,
} from '@portfolio/project-model/units';
import { createUnitProject } from '../../../../../packages/project-model/tests/__fixtures__/unit-envelope';
import { STUDY_ARTWORK_SHA256, studyArtworkPng } from '../lf1-study/study-artwork';
import { buildStudyProject, STUDY_ARTWORK, STUDY_PROJECT_NAME } from '../lf1-study/study-recipe';
import { admitUnitContent } from '../../lib/authoring/__fixtures__/unit-envelope-fixtures';
import { buildFixture, sha256 } from './fixtures';
import { CANDIDATE_PRODUCER, candidateFields, readQuery } from './producer';
import { EDIT_SEQUENCES, replay, replayIdentityIssues } from './replay';
import { evaluateWorld } from './world';

const git = (...args: string[]) => execFileSync('git', args, { cwd: path.dirname(new URL(import.meta.url).pathname), encoding: 'utf8' }).trim();
const stack = JSON.parse(readFileSync(new URL('../../../../../.local/dev-stack.json', import.meta.url), 'utf8'));
const editor = `http://localhost:${stack.ports.editor}`;
const api = `http://localhost:${stack.ports.api}`;

async function json<T>(response: Response, what: string): Promise<T> {
	const text = await response.text();
	if (!response.ok) throw new Error(`${what} failed ${response.status}: ${text}`);
	return JSON.parse(text) as T;
}

async function main(out: string) {
	mkdirSync(out, { recursive: true });
	const username = `l0lab${Date.now().toString(36)}`;
	const registered = await fetch(`${api}/auth/register`, {
		method: 'POST',
		headers: { 'content-type': 'application/json', Origin: editor },
		body: JSON.stringify({ username, password: `l0-${randomUUID()}` }),
	});
	if (!registered.ok) throw new Error(`register ${registered.status}: ${await registered.text()}`);
	const cookie = registered.headers.getSetCookie().map((value) => value.split(';')[0]).join('; ');
	const headers = { Origin: editor, Cookie: cookie, Accept: 'application/json' };
	const { projects } = await json<{ projects: unknown[] }>(await fetch(`${api}/projects`, { headers }), 'list projects');

	const projectId = randomUUID();
	const put = async (project: ProjectEnvelope, precondition: unknown) => {
		const capture = {
			protocol: SAVE_ACCEPTED_SOURCE_VERSION,
			projectId,
			operationId: `l0-clean-${randomUUID()}`,
			precondition,
			sourceKind: UNIT_SOURCE_KIND,
			sourceVersion: UNIT_SOURCE_VERSION,
			acceptedRevision: project.acceptedRevision,
			sourceContentId: await computeEnvelopeSourceContentId(project),
			canonicalJson: serializeProjectEnvelope(project),
		};
		return json<{ savedBaseToken: string }>(
			await fetch(`${api}/projects/${encodeURIComponent(projectId)}`, {
				method: 'PUT',
				headers: { ...headers, 'content-type': 'application/json' },
				body: JSON.stringify({ contentIdentityScheme: SAVE_CONTENT_IDENTITY_SCHEME, capture }),
			}),
			'save project',
		);
	};
	const load = async () => {
		const loaded = await json<{ document: ProjectEnvelope; savedBaseToken: string }>(
			await fetch(`${api}/projects/${encodeURIComponent(projectId)}`, { headers }),
			'load project',
		);
		// Cold: through JSON text only, then the editor's own admission.
		const admitted = await admitUnitContent(JSON.parse(JSON.stringify(loaded.document)));
		if (admitted.kind !== 'admitted') throw new Error(`reload refused: ${admitted.message}`);
		return { envelope: admitted.envelope, sourceContentId: admitted.sourceContentId, savedBaseToken: loaded.savedBaseToken };
	};

	let token = (await put(await createUnitProject({ id: projectId, name: STUDY_PROJECT_NAME }), { kind: 'create-only' })).savedBaseToken;
	const assets = `${api}/projects/${encodeURIComponent(projectId)}/assets`;
	const reserved = await json<{ id: string }>(
		await fetch(assets, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ name: STUDY_ARTWORK.name }) }),
		'register artwork',
	);
	const uploaded = await json<{ sha256: string; importState: string }>(
		await fetch(`${assets}/${encodeURIComponent(reserved.id)}/content`, {
			method: 'PUT',
			headers: { ...headers, 'content-type': 'application/octet-stream' },
			body: studyArtworkPng().slice(),
		}),
		'upload artwork',
	);
	if (uploaded.sha256 !== STUDY_ARTWORK_SHA256 || uploaded.importState !== 'ready') throw new Error(`artwork not accepted verbatim: ${JSON.stringify(uploaded)}`);
	// As the LF1 seeder does: the Study is a new saved revision of the empty head.
	const built = (await buildStudyProject({ projectId, artworkAssetId: reserved.id })).project;
	const study: ProjectEnvelope = { ...built, acceptedRevision: { projectId, revisionId: randomUUID() } };
	token = (await put(study, { kind: 'expected-saved-base', token })).savedBaseToken;
	const reloadedStudy = await load();
	const studyContentId = await computeEnvelopeSourceContentId(study);

	const records = await replay(reloadedStudy.envelope, EDIT_SEQUENCES['study-l0']!);
	const saves = [];
	for (const record of records.slice(1)) {
		const project = { ...record.envelope, acceptedRevision: { projectId, revisionId: record.revisionId } };
		token = (await put(project, { kind: 'expected-saved-base', token })).savedBaseToken;
		const reloaded = await load();
		saves.push({
			ordinal: record.ordinal,
			step: record.step,
			revisionId: record.revisionId,
			sourceContentId: record.sourceContentId,
			reloadedSourceContentId: reloaded.sourceContentId,
			reloadedRevisionId: reloaded.envelope.acceptedRevision.revisionId,
			canonicalSha256: record.canonicalSha256,
			reloadedCanonicalSha256: sha256(serializeProjectEnvelope(reloaded.envelope)),
			match: reloaded.sourceContentId === record.sourceContentId && reloaded.envelope.acceptedRevision.revisionId === record.revisionId,
		});
	}

	// Reproduction: readings on the cold reloaded final revision equal the in-memory ones.
	const fixture = await buildFixture('lf1-study');
	const final = await load();
	const readings = async (envelope: ProjectEnvelope) => {
		const world = await evaluateWorld(envelope);
		const fields = candidateFields(world);
		return fixture.queries.map((q) => readQuery(fields, fixture.sources, q, { sourceContentId: '-', revisionId: '-' }).reading.rgb);
	};
	const memory = await readings(records.at(-1)!.envelope);
	const cold = await readings(final.envelope);
	const reproduced = JSON.stringify(memory) === JSON.stringify(cold);

	const evidence = {
		version: 'l0-clean-profile@2',
		repository: { head: git('rev-parse', 'HEAD'), dirty: git('status', '--porcelain', '--', '.') !== '' },
		candidate: { producer: CANDIDATE_PRODUCER, reader: 'CPU mirror of surface-receiver chartRead + surface-taps chartTapWeights' },
		stack: { api: `localhost:${stack.ports.api}`, editor: `localhost:${stack.ports.editor}` },
		profile: { freshOwner: true, priorProjects: projects.length },
		projectId,
		artwork: { assetId: reserved.id, sha256: uploaded.sha256 },
		study: { sourceContentId: studyContentId, reloadedSourceContentId: reloadedStudy.sourceContentId, match: studyContentId === reloadedStudy.sourceContentId },
		replayIdentityIssues: replayIdentityIssues(records),
		saves,
		reproduction: { queries: fixture.queries.map((q) => q.id), inMemory: memory, coldReload: cold, bitwiseEqual: reproduced },
	};
	writeFileSync(path.join(out, 'clean-profile.json'), JSON.stringify(evidence, null, 1) + '\n');
	const ok = evidence.profile.priorProjects === 0 && evidence.study.match && saves.every((s) => s.match) && evidence.replayIdentityIssues.length === 0 && reproduced;
	console.log(`clean profile: Study ${evidence.study.match ? 'reloaded' : 'MISMATCH'}, ${saves.filter((s) => s.match).length}/${saves.length} revisions saved and re-identified, readings ${reproduced ? 'reproduced' : 'DIFFER'} → ${ok ? 'pass' : 'fail'}`);
	return ok ? 0 : 1;
}

const args = process.argv.slice(2).filter((a) => a !== '--');
const outIndex = args.indexOf('--out');
const out = path.resolve(outIndex >= 0 ? args[outIndex + 1]! : path.join(path.dirname(new URL(import.meta.url).pathname), 'out', 'clean-profile'));
main(out).then(
	(code) => process.exit(code),
	(error: unknown) => {
		console.error(error instanceof Error ? error.stack : error);
		process.exit(2);
	},
);
