/**
 * ML11b live-journey seed: an empty, admitted project for the WebGPU creator run.
 *
 * Run: `npx vite-node tests/e2e/ml11b-live-seed.ts -- <projectId>`
 * The printed body is the create-only `PUT /projects/<projectId>` request.
 */
import {
	SAVE_ACCEPTED_SOURCE_VERSION,
	SAVE_CONTENT_IDENTITY_SCHEME,
	type SaveAcceptedSource,
} from '@portfolio/project-model/save';
import {
	computeEnvelopeSourceContentId,
	serializeProjectEnvelope,
	UNIT_SOURCE_KIND,
	UNIT_SOURCE_VERSION,
} from '@portfolio/project-model/units';
import { createUnitProject } from '../lib/authoring/__fixtures__/unit-envelope-fixtures';

export async function buildMl11bLiveProject(projectId: string) {
	return createUnitProject({ id: projectId, name: 'ML11b live raised Wall' });
}

export async function ml11bLiveSaveBody(projectId: string) {
	const project = await buildMl11bLiveProject(projectId);
	const capture: SaveAcceptedSource = {
		protocol: SAVE_ACCEPTED_SOURCE_VERSION,
		projectId,
		operationId: `ml11b-live-seed-${projectId}`,
		precondition: { kind: 'create-only' },
		sourceKind: UNIT_SOURCE_KIND,
		sourceVersion: UNIT_SOURCE_VERSION,
		acceptedRevision: project.acceptedRevision,
		sourceContentId: await computeEnvelopeSourceContentId(project),
		canonicalJson: serializeProjectEnvelope(project),
	};
	return { contentIdentityScheme: SAVE_CONTENT_IDENTITY_SCHEME, capture };
}

const projectId = process.argv.slice(2).filter((argument) => argument !== '--')[0];
if (projectId !== undefined) {
	process.stdout.write(JSON.stringify(await ml11bLiveSaveBody(projectId)));
}
