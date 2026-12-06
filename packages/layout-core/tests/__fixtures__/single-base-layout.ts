/** Straight, curved, dense and refused source cases for single-base Layout semantics. */
import {
	canonicalBoundaryCycleKey,
	extractBoundaryCandidateFaces,
	type LayoutVec2,
} from '@portfolio/layout-core/geometry';
import { reconcileRooms, type ComponentLineage } from '@portfolio/layout-core/room';
import {
	createAuthoringRoomAllocator,
	planDeleteWall,
	planWallChain,
	type LayoutDocumentFields,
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

type SingleBaseCase = { id: string; document: LayoutDocumentFields };

export function singleBaseLayoutCases(): SingleBaseCase[] {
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
		{ id: 'curved-repro', document: repro as unknown as LayoutDocumentFields },
	];
}

/** The identity reconciliation every geometry edit runs: each Room claims its own cycle. */
export function identityReconciliation(document: LayoutDocumentFields) {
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
		allocator: createAuthoringRoomAllocator(captureFor('single-base-reconcile')),
	});
	return 'rejection' in result ? { rejection: result.rejection } : result;
}

function bounds(document: LayoutDocumentFields): [LayoutVec2, LayoutVec2] {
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

export function singleBasePlannerRuns(
	document: LayoutDocumentFields,
	baseOffset?: number,
) {
	const levelId = document.levels[0]!.id;
	const deletions = document.walls.slice(0, 4).map(({ id }) =>
		planDeleteWall(document, id, captureFor(`single-base-delete-${id}`), levelId),
	);
	if (document.junctions.length === 0) return { deletions };
	const [[minX, minZ], [maxX, maxZ]] = bounds(document);
	const midZ = (minZ + maxZ) / 2 + 0.37;
	const chain = planWallChain({
		baseline: document,
		levelId,
		capture: captureFor('single-base-chain'),
		points: [
			[minX + 0.31, midZ],
			[maxX - 0.29, midZ],
		],
		close: false,
		...(baseOffset === undefined ? {} : { baseOffset }),
	});
	return { deletions, chain };
}
