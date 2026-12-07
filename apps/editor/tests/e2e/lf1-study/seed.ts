#!/usr/bin/env node
/**
 * LF1 Light & Form seeder (development/test only).
 *
 *   cd apps/editor && npx vite-node tests/e2e/lf1-study/seed.ts [seeds.json]
 *
 * Needs the local stack (`npm run dev:local`). For each renderer backend it
 * registers one owner, uploads the original Artwork through the project asset
 * routes (register, upload, digest check), builds the recipe, and saves it
 * create-only through the same authenticated `PUT /projects/:id` the editor uses.
 * It never touches an existing project, adds no route, and writes no fixture
 * mechanism into the product. Re-running creates a fresh, identical project.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { probeArtworkImage } from '@portfolio/project-model/artwork';
import {
	SAVE_ACCEPTED_SOURCE_VERSION,
	SAVE_CONTENT_IDENTITY_SCHEME,
} from '@portfolio/project-model/save';
import {
	computeEnvelopeSourceContentId,
	serializeProjectEnvelope,
	UNIT_SOURCE_KIND,
	UNIT_SOURCE_VERSION,
} from '@portfolio/project-model/units';
import {
	buildStudyProject,
	STUDY_ARTWORK,
	STUDY_IDS,
	STUDY_PROJECT_NAME,
	studyRecipeIdentity,
	type StudyVariant,
} from './study-recipe';
import { studyOpticsFacts } from './study-optics';
import { STUDY_ARTWORK_SHA256, studyArtworkPng, studyArtworkSha256 } from './study-artwork';

const stack = JSON.parse(
	readFileSync(new URL('../../../../../.local/dev-stack.json', import.meta.url), 'utf8'),
);
const editor = `http://localhost:${stack.ports.editor}`;
const api = `http://localhost:${stack.ports.api}`;

async function json<T>(response: Response, what: string): Promise<T> {
	const text = await response.text();
	if (!response.ok) throw new Error(`${what} failed ${response.status}: ${text}`);
	return JSON.parse(text) as T;
}

type Session = { readonly headers: Record<string, string>; readonly username: string; readonly password: string };

async function register(backend: string): Promise<Session> {
	const username = `lf1${backend}${Date.now().toString(36)}`;
	const password = `lf1-${backend}-${randomUUID()}`;
	const response = await fetch(`${api}/auth/register`, {
		method: 'POST',
		headers: { 'content-type': 'application/json', Origin: editor },
		body: JSON.stringify({ username, password }),
	});
	if (!response.ok) throw new Error(`register ${response.status}: ${await response.text()}`);
	const cookie = response.headers.getSetCookie().map((value) => value.split(';')[0]).join('; ');
	return { headers: { Origin: editor, Cookie: cookie, Accept: 'application/json' }, username, password };
}

/** Save one project for the owner: the Study, or one disposable diagnostic copy of it. */
async function seedProject(session: Session, variant: StudyVariant | undefined) {
	const { headers } = session;
	const bytes = studyArtworkPng();
	if (studyArtworkSha256(bytes) !== STUDY_ARTWORK_SHA256) {
		throw new Error('The generated Artwork no longer matches its recipe digest.');
	}
	const probe = probeArtworkImage(bytes);
	if (probe.pixelWidth !== STUDY_ARTWORK.pixelWidth || probe.pixelHeight !== STUDY_ARTWORK.pixelHeight) {
		throw new Error('The Artwork dimensions differ from the recipe.');
	}

	const projectId = randomUUID();
	// A project must exist before it can own assets: save an empty create-only
	// head first, then replace it with the Study via the expected saved base.
	const put = async (project: Awaited<ReturnType<typeof buildStudyProject>>['project'], precondition: unknown) => {
		const capture = {
			protocol: SAVE_ACCEPTED_SOURCE_VERSION,
			projectId,
			operationId: `lf1-seed-${randomUUID()}`,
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
	const { createUnitProject } = await import(
		'../../../../../packages/project-model/tests/__fixtures__/unit-envelope'
	);
	const first = await put(await createUnitProject({ id: projectId, name: STUDY_PROJECT_NAME }), {
		kind: 'create-only',
	});

	const assetBase = `${api}/projects/${encodeURIComponent(projectId)}/assets`;
	const reserved = await json<{ id: string }>(
		await fetch(assetBase, {
			method: 'POST',
			headers: { ...headers, 'content-type': 'application/json' },
			body: JSON.stringify({ name: STUDY_ARTWORK.name }),
		}),
		'register artwork',
	);
	const uploaded = await json<{ sha256: string; byteSize: number; importState: string }>(
		await fetch(`${assetBase}/${encodeURIComponent(reserved.id)}/content`, {
			method: 'PUT',
			headers: { ...headers, 'content-type': 'application/octet-stream' },
			body: bytes.slice(),
		}),
		'upload artwork',
	);
	if (uploaded.sha256 !== STUDY_ARTWORK_SHA256 || uploaded.importState !== 'ready') {
		throw new Error(`Uploaded Artwork was not accepted verbatim: ${JSON.stringify(uploaded)}`);
	}

	const recipe = await buildStudyProject({
		projectId,
		artworkAssetId: reserved.id,
		...(variant === undefined ? {} : { variant }),
	});
	const finalProject = {
		...recipe.project,
		acceptedRevision: { projectId, revisionId: randomUUID() },
	};
	const saved = await put(finalProject as typeof recipe.project, {
		kind: 'expected-saved-base',
		token: first.savedBaseToken,
	});
	return {
		variant: variant ?? null,
		projectId,
		artworkAssetId: reserved.id,
		savedBaseToken: saved.savedBaseToken,
		identity: studyRecipeIdentity(recipe, reserved.id),
		sourceContentId: await computeEnvelopeSourceContentId(finalProject as typeof recipe.project),
		layout: recipe.project.units.layout.data,
	};
}

async function seedOne(backend: string) {
	const session = await register(backend);
	const study = await seedProject(session, undefined);
	// Disposable diagnostic copies: same owner, never the Study itself.
	const sealed = await seedProject(session, 'shutter-closed');
	const zero = await seedProject(session, 'practical-zero');
	const drag = await seedProject(session, undefined);
	const screenRed = await seedProject(session, 'screen-red');
	const screenNeutral = await seedProject(session, 'screen-neutral');
	const { layout, ...studySeed } = study;
	const drop = ({ layout: _layout, ...rest }: typeof study) => rest;
	return {
		backend,
		username: session.username,
		password: session.password,
		editor,
		...studySeed,
		ids: STUDY_IDS,
		optics: studyOpticsFacts(layout),
		variants: {
			sealed: drop(sealed),
			zero: drop(zero),
			drag: drop(drag),
			screenRed: drop(screenRed),
			screenNeutral: drop(screenNeutral),
		},
	};
}

const out = process.argv.slice(2).filter((argument) => argument !== '--')[0] ?? '/tmp/lf1-study-seeds.json';
const seeds = [];
for (const backend of ['webgpu', 'webgl2']) seeds.push(await seedOne(backend));
writeFileSync(out, JSON.stringify(seeds, null, 2));
console.log(
	JSON.stringify(
		seeds.map(({ backend, projectId, artworkAssetId }) => ({ backend, projectId, artworkAssetId })),
		null,
		2,
	),
);
