/**
 * L0 · evaluated-world reference export (`l0-evaluated-world@2`).
 *
 * Writes the exact world-space triangles the candidate integrates, after
 * physical precedence and object-to-world transforms, with their participant,
 * receiving sides, coverage and default material, the source table, the Camera
 * Views, the queries and every unsupported participant or substitution. A
 * reader in another language needs only this JSON and its FP32 sidecar.
 *
 * Every export carries its run identity, the digest of its triangle sidecar and
 * of each query definition, and the predeclared uncertainty policy, so a
 * reference artifact can be bound to exactly the run it answered.
 *
 * Deliberate export faults mutate only what is written, never the candidate, so
 * an independent reader must catch them: by its audit (frame, units, control
 * bounds) or by its numbers (`drop-lid` removes the top occluder but keeps every
 * bound, so only a physically different answer can reveal it).
 */
import { createHash } from 'node:crypto';
import type { ProjectEnvelope } from '@portfolio/project-model/units';
import type { ControlSource, Fixture } from './fixtures';
import { encodeRaw } from './raw';
import { digest, WORLD_FRAME, type Vec3 } from './query';
import type { EvaluatedWorld } from './world';

export const EXPORT_VERSION = 'l0-evaluated-world@2';
/** Floats per triangle: a, b, c (world metres) then the participant index. */
export const TRIANGLE_STRIDE = 10;

export type ExportFault = 'none' | 'units-centimetres' | 'axis-swap-yz' | 'mirror-x' | 'duplicate-source' | 'drop-lid';
export const EXPORT_FAULTS: readonly ExportFault[] = ['units-centimetres', 'axis-swap-yz', 'mirror-x', 'duplicate-source', 'drop-lid'];

export type WorldExport = {
	readonly version: typeof EXPORT_VERSION;
	/** One per `run`; every artifact of the run repeats it. */
	readonly runId: string;
	readonly fixture: string;
	readonly recipe: string;
	readonly epoch: { readonly sourceContentId: string; readonly revisionId: string };
	readonly revision: { readonly ordinal: number; readonly step: string };
	readonly frame: typeof WORLD_FRAME;
	readonly lengthUnit: 'm';
	readonly up: Vec3;
	/** Determinant sign of the world basis: +1 right-handed; triangle winding is CCW about the front normal. */
	readonly handedness: 1;
	readonly triangles: { readonly file: string; readonly sha256: string; readonly count: number; readonly stride: number; readonly layout: string };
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
	/** sha256 of each query's canonical definition. */
	readonly querySha256: Readonly<Record<string, string>>;
	readonly uncertainty: Fixture['uncertainty'];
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
	'drop-lid': (p) => p,
};

export function exportWorld(input: {
	readonly fixture: Fixture;
	readonly envelope: ProjectEnvelope;
	readonly world: EvaluatedWorld;
	readonly epoch: WorldExport['epoch'];
	readonly revision: WorldExport['revision'];
	readonly runId: string;
	readonly file: string;
	readonly fault?: ExportFault;
}): { header: WorldExport; triangles: Uint8Array } {
	const fault = input.fault ?? 'none';
	const map = FAULT_MAP[fault];
	const { triangles: all } = input.world.snapshot;
	// `drop-lid`: the horizontal triangles at the top of the first control box.
	const lid = input.fixture.control.boxes[0]!.max[1];
	const onLid = (t: (typeof all)[number]) => [t.a, t.b, t.c].every((p) => Math.abs(p[1] - lid) < 1e-3);
	const kept = all.map((t, i) => ({ t, owner: input.world.owners[i]! })).filter(({ t }) => fault !== 'drop-lid' || !onLid(t));
	const values = new Float32Array(TRIANGLE_STRIDE * kept.length);
	for (const [k, { t, owner }] of kept.entries()) {
		values.set([...map(t.a), ...map(t.b), ...map(t.c), owner], TRIANGLE_STRIDE * k);
	}
	const sources =
		fault === 'duplicate-source'
			? [...input.fixture.sources, { ...input.fixture.sources[0]!, id: `${input.fixture.sources[0]!.id}-copy` }]
			: input.fixture.sources;
	const raw = encodeRaw(
		{
			version: 'l0-raw-f32@1',
			shape: [kept.length, TRIANGLE_STRIDE],
			components: ['ax', 'ay', 'az', 'bx', 'by', 'bz', 'cx', 'cy', 'cz', 'participant'],
			quantity: 'world-triangles',
			units: 'm',
			frame: WORLD_FRAME,
			stage: 'evaluated-world',
		},
		values,
	);
	const header: WorldExport = {
		version: EXPORT_VERSION,
		runId: input.runId,
		fixture: input.fixture.id,
		recipe: input.fixture.recipe,
		epoch: input.epoch,
		revision: input.revision,
		frame: WORLD_FRAME,
		lengthUnit: 'm',
		up: [0, 1, 0],
		handedness: 1,
		triangles: {
			file: input.file,
			sha256: createHash('sha256').update(raw).digest('hex'),
			count: kept.length,
			stride: TRIANGLE_STRIDE,
			layout: 'ax ay az bx by bz cx cy cz participant',
		},
		participants: input.world.participants,
		sources,
		cameras: cameras(input.envelope),
		queries: input.fixture.queries,
		querySha256: Object.fromEntries(input.fixture.queries.map((q) => [q.id, digest(q)])),
		uncertainty: input.fixture.uncertainty,
		normalizers: input.fixture.normalizers,
		expectations: input.fixture.expectations,
		control: input.fixture.control,
		unsupported: input.world.unsupported,
		substitutions: input.world.substitutions,
		licenses: input.fixture.licenses,
		fault,
	};
	return { header, triangles: raw };
}
