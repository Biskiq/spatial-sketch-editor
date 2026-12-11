import { mount, tick, unmount, type ComponentProps } from 'svelte';
import { exhaustive } from './reference';
import MountedSceneBodies from './MountedSceneBodies.svelte';
import MountedWorld from './MountedWorld.svelte';
import {
	FloatType, Mesh, MeshBasicMaterial, NearestFilter, OrthographicCamera, PlaneGeometry, RenderTarget, Scene, Texture, Vector3,
} from 'three';
import type { WebGPURenderer } from 'three/webgpu';
import { MeshBasicNodeMaterial } from 'three/webgpu';
import { createWorldOpticalQueries } from '$lib/render/optics/client';
import type { Query } from '$lib/render/optics/types';
import { createProductRenderer, rendererBackendOf } from '$lib/render/renderer-backend';
import { registerOpticalEntity } from '$lib/render/optics/identity';
import { createCoverageReader, readCoverage } from '$lib/render/skylight/surface-coverage';
import { createVisibilityCapture } from '$lib/render/skylight/visibility-capture';
import { createVisibilityScene } from '$lib/render/skylight/visibility-scene';
import { importedMask } from './imported';
import { directions, FACE_SIZE } from '$lib/render/skylight/sampling';

const W = 32;
const supports = ['webgpu', 'webgl2'] as const;
const close = (x: number, y: number, epsilon: number) => Math.abs(x - y) <= epsilon;
function check(assertion: unknown, message: string): asserts assertion {
	if (!assertion) throw new Error(message);
}

async function decodedTexture(values: readonly number[], alphaMap: boolean) {
	const canvas = new OffscreenCanvas(2, 2);
	const ctx = canvas.getContext('2d')!;
	const pixels = new Uint8ClampedArray(values.flatMap((value) => alphaMap ? [value, 255 - value, 255, 255] : [255, 255, 255, value]));
	ctx.putImageData(new ImageData(pixels, 2, 2), 0, 0);
	const bitmap = await createImageBitmap(await canvas.convertToBlob(), {
		colorSpaceConversion: 'none', premultiplyAlpha: 'none',
	});
	const texture = new Texture(bitmap);
	texture.flipY = false;
	texture.generateMipmaps = false;
	texture.minFilter = NearestFilter;
	texture.magFilter = NearestFilter;
	texture.needsUpdate = true;
	return texture;
}

async function render(renderer: WebGPURenderer, scene: Scene) {
	const camera = new OrthographicCamera(-1, 1, 1, -1, 0.01, 5);
	camera.coordinateSystem = renderer.coordinateSystem;
	camera.updateProjectionMatrix();
	const target = new RenderTarget(W, W, { type: FloatType, depthBuffer: true });
	renderer.setClearColor(0, 0);
	renderer.setRenderTarget(target);
	renderer.render(scene, camera);
	const pixels = await renderer.readRenderTargetPixelsAsync(target, 0, 0, W, W);
	renderer.setRenderTarget(null);
	target.dispose();
	check(pixels instanceof Float32Array && pixels.length === W * W * 4, 'Missing rendered output');
	return pixels;
}

