/**
 * L0 · evaluated-world reference export (`l0-evaluated-world@1`).
 *
 * Writes the exact world-space triangles the candidate integrates, after
 * physical precedence and object-to-world transforms, with their participant,
 * receiving sides, coverage and default material, the source table, the Camera
 * Views, the queries and every unsupported participant or substitution. A
 * reader in another language needs only this JSON and its FP32 sidecar.
 *
 * Deliberate export faults mutate only what is written, never the candidate, so
 * an independent reader must catch them.
 */
import type { ProjectEnvelope } from '@portfolio/project-model/units';
import type { ControlSource, Fixture } from './fixtures';
import { encodeRaw } from './raw';
import { WORLD_FRAME, type Vec3 } from './query';
import type { EvaluatedWorld } from './world';

export const EXPORT_VERSION = 'l0-evaluated-world@1';
/** Floats per triangle: a, b, c (world metres) then the participant index. */
export const TRIANGLE_STRIDE = 10;

export type ExportFault = 'none' | 'units-centimetres' | 'axis-swap-yz' | 'mirror-x' | 'duplicate-source';
export const EXPORT_FAULTS: readonly ExportFault[] = ['units-centimetres', 'axis-swap-yz', 'mirror-x', 'duplicate-source'];

export type WorldExport = {
	readonly version: typeof EXPORT_VERSION;
	readonly fixture: string;
	readonly recipe: string;
	readonly epoch: { readonly sourceContentId: string; readonly revisionId: string };
	readonly frame: typeof WORLD_FRAME;
	readonly lengthUnit: 'm';
	readonly up: Vec3;
	/** Determinant sign of the world basis: +1 right-handed; triangle winding is CCW about the front normal. */
	readonly handedness: 1;
	readonly triangles: { readonly file: string; readonly count: number; readonly stride: number; readonly layout: string };
	readonly participants: EvaluatedWorld['participants'];
	readonly sources: readonly ControlSource[];
	readonly cameras: readonly {
		readonly id: string;
		readonly label: string;
		readonly projection: 'perspective';
		readonly eye: Vec3;
		readonly target: Vec3;
		readonly fovDegrees: number;
		readonly fovAxis: 'vertical';
	}[];
	readonly queries: Fixture['queries'];
	readonly normalizers: Fixture['normalizers'];
	readonly expectations: Fixture['expectations'];
	readonly control: Fixture['control'];
	readonly unsupported: readonly string[];
	readonly substitutions: readonly string[];
	readonly licenses: Fixture['licenses'];
	readonly fault: ExportFault;
};

function cameras(envelope: ProjectEnvelope): WorldExport['cameras'] {
	return envelope.units.camera.data.views.map((view) => ({
		id: view.id,
		label: view.label,
		projection: 'perspective' as const,
		eye: [...view.eye] as unknown as Vec3,
		target: [...view.target] as unknown as Vec3,
		fovDegrees: view.fov,
		fovAxis: 'vertical' as const,
	}));
}

const FAULT_MAP: Record<ExportFault, (p: Vec3) => Vec3> = {
	none: (p) => p,
	'units-centimetres': ([x, y, z]) => [100 * x, 100 * y, 100 * z],
	'axis-swap-yz': ([x, y, z]) => [x, z, y],
	'mirror-x': ([x, y, z]) => [-x, y, z],
	'duplicate-source': (p) => p,
};

export function exportWorld(input: {
	readonly fixture: Fixture;
	readonly envelope: ProjectEnvelope;
	readonly world: EvaluatedWorld;
	readonly epoch: WorldExport['epoch'];
	readonly file: string;
	readonly fault?: ExportFault;
}): { header: WorldExport; triangles: Uint8Array } {
	const fault = input.fault ?? 'none';
	const map = FAULT_MAP[fault];
	const { triangles } = input.world.snapshot;
	const values = new Float32Array(TRIANGLE_STRIDE * triangles.length);
	for (const [t, triangle] of triangles.entries()) {
		values.set([...map(triangle.a), ...map(triangle.b), ...map(triangle.c), input.world.owners[t]!], TRIANGLE_STRIDE * t);
	}
	const sources =
		fault === 'duplicate-source'
			? [...input.fixture.sources, { ...input.fixture.sources[0]!, id: `${input.fixture.sources[0]!.id}-copy` }]
			: input.fixture.sources;
	const header: WorldExport = {
		version: EXPORT_VERSION,
		fixture: input.fixture.id,
		recipe: input.fixture.recipe,
		epoch: input.epoch,
		frame: WORLD_FRAME,
		lengthUnit: 'm',
		up: [0, 1, 0],
		handedness: 1,
		triangles: {
			file: input.file,
			count: triangles.length,
			stride: TRIANGLE_STRIDE,
			layout: 'ax ay az bx by bz cx cy cz participant',
		},
		participants: input.world.participants,
		sources,
		cameras: cameras(input.envelope),
		queries: input.fixture.queries,
		normalizers: input.fixture.normalizers,
		expectations: input.fixture.expectations,
		control: input.fixture.control,
		unsupported: input.world.unsupported,
		substitutions: input.world.substitutions,
		licenses: input.fixture.licenses,
		fault,
	};
	const raw = encodeRaw(
		{
			version: 'l0-raw-f32@1',
			shape: [triangles.length, TRIANGLE_STRIDE],
			components: ['ax', 'ay', 'az', 'bx', 'by', 'bz', 'cx', 'cy', 'cz', 'participant'],
			quantity: 'world-triangles',
			units: 'm',
			frame: WORLD_FRAME,
			stage: 'evaluated-world',
		},
		values,
	);
	return { header, triangles: raw };
}
