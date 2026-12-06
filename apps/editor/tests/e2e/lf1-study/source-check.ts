/**
 * LF1 · the saved-source check behind the edit journey.
 *
 * The witness edits the Study through the normal Stage and Saves. This module
 * decides whether the saved document is exactly "the Study plus those edits":
 * every changed path must be one an intended edit owns, each intended edit must
 * have landed with its measured value, and nothing else may differ. It is plain
 * data in, problems out, so `source-check.test.ts` can prove it rejects an
 * unexpected change or a missing edit.
 */

type Doc = any;
export type PathDiff = { path: string; before: any; after: any };

export function diffPaths(a: Doc, b: Doc, path = '$', acc: PathDiff[] = []): PathDiff[] {
	if (JSON.stringify(a) === JSON.stringify(b)) return acc;
	if (a && b && typeof a === 'object' && typeof b === 'object' && Array.isArray(a) === Array.isArray(b)) {
		const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
		for (const key of keys) diffPaths(a[key], b[key], `${path}.${key}`, acc);
	} else acc.push({ path, before: a, after: b });
	return acc;
}

const SCENE = '$.units.scene.data';
const near = (a: number, b: number, tolerance = 1e-9) => Math.abs(a - b) <= tolerance;

/**
 * `expected` carries `ids` (the recipe's STUDY_IDS), `windowId` (the Opening the journey moved),
 * `windowMoveM` (the Offset change requested, m) and `practicalStopsDelta` (Brightness change, stops).
 */
export type SourceCheckExpected = { ids: Record<string, any>; windowId: string; windowMoveM: number; practicalStopsDelta: number };

