/**
 * G4 Stage 1b · Reproducible L0 F2 scene manifests.
 *
 * Evaluates accepted F2 `ProjectEnvelope` scenes through L0's production
 * pipeline (`evaluateWorld` + `exportWorld` + F4 `replay`) with zero second
 * scene resolver, producing deterministic world-space triangle sidecars,
 * SHA-256 digests, hand-written control boxes and ABA edit-replay traces for
 * independent FP64 qualification across W1–W8.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
	buildFixture,
	sha256,
	type Fixture,
	type FixtureId,
} from '../l0-laboratory/fixtures';
import { exportWorld, type ExportFault, type WorldExport } from '../l0-laboratory/export';
import { EDIT_SEQUENCES, replay, replayIdentityIssues, type RevisionRecord } from '../l0-laboratory/replay';
import { evaluateWorld, type EvaluatedWorld, type WorldFault } from '../l0-laboratory/world';

export const STAGE1B_MANIFEST_VERSION = 'g4-stage-1b-manifests@1';

export type Stage1bSceneId = FixtureId;

export type Stage1bSceneSpec = {
	readonly id: Stage1bSceneId;
	readonly witnesses: readonly string[];
	readonly role: string;
	readonly edits: 'none' | 'study-l0';
};

export const STAGE1B_SCENES: readonly Stage1bSceneSpec[] = [
	{
		id: 'furnace-plane',
		witnesses: ['W1', 'W4'],
		role: 'Open 4x4 m slab under unit sky: enclosing-sphere bounds, emitter/slab geometry and closed-form irradiance E=pi*L',
		edits: 'none',
	},
	{
		id: 'sealed-room',
		witnesses: ['W1', 'W6'],
		role: 'Closed 4x3x3 m enclosure plus remote pad: enclosing-sphere corner projection, sealed dark control and two-bay control geometry',
		edits: 'none',
	},
	{
		id: 'partition-plane',
		witnesses: ['W2', 'W6'],
		role: '6x6 m floor split by 0.2 m wall + porch canopy: discontinuous receiver charts, half-open leaf addressing and non-diffusion across walls',
		edits: 'none',
	},
	{
		id: 'lf1-study',
		witnesses: ['W7', 'W8'],
		role: 'Full LF1 Study with F4 study-l0 edit replay (move-door, overhead open/close, practical off/on, Undo/Redo) for ABA currency and reuse rules',
		edits: 'study-l0',
	},
];

export type EvaluatedStage1bScene = {
	readonly spec: Stage1bSceneSpec;
	readonly fixture: Fixture;
	readonly world: EvaluatedWorld;
	readonly exported: WorldExport;
	readonly trianglesBytes: Uint8Array;
	readonly revisions: readonly {
		readonly ordinal: number;
		readonly step: string;
		readonly outcome: string;
		readonly revisionId: string;
		readonly sourceContentId: string;
		readonly canonicalSha256: string;
		readonly coldSourceContentId: string;
	}[];
	readonly replayIssues: readonly string[];
};

export type Stage1bManifestSummary = {
	readonly version: typeof STAGE1B_MANIFEST_VERSION;
	readonly runId: string;
	readonly scenes: readonly {
		readonly id: Stage1bSceneId;
		readonly witnesses: readonly string[];
		readonly role: string;
		readonly recipe: string;
		readonly triangleCount: number;
		readonly triangleSha256: string;
		readonly worldJsonSha256: string;
		readonly participantCount: number;
		readonly revisionCount: number;
		readonly selectedRevisionId: string;
		readonly selectedSourceContentId: string;
		readonly replayIssues: readonly string[];
		readonly controlBoxes: Fixture['control']['boxes'];
	}[];
};

function stripRevisionEnvelopes(records: readonly RevisionRecord[]) {
	return records.map((r) => ({
		ordinal: r.ordinal,
		step: r.step,
		outcome: r.outcome,
		revisionId: r.revisionId,
		sourceContentId: r.sourceContentId,
		canonicalSha256: r.canonicalSha256,
		coldSourceContentId: r.coldSourceContentId,
	}));
}

export async function evaluateStage1bScene(
	spec: Stage1bSceneSpec,
	options?: {
		readonly runId?: string;
		readonly worldFault?: WorldFault;
		readonly exportFault?: ExportFault;
	},
): Promise<EvaluatedStage1bScene> {
	const fixture = await buildFixture(spec.id);
	const records = await replay(fixture.project, EDIT_SEQUENCES[spec.edits] ?? []);
	const replayIssues = replayIdentityIssues(records);
	const selected = records[records.length - 1]!;
	const world = await evaluateWorld(selected.envelope, options?.worldFault ?? 'none');
	const runId = options?.runId ?? `g4-stage-1b-${spec.id}`;
	const { header: exported, triangles: trianglesBytes } = exportWorld({
		fixture,
		envelope: selected.envelope,
		world,
		epoch: {
			sourceContentId: selected.sourceContentId,
			revisionId: selected.revisionId,
		},
		revision: { ordinal: selected.ordinal, step: selected.step },
		runId,
		file: `${spec.id}.world.f32`,
		fault: options?.exportFault ?? 'none',
	});
	return {
		spec,
		fixture,
		world,
		exported,
		trianglesBytes,
		revisions: stripRevisionEnvelopes(records),
		replayIssues,
	};
}

export async function buildAllStage1bManifests(
	outDir?: string,
	runId = 'g4-stage-1b-canonical',
): Promise<{
	readonly summary: Stage1bManifestSummary;
	readonly scenes: Readonly<Record<Stage1bSceneId, EvaluatedStage1bScene>>;
}> {
	const scenes = {} as Record<Stage1bSceneId, EvaluatedStage1bScene>;
	const summaryEntries: Stage1bManifestSummary['scenes'][number][] = [];
	if (outDir) mkdirSync(outDir, { recursive: true });

	for (const spec of STAGE1B_SCENES) {
		const evaluated = await evaluateStage1bScene(spec, { runId: `${runId}-${spec.id}` });
		scenes[spec.id] = evaluated;
		const worldJson = JSON.stringify(evaluated.exported, null, 2);
		const worldJsonSha256 = sha256(worldJson);
		if (outDir) {
			writeFileSync(path.join(outDir, `${spec.id}.world.json`), worldJson, 'utf8');
			writeFileSync(path.join(outDir, `${spec.id}.world.f32`), evaluated.trianglesBytes);
		}
		const lastRev = evaluated.revisions[evaluated.revisions.length - 1]!;
		summaryEntries.push({
			id: spec.id,
			witnesses: spec.witnesses,
			role: spec.role,
			recipe: evaluated.fixture.recipe,
			triangleCount: evaluated.exported.triangles.count,
			triangleSha256: evaluated.exported.triangles.sha256,
			worldJsonSha256,
			participantCount: evaluated.exported.participants.length,
			revisionCount: evaluated.revisions.length,
			selectedRevisionId: lastRev.revisionId,
			selectedSourceContentId: lastRev.sourceContentId,
			replayIssues: evaluated.replayIssues,
			controlBoxes: evaluated.fixture.control.boxes,
		});
	}

	const summary: Stage1bManifestSummary = {
		version: STAGE1B_MANIFEST_VERSION,
		runId,
		scenes: summaryEntries,
	};
	if (outDir) {
		writeFileSync(path.join(outDir, 'l0-manifests.json'), JSON.stringify(summary, null, 2), 'utf8');
	}
	return { summary, scenes };
}
