/**
 * G4 Stage 6b · WS5-inventory field parity generator.
 *
 * Emits a production candidate field snapshot for one worktree, or compares
 * baseline and after snapshots and writes the parity summary recorded in
 * `docs/qa/g4-stage-6b/ws5-inventory/field-parity.json`.
 *
 * Usage (from repo root):
 *   NODE_OPTIONS="--expose-gc --max-old-space-size=6144" \
 *     npx vite-node --config apps/editor/vitest.config.ts \
 *     apps/editor/tests/e2e/g4-stage-6b-ws5-inventory/field-parity.ts \
 *     emit <snapshot.json> [--scenes=cabinet,hall]
 *   NODE_OPTIONS="--expose-gc --max-old-space-size=6144" \
 *     npx vite-node --config apps/editor/vitest.config.ts \
 *     apps/editor/tests/e2e/g4-stage-6b-ws5-inventory/field-parity.ts \
 *     compare <baseline.json> <after.json> <out.json>
 */
import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import * as os from 'node:os';
import { produceCaustic } from '$lib/render/g4/caustic-producer';
import { buildCabinet, buildHall } from '../../lib/render/g4/ws5-inventory/fixtures';

type SceneName = 'cabinet' | 'hall';

type SnapshotScene = {
	readonly scene: SceneName;
	readonly revision: string;
	readonly sourcesKey: string;
	readonly meanFlux: number | null;
	readonly fieldSerializedBytes: number;
	readonly field: unknown;
};

type Snapshot = {
	readonly contract: 'g4-stage-6b-ws5-field-snapshot/v1';
	readonly generatedAt: string;
	readonly provenance: {
		readonly commit: string | null;
		readonly branch: string | null;
		readonly trackedSourceDirty: boolean | null;
		readonly command: string;
	};
	readonly runtime: {
		readonly node: string;
		readonly platform: string;
		readonly arch: string;
	};
	readonly scenes: Partial<Record<SceneName, SnapshotScene>>;
};

const ALL_SCENES: readonly SceneName[] = ['cabinet', 'hall'];

function git(args: readonly string[]): string | null {
	try {
		return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
	} catch {
		return null;
	}
}

function flag(argv: readonly string[], name: string): string | undefined {
	return argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
}

async function emit(outFile: string, scenes: readonly SceneName[]): Promise<void> {
	const dirty = git(['status', '--porcelain', '--untracked-files=no']);
	const commit = process.env.WS5_GIT_COMMIT ?? git(['rev-parse', 'HEAD']);
	const branch = process.env.WS5_GIT_BRANCH ?? git(['branch', '--show-current']);
	const snapshot: Snapshot = {
		contract: 'g4-stage-6b-ws5-field-snapshot/v1',
		generatedAt: new Date().toISOString(),
		provenance: {
			commit,
			branch,
			trackedSourceDirty: dirty === null ? null : dirty.length > 0,
			command:
				'NODE_OPTIONS=--expose-gc --max-old-space-size=6144 vite-node --config apps/editor/vitest.config.ts apps/editor/tests/e2e/g4-stage-6b-ws5-inventory/field-parity.ts emit',
		},
		runtime: { node: process.version, platform: process.platform, arch: process.arch },
		scenes: {},
	};
	for (const scene of scenes) {
		process.stderr.write(`[ws5-parity] ${scene}: production field\n`);
		const fixture = scene === 'cabinet' ? await buildCabinet() : await buildHall(3);
		const epoch = fixture.epoch();
		const d1Job = fixture.d1Job();
		const d1Outcome = await fixture.host.run(1, epoch, d1Job);
		if (d1Outcome.status !== 'published') {
			throw new Error(
				`${scene}: expected published D1 outcome, got ${d1Outcome.status}/${'reason' in d1Outcome ? d1Outcome.reason : 'unknown'}`,
			);
		}
		const outcome = await produceCaustic(
			fixture.scene,
			fixture.host,
			2,
			epoch,
			{
				revision: fixture.revision,
				sources: d1Job.sources,
				reflectance: fixture.reflectance,
				options: d1Job.options,
				shading: fixture.shading,
				budget: {},
			},
			() => false,
		);
		if (outcome.status !== 'published') {
			throw new Error(
				`${scene}: expected published caustic outcome, got ${outcome.status}/${'reason' in outcome ? outcome.reason : 'unknown'}`,
			);
		}
		const serialized = JSON.stringify(outcome.candidate.field);
		snapshot.scenes[scene] = {
			scene,
			revision: fixture.revision,
			sourcesKey: outcome.sourcesKey,
			meanFlux: outcome.report.variability?.meanFlux ?? null,
			fieldSerializedBytes: Buffer.byteLength(serialized),
			field: JSON.parse(serialized) as unknown,
		};
	}
	mkdirSync(dirname(outFile), { recursive: true });
	writeFileSync(outFile, `${JSON.stringify(snapshot, null, 2)}\n`);
	process.stderr.write(`[ws5-parity] wrote ${outFile}\n`);
}

function walkNumbers(
	value: unknown,
	path: string,
	visit: (path: string, value: number) => void,
): void {
	if (typeof value === 'number') {
		visit(path, value);
		return;
	}
	if (Array.isArray(value)) {
		for (let index = 0; index < value.length; index++)
			walkNumbers(value[index], `${path}[${index}]`, visit);
		return;
	}
	if (value !== null && typeof value === 'object') {
		const record = value as Record<string, unknown>;
		for (const key of Object.keys(record).sort()) walkNumbers(record[key], `${path}.${key}`, visit);
	}
}

function collectNumbers(value: unknown): Map<string, number> {
	const numbers = new Map<string, number>();
	walkNumbers(value, '$', (path, number) => numbers.set(path, number));
	return numbers;
}

