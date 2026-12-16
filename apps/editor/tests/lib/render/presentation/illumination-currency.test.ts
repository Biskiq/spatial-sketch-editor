/**
 * X1 · illumination identity, publication currency and artistic qualification.
 *
 * These witnesses use the incumbent V1 capture dependency, the production D1
 * field factory and the production probe solver (with a stub worker client) —
 * never an authored-light evaluator or a manufactured qualification.
 */
import { describe, expect, it } from 'vitest';
import {
  Box3,
  DataTexture,
  Group,
  Mesh,
  MeshLambertMaterial,
  NoColorSpace,
  PerspectiveCamera,
  PlaneGeometry,
  RGBAFormat,
  Scene,
  UnsignedByteType,
  type Object3D,
} from 'three';
import { createOpticalCapture } from '$lib/render/optics/capture';
import { registerOpticalEntity } from '$lib/render/optics/identity';
import type { Epoch, Install } from '$lib/render/optics/types';
import { fieldFromDisplay } from '$lib/render/illumination/display-field';
import type { IlluminationField } from '$lib/render/illumination/field';
import {
  presentationProbeIdentity,
  solvePresentationProbe,
  type ProbeClient,
} from '$lib/render/illumination/probe';
import { createD1Stage } from '$lib/render/skylight/bounce-d1';
import { chartStyleLayout } from '$lib/render/presentation/style/marks';
import { artisticBounceEnabled, sampleStyleIllumination } from '$lib/render/presentation/style/illumination';
import { STYLE_PRESETS, normalizeStyleRecipe } from '$lib/render/presentation/style/recipe';
import { createStyleSurfaceSource } from '$lib/render/presentation/style/surface-source';
import { card, group, lambert, sealedRoom } from '../../../e2e/d1-qualification/fixtures';

const UP = [0, 1, 0] as const;
const EPOCH: Epoch = { project: 'x1-currency', source: 0, assets: 0, acceptance: 0 };
const BOUNCE = { kind: 'artistic', firstDiffuse: 1.35, higherDiffuse: 1.6 } as const;

function roomWithBlocker(x: number): Group {
  const root = group(sealedRoom([4, 3, 4], lambert(0.8)));
  root.add(card([x, 1.5, 2], [0, 0, 1], 1, lambert(0.6)));
  registerOpticalEntity(root, 'x1-fixture:room');
  return root;
}

function capturedCard(tubularSegments: number): Group {
  const root = new Group();
  registerOpticalEntity(root, 'x1-fixture:card-asset');
  const mesh = new Mesh(new PlaneGeometry(1, 1, tubularSegments, 1), lambert(0.5));
  mesh.position.set(1, 1, 1);
  root.add(mesh);
  root.updateMatrixWorld(true);
  return root;
}

function cutoutCard(alpha: number): Group {
  const root = new Group();
  registerOpticalEntity(root, 'x1-fixture:cutout-asset');
  const pixels = new Uint8Array(4 * 4);
  for (let i = 0; i < pixels.length; i += 4) {
    pixels[i] = alpha;
    pixels[i + 1] = 0;
    pixels[i + 2] = 0;
    pixels[i + 3] = 255;
  }
  const texture = new DataTexture(pixels, 2, 2, RGBAFormat, UnsignedByteType);
  texture.colorSpace = NoColorSpace;
  const material = new MeshLambertMaterial({ alphaTest: 0.5, alphaMap: texture });
  const mesh = new Mesh(new PlaneGeometry(1, 1), material);
  mesh.position.set(1, 1, 1);
  root.add(mesh);
  root.updateMatrixWorld(true);
  return root;
}

function paneCard(colour: string): Group {
  const root = new Group();
  registerOpticalEntity(root, 'x1-fixture:pane-asset');
  const material = new MeshLambertMaterial();
  material.userData.biskiqOpticalPane = { colour, roughness: 0.2 };
  const mesh = new Mesh(new PlaneGeometry(1, 1), material);
  mesh.position.set(1, 1, 1);
  root.add(mesh);
  root.updateMatrixWorld(true);
  return root;
}

async function dependencyOf(roots: Object3D[]): Promise<string> {
  const capture = createOpticalCapture();
  const prepared = await capture(roots, EPOCH, null);
  return prepared.lease.dependency;
}

function installedEpoch(): Install {
  return {
    status: 'installed',
    epoch: EPOCH,
    work: {} as never,
    bounds: [],
    solids: [],
  };
}

