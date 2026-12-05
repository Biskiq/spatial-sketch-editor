/**
 * ML11a G0 corpus: the documents and edits whose validator, face-extraction and
 * reconciliation outputs must stay byte-identical while every Wall base is 0, apart from the one
 * schema-version field the digest projects to the frozen format below.
 *
 * The digests in `../fixtures/ml11a-g0-before.json` were frozen from `main` before
 * ML11a landed, one set per math runtime because arc sampling and angles carry the
 * runtime's last-bit `Math` results. Each entry is a SHA-256 of canonical JSON, so
 * the differential is exact, not a structural approximation.
 */
import { createHash } from 'node:crypto';
import {
	canonicalBoundaryCycleKey,
	extractBoundaryCandidateFaces,
	type LayoutVec2,
} from '@portfolio/layout-core/geometry';
import { reconcileRooms, type ComponentLineage } from '@portfolio/layout-core/room';
import { validateWallFirstTopology } from '@portfolio/layout-core/topology';
import {
	createAuthoringRoomAllocator,
	planDeleteWall,
	planWallChain,
	type LayoutDocumentWallFirst,
} from '@portfolio/layout-core/wall';
import repro from '../fixtures/curved-correspondence-repro.json';
import { captureFor } from './layout-id-capture';
import {
	P23B_CORRECTNESS_SPECS,
	P23B_MATRIX_SPECS,
	buildP23BCorrectnessFixture,
	buildP23BMatrixFixture,
} from './p23b-fixtures';
import { SCALE_FIXTURE_SEEDS, buildScaleFixture } from './layout-scale-fixtures';
import {
	g1AutoBezierDocument,
	g1ElevatedFloorDocument,
	g1InvalidGeometryDocument,
	g1LShapedDocument,
	g1LineRectangleDocument,
	g1MultipleOpeningsDocument,
	g1ObjectMatrixDocument,
	g1ProfileMatrixDocument,
} from './layout-g1-fixtures';

export type G0CorpusEntry = { id: string; document: LayoutDocumentWallFirst };

export function ml11aG0Corpus(): G0CorpusEntry[] {
	return [
		...P23B_MATRIX_SPECS.map((spec) => ({ id: spec.id, document: buildP23BMatrixFixture(spec) })),
		...P23B_CORRECTNESS_SPECS.map((spec) => ({
			id: spec.id,
			document: buildP23BCorrectnessFixture(spec),
		})),
		{ id: 'scale-small', document: buildScaleFixture(SCALE_FIXTURE_SEEDS.small) },
		{ id: 'scale-medium', document: buildScaleFixture(SCALE_FIXTURE_SEEDS.medium) },
		{ id: 'g1-rectangle', document: g1LineRectangleDocument() },
		{ id: 'g1-l-shaped', document: g1LShapedDocument() },
		{ id: 'g1-auto-bezier', document: g1AutoBezierDocument() },
		{ id: 'g1-openings', document: g1MultipleOpeningsDocument() },
		{ id: 'g1-profiles', document: g1ProfileMatrixDocument() },
		{ id: 'g1-elevated', document: g1ElevatedFloorDocument() },
		{ id: 'g1-objects', document: g1ObjectMatrixDocument() },
		{ id: 'g1-invalid', document: g1InvalidGeometryDocument() },
		{ id: 'curved-repro', document: repro as unknown as LayoutDocumentWallFirst },
	];
}

/**
 * The schema version the G0 digests were frozen at. G0 compares behaviour, and
 * whole planner/reconciliation results embed their candidate document, so the
 * version field is projected back to the frozen schema before hashing. An
 * additive format bump then moves no digest; every other byte is still exact.
 * SP3 reuses this rule for its own additive bump instead of re-freezing.
 */
const G0_FROZEN_FORMAT_VERSION = 14;
/**
 * The schema versions this oracle may project: the frozen 14 and the additive
 * bumps that follow it. Any other version stays in the digest and fails, so a
 * stale or malformed document cannot pass G0 by carrying an arbitrary number.
 * SP3 adds 16 to this set when it lands; no other edit is needed.
 */
const G0_PROJECTABLE_FORMAT_VERSIONS = new Set([14, 15, 16]);

function projectedFormatVersion(value: unknown): unknown {
	return typeof value === 'number' && G0_PROJECTABLE_FORMAT_VERSIONS.has(value)
		? G0_FROZEN_FORMAT_VERSION
		: value;
}