async function qualify(attempt: typeof supports[number]) {
	const canvas = document.createElement('canvas');
	document.body.append(canvas);
	const renderer = createProductRenderer(canvas, attempt === 'webgpu' ? 'auto' : 'webgl2', 'stage');
	const scene = new Scene();
	const optical = createWorldOpticalQueries(() => [scene]);
	const map = await decodedTexture([255, 0, 255, 0], false);
	const alphaMap = await decodedTexture([255, 255, 0, 255], true);
	const swapped = await decodedTexture([0, 0, 255, 0], true);
	const material = new MeshBasicNodeMaterial({ color: 0xff0000, alphaTest: 0.5, map, alphaMap });
	const backdrop = new MeshBasicNodeMaterial({ color: 0x00ff00 });
	const geometry = new PlaneGeometry(0.9, 1.8);
	const background = new PlaneGeometry(2, 2);
	const left = new Mesh(geometry, material);
	left.position.set(-0.51, 0, -1);
	const right = new Mesh(geometry.clone(), material);
	right.scale.x = -1;
	right.position.set(0.51, 0, -1);
	const back = new Mesh(background, backdrop);
	back.position.set(0, 0, -2);
	registerOpticalEntity(left, 'positive');
	registerOpticalEntity(right, 'mirror');
	registerOpticalEntity(back, 'backdrop');
	scene.add(left, right, back);
	try {
		await renderer.init();
		check(rendererBackendOf(renderer) === attempt, 'Requested backend was not initialized: ' + attempt);
		renderer.setSize(W, W, false);
		const install = await optical.accept();
		check(install.status === 'installed', JSON.stringify(install));
		check(install.work.blasBuilds === 2, 'Identical mirrored mesh was rebuilt');
		const pixels = await render(renderer, scene);
		const loci = [3, 11, 20, 28].flatMap((x) => [5, 25].map((y) => ({ x, y })));
		const rays: Query[] = loci.map(({ x, y }) => ({
			kind: 'nearest', ray: { origin: [2 * (x + 0.5) / W - 1, 2 * (y + 0.5) / W - 1, 0], direction: [0, 0, -1], mip: 0 },
		}));
		const result = await optical.query(rays);
		let covered = 0;
		let rejected = 0;
		const rendered: number[][] = [];
		for (const [i, { x, y }] of loci.entries()) {
			const row = attempt === 'webgpu' ? W - 1 - y : y;
			const pixel = 4 * (row * W + x);
			const red = pixels[pixel]! > 0.9;
			const green = pixels[pixel + 1]! > 0.9;
			const hit = result[i]!;
			check(hit.status === 'hit' && hit.hit.side === 'front', 'Missing covered front hit: ' + JSON.stringify(hit));
			check(red !== green && red === (hit.hit.distance === 1), 'Presented color disagrees with coverage: ' + JSON.stringify({attempt, x, y, red, green, other: Array.from(pixels.slice(4 * ((W - 1 - row) * W + x), 4 * ((W - 1 - row) * W + x) + 4)), hit}));
			check(hit.hit.identity?.id === (red ? x < 16 ? 'positive' : 'mirror' : 'backdrop'), 'Wrong drawable');
			red ? covered++ : rejected++;
			rendered.push([x, y, Number(red), Number(green), hit.hit.distance]);
		}
		check(covered > 0 && rejected > 0, 'Raster control lacked both covered and discarded samples');
		// Deliberately render green in the sampled channel. Choosing the legacy
		// channel in V1 would predict this mutant frame, which must disagree.
		material.alphaMap = swapped;
		material.needsUpdate = true;
		const mutated = await render(renderer, scene);
		material.alphaMap = alphaMap;
		material.needsUpdate = true;
		const wrongCoverage = loci.filter(({ x, y }, i) => {
			const row = attempt === 'webgpu' ? W - 1 - y : y;
			return (mutated[4 * (row * W + x)]! > 0.9) !== Boolean(rendered[i]![2]);
		}).length;
		check(wrongCoverage === 4, 'Green-channel negative control did not change the expected four samples: ' + wrongCoverage);
		const legacy = createCoverageReader('lf')(material);
		check(!legacy.provisional && legacy.coverage?.map && legacy.coverage.alpha, 'LF CPU rejected the channel witness');
		const coverage = legacy.coverage;
		const lfCovered = loci.map(({ x, y }) => {
			const draw = x < 16 ? left : right;
			const local = draw.worldToLocal(new Vector3(2 * (x + 0.5) / W - 1, 2 * (y + 0.5) / W - 1, -1));
			const u = local.x / geometry.parameters.width + 0.5;
			const v = local.y / geometry.parameters.height + 0.5;
			return coverage.opacity * readCoverage(coverage.map!, u, v) * readCoverage(coverage.alpha!, u, v) > coverage.cutoff;
		});
		const lfChannelMismatch = loci.filter(({ x, y }, i) => {
			const row = attempt === 'webgpu' ? W - 1 - y : y;
			check(lfCovered[i] === (mutated[4 * (row * W + x)]! > 0.9), 'LF CPU did not match the green-channel mutant');
			return lfCovered[i] !== Boolean(rendered[i]![2]);
		}).length;
		check(lfChannelMismatch === 4, 'Expected four delivered coverage disagreements with LF CPU');


		const capture = createVisibilityCapture(renderer);
		const visibility = createVisibilityScene([scene]);
		let worstMetres = 0;
		let depthSamples = 0;
		try {
			check(visibility.uncertainParticipants === 0, 'LF refused a control participant');
			const origin = [0, 0, 0] as const;
			const far = 5;
			const reading = await capture.capture(origin, far, {
				visibility, owner: null, onFace: () => {}, yieldChunk: async () => {}, signal: new AbortController().signal,
			});
			const interior = [2, 4, 11, 13].flatMap((x) => [4, 11].map((y) => 5 * FACE_SIZE ** 2 + y * FACE_SIZE + x));
			const reference = await optical.query(interior.map((index) => ({
				kind: 'nearest', ray: { origin, direction: directions[index]!.direction, mip: 0, far },
			})));
			for (const [i, index] of interior.entries()) {
				const hit = reference[i]!;
				if (hit.status === 'clear') {
					check(reading.hit[index] === 0, 'LF raster drew into a clear worker path: ' + JSON.stringify({attempt, index}));
					continue;
				}
				check(hit.status === 'hit' && reading.hit[index] === 1, 'LF raster lacked a front depth sample: ' + JSON.stringify({ attempt, index, raster: reading.hit[index], depth: reading.depth[index], hit }));
				worstMetres = Math.max(worstMetres, Math.abs(hit.hit.distance - reading.depth[index]! * far));
				depthSamples++;
			}
			check(depthSamples >= 4 && close(worstMetres, 0, 5e-5), 'LF radial depth error: ' + worstMetres);
		} finally {
			visibility.dispose();
			capture.dispose();
		}

		const cancellationStart = performance.now();
		const pending = optical.query(Array.from({ length: 4096 }, () => rays[0]!));
		await new Promise((resolve) => setTimeout(resolve, 2));
		left.position.x = -5;
		optical.invalidate('source');
		const move = await optical.accept();
		const cancelled = await pending;
		const cancellationAndUpdateMs = performance.now() - cancellationStart;
		check(cancelled.every((answer) => answer.status === 'uncertain'), 'Obsolete packet published a qualified answer');
		const remote = (await optical.query([rays[0]!]))[0]!;
		check(remote.status === 'hit' && remote.hit.distance === 2, 'Shutter move left the remote optical reading unchanged');
		check(move.status === 'installed' && move.work.occurrenceRecords === 1 && move.work.blasBuilds === 0 && move.work.tlasBuilds === 0,
			'Rigid move rebuilt unrelated geometry: ' + JSON.stringify(move));
		left.position.x = -0.51;
		optical.invalidate('assets');
		const restored = await optical.accept();
		check(restored.status === 'installed' && restored.epoch.assets === 1 && restored.epoch.acceptance > install.epoch.acceptance,
			'Asset ABA was not accepted under a distinct generation');
		const cutoff = [];
		material.opacity = 0.5;
		for (const value of [0.49, 0.5, 0.51]) {
			material.alphaTest = value;
			optical.invalidate('assets');
			const raster = await render(renderer, scene);
			const row = attempt === 'webgpu' ? W - 1 - 5 : 5;
			const red = raster[4 * (row * W + 3)]! > 0.9;
			const reading = (await optical.query([rays[0]!]))[0]!;
			check(reading.status === 'hit' && reading.hit.distance === (value < 0.5 ? 1 : 2) && red === (value < 0.5),
				'Raster or worker changed the strict alpha threshold');
			cutoff.push(reading.hit.distance);
		}

		const imported = await importedMask();
		let importControls: number[] = [];
		try {
			registerOpticalEntity(imported.root, 'imported');
			scene.remove(left, right);
			scene.add(imported.root);
			optical.invalidate('assets');
			const loci = [[6, 6], [6, 25], [25, 6]];
			const pixels = await render(renderer, scene);
			const answers = await optical.query(loci.map(([x, y]) => ({
				kind: 'nearest', ray: { origin: [2 * (x! + 0.5) / W - 1, 2 * (y! + 0.5) / W - 1, 0], direction: [0, 0, -1], mip: 0 },
			})));
			importControls = loci.map(([x, y], i) => {
				const row = attempt === 'webgpu' ? W - 1 - y! : y!;
				const red = pixels[4 * (row * W + x!)]! > 0.9;
				const hit = answers[i]!;
				check(hit.status === 'hit' && red === (hit.hit.identity?.id === 'imported'), 'Imported coverage disagrees with presented raster');
				return hit.hit.distance;
			});
			check(JSON.stringify(importControls) === '[1,2,2]', 'Expected a hit, a vertex-alpha rejection and a texture-alpha rejection');
		} finally {
			imported.root.removeFromParent();
			imported.dispose();
		}
		return { backend: attempt, covered, rejected, rendered, depthSamples, worstMetres, wrongCoverage, lfChannelMismatch, lfCovered,
			importControls, cutoff, install: install.work, move: move.work, cancelled: cancelled.length,
			cancellationAndUpdateMs, rejectedJobs: optical.stats().rejectedJobs, queryWork: result.map(({ work }) => work) };
	} finally {
		optical.dispose();
		for (const texture of [map, alphaMap, swapped]) {
			texture.dispose();
			(texture.image as ImageBitmap).close();
		}
		for (const mesh of [left, right, back]) mesh.geometry.dispose();
		material.dispose();
		backdrop.dispose();
		await renderer.dispose();
		canvas.remove();
	}
}