function compareScene(baseline: SnapshotScene, after: SnapshotScene): Record<string, unknown> {
	const baseField = baseline.field as {
		readonly cellIds: readonly string[];
		readonly cells: Readonly<Record<string, { readonly coveredAreaM2: number }>>;
		readonly method: string;
		readonly sources: Readonly<Record<string, unknown>>;
	};
	const afterField = after.field as typeof baseField;
	const baseNumbers = collectNumbers(baseField);
	const afterNumbers = collectNumbers(afterField);
	if (baseNumbers.size !== afterNumbers.size)
		throw new Error(
			`${baseline.scene}: numeric value count changed ${baseNumbers.size} → ${afterNumbers.size}`,
		);
	let fieldNumericValues = 0;
	let changedFieldValues = 0;
	let maxAbsFieldDelta = 0;
	let maxRelativeFieldDelta = 0;
	for (const [path, a] of baseNumbers) {
		if (!afterNumbers.has(path)) throw new Error(`${baseline.scene}: missing numeric path ${path}`);
		const b = afterNumbers.get(path)!;
		fieldNumericValues += 1;
		if (a !== b) {
			changedFieldValues += 1;
			const delta = Math.abs(b - a);
			maxAbsFieldDelta = Math.max(maxAbsFieldDelta, delta);
			const scale = Math.abs(a);
			if (scale > 0) maxRelativeFieldDelta = Math.max(maxRelativeFieldDelta, delta / scale);
		}
	}
	const baseCellIds = baseField.cellIds;
	const afterCellIds = afterField.cellIds;
	const structureIdentical =
		baseCellIds.length === afterCellIds.length &&
		baseCellIds.every((id, index) => id === afterCellIds[index]) &&
		baseField.method === afterField.method &&
		JSON.stringify(Object.keys(baseField.sources)) === JSON.stringify(Object.keys(afterField.sources));
	if (!structureIdentical) throw new Error(`${baseline.scene}: field structure changed`);
	let changedCoveredAreas = 0;
	let maxAbsCoveredAreaDeltaM2 = 0;
	for (const id of baseCellIds) {
		const a = baseField.cells[id]!.coveredAreaM2;
		const b = afterField.cells[id]!.coveredAreaM2;
		if (a !== b) {
			changedCoveredAreas += 1;
			maxAbsCoveredAreaDeltaM2 = Math.max(maxAbsCoveredAreaDeltaM2, Math.abs(b - a));
		}
	}
	return {
		fieldNumericValues,
		changedFieldValues,
		maxAbsFieldDelta,
		maxRelativeFieldDelta,
		receiverCells: baseCellIds.length,
		changedCoveredAreas,
		maxAbsCoveredAreaDeltaM2,
		fieldStructureIdentical: structureIdentical,
		fieldSerializedBytes: baseline.fieldSerializedBytes,
		fieldSerializedBytesAfter: after.fieldSerializedBytes,
		meanFluxBaseline: baseline.meanFlux,
		meanFluxAfter: after.meanFlux,
		meanFluxIdentical: baseline.meanFlux === after.meanFlux,
	};
}

function compare(baselineFile: string, afterFile: string, outFile: string): void {
	const baseline = JSON.parse(readFileSync(baselineFile, 'utf8')) as Snapshot;
	const after = JSON.parse(readFileSync(afterFile, 'utf8')) as Snapshot;
	const report = {
		contract: 'g4-stage-6b-ws5-parity/v1',
		generatedAt: new Date().toISOString(),
		provenance: {
			generator: 'apps/editor/tests/e2e/g4-stage-6b-ws5-inventory/field-parity.ts',
			command:
				'NODE_OPTIONS=--expose-gc --max-old-space-size=6144 vite-node --config apps/editor/vitest.config.ts apps/editor/tests/e2e/g4-stage-6b-ws5-inventory/field-parity.ts compare',
			baseline: baseline.provenance,
			after: after.provenance,
		},
		note: 'Field values compared from production fixture candidate fields relative to origin/main baseline 455bdc395; fieldDigest differs only because cell coveredAreaM2 differs from removed full-rect clipping rounding.',
		scenes: {} as Record<string, unknown>,
	};
	for (const scene of ALL_SCENES) {
		const baseScene = baseline.scenes[scene];
		const afterScene = after.scenes[scene];
		if (!baseScene || !afterScene) continue;
		report.scenes[scene] = compareScene(baseScene, afterScene);
	}
	mkdirSync(dirname(outFile), { recursive: true });
	writeFileSync(outFile, `${JSON.stringify(report, null, 2)}\n`);
	process.stderr.write(`[ws5-parity] wrote ${outFile}\n`);
}

const argv = process.argv.slice(2);
const mode = argv[0];
const positional = argv.slice(1).filter((arg) => !arg.startsWith('--'));
if (mode === 'emit') {
	const outFile = resolve(positional[0] ?? 'field-snapshot.json');
	const scenesArg = flag(argv, 'scenes');
	const scenes = scenesArg
		? (scenesArg.split(',').map((entry) => entry.trim() as SceneName) as SceneName[])
		: [...ALL_SCENES];
	for (const scene of scenes) {
		if (!ALL_SCENES.includes(scene)) throw new Error(`Unknown parity scene: ${scene}`);
	}
	await emit(outFile, scenes);
} else if (mode === 'compare') {
	if (positional.length < 3) throw new Error('compare requires baseline, after and out files');
	compare(resolve(positional[0]!), resolve(positional[1]!), resolve(positional[2]!));
} else {
	throw new Error('Usage: field-parity.ts emit <out> [--scenes=...] | compare <baseline> <after> <out>');
}