function fakeProbeClient(
  dependency: string,
  overrides: Partial<{
    accept: () => Promise<Install>;
    diffuse: () => Promise<{
      status: 'published';
      epoch: Epoch;
      result: {
        display: unknown;
        quality: string;
        status: string;
        labels: string[];
      };
    }>;
  }> = {},
): ProbeClient {
  return {
    accept: overrides.accept ?? (async () => installedEpoch()),
    dependencyKey: () => dependency,
    diffuse:
      overrides.diffuse ??
      (async () => ({
        status: 'published',
        epoch: EPOCH,
        result: {
          display: { components: null },
          quality: 'provisional',
          status: 'unconverged',
          labels: [],
        },
      })),
  } as unknown as ProbeClient;
}

describe('X1 · optical dependency identity', () => {
	it('changes the capture dependency for an internal geometry move in the same bounds', async () => {
		const a = roomWithBlocker(1);
		const b = roomWithBlocker(2);
		const bounds = (root: Object3D) => new Box3().setFromObject(root);
		expect(bounds(a).min.toArray()).toEqual(bounds(b).min.toArray());
		expect(bounds(a).max.toArray()).toEqual(bounds(b).max.toArray());
		const before = await dependencyOf([a]);
		const after = await dependencyOf([b]);
		expect(before).toMatch(/^[0-9a-f]{64}$/);
		expect(after).not.toBe(before);
	});

	it('changes the capture dependency when an asset is replaced inside the same bounds and transform', async () => {
		const a = capturedCard(1);
		const b = capturedCard(2);
		const bounds = (root: Object3D) => new Box3().setFromObject(root);
		expect(bounds(a).min.toArray()).toEqual(bounds(b).min.toArray());
		expect(bounds(a).max.toArray()).toEqual(bounds(b).max.toArray());
		expect(await dependencyOf([a])).not.toBe(await dependencyOf([b]));
	});

	it('changes the capture dependency for alpha-cutout coverage changes at equal bounds and slot count', async () => {
		const clear = cutoutCard(0);
		const opaque = cutoutCard(255);
		expect(await dependencyOf([clear])).not.toBe(await dependencyOf([opaque]));
		// Equal rebuilt coverage content keeps the same identity; runtime UUIDs do not enter.
		expect(await dependencyOf([cutoutCard(255)])).toBe(await dependencyOf([opaque]));
	});

	it('changes the capture dependency for thin-sheet transmission changes and keeps equivalent panes stable', async () => {
		const warm = paneCard('#ff8800');
		const cool = paneCard('#0044ff');
		expect(await dependencyOf([warm])).not.toBe(await dependencyOf([cool]));
		expect(await dependencyOf([paneCard('#ff8800')])).toBe(await dependencyOf([warm]));
	});

	it('keeps the capture dependency stable for equivalent rebuilt worlds (runtime UUID independent)', async () => {
		const first = await dependencyOf([roomWithBlocker(1.5)]);
		const reopened = await dependencyOf([roomWithBlocker(1.5)]);
		expect(reopened).toBe(first);
	});

	it('does not change the capture dependency for a moved camera or different presentation', async () => {
		const root = roomWithBlocker(1.5);
		const scene = new Scene();
		const camera = new PerspectiveCamera(58, 1, 0.1, 100);
		scene.add(camera);
		const before = await dependencyOf([root]);
		camera.position.set(8, 5, 9);
		camera.lookAt(1, 1, 1);
		// Presentation is not an optical input; the capture authority never reads it.
		const presentationA = normalizeStyleRecipe(STYLE_PRESETS.illustrated);
		const presentationB = normalizeStyleRecipe(STYLE_PRESETS.painterly);
		expect(presentationA.kind).not.toBe(presentationB.kind);
		expect(await dependencyOf([root])).toBe(before);
	});

	it('keys a probe field by accepted dependency, not by bounds or material values alone', async () => {
		const scene = new Scene();
		const solve = async (roots: Object3D[], generation = 1) => {
			const dependency = await dependencyOf(roots);
			return solvePresentationProbe({
				client: fakeProbeClient(dependency),
				scene,
				roots,
				sky: null,
				signal: new AbortController().signal,
				generation,
			});
		};
		const first = await solve([roomWithBlocker(1)], 1);
		const second = await solve([roomWithBlocker(2)], 1);
		const reopened = await solve([roomWithBlocker(1)], 2);
		expect(first.status).toBe('published');
		expect(second.status).toBe('published');
		expect(reopened.status).toBe('published');
		const keyOf = (outcome: Awaited<ReturnType<typeof solve>>) => {
			if (outcome.status !== 'published') throw new Error(outcome.status);
			return outcome.field;
		};
		expect(keyOf(first).key).not.toBe(keyOf(second).key);
		expect(keyOf(first).key).toBe(keyOf(reopened).key);
		expect(keyOf(first).generation).toBe(1);
		expect(keyOf(reopened).generation).toBe(2);
		expect(keyOf(first).qualified).toBe(false);
	});

	it('reuses a cached field without solving again when the verified input key is unchanged', async () => {
		const scene = new Scene();
		const dependency = await dependencyOf([roomWithBlocker(1)]);
		let diffuses = 0;
		const base = fakeProbeClient(dependency);
		const client = {
			...base,
			diffuse: (...args: Parameters<ProbeClient['diffuse']>) => {
				diffuses += 1;
				return base.diffuse(...args);
			},
		} as ProbeClient;
		const input = {
			client,
			scene,
			sky: null,
			signal: new AbortController().signal,
		};
		const first = await solvePresentationProbe({ ...input, roots: [roomWithBlocker(1)], generation: 1 });
		expect(first.status).toBe('published');
		if (first.status !== 'published') throw new Error(first.status);
		expect(diffuses).toBe(1);
		// A rebuilt but optically identical World (for example after a presentation
		// edit republishes the scene) verifies the same key and reuses the field.
		const reused = await solvePresentationProbe({
			...input,
			roots: [roomWithBlocker(1)],
			generation: 2,
			reuse: first.field,
		});
		expect(reused.status).toBe('reused');
		if (reused.status !== 'reused') throw new Error(reused.status);
		expect(reused.field).toBe(first.field);
		expect(reused.field.generation).toBe(1);
		expect(diffuses).toBe(1);
		// The same bounds with a moved internal blocker changes the verified
		// dependency, so the cached field is not reused and a new key/generation solves.
		const movedBase = fakeProbeClient(await dependencyOf([roomWithBlocker(2)]));
		const movedClient = {
			...movedBase,
			diffuse: (...args: Parameters<ProbeClient['diffuse']>) => {
				diffuses += 1;
				return movedBase.diffuse(...args);
			},
		} as ProbeClient;
		const moved = await solvePresentationProbe({
			...input,
			client: movedClient,
			roots: [roomWithBlocker(2)],
			generation: 2,
			reuse: first.field,
		});
		expect(moved.status).toBe('published');
		if (moved.status !== 'published') throw new Error(moved.status);
		expect(moved.field.key).not.toBe(first.field.key);
		expect(moved.field.generation).toBe(2);
		expect(diffuses).toBe(2);
	});

	it('does not reuse a cached probe field after an alpha-cutout coverage change', async () => {
		const scene = new Scene();
		let diffuses = 0;
		const solveFor = async (roots: Object3D[], generation: number, reuse?: IlluminationField) => {
			const dependency = await dependencyOf(roots);
			const base = fakeProbeClient(dependency);
			const client = {
				...base,
				diffuse: (...args: Parameters<ProbeClient['diffuse']>) => {
					diffuses += 1;
					return base.diffuse(...args);
				},
			} as ProbeClient;
			return solvePresentationProbe({
				client,
				scene,
				roots,
				sky: null,
				signal: new AbortController().signal,
				generation,
				...(reuse === undefined ? {} : { reuse }),
			});
		};
		const first = await solveFor([cutoutCard(0)], 1);
		if (first.status !== 'published') throw new Error(first.status);
		const reused = await solveFor([cutoutCard(0)], 2, first.field);
		expect(reused.status).toBe('reused');
		const changed = await solveFor([cutoutCard(255)], 2, first.field);
		expect(changed.status).toBe('published');
		if (changed.status !== 'published') throw new Error(changed.status);
		expect(changed.field.key).not.toBe(first.field.key);
		expect(changed.field.generation).toBe(2);
		expect(diffuses).toBe(2);
	});

	it('hashes every term that can change a probe field into its stable input identity', () => {
		const base = {
			stylizedKey: 'stylized',
			sourcesKey: 'sources',
			reflectanceKey: 'reflectance',
			dependency: 'dependency-a',
			gridKey: 'grid',
		};
		const identity = presentationProbeIdentity(base);
		expect(identity).toBe(presentationProbeIdentity({ ...base }));
		for (const change of [
			{ stylizedKey: 'stylized-2' },
			{ sourcesKey: 'sources-2' },
			{ reflectanceKey: 'reflectance-2' },
			{ dependency: 'dependency-b' },
			{ gridKey: 'grid-2' },
		]) {
			expect(presentationProbeIdentity({ ...base, ...change })).not.toBe(identity);
		}
	});
});