async function mountedScope() {
	type Scope = Parameters<ComponentProps<typeof MountedWorld>['ready']>[0];
	const target = document.createElement('div');
	document.body.append(target);
	const root = new Mesh(new PlaneGeometry(1, 1), new MeshBasicMaterial());
	root.position.z = -1;
	registerOpticalEntity(root, 'scope-shutter');
	let ready!: (value: Scope) => void;
	const scopeReady = new Promise<Scope>((resolve) => { ready = resolve; });
	const component = mount(MountedWorld, { target, props: { root, ready } });
	let scope: Scope | undefined;
	const query: Query = { kind: 'nearest', ray: { origin: [0.12, 0.16, 0], direction: [0, 0, -1], mip: 0 } };
	try {
		scope = await scopeReady;
		const before = (await scope.opticalQueries.query([query]))[0]!;
		check(before.status === 'hit' && before.hit.identity?.id === 'scope-shutter', 'The mounted World registration did not publish its drawable');
		root.position.x = 1;
		scope.markWorldChanged();
		const after = (await scope.opticalQueries.query([query]))[0]!;
		check(after.status === 'clear', 'The mounted World did not invalidate the worker after an accepted edit');
	} finally {
		await unmount(component);
		root.geometry.dispose();
		root.material.dispose();
		target.remove();
	}
	const afterUnmount = (await scope!.opticalQueries.query([query]))[0]!;
	check(afterUnmount.status === 'uncertain', 'World teardown left a readable worker lease');
	return { registration: true, acceptedMove: true, released: true };
}

