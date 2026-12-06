import { describe, expect, it } from 'vitest';
import { computeEnvelopeSourceContentId, serializeProjectEnvelope } from '@portfolio/project-model/units';
import { admitUnitProject } from '../../lib/authoring/__fixtures__/unit-envelope-fixtures';
import { buildStudyProject, STUDY_IDS } from './study-recipe';

const PROJECT_ID = 'project-lf1-study-test';
const ARTWORK = '11111111-1111-4111-8111-111111111111';

describe('LF1 Study recipe', () => {
	it('is admitted by the live Stage admission with the ordinary shipped pin', async () => {
		const { project } = await buildStudyProject({ projectId: PROJECT_ID, artworkAssetId: ARTWORK });
		const admitted = await admitUnitProject(project, project.acceptedRevision);
		expect(admitted.kind, JSON.stringify((admitted as { issues?: unknown }).issues)).toBe('admitted');
	});

	it('rebuilds byte-identically from the same inputs', async () => {
		const first = await buildStudyProject({ projectId: PROJECT_ID, artworkAssetId: ARTWORK });
		const second = await buildStudyProject({ projectId: PROJECT_ID, artworkAssetId: ARTWORK });
		expect(serializeProjectEnvelope(second.project)).toBe(serializeProjectEnvelope(first.project));
		expect(await computeEnvelopeSourceContentId(second.project)).toBe(
			await computeEnvelopeSourceContentId(first.project),
		);
	});

	it('carries only ordinary content: no probe or museum asset, a real opening, three Views', async () => {
		const { project } = await buildStudyProject({ projectId: PROJECT_ID, artworkAssetId: ARTWORK });
		const text = serializeProjectEnvelope(project);
		expect(text).not.toMatch(/museum|probe|d8c-probe/);
		const layout = project.units.layout.data;
		expect(layout.openings.find((o) => o.id === STUDY_IDS.window)).toMatchObject({ profile: 'rounded', width: 1.4 });
		expect(project.units.camera.data.views).toHaveLength(3);
		const models = project.units.scene.data.entities.filter((e) => e.kind === 'model');
		expect(models.map((m) => m.assetId)).toEqual(['fixture-lantern-chandelier-01']);
	});
});