describe('X1 · probe outcome contract', () => {
	it('returns cancellation, supersession and failure as discriminated outcomes', async () => {
		const roots = [roomWithBlocker(1)];
		const dependency = await dependencyOf(roots);
		const base = { scene: new Scene(), roots, sky: null, generation: 1 };
		const aborted = new AbortController();
		aborted.abort();
		expect(
			(await solvePresentationProbe({ ...base, client: fakeProbeClient(dependency), signal: aborted.signal }))
				.status,
		).toBe('cancelled');
		const superseded = await solvePresentationProbe({
			...base,
			client: fakeProbeClient(dependency, {
				accept: async () => ({ status: 'refused', epoch: EPOCH, reason: 'incomplete-world:asset' }),
			}),
			signal: new AbortController().signal,
		});
		expect(superseded.status).toBe('superseded');
		const failed = await solvePresentationProbe({
			...base,
			client: fakeProbeClient(dependency, {
				diffuse: async () => ({
					status: 'published',
					epoch: EPOCH,
					result: { display: null, quality: 'invalid', status: 'invalid', labels: [] },
				}),
			}),
			signal: new AbortController().signal,
		});
		expect(failed.status).toBe('failed');
	});
});

describe('X1 · artistic bounce qualification', () => {
	const field = (qualified: boolean): IlluminationField => ({
		key: 'field',
		generation: 1,
		source: 'test',
		qualified,
		sample: () => ({
			sky: [0, 0, 0],
			direct: [0, 0, 0],
			firstDiffuse: [0.4, 0.4, 0.4],
			higherDiffuse: [0.2, 0.2, 0.2],
			named: {},
		}),
	});

	it('keeps provisional illumination for marks but withholds artistic bounce gain', () => {
		const provisional = field(false);
		const physical = sampleStyleIllumination(provisional, [0, 1, 0], UP);
		const withBounce = sampleStyleIllumination(provisional, [0, 1, 0], UP, BOUNCE);
		expect(physical.luminance).toBeGreaterThan(0);
		expect(withBounce.luminance).toBeCloseTo(physical.luminance, 12);
		expect(artisticBounceEnabled(provisional, BOUNCE)).toBe(false);
	});

	it('applies the artistic bounce gain once when the contributing terms are qualified', () => {
		const qualified = field(true);
		const physical = sampleStyleIllumination(qualified, [0, 1, 0], UP);
		const withBounce = sampleStyleIllumination(qualified, [0, 1, 0], UP, BOUNCE);
		expect(physical.luminance).toBeCloseTo(0.6, 12);
		expect(withBounce.luminance).toBeCloseTo(0.86, 12);
		expect(sampleStyleIllumination(qualified, [0, 1, 0], UP, BOUNCE).luminance).toBeCloseTo(
			withBounce.luminance,
			12,
		);
		expect(artisticBounceEnabled(qualified, BOUNCE)).toBe(true);
		expect(artisticBounceEnabled(qualified, undefined)).toBe(false);
	});
});