Object.assign(window, {
	v1Qualification: async () => {
		const results = [];
		for (const backend of supports) results.push(await qualify(backend));
		return { results, scope: await mountedScope() };
	},
});

let unmountBodies: (() => Promise<void>) | undefined;
let bodiesProbe: Parameters<ComponentProps<typeof MountedSceneBodies>['ready']>[0] | null = null;
const bodyRay = { origin: [0.11, 0.31, 0], direction: [0, 0, -1], mip: 0 } as const;
Object.assign(window, {
	async v1PendingForm() {
		const target = document.createElement('div');
		document.body.append(target);
		const component = mount(MountedSceneBodies, { target, props: { ready: (probe) => { bodiesProbe = probe; } } });
		unmountBodies = async () => {
			await unmount(component);
			target.remove();
		};
		await tick();
		const probe = bodiesProbe!;
		const read = async () => (await probe.queries.query([{ kind: 'nearest', ray: bodyRay }]))[0]!;
		const empty = await read();
		check(empty.status === 'clear', 'Confirmed empty Scene did not qualify');
		probe.addForm();
		await tick();
		const pending = await probe.queries.query([
			{ kind: 'nearest', ray: bodyRay },
			{ kind: 'incident', ray: bodyRay },
			{ kind: 'segment', start: bodyRay.origin, end: [0.11, 0.31, -4], mip: 0 },
		]);
		check(probe.root() === null, 'Form realized while its production module was held');
		const reason = 'incomplete-world:body:pending-form';
		check(pending.every((answer) => answer.status === 'uncertain' && answer.reason === reason),
			'Unrealized accepted Form allowed qualified visibility: ' + JSON.stringify(pending));
		return { empty: empty.status, pending: pending.map(({ status }) => status), reason };
	},
	v1FormRealized: () => Boolean(bodiesProbe?.root()),
	async v1ReadRealizedForm() {
		const probe = bodiesProbe!;
		const root = probe.root()!;
		root.updateWorldMatrix(true, true);
		const reference = exhaustive(root, bodyRay.origin, bodyRay.direction)[0];
		const actual = (await probe.queries.query([{ kind: 'nearest', ray: bodyRay }]))[0]!;
		check(reference && actual.status === 'hit' && actual.hit.identity?.id === 'pending-form' &&
			actual.hit.sourceTriangle === reference.face && close(actual.hit.distance, reference.distance, 1e-7),
			'Realized Form failed the independent original-face and metre check');
		await unmountBodies?.();
		return { status: actual.status, distance: actual.hit.distance, sourceTriangle: actual.hit.sourceTriangle };
	},
});
