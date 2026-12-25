/**
 * The view path of G3/G4 over the mirror and glass court. On triangles a share of the
 * silhouette is refused: interpolated shading normals and flat faces disagree there
 * (`shading-leak`). The accepted sphere has one normal, so nothing is refused, and the
 * refusal itself stays in force for every other surface.
 */
import { describe, expect, it } from 'vitest';
import {
	BoxGeometry,
	Mesh,
	MeshLambertMaterial,
	PerspectiveCamera,
	SphereGeometry,
	type Material,
} from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import { traceEyePathSample } from '$lib/render/g4/eye-transport';
import { createOpticalCapture } from '$lib/render/optics/capture';
import {
	createExactSurfaceAdmission,
	registerExactCandidate,
} from '$lib/render/optics/exact-surface-admission';
import { OpticalScene } from '$lib/render/optics/scene';
import { applyExactSurface } from '$lib/render/resources/exact-surface-material';
import { createOpticalSolidMaterial } from '$lib/render/resources/optical-solid-material';
import { sampler } from '$lib/render/transport/random';

type EyeArguments = Parameters<typeof traceEyePathSample>[0];

const surface = { emission: [0, 0, 0], labels: [] };
const provider = {
	contract: 'g4-caustic-q-provider/v1',
	isAvailable: () => true,
	query: () => ({
		ok: true,
		radiance: [1, 1, 1],
		localExitance: [1, 1, 1],
		bounceExitance: [0, 0, 0],
		totalExitance: [1, 1, 1],
		patchKey: 'p',
		patchIndex: 0,
		cellId: 'c',
		chartKey: 'k',
		chartPoint: [0, 0],
		labels: [],
		qualified: true,
	}),
} as unknown as EyeArguments['qProvider'];

async function refusals(exact: boolean) {
	const matte = new MeshLambertMaterial();
	const mirror = new MeshStandardNodeMaterial({ metalness: 1, roughness: 0.03 });
	const glass = createOpticalSolidMaterial({
		transmittance: [1, 1, 1],
		distance: 1,
		refraction: { kind: 'constant', ior: 1.5 },
		roughness: 0,
	});
	const place = (
		name: string,
		geometry: SphereGeometry | BoxGeometry,
		material: Material,
		at: [number, number, number],
		scale = 1,
	) => {
		const mesh = new Mesh(geometry, material);
		mesh.name = name;
		mesh.uuid = name;
		mesh.position.set(...at);
		mesh.scale.setScalar(scale);
		return mesh;
	};
	const unit = () => new SphereGeometry(0.5, 32, 24);
	const balls = [
		place('metal', unit(), mirror, [3.4, 0.5, 2.4], 0.76),
		place('glass', unit(), glass, [3.2, 0.46, 3.7], 0.68),
	];
	const roots = [place('floor', new BoxGeometry(9, 0.04, 6.75), matte, [3, 0.02, 3]), ...balls];
	const undo = balls.map((mesh) =>
		registerExactCandidate(mesh, {
			kind: 'sphere',
			material: () => mesh.material as Material,
			bind: (exact) => applyExactSurface(mesh.material as MeshStandardNodeMaterial, exact!),
		}),
	);
	const admission = createExactSurfaceAdmission(() => exact);
	admission.sync(roots);
	expect(admission.stats().exact).toBe(exact ? 2 : 0);
	for (const run of undo) run();
	for (const root of roots) root.updateMatrixWorld();
	const { update } = await createOpticalCapture()(
		roots,
		{ project: 'eye', source: 1, assets: 0, acceptance: 1 },
		null,
	);
	const scene = new OpticalScene();
	scene.install(update);
	const shading = new Map([
		[matte.uuid, { ...surface, rho: [0.7, 0.7, 0.7], f0: [0, 0, 0], roughness: 1, metalness: 0 }],
		[
			mirror.uuid,
			{ ...surface, rho: [0, 0, 0], f0: [0.7, 0.7, 0.7], roughness: 0.03, metalness: 1 },
		],
	]);
	const camera = new PerspectiveCamera(40, 1.6, 0.05, 100);
	camera.position.set(3.6, 2.6, 6);
	camera.lookAt(2.8, 0.1, 3.1);
	camera.updateMatrixWorld();
	camera.updateProjectionMatrix();
	const [width, height, samples] = [160, 100, 6];
	const reasons: Record<string, number> = {};
	for (let p = 0; p < width * height; p++)
		for (let s = 0; s < samples; s++) {
			const random = sampler(1, p, s);
			const x = (((p % width) + random.next()) / width) * 2 - 1;
			const y = 1 - ((Math.floor(p / width) + random.next()) / height) * 2;
			const direction = camera.position
				.clone()
				.set(x, y, 0.5)
				.unproject(camera)
				.sub(camera.position)
				.normalize();
			const eye = traceEyePathSample({
				ctx: { scene, shading, fog: [], medium: null },
				origin: camera.position.toArray(),
				direction: direction.toArray(),
				sampler: random,
				pixelOwner: 'x',
				pathTag: 'x',
				stratum: s,
				rotation: 0.3,
				qProvider: provider,
			} as unknown as EyeArguments);
			if (!eye.qualified) {
				const { reason } = eye.termination;
				reasons[reason] = (reasons[reason] ?? 0) + 1;
			}
		}
	return reasons;
}

describe('view paths over the court spheres', () => {
	it('refuses silhouette samples on triangles and none on the accepted spheres', async () => {
		expect((await refusals(false))['shading-leak']).toBeGreaterThan(10);
		expect(await refusals(true)).toEqual({});
	});
});
