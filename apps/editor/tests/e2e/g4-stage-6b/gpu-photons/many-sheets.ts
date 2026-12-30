/** CP1 · each sheet is judged by all of its own light, however many there are and whoever gathered it. */
import { FrontSide, Mesh, MeshStandardMaterial, PlaneGeometry, type Material } from 'three';
import { admitForwardSources } from '$lib/render/g4/forward-source-admission';
import { createGatheredLightSteps, type GatherHelper } from '$lib/render/g4/gathered-light';
import { gatherSheetsSteps, isGatheredSource } from '$lib/render/g4/receiver-gather';
import type { ReceiverMesh } from '$lib/render/g4/receiver-coverage';
import type { V1PatchChartBinding } from '$lib/render/g4/receiver-v1-geometry';
import { screenGatheredSheets } from '$lib/render/g4/ws6-terminal-checks';
import { createGpuGatherTracer } from '$lib/render/gpu-photons/gather-tracer';
import { createOpticalCapture } from '$lib/render/optics/capture';
import { drainSteps } from '$lib/render/optics/cooperative';
import { OpticalScene } from '$lib/render/optics/scene';
import type { SurfaceShading } from '$lib/render/optics/types';
import { createThinPaneMaterial } from '$lib/render/resources/thin-pane-material';

const matte: SurfaceShading = {
	rho: [0.7, 0.7, 0.7],
	f0: [0, 0, 0],
	roughness: 1,
	metalness: 0,
	emission: [0, 0, 0],
	labels: [],
};
/** Four blocks of 256 cells, so that the GPU and the CPU each take some. The CPU tries every sheet for each sample. */
const COLUMNS = 128;
const ROWS = 8;

export async function manySheets(count: number) {
	const width = 2 * count;
	const part = (id: string, material: Material, size: [number, number], x: number, y: number) => {
		const mesh = new Mesh(new PlaneGeometry(...size), material);
		mesh.uuid = id;
		mesh.position.set(x, y, 0);
		mesh.rotation.x = -Math.PI / 2;
		mesh.receiveShadow = true;
		mesh.updateMatrixWorld();
		return mesh;
	};
	const glass = createThinPaneMaterial({ colour: '#ffffff', roughness: 0.04 }).material;
	const floor = new MeshStandardMaterial({ side: FrontSide });
	const captured = await createOpticalCapture()(
		[
			...Array.from({ length: count }, (_, i) =>
				part(`pane-${String(i).padStart(3, '0')}`, glass, [1.5, 1.5], 2 * i + 1 - width / 2, 1),
			),
			part('floor', floor, [width, 2], 0, 0),
		],
		{ project: 'many-sheets', source: 1, assets: 0, acceptance: 1 },
		null,
	);
	const scene = new OpticalScene();
	const installed = scene.install(captured.update);
	if (installed.status !== 'installed') throw new Error(installed.reason);
	const { admitted } = admitForwardSources([
		{ kind: 'sky', sourceId: 'sky', field: { kind: 'uniform', radiance: [5, 5, 5] } },
	]);
	const floorId = [...scene.occurrences.values()]
		.flatMap(({ materials }) => materials)
		.find((material) => material?.surface.kind === 'opaque')!.id;
	const [dx, dz] = [width / COLUMNS, 2 / ROWS];
	const cells = Array.from({ length: COLUMNS * ROWS }, (_, k) => {
		const [x, z] = [(k % COLUMNS) * dx - width / 2, Math.floor(k / COLUMNS) * dz - 1];
		return {
			cellId: `c${String(k).padStart(6, '0')}`,
			isLeaf: true,
			polygon: [
				[x, z],
				[x + dx, z],
				[x + dx, z + dz],
				[x, z + dz],
			],
			chartAreaScaleM2: 1,
			coveredAreaM2: dx * dz,
		};
	});
	const sheets = drainSteps(gatherSheetsSteps(scene));
	const input = {
		ctx: { scene },
		mesh: { cells } as unknown as ReceiverMesh,
		bindings: [
			{
				patchKey: 'floor',
				material: floorId,
				frame: { origin: [0, 0, 0], uAxis: [1, 0, 0], vAxis: [0, 0, 1], normal: [0, 1, 0] },
			},
		] as unknown as V1PatchChartBinding[],
		leafPatchKeys: Object.fromEntries(cells.map(({ cellId }) => [cellId, 'floor'])),
		sheets,
		sources: admitted.filter(isGatheredSource),
		seed: 17,
		shadingByMaterialId: new Map([[floorId, matte]]),
		reflected: {
			sourceIds: new Set<string>(),
			shading: new Map([floorId, floor.uuid, 'floor'].map((id) => [id, matte])),
		},
	};
	const solve = async (helpers?: () => readonly GatherHelper[]) => {
		const light = drainSteps(createGatheredLightSteps({ ...input, helpers }));
		light.ask(8, 2);
		const steps = light.finishSteps();
		let since = performance.now();
		for (let step = steps.next(); !step.done; step = steps.next()) {
			if (!step.value && performance.now() - since < 50) continue;
			await (step.value ?? new Promise((resolve) => setTimeout(resolve)));
			since = performance.now();
		}
		return light;
	};
	const cpu = await solve();

	const gpu = createGpuGatherTracer({});
	const session = gpu.gather({ scene, setup: cpu.setup, onRoom: () => {} });
	// A helper without room still waits for its kernels, and the CPU would do all in the meantime.
	for (let i = 0; i < 1200 && !session.helpers()[0]?.room && !gpu.status().refused; i++)
		await new Promise((resolve) => setTimeout(resolve, 50));
	const [helper] = session.helpers();
	if (!helper) return { watched: 0, unwatched: 0, incomplete: 0, worst: 1, fallback: 0, asked: 0, refused: gpu.status().refused };
	let asked = 0;
	let fallback = 0;
	// Every other block is refused, so that both take part.
	const mixed = await solve(() => [
		{
			get room() {
				return helper.room;
			},
			gather(request) {
				if (asked++ % 2 === 0) return helper.gather(request);
				fallback++;
				return Promise.resolve(null);
			},
		},
	]);
	session.end();
	const paths = [...sheets.byPath.keys()].sort();
	const [own, both] = [cpu.read('sky')!, mixed.read('sky')!];
	let worst = 0;
	for (const [path, batches] of both.sheetEvidence)
		for (const [b, { positiveRoots, absoluteTotal }] of batches.entries()) {
			const truth = own.sheetEvidence.get(path)![b]!;
			worst = Math.max(
				worst,
				Math.abs(positiveRoots / truth.positiveRoots - 1),
				Math.abs(absoluteTotal / truth.absoluteTotal - 1),
			);
		}
	return {
		watched: both.sheetEvidence.size,
		unwatched: both.unwatchedSheets.size,
		incomplete: screenGatheredSheets('sky', paths, both.sheetEvidence, both.unwatchedSheets).filter(
			({ sparse, reasons }) => sparse && reasons[0] === 'incomplete-sheet-evidence',
		).length,
		worst,
		fallback,
		asked,
		refused: gpu.status().refused,
	};
}
