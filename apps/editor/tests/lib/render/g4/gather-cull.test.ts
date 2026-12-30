import { describe, expect, it } from 'vitest';
import { DoubleSide, FrontSide, Mesh, MeshStandardMaterial, PlaneGeometry, type Material } from 'three';
import { admitForwardSources } from '$lib/render/g4/forward-source-admission';
import { createGatheredLightSteps, type GatherHelper } from '$lib/render/g4/gathered-light';
import { openGatherBlocks, type GatherRequest } from '$lib/render/g4/gather-block';
import type { ReceiverMesh } from '$lib/render/g4/receiver-coverage';
import { gatherSheetsSteps, isGatheredSource } from '$lib/render/g4/receiver-gather';
import type { V1PatchChartBinding } from '$lib/render/g4/receiver-v1-geometry';
import { screenGatheredSheets, Ws6CasterScreenTally } from '$lib/render/g4/ws6-terminal-checks';
import { createOpticalCapture } from '$lib/render/optics/capture';
import { drainSteps } from '$lib/render/optics/cooperative';
import { OpticalScene } from '$lib/render/optics/scene';
import type { SurfaceShading } from '$lib/render/optics/types';
import { createThinPaneMaterial } from '$lib/render/resources/thin-pane-material';

type Vec3 = readonly [number, number, number];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const absV = (a: Vec3): Vec3 => [Math.abs(a[0]), Math.abs(a[1]), Math.abs(a[2])];

type Sheet = { readonly centre: Vec3; readonly normal: Vec3; readonly u: Vec3; readonly v: Vec3 };

/** Exact mirror of WGSL `cellCanCrossSheetCone` in `gpu-photons/wgsl/gather.ts`. */
function cellCanCrossSheetCone(
	cMin: Vec3,
	cMax: Vec3,
	nCell: Vec3,
	s: Sheet,
	d: Vec3,
	cosR: number,
	sinR: number,
): boolean {
	if (dot(d, nCell) <= -sinR) return false;
	const exit = dot(d, s.normal);
	const absExit = Math.abs(exit);
	if (absExit <= sinR + 1e-4) return true;
	const minExit = absExit - sinR;
	const maxExit = absExit + sinR;
	const c = scale(add(cMin, cMax), 0.5);
	const h = scale(sub(cMax, cMin), 0.5);
	const way = sub(s.centre, c);
	const signExit = exit > 0 ? 1 : -1;
	const wSigned = signExit * dot(way, s.normal);
	const wHalf = dot(absV(s.normal), h);
	const tMax = (wSigned + wHalf) / minExit;
	if (!(tMax > 0)) return false;
	const tMin = Math.max(0, (wSigned - wHalf) / maxExit);
	const tMid = 0.5 * (tMin + tMax);
	const tHalf = 0.5 * (tMax - tMin);
	const q0 = sub(scale(d, tMid), way);
	const chord = Math.sqrt(Math.max(0, 2 - 2 * cosR)) + 1e-4;
	const conePad = tMax * chord;
	const u2 = dot(s.u, s.u);
	const boundU = dot(absV(s.u), h) + tHalf * Math.abs(dot(d, s.u)) + conePad * Math.sqrt(u2);
	if (Math.abs(dot(q0, s.u)) > u2 * 1.001 + boundU) return false;
	const v2 = dot(s.v, s.v);
	const boundV = dot(absV(s.v), h) + tHalf * Math.abs(dot(d, s.v)) + conePad * Math.sqrt(v2);
	if (Math.abs(dot(q0, s.v)) > v2 * 1.001 + boundV) return false;
	return true;
}

function rayCrossesSheet(at: Vec3, d: Vec3, s: Sheet): boolean {
	const exit = dot(d, s.normal);
	if (Math.abs(exit) < 1e-12) return false;
	const way = sub(s.centre, at);
	const t = dot(way, s.normal) / exit;
	if (!(t > 0)) return false;
	const q = sub(scale(d, t), way);
	return Math.abs(dot(q, s.u)) <= dot(s.u, s.u) && Math.abs(dot(q, s.v)) <= dot(s.v, s.v);
}