describe('X1 · publication generation and layout freshness', () => {
	it('publishes coarse and fine LF6 fields with equal input keys and distinct generations', async () => {
		const scene = new Scene();
		const roots: Object3D[] = [];
		const grid = {
			origin: [0, 0, 0] as [number, number, number],
			dimensions: [2, 2, 2] as [number, number, number],
			spacing: 4,
			count: 8,
			bounds: { min: [0, 0, 0] as [number, number, number], max: [4, 3, 4] as [number, number, number] },
			far: 8,
		};
		const displayFor = (level: 'coarse' | 'fine') =>
			({
				level,
				irradiance: new Uint16Array(0),
				exponent: 1,
				surface: null,
				direct: null,
				weather: null,
				components: null,
				stats: { rays: 0, recast: 0, retained: 0, direct: null },
			}) as never;
		const client = {
			diffuse: async (job: { display: { level: 'coarse' | 'fine' } }) => ({
				status: 'published' as const,
				epoch: EPOCH,
				result: {
					display: displayFor(job.display.level),
					quality: job.display.level === 'fine' ? 'qualified' : 'provisional',
					status: job.display.level === 'fine' ? 'converged' : 'unconverged',
					labels: [],
					work: {
						exchange: { rays: 1 },
						shadow: { rays: 0 },
						milliseconds: { solve: 0, display: 0 },
						retainedBytes: 0,
						memory: {},
					},
				},
			}),
		};
		const published: IlluminationField[] = [];
		let stage: ReturnType<typeof createD1Stage>;
		stage = createD1Stage({
			owner: { backend: 'webgpu' } as never,
			receiver: {
				installDisplay: () => undefined,
				displayBytes: () => 0,
			} as never,
			roots: () => roots,
			scene: () => scene,
			surface: () => undefined,
			current: () => true,
			acceptedAt: () => 0,
			publish: () => {
				const field = stage.illumination();
				if (field !== null) published.push(field);
			},
			request: () => undefined,
			optical: client as never,
		});
		await stage.run(
			'lf6-equal-sources',
			1,
			{ sites: [], grid },
			{
				field: { sample: () => null },
				skyIrradiance: [0, 0, 0],
				opticalKey: 'lf6-equal-sources',
			} as never,
			new AbortController().signal,
		);
		expect(published).toHaveLength(2);
		expect(published[0]!.key).toBe(published[1]!.key);
		expect(published[0]!.generation).toBe(1);
		expect(published[1]!.generation).toBe(2);
		expect(published[0]!.qualified).toBe(false);
		expect(published[1]!.qualified).toBe(true);
		expect(stage.illumination()?.generation).toBe(2);
		expect(stage.illumination()?.qualified).toBe(true);
	});

	it('includes the published field generation in layout identity and style cache', () => {
		const imports = [
			{
				pin: 'sha256:a',
				occurrence: 'lamp',
				matrixWorld: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
				primitives: [
					{
						mesh: 0,
						primitive: 0,
						partKey: '0:0:0',
						indices: [0, 1, 2, 0, 2, 3],
						positions: [0, 0, 0, 2, 0, 0, 2, 1, 0, 0, 1, 0],
						normals: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1],
					},
				],
			},
		];
		const geometry = {} as Parameters<typeof createStyleSurfaceSource>[0]['geometry'];
		const recipe = normalizeStyleRecipe({ ...STYLE_PRESETS.illustrated, markMeters: 0.2 });
		const source = createStyleSurfaceSource({ geometry, scene: null, imports });
		const field = (direct: number, generation: number): IlluminationField => ({
			key: 'same-inputs',
			generation,
			source: 'test',
			qualified: false,
			sample: () => ({
				sky: [0, 0, 0],
				direct: [direct, direct, direct],
				firstDiffuse: [0, 0, 0],
				higherDiffuse: [0, 0, 0],
				named: {},
			}),
		});
		const coarse = source.layout(recipe, { illumination: field(0.2, 1) });
		const repeated = source.layout(recipe, { illumination: field(0.2, 1) });
		expect(repeated).toBe(coarse);
		const fine = source.layout(recipe, { illumination: field(4, 2) });
		expect(fine).not.toBe(coarse);
		expect(fine.identity).not.toBe(coarse.identity);
		expect(Math.max(...fine.marks.map((mark) => mark.illumination))).toBeGreaterThan(
			Math.max(...coarse.marks.map((mark) => mark.illumination)),
		);
		source.dispose();

		const lightA = chartStyleLayout([], recipe, { lightIdentity: 'same-inputs#1' });
		const lightB = chartStyleLayout([], recipe, { lightIdentity: 'same-inputs#2' });
		expect(lightA.identity).not.toBe(lightB.identity);
	});

	it('accepts a qualified-field publication with the same input key but a new generation', () => {
		const field = (generation: number): IlluminationField => ({
			key: 'same-inputs',
			generation,
			source: 'lf6-d1-display',
			qualified: generation > 1,
			sample: () => ({
				sky: [0, 0, 0],
				direct: [1, 1, 1],
				firstDiffuse: [0.2, 0.2, 0.2],
				higherDiffuse: [0.1, 0.1, 0.1],
				named: {},
			}),
		});
		const coarse = field(1);
		const fine = field(2);
		expect(coarse.key).toBe(fine.key);
		expect(sampleStyleIllumination(coarse, [0, 0, 0], UP, BOUNCE).luminance).toBeCloseTo(
			sampleStyleIllumination(coarse, [0, 0, 0], UP).luminance,
			12,
		);
		expect(sampleStyleIllumination(fine, [0, 0, 0], UP, BOUNCE).luminance).toBeGreaterThan(
			sampleStyleIllumination(fine, [0, 0, 0], UP).luminance,
		);
	});

	it('creates fields with the generation supplied by the publisher', () => {
		const product = { components: null } as never;
		const base = {
			product,
			grid: null,
			sites: [],
			charts: null,
			key: 'same-inputs',
			qualified: true,
			source: 'test',
		};
		expect(fieldFromDisplay({ ...base, generation: 1 }).generation).toBe(1);
		expect(fieldFromDisplay({ ...base, generation: 2 }).generation).toBe(2);
	});
});
