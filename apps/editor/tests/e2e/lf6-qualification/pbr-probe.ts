/**
 * GPU check of the LF6 capture lobe on representative physical finishes. A
 * white card faces a single unshadowed directional light at a chosen elevation
 * with no environment; each capture variant is rendered on the live backend and
 * read back as a ratio to the Lambert capture of the same albedo. The expected
 * ratio is the display's diffuse share averaged over the outgoing flux.
 */
import {
	DirectionalLight, FloatType, Mesh, NoToneMapping, OrthographicCamera, PlaneGeometry, RenderTarget, Scene,
} from 'three';
import {
	MeshLambertNodeMaterial, MeshPhysicalNodeMaterial, MeshStandardNodeMaterial, type WebGPURenderer,
} from 'three/webgpu';
import { saveRenderer, restoreRenderer } from '$lib/render/resources/local-reflection-capture-basis';
import {
	CLEARCOAT_FLUX_FRESNEL, createCaptureVariant, GRAZING_POWER, GRAZING_SCALE,
} from '$lib/render/skylight/bounce-material';

const share = (f0: number, mu: number) => 1 - (f0 + (1 - f0) * GRAZING_SCALE * (1 - mu) ** GRAZING_POWER);
const LACQUER = ((1.8 - 1) / (1.8 + 1)) ** 2;

const FINISHES = {
	'satin dielectric': { make: () => new MeshStandardNodeMaterial({ roughness: 0.5 }), expect: (mu: number) => share(0.04, mu) },
	'half metal': { make: () => new MeshStandardNodeMaterial({ roughness: 0.4, metalness: 0.5 }), expect: (mu: number) => 0.5 * share(0.04, mu) },
	metal: { make: () => new MeshStandardNodeMaterial({ roughness: 0.3, metalness: 1 }), expect: () => 0 },
	'ior 1.8 lacquer': { make: () => new MeshPhysicalNodeMaterial({ roughness: 0.3, ior: 1.8 }), expect: (mu: number) => share(LACQUER, mu) },
	'no specular': { make: () => new MeshPhysicalNodeMaterial({ roughness: 0.5, specularIntensity: 0 }), expect: () => 1 },
	clearcoat: {
		make: () => new MeshPhysicalNodeMaterial({ roughness: 0.5, clearcoat: 1 }),
		expect: (mu: number) => share(0.04, mu) * (1 - CLEARCOAT_FLUX_FRESNEL),
	},
} as const;

export type PbrProbe = {
	finishes: Record<string, { mu: number; measured: number; expected: number }[]>;
	/** Finishes whose diffuse lobe the capture does not model capture black. */
	unqualified: Record<string, boolean>;
};

export async function probePbr(renderer: WebGPURenderer): Promise<PbrProbe> {
	const scene = new Scene();
	const card = new Mesh(new PlaneGeometry(1, 1));
	const sun = new DirectionalLight(0xffffff, 1);
	scene.add(card, sun, sun.target);
	const camera = new OrthographicCamera(-0.1, 0.1, 0.1, -0.1, 0.01, 2);
	camera.position.set(0, 0, 1);
	camera.coordinateSystem = renderer.coordinateSystem;
	camera.updateProjectionMatrix();
	const target = new RenderTarget(4, 4, { type: FloatType });
	const none = () => null as never;
	const read = async (mu: number, material: ReturnType<typeof createCaptureVariant>) => {
		sun.position.set(Math.sqrt(1 - mu * mu), 0, mu);
		card.material = material!;
		const saved = saveRenderer(renderer);
		try {
			renderer.toneMapping = NoToneMapping;
			renderer.setClearColor(0, 0);
			renderer.setRenderTarget(target);
			renderer.render(scene, camera);
		} finally {
			restoreRenderer(renderer, saved);
		}
		const pixels = await renderer.readRenderTargetPixelsAsync(target, 0, 0, 4, 4);
		return Number(pixels[0]);
	};
	const lambert = createCaptureVariant(new MeshLambertNodeMaterial(), none)!;
	const finishes: PbrProbe['finishes'] = {};
	try {
		for (const [name, finish] of Object.entries(FINISHES)) {
			const variant = createCaptureVariant(finish.make(), none);
			finishes[name] = [];
			for (const mu of [0.1, 0.5, 1]) {
				const reference = await read(mu, lambert);
				finishes[name].push({ mu, measured: (await read(mu, variant)) / reference, expected: finish.expect(mu) });
			}
			variant?.dispose();
		}
	} finally {
		target.dispose();
		lambert.dispose();
		card.geometry.dispose();
	}
	const unqualified = {
		sheen: createCaptureVariant(new MeshPhysicalNodeMaterial({ sheen: 1 }), none) === null,
		iridescence: createCaptureVariant(new MeshPhysicalNodeMaterial({ iridescence: 1 }), none) === null,
		'rough diffuse': createCaptureVariant(new MeshPhysicalNodeMaterial({ diffuseRoughness: 1 }), none) === null,
	};
	return { finishes, unqualified };
}