function canonical(value: unknown): string {
	return JSON.stringify(value, (_key, inner: unknown) => {
		if (inner && typeof inner === 'object' && !Array.isArray(inner)) {
			const record = inner as Record<string, unknown>;
			return Object.fromEntries(
				Object.keys(record)
					.sort()
					.map((key) => [
						key,
						key === 'formatVersion' ? projectedFormatVersion(record[key]) : record[key],
					]),
			);
		}
		// A planner's `acceptance.documentJson` is a canonical JSON *string*, so
		// the same projection has to happen inside it, not only on object keys.
		if (typeof inner === 'string' && /"formatVersion"\s*:/.test(inner)) {
			return inner.replace(
				/"formatVersion"(\s*):(\s*)(\d+)/g,
				(match, before: string, after: string, version: string) =>
					G0_PROJECTABLE_FORMAT_VERSIONS.has(Number(version))
						? `"formatVersion"${before}:${after}${G0_FROZEN_FORMAT_VERSION}`
						: match,
			);
		}
		return inner;
	});
}

export function digest(value: unknown): string {
	return createHash('sha256').update(canonical(value)).digest('hex');
}

/** The identity reconciliation every geometry edit runs: each Room claims its own cycle. */
export function identityReconciliation(document: LayoutDocumentWallFirst): unknown {
	const extraction = extractBoundaryCandidateFaces(document);
	const claimed = new Set<string>();
	const components: ComponentLineage[] = [];
	for (const room of document.rooms) {
		if (room.virtualEdges.length > 0) continue;
		const key = canonicalBoundaryCycleKey(room.boundary);
		if (!extraction.faces.some((face) => face.key === key) || claimed.has(key)) continue;
		claimed.add(key);
		components.push({ candidateFaceKeys: [key], predecessorRoomIds: [room.id] });
	}
	for (const face of extraction.faces) {
		if (!claimed.has(face.key)) components.push({ candidateFaceKeys: [face.key], predecessorRoomIds: [] });
	}
	const result = reconcileRooms({
		baseline: document,
		candidateDocument: document,
		extraction,
		components,
		candidateRooms: document.rooms,
		allocator: createAuthoringRoomAllocator(captureFor('ml11a-g0')),
	});
	return 'rejection' in result ? { rejection: result.rejection } : result;
}

function bounds(document: LayoutDocumentWallFirst): [LayoutVec2, LayoutVec2] {
	let minX = Infinity;
	let minZ = Infinity;
	let maxX = -Infinity;
	let maxZ = -Infinity;
	for (const junction of document.junctions) {
		minX = Math.min(minX, junction.point[0]);
		minZ = Math.min(minZ, junction.point[1]);
		maxX = Math.max(maxX, junction.point[0]);
		maxZ = Math.max(maxZ, junction.point[1]);
	}
	return [
		[minX, minZ],
		[maxX, maxZ],
	];
}

/** Planner runs that exercise removal merges, chain noding and split reconciliation. */
function plannerRuns(entry: G0CorpusEntry): Record<string, unknown> {
	const { document } = entry;
	const levelId = document.levels[0]?.id ?? 'floor';
	const runs: Record<string, unknown> = {};
	for (const wall of document.walls.slice(0, 4)) {
		const plan = planDeleteWall(document, wall.id, captureFor(`g0-delete-${wall.id}`), levelId);
		runs[`delete:${wall.id}`] = plan.kind === 'success' ? plan : plan;
	}
	if (document.junctions.length > 0) {
		const [[minX, minZ], [maxX, maxZ]] = bounds(document);
		const midZ = (minZ + maxZ) / 2 + 0.37;
		const plan = planWallChain({
			baseline: document,
			levelId,
			capture: captureFor('g0-chain'),
			points: [
				[minX + 0.31, midZ],
				[maxX - 0.29, midZ],
			],
			close: false,
		});
		runs.chain = plan;
	}
	return runs;
}

/**
 * The corpus input itself, apart from the projected schema version. A frozen entry
 * stores this beside its digests so an upstream change to a corpus fixture is
 * reported as an input change, never confused with a change in the behaviour under
 * test.
 */
export function inputDigestOf(entry: G0CorpusEntry): string {
	return digest(entry.document);
}

export type G0Digest = {
	topology: string;
	extraction: string;
	reconciliation: string;
	planners: Record<string, string>;
};

export function g0DigestOf(entry: G0CorpusEntry): G0Digest {
	const planners: Record<string, string> = {};
	for (const [key, value] of Object.entries(plannerRuns(entry))) planners[key] = digest(value);
	return {
		topology: digest(validateWallFirstTopology(entry.document) ?? null),
		extraction: digest(extractBoundaryCandidateFaces(entry.document)),
		reconciliation: digest(identityReconciliation(entry.document)),
		planners,
	};
}