export function checkEditedSource(base: Doc, saved: Doc, expected: SourceCheckExpected): { ok: boolean; problems: string[]; observed: Record<string, any> } {
	const { ids, windowId, windowMoveM, practicalStopsDelta } = expected;
	const problems: string[] = [];
	const changed = diffPaths(base, saved);
	const observed: Record<string, any> = { changedPaths: changed.map((entry) => entry.path) };
	const byPath = new Map(changed.map((entry) => [entry.path, entry]));
	const sceneBase = base.units.scene.data;
	const sceneSaved = saved.units.scene.data;
	const entityIndex = (scene: Doc, id: string) => scene.entities.findIndex((entity: Doc) => entity.id === id);

	const owned = new Set<string>();
	const own = (path: string, why: string) => {
		owned.add(path);
		return { path, why };
	};
	const need = (path: string, why: string) => {
		own(path, why);
		if (!byPath.has(path)) problems.push(`intended edit missing: ${why} (${path} did not change)`);
		return byPath.get(path);
	};

	// A Save always moves the accepted revision and the units it touched.
	need('$.acceptedRevision.revisionId', 'the Save accepted a new revision');
	if (base.acceptedRevision?.projectId !== saved.acceptedRevision?.projectId) {
		problems.push('the accepted revision changed project');
	}
	need('$.units.layout.header.contentRevision', 'Layout content revision follows the Opening move');
	need('$.units.scene.header.contentRevision', 'Scene content revision follows the Scene edits');

	// 1. The Opening moved along its host by exactly the requested distance, and nothing else in Layout.
	const openingIndex = base.units.layout.data.openings.findIndex((opening: Doc) => opening.id === windowId);
	if (openingIndex < 0) problems.push(`Opening ${windowId} is not in the as-built Layout`);
	else {
		const entry = need(`$.units.layout.data.openings.${openingIndex}.offset`, 'the Window moved along its Wall');
		observed.opening = { id: windowId, offset: entry ? [entry.before, entry.after] : null };
		if (entry && !near(entry.after - entry.before, windowMoveM, 1e-6)) {
			problems.push(`Opening moved ${entry.after - entry.before} m, not the requested ${windowMoveM} m`);
		}
		const openingBefore = base.units.layout.data.openings[openingIndex];
		const openingAfter = saved.units.layout.data.openings.find((opening: Doc) => opening.id === windowId);
		for (const key of ['width', 'height', 'sillHeight', 'profile', 'kind', 'wallId']) {
			if (openingBefore[key] !== openingAfter?.[key]) problems.push(`Opening ${key} changed`);
		}
	}

	// 2. The Sculpture group translated rigidly in the plan: same horizontal delta, no lift.
	const moved = [ids.plinth, ids.sculpture].map((id) => {
		const before = sceneBase.entities.find((entity: Doc) => entity.id === id);
		const after = sceneSaved.entities.find((entity: Doc) => entity.id === id);
		const index = entityIndex(sceneBase, id);
		need(`${SCENE}.entities.${index}.position.0`, `${id} moved in x`);
		need(`${SCENE}.entities.${index}.position.2`, `${id} moved in z`);
		own(`${SCENE}.entities.${index}.position.1`, `${id} kept its height`);
		if (!before || !after) {
			problems.push(`${id} missing from a document`);
			return null;
		}
		return { id, delta: after.position.map((v: number, axis: number) => v - before.position[axis]) };
	});
	const [first, second] = moved;
	if (first && second) {
		if (!near(first.delta[0], second.delta[0], 1e-6) || !near(first.delta[2], second.delta[2], 1e-6)) {
			problems.push(`the Sculpture group did not translate rigidly: ${JSON.stringify(moved)}`);
		}
		if (!near(first.delta[1], 0) || !near(second.delta[1], 0)) problems.push('a prop changed height');
		if (Math.hypot(first.delta[0], first.delta[2]) < 0.05) problems.push('the prop barely moved');
		observed.propDelta = first.delta;
	}

	// 3. The cabinet carcase, and only it, took a Finish whose base is its previous catalogue material.
	const carcaseIndex = entityIndex(sceneBase, ids.cabinetBody);
	const carcaseBefore = sceneBase.entities[carcaseIndex];
	const carcaseAfter = sceneSaved.entities.find((entity: Doc) => entity.id === ids.cabinetBody);
	need(`${SCENE}.entities.${carcaseIndex}.materialInstanceId`, 'the carcase took a Finish');
	const baseMaterials = sceneBase.materials.length;
	if (sceneSaved.materials.length !== baseMaterials + 1) {
		problems.push(`expected one new Finish, found ${sceneSaved.materials.length - baseMaterials}`);
	}
	for (const entry of changed) {
		const match = /^\$\.units\.scene\.data\.materials\.(\d+)/.exec(entry.path);
		if (!match) continue;
		if (Number(match[1]) < baseMaterials) problems.push(`an existing Finish changed: ${entry.path}`);
		else own(entry.path, 'the new Finish');
	}
	const finish = sceneSaved.materials.find((material: Doc) => material.id === carcaseAfter?.materialInstanceId);
	if (!finish) problems.push('the carcase names a Finish that is not in the saved Scene');
	else {
		observed.finish = finish;
		if (!JSON.stringify(finish.base).includes(carcaseBefore.materialId)) {
			problems.push(`the new Finish is not based on ${carcaseBefore.materialId}: ${JSON.stringify(finish.base)}`);
		}
		const overrides = Object.keys(finish.overrides ?? {});
		if (overrides.length === 0 || overrides.some((key) => key !== 'roughness')) {
			problems.push(`Gloss should override roughness only; overrides are ${JSON.stringify(finish.overrides)}`);
		}
		const roughness = finish.overrides?.roughness;
		if (!(Number.isFinite(roughness) && roughness >= 0 && roughness < 0.5)) {
			problems.push(`a Gloss Finish needs a low finite roughness, not ${roughness}`);
		}
	}
	if (carcaseBefore.materialInstanceId !== undefined) problems.push('the carcase already had a Finish before the journey');

	// 4. The practical's Point emitter changed by exactly the requested stops, and nothing about it besides.
	const emitterIndex = entityIndex(sceneBase, ids.lampEmitter);
	const intensity = need(`${SCENE}.entities.${emitterIndex}.intensity`, 'the practical was brightened');
	if (intensity) {
		const ratio = intensity.after / intensity.before;
		observed.practical = { before: intensity.before, after: intensity.after, ratio };
		if (!near(ratio, 2 ** practicalStopsDelta, 1e-6)) {
			problems.push(`practical changed by ${ratio}x, not ${2 ** practicalStopsDelta}x (${practicalStopsDelta} stops)`);
		}
	}

	// Everything else must be byte-identical: name it plainly when it is not.
	const unexpected = changed.filter((entry) => !owned.has(entry.path));
	if (unexpected.length > 0) {
		problems.push(`unexpected changes: ${unexpected.map((entry) => entry.path).join(', ')}`);
	}
	for (const [label, prefix] of [
		['Camera unit (Views)', '$.units.camera'],
		['Experience unit', '$.units.experience'],
		['Resources unit', '$.units.resources'],
		['dependency lock', '$.dependencyLock'],
		['Artwork library', `${SCENE}.artworkLibrary`],
		['Sky and environment', `${SCENE}.environment`],
		['Surface Finish bindings', `${SCENE}.surfaceFinishes`],
		['clusters', `${SCENE}.clusters`],
	]) {
		if (changed.some((entry) => entry.path.startsWith(prefix))) problems.push(`${label} changed`);
	}
	observed.checkedUnchanged = ['camera', 'experience', 'resources', 'dependencyLock', 'artworkLibrary', 'environment', 'surfaceFinishes', 'clusters'];
	return { ok: problems.length === 0, problems, observed };
}