describe('WGSL cellCanCrossSheetCone conservative grazing-incidence bound', () => {
	it('accepts the oblique solar grazing counterexample where tMax*sinR previously under-bounded', () => {
		// Reviewer counterexample:
		// Receiver: 2 cm square at origin, normal +Z
		// Smooth pane: 10 x 60 cm, centred at (5, 0, 1), normal +Z
		// Source direction: (0.979796, 0, 0.2), solar radius: 0.00465047 rad
		const r = 0.00465047;
		const cosR = Math.cos(r);
		const sinR = Math.sin(r) + 1e-4;
		const d: Vec3 = [0.9797958971132712, 0, 0.2];
		const sheet: Sheet = {
			centre: [5, 0, 1],
			normal: [0, 0, 1],
			u: [0.05, 0, 0],
			v: [0, 0.3, 0],
		};
		const cMin: Vec3 = [-0.01, -0.01, 0];
		const cMax: Vec3 = [0.01, 0.01, 0];
		const nCell: Vec3 = [0, 0, 1];

		// Verify a real ray in the solar cone crosses the sheet.
		const tilted: Vec3 = [Math.cos(Math.acos(0.2) + r * 0.9), 0, Math.sin(Math.acos(0.2) + r * 0.9)];
		const len = Math.hypot(tilted[0], tilted[1], tilted[2]);
		// Direct ray tilted slightly toward +x (smaller z -> larger t -> hits x = 5!)
		const theta = Math.atan2(0.2, 0.9797958971132712) - r * 0.95;
		const validRay: Vec3 = [Math.cos(theta), 0, Math.sin(theta)];
		expect(dot(validRay, d)).toBeGreaterThanOrEqual(cosR);
		expect(rayCrossesSheet([0, 0, 0], validRay, sheet)).toBe(true);
		void len;

		// Predicate MUST accept!
		expect(cellCanCrossSheetCone(cMin, cMax, nCell, sheet, d, cosR, sinR)).toBe(true);
	});

	it('never rejects any cell across oblique incidence sweep when a cone ray hits the sheet', () => {
		const r = 0.00465047;
		const cosR = Math.cos(r);
		const sinR = Math.sin(r) + 1e-4;
		const cMin: Vec3 = [-0.02, -0.02, 0];
		const cMax: Vec3 = [0.02, 0.02, 0];
		const nCell: Vec3 = [0, 0, 1];
		for (let i = 1; i <= 40; i++) {
			const ez = 0.01 * i; // 0.01 to 0.40 (extreme grazing to moderate oblique)
			const ex = Math.sqrt(1 - ez * ez);
			const d: Vec3 = [ex, 0, ez];
			// Place sheet where a tilted ray at the edge of the solar cone hits its edge
			const theta = Math.atan2(ez, ex) - r * 0.9;
			const ray: Vec3 = [Math.cos(theta), 0, Math.sin(theta)];
			if (ray[2] <= 0.002) continue;
			const hitX = ray[0] / ray[2];
			const sheet: Sheet = {
				centre: [hitX + 0.04, 0, 1],
				normal: [0, 0, 1],
				u: [0.05, 0, 0],
				v: [0, 0.2, 0],
			};
			if (rayCrossesSheet([0, 0, 0], ray, sheet)) {
				expect(cellCanCrossSheetCone(cMin, cMax, nCell, sheet, d, cosR, sinR)).toBe(true);
			}
		}
	});
});

describe('Ws6CasterScreenTally physical attribution (no byAim evidence manufacturing)', () => {
	it('fails unobserved caster B even when 8x128 positive roots aimed at B scored through caster A', () => {
		// Reviewer witness: 8 replicates of 128 equal positive roots, all hitting A and aimed at B.
		const tally = new Ws6CasterScreenTally(8);
		for (let r = 0; r < 8; r++) {
			for (let i = 0; i < 128; i++) {
				tally.add('caster-A', r, 1.0, 'caster-B');
			}
		}
		const screened = tally.screen('sun', ['caster-A', 'caster-B']);
		expect(screened[0]!.casterId).toBe('caster-A');
		expect(screened[0]!.sparse).toBe(false);
		expect(screened[1]!.casterId).toBe('caster-B');
		expect(screened[1]!.sparse).toBe(true);
		expect(screened[1]!.reasons).toContain('unobserved-caster');
	});

	it('preserves mandatory tail treatment on stochastic residuals when conditional integration is sampled (exact !== true)', () => {
		// Reviewer P1 witness: 1 positive residual root per replicate + dominant sampled planar integrated credit.
		const tally = new Ws6CasterScreenTally(8);
		for (let r = 0; r < 8; r++) {
			tally.add('glass-block', r, 1.0);
		}
		const sampledIntegrated = {
			met: new Map([['glass-block', Array(8).fill(1000)]]),
			aimed: new Map(),
			exact: false,
		};
		const [screened] = tally.screen('sun', ['glass-block'], sampledIntegrated, Array(8).fill(4096));
		expect(screened!.sparse).toBe(true);
		for (let r = 0; r < 8; r++) {
			expect(screened!.reasons).toContain(`replicate-${r}:fewer-than-32-positive-roots`);
			expect(screened!.reasons).toContain(`replicate-${r}:root-exceeds-1-percent`);
		}
	});
});

