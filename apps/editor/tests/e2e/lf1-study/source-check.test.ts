/**
 * LF1 · the witness's saved-source check must reject what it should.
 *
 * `checkEditedSource` is the gate between "the journey Saved something" and "the
 * Study plus exactly the intended edits". These cases build a faithful saved
 * document from the real recipe and show that it passes, then that each kind of
 * unexpected or missing change is named and refused.
 */
import { describe, expect, it } from 'vitest';
import { buildStudyProject, STUDY_IDS } from './study-recipe';
import { checkEditedSource } from './source-check';

type Doc = any;
const ARTWORK = '11111111-1111-4111-8111-111111111111';
const EXPECTED = { ids: STUDY_IDS, windowId: STUDY_IDS.window, windowMoveM: 0.5, practicalStopsDelta: 1 };

async function baseDoc(): Promise<Doc> {
	return JSON.parse(JSON.stringify((await buildStudyProject({ projectId: 'p', artworkAssetId: ARTWORK })).project));
}

const entityOf = (doc: Doc, id: string) => doc.units.scene.data.entities.find((e: any) => e.id === id);

/** The base plus precisely the journey's edits. */
function savedWithJourney(base: Doc): Doc {
	const saved = JSON.parse(JSON.stringify(base));
	const scene = saved.units.scene.data;
	saved.acceptedRevision = { ...saved.acceptedRevision, revisionId: 'next-revision' };
	saved.units.layout.header.contentRevision = 'sha256-layout-next';
	saved.units.scene.header.contentRevision = 'sha256-scene-next';
	const opening = saved.units.layout.data.openings.find((o: any) => o.id === STUDY_IDS.window);
	opening.offset += 0.5;
	for (const id of [STUDY_IDS.plinth, STUDY_IDS.sculpture]) {
		const e = entityOf(saved, id);
		e.position = [e.position[0] + 1.4, e.position[1], e.position[2] + 1.05];
	}
	scene.materials.push({
		id: 'finish-gloss',
		name: 'Cabinet gloss',
		base: { kind: 'catalogue', materialId: entityOf(saved, STUDY_IDS.cabinetBody).materialId },
		overrides: { roughness: 0.12 },
	});
	entityOf(saved, STUDY_IDS.cabinetBody).materialInstanceId = 'finish-gloss';
	entityOf(saved, STUDY_IDS.lampEmitter).intensity *= 2;
	return saved;
}

describe('LF1 saved-source check', () => {
	it('accepts the Study plus exactly the intended edits', async () => {
		const base = await baseDoc();
		const result = checkEditedSource(base, savedWithJourney(base), EXPECTED);
		expect(result.problems).toEqual([]);
		expect(result.ok).toBe(true);
		expect(result.observed.opening.offset).toEqual([1, 1.5]);
	});

	const unexpected: [string, (s: Doc) => void, RegExp][] = [
		['a View pose', (s) => void (s.units.camera.data.views[0].eye[0] += 0.01), /Camera unit|unexpected/],
		['the Window width', (s) => void (s.units.layout.data.openings[0].width += 0.1), /unexpected|width/],
		['a prop lifted', (s) => void (entityOf(s, STUDY_IDS.sculpture).position[1] += 0.2), /height|rigidly/],
		['only one prop moved', (s) => void (entityOf(s, STUDY_IDS.sculpture).position[0] -= 1.4), /rigidly/],
		['the sky', (s) => void (s.units.scene.data.environment.sky.heading = 91), /Sky|unexpected/],
		['the Artwork library', (s) => void (s.units.scene.data.artworkLibrary[0].name = 'other'), /Artwork library|unexpected/],
		['the dependency lock', (s) => void (s.dependencyLock.entries[0].contentRevision = 'x'), /dependency lock|unexpected/],
		['an untouched entity', (s) => void (entityOf(s, STUDY_IDS.artwork).widthMeters += 0.1), /unexpected/],
		['the practical by the wrong amount', (s) => void (entityOf(s, STUDY_IDS.lampEmitter).intensity *= 1.5), /practical changed/],
		['the Window moved too far', (s) => void (s.units.layout.data.openings[0].offset += 0.25), /not the requested/],
		[
			'the Finish on the wrong object',
			(s) => {
				delete entityOf(s, STUDY_IDS.cabinetBody).materialInstanceId;
				entityOf(s, STUDY_IDS.cabinetTop).materialInstanceId = 'finish-gloss';
			},
			/took a Finish|unexpected/,
		],
		['a Finish that overrides more than roughness', (s) => void (s.units.scene.data.materials[0].overrides.color = '#ff0000'), /roughness only/],
	];
	it.each(unexpected)('rejects an unexpected change: %s', async (_label, mutate, pattern) => {
		const base = await baseDoc();
		const saved = savedWithJourney(base);
		mutate(saved);
		const result = checkEditedSource(base, saved, EXPECTED);
		expect(result.ok).toBe(false);
		expect(result.problems.join(' | ')).toMatch(pattern);
	});

	const missing: [string, (s: Doc, base: Doc) => void, RegExp][] = [
		['the Opening move', (s, base) => void (s.units.layout.data.openings[0].offset = base.units.layout.data.openings[0].offset), /Window moved/],
		[
			'the prop move',
			(s, base) => {
				for (const id of [STUDY_IDS.plinth, STUDY_IDS.sculpture]) entityOf(s, id).position = [...entityOf(base, id).position];
			},
			/moved in/,
		],
		[
			'the Finish',
			(s) => {
				s.units.scene.data.materials.pop();
				delete entityOf(s, STUDY_IDS.cabinetBody).materialInstanceId;
			},
			/took a Finish/,
		],
		['the practical', (s, base) => void (entityOf(s, STUDY_IDS.lampEmitter).intensity = entityOf(base, STUDY_IDS.lampEmitter).intensity), /brightened/],
	];
	it.each(missing)('rejects a missing intended edit: %s', async (_label, mutate, pattern) => {
		const base = await baseDoc();
		const saved = savedWithJourney(base);
		mutate(saved, base);
		const result = checkEditedSource(base, saved, EXPECTED);
		expect(result.ok).toBe(false);
		expect(result.problems.join(' | ')).toMatch(pattern);
	});
});
