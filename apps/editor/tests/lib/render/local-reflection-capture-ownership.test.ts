/**
 * A capture face owns every renderer and scene mutation synchronously. The
 * interleaved yield is where a presented frame runs, so all temporary state must
 * already be restored there. This test mutates the same fields between faces and
 * proves each face restores them rather than holding a session-wide snapshot.
 */
import {
	ACESFilmicToneMapping,
	Color,
	DirectionalLight,
	Group,
	Mesh,
	MeshStandardMaterial,
	NoToneMapping,
	PlaneGeometry,
	WebGLCoordinateSystem,
} from 'three';
import { CubeRenderTarget, type WebGPURenderer } from 'three/webgpu';
import { describe, expect, it } from 'vitest';
import {
	captureLocalFaces,
	type LocalCaptureFaceOptions,
} from '$lib/render/resources/local-reflection-capture-faces';
import { createReflectionResourceLedger } from '$lib/render/resources/reflection-resource-ledger';

function fakeRenderer(scene: { object: Group; material: MeshStandardMaterial; light: DirectionalLight }) {
	let target: unknown = null;
	let face = 0;
	let mip = 0;
	const scope = { capture: { depth: 0, reason: null as string | null } };
	const renderer = {
		coordinateSystem: WebGLCoordinateSystem,
		toneMapping: ACESFilmicToneMapping,
		toneMappingExposure: 1.7,
		autoClear: false,
		xr: { enabled: true },
		getRenderTarget: () => target,
		getActiveCubeFace: () => face,
		getActiveMipmapLevel: () => mip,
		setRenderTarget: (next: unknown, nextFace = 0, nextMip = 0) => {
			target = next;
			face = nextFace;
			mip = nextMip;
		},
		getClearColor: (out: Color) => out.set(0x123456),
		getClearAlpha: () => 0.42,
		setClearColor: () => undefined,
		render: (drawn: unknown) => {
			if (drawn !== scene.object) return;
			expect(scope.capture.depth).toBe(1);
			expect(renderer.toneMapping).toBe(NoToneMapping);
			expect(renderer.toneMappingExposure).toBe(1);
			expect(renderer.xr.enabled).toBe(false);
			expect(renderer.autoClear).toBe(true);
			expect(scene.material.envMapIntensity).toBe(0);
			expect(scene.material.emissive.getHex()).toBe(0);
			expect(scene.material.emissiveIntensity).toBe(0);
			expect(scene.light.layers.isEnabled(1)).toBe(true);
			expect(scene.light.shadow.autoUpdate).toBe(false);
			expect(scene.light.shadow.needsUpdate).toBe(true);
			expect(scene.object.layers.isEnabled(1)).toBe(true);
		},
		init: async () => undefined,
	};
	return { renderer: renderer as unknown as WebGPURenderer, scope };
}

describe('LF3 capture face ownership', () => {
	it('restores renderer, material, light, shadow and scope state before every yield', async () => {
		const root = new Group();
		const material = new MeshStandardMaterial({
			envMapIntensity: 0.7,
			emissive: new Color(0xff2200),
			emissiveIntensity: 2,
		});
		const mesh = new Mesh(new PlaneGeometry(1, 1), material);
		const light = new DirectionalLight();
		light.castShadow = true;
		light.shadow.autoUpdate = false;
		light.shadow.needsUpdate = false;
		root.add(mesh, light);
		const lightMask = light.layers.mask;
		const rootMask = root.layers.mask;
		const shadowCameraMask = light.shadow.camera.layers.mask;
		const { renderer, scope } = fakeRenderer({ object: root, material, light });
		const cube = new CubeRenderTarget(128, { depthBuffer: true });
		const ledger = createReflectionResourceLedger();
		let epochs = 0;
		let faces = 0;
		let yields = 0;
		let acceptedIntensity = 0.7;
		let acceptedExposure = 1.7;
		const options: LocalCaptureFaceOptions = {
			renderer,
			scene: root as never,
			plan: {
				key: 'local:ownership',
				contentKey: 'ownership',
				box: {
					roomId: 'room',
					center: [0, 0, 0],
					axisX: [1, 0],
					axisZ: [0, 1],
					halfExtents: [2, 2, 2],
					floorElevation: -2,
					ceilingElevation: 2,
					planArea: 16,
				},
				origin: [0, 0, 0],
				far: 10,
				originChoice: 'center',
			},
			cube,
			signal: new AbortController().signal,
			expectedEpoch: 4,
			epoch: () => epochs,
			captureRoots: () => [root],
			captureScope: () => scope as never,
			ledger,
			onFace: () => {
				faces += 1;
			},
			onCancelledFace: () => undefined,
			yieldUnit: async () => {
				yields += 1;
				// A presented frame between faces sees the accepted state, not a
				// capture session's mute or layer tags.
				expect(scope.capture.depth).toBe(0);
				expect(scope.capture.reason).toBe(null);
				expect(renderer.toneMapping).toBe(ACESFilmicToneMapping);
				expect(renderer.toneMappingExposure).toBe(acceptedExposure);
				expect(renderer.autoClear).toBe(false);
				expect(renderer.xr.enabled).toBe(true);
				expect(material.envMapIntensity).toBe(acceptedIntensity);
				expect(material.emissive.getHex()).toBe(0xff2200);
				expect(material.emissiveIntensity).toBe(2);
				expect(light.layers.mask).toBe(lightMask);
				expect(root.layers.mask).toBe(rootMask);
				expect(light.shadow.autoUpdate).toBe(false);
				expect(light.shadow.needsUpdate).toBe(false);
				expect(light.shadow.camera.layers.mask).toBe(shadowCameraMask);
				// A presentation/edit in the gap must survive untouched too.
				material.envMapIntensity = 0.5;
				acceptedIntensity = 0.5;
				renderer.toneMappingExposure = 2.3;
				acceptedExposure = 2.3;
				epochs = 4;
			},
		};
		await captureLocalFaces(options);
		expect(yields).toBe(6);
		expect(faces).toBe(6);
		expect(scope.capture.depth).toBe(0);
		expect(renderer.toneMapping).toBe(ACESFilmicToneMapping);
		expect(renderer.toneMappingExposure).toBe(2.3);
		expect(renderer.autoClear).toBe(false);
		expect(renderer.xr.enabled).toBe(true);
		expect(material.envMapIntensity).toBe(0.5);
		expect(material.emissive.getHex()).toBe(0xff2200);
		expect(material.emissiveIntensity).toBe(2);
		expect(light.layers.mask).toBe(lightMask);
		expect(root.layers.mask).toBe(rootMask);
		expect(light.shadow.autoUpdate).toBe(false);
		expect(light.shadow.needsUpdate).toBe(false);
		expect(ledger.stats()).toMatchObject({ scratchTargets: 0, totalTargets: 0 });
	});
});