describe('Gathered-sheet per-sheet physical evidence and per-draw root aggregation', () => {
	const matteShading: SurfaceShading = {
		rho: [0.6, 0.6, 0.6],
		f0: [0.04, 0.04, 0.04],
		roughness: 0.9,
		metalness: 0,
		emission: [0, 0, 0],
		labels: [],
	};

	async function buildTwoPaneScene(blockerSizeB: number) {
		const part = (
			name: string,
			material: Material,
			w: number,
			h: number,
			at: [number, number, number],
			tiltX = -Math.PI / 2,
		) => {
			const mesh = new Mesh(new PlaneGeometry(w, h), material);
			mesh.name = name;
			mesh.uuid = name;
			mesh.position.set(...at);
			mesh.rotation.set(tiltX, 0, 0);
			mesh.receiveShadow = true;
			mesh.updateMatrixWorld();
			return mesh;
		};
		const paneMat = createThinPaneMaterial({ colour: '#ffffff', roughness: 0.04 }).material;
		const floorMat = new MeshStandardMaterial({ side: FrontSide });
		const wallMat = new MeshStandardMaterial({ side: DoubleSide });
		const meshes = [
			part('pane-a', paneMat, 1.0, 1.0, [-1.5, 1.0, 0]),
			part('pane-b', paneMat, 1.0, 1.0, [1.5, 1.0, 0]),
			part('floor', floorMat, 6.0, 2.0, [0, 0, 0]),
		];
		if (blockerSizeB > 0) {
			// Place opaque lid right above pane-b to block sunlight to pane-b.
			meshes.push(part('blocker-b', wallMat, blockerSizeB, blockerSizeB, [1.5, 1.5, 0]));
		}
		const captured = await createOpticalCapture()(
			meshes,
			{ project: 'two-pane', source: 1, assets: 0, acceptance: 1 },
			null,
		);
		const scene = new OpticalScene();
		expect(scene.install(captured.update).status).toBe('installed');
		const { admitted } = admitForwardSources([
			{
				kind: 'distant',
				sourceId: 'sun',
				cone: { kind: 'cone', direction: [0, 1, 0], angularRadius: 0.005 },
				irradiance: [100, 100, 100],
				calibration: 'exact-normal-irradiance',
			},
			{ kind: 'sky', sourceId: 'sky', field: { kind: 'uniform', radiance: [5, 5, 5] } },
		]);
		const materials = [...scene.occurrences.values()].flatMap((o) => o.materials);
		const matte = materials.find((m) => m?.surface.kind === 'opaque')!.id;
		// 16 x 4 floor grid covering x in [-3, 3], z in [-1, 1]
		const nx = 16;
		const nz = 4;
		const cells = Array.from({ length: nx * nz }, (_, k) => {
			const ix = k % nx;
			const iz = Math.floor(k / nx);
			const x0 = -3 + (6 * ix) / nx;
			const x1 = -3 + (6 * (ix + 1)) / nx;
			const z0 = -1 + (2 * iz) / nz;
			const z1 = -1 + (2 * (iz + 1)) / nz;
			return {
				cellId: `c${k}`,
				isLeaf: true,
				polygon: [
					[x0, z0],
					[x1, z0],
					[x1, z1],
					[x0, z1],
				],
				chartAreaScaleM2: 1,
				coveredAreaM2: (6 / nx) * (2 / nz),
			};
		});
		const sheets = drainSteps(gatherSheetsSteps(scene));
		const panePaths = [...sheets.byPath.keys()].sort();
		return {
			scene,
			sheets,
			panePaths,
			input: {
				ctx: { scene },
				mesh: { cells } as unknown as ReceiverMesh,
				bindings: [
					{
						patchKey: 'floor',
						material: matte,
						frame: { origin: [0, 0, 0], uAxis: [1, 0, 0], vAxis: [0, 0, 1], normal: [0, 1, 0] },
					},
				] as unknown as V1PatchChartBinding[],
				leafPatchKeys: Object.fromEntries(cells.map((c) => [c.cellId, 'floor'])),
				sheets,
				sources: admitted.filter(isGatheredSource),
				seed: 17,
				shadingByMaterialId: new Map([[matte, matteShading]]),
			},
		};
	}

	it('never lets an occluded pane pass using another pane’s gathered evidence', async () => {
		const { panePaths, input } = await buildTwoPaneScene(1.5);
		expect(panePaths).toHaveLength(2);
		const light = drainSteps(createGatheredLightSteps(input));
		light.ask(8, 32);
		const steps = light.finishSteps();
		for (let step = steps.next(); !step.done; step = steps.next()) {
			if (step.value) await step.value;
		}
		const sunField = light.read('sun')!;
		const screened = screenGatheredSheets('sun', panePaths, sunField.sheetEvidence);
		const byPath = new Map(screened.map((s) => [s.casterId, s]));
		const paneA = panePaths.find((p) => p.includes('pane-a'))!;
		const paneB = panePaths.find((p) => p.includes('pane-b'))!;
		expect(byPath.get(paneA)!.sparse).toBe(false);
		expect(byPath.get(paneB)!.sparse).toBe(true);
		expect(byPath.get(paneB)!.reasons).toEqual(['unobserved-caster']);
	});

	it('leaves a sheet unresolved when some blocks did not watch it, whatever the others saw', async () => {
		const { panePaths, sheets, scene, input } = await buildTwoPaneScene(0);
		const [watched, omitted] = panePaths as [string, string];
		const own = openGatherBlocks(scene, sheets, drainSteps(createGatheredLightSteps(input)).setup);
		let asked = 0;
		// Like a GPU block of a World with more sheets than its record holds; every other is refused.
		const partial = {
			room: 1,
			gather: async (request: GatherRequest) => {
				if (asked++ % 2) return null;
				const block = drainSteps(own.steps(request));
				const batches = block.lit.length / 2;
				const kept = new Float64Array(batches * 3);
				for (let b = 0; b < batches; b++)
					kept.set(block.sheetLit!.subarray(b * 6, b * 6 + 3), b * 3);
				return { ...block, sheetPaths: [watched], sheetLit: kept };
			},
		};
		const run = async (helpers?: () => readonly GatherHelper[]) => {
			const light = drainSteps(createGatheredLightSteps({ ...input, helpers }));
			light.ask(8, 32);
			light.ask(8, 32);
			const steps = light.finishSteps();
			for (let step = steps.next(); !step.done; step = steps.next())
				await new Promise((resolve) => setTimeout(resolve));
			return light.read('sun')!;
		};
		const whole = await run();
		expect(whole.unwatchedSheets.size).toBe(0);
		const mixed = await run(() => [partial]);
		expect(asked).toBeGreaterThan(1);
		expect(mixed.flux).toEqual(whole.flux);
		expect(mixed.sheetEvidence.get(watched)).toEqual(whole.sheetEvidence.get(watched));
		expect([...mixed.unwatchedSheets]).toEqual([omitted]);
		const [a, b] = screenGatheredSheets(
			'sun',
			[watched, omitted],
			mixed.sheetEvidence,
			mixed.unwatchedSheets,
		);
		expect(a!.sparse).toBe(false);
		expect(b).toMatchObject({ sparse: true, reasons: ['incomplete-sheet-evidence'] });
	});

	it('aggregates reflection and transmission from the same draw into one positive root', async () => {
		// Smooth pane under uniform sky: each sky draw hitting the pane evaluates BOTH reflected and transmitted branches.
		const { scene, sheets, input } = await buildTwoPaneScene(0);
		const light = drainSteps(createGatheredLightSteps(input));
		const blocks = openGatherBlocks(scene, sheets, light.setup);
		const skyIndex = light.setup.sources.findIndex((s) => s.kind === 'sky');
		const samplesPerCell = 8;
		const cellCount = light.setup.cells.count;
		const block = drainSteps(
			blocks.steps({
				source: skyIndex,
				from: 0,
				to: cellCount,
				samples: samplesPerCell,
				batches: 1,
				batch: null,
				visit: 0,
			}),
		);
		// Total positive roots in a single batch can NEVER exceed total draws (cellCount * samplesPerCell),
		// even when reflection and transmission both deposit on the same draw.
		const totalDraws = cellCount * samplesPerCell;
		expect(block.lit[0]!).toBeGreaterThan(0);
		expect(block.lit[0]!).toBeLessThanOrEqual(totalDraws);
		// Same invariant per sheet!
		expect(block.sheetLit).toBeDefined();
		const sheetCount = block.sheetPaths!.length;
		for (let s = 0; s < sheetCount; s++) {
			expect(block.sheetLit![s * 3]!).toBeGreaterThan(0);
			expect(block.sheetLit![s * 3]!).toBeLessThanOrEqual(totalDraws);
		}
	});
});
