/**
 * G2 production integration fixtures.
 *
 * These drive the **actual** `MaterialStore` and `FramePresenter`, not the stage
 * in isolation:
 *
 * - identical material recipes on distinct panes with distinct reflected views;
 * - identical metal recipes on distinct mirrors and a change of the dominant
 *   mirror, with the previous mesh restored to the shared recipe;
 * - nonplanar, thick and overlapping panes refused consistently by playback and
 *   by the V1 capture, with the authored opaque fallback;
 * - removal/reinsertion, target release and independent presenter ownership;
 * - secondary-view ink exclusion and near-plane clipping, read from the pane's
 *   own reflection target;
 * - D1 direct transmission composed exactly once per pane, and a refused pane
 *   reported as uncertainty (the labelled omission).
 */
import {
	AmbientLight,
	BufferGeometry,
	Color,
	DirectionalLight,
	DoubleSide,
	Float32BufferAttribute,
	InstancedMesh,
	Matrix4,
	Mesh,
	MeshBasicMaterial,
	MeshLambertMaterial,
	MeshStandardMaterial,
	OrthographicCamera,
	PerspectiveCamera,
	PlaneGeometry,
	Quaternion,
	Scene,
	Vector3,
	type Camera,
	type Object3D,
	type RenderTarget,
} from 'three';
import { MeshStandardNodeMaterial, type WebGPURenderer } from 'three/webgpu';
import { beginCaptureScene } from '../../../src/lib/render/resources/local-reflection-capture-scene';
import {
	createFramePresenter,
	type FramePresenter,
} from '../../../src/lib/render/presentation/frame-presenter';
import { createMaterialStore } from '../../../src/lib/render/resources/material-store';
import type { MaterialDescriptor } from '../../../src/lib/render/resources/material-descriptor';
import { reflectCamera } from '../../../src/lib/render/optical/mirror-geometry';
import { discoverOpticalReceivers } from '../../../src/lib/render/optical/receiver-discovery';
import { createOpticalCapture } from '../../../src/lib/render/optics/capture';
import { OpticalScene } from '../../../src/lib/render/optics/scene';
import { queryOpticalScene } from '../../../src/lib/render/optics/query';
import { castShadow, emptyShadow } from '../../../src/lib/render/diffuse/sources';
import type { DiffuseLight } from '../../../src/lib/render/diffuse/types';
import { DiffuseEngine } from '../../../src/lib/render/diffuse/engine';
import { IRRADIANCE_SIZE, paddedOctTile } from '../../../src/lib/render/skylight/sampling';
import { uniformSky } from '../d1-qualification/fixtures';
import type { CastWork } from '../../../src/lib/render/diffuse/exchange';

const SIZE = 256;
const PANE: MaterialDescriptor = {
	kind: 'standard',
	color: '#ffffff',
	roughness: 0.02,
	metalness: 0,
	thinPane: { colour: '#ffffff', roughness: 0.02 },
};
const ALT_PANE: MaterialDescriptor = {
	...PANE,
	thinPane: { colour: '#ffffff', roughness: 0.12 },
};
const RED_PANE: MaterialDescriptor = {
	...PANE,
	thinPane: { colour: '#ff2000', roughness: 0.02 },
};
const METAL: MaterialDescriptor = {
	kind: 'standard',
	color: '#ffffff',
	roughness: 0.02,
	metalness: 1,
};
const GOLD: MaterialDescriptor = {
	kind: 'standard',
	color: '#ffc860',
	roughness: 0.02,
	metalness: 1,
};
const EPOCH = { project: 'fixture', source: 1, assets: 1, acceptance: 1 };

export type FixtureContext = {
	readonly renderer: WebGPURenderer;
	readonly rawRender: (scene: Object3D, camera: Camera) => void;
	/** Read a target in top-left row order on both backends. */
	read(target: RenderTarget): Promise<Uint16Array | Uint8Array>;
	/** Present one scene through the real presenter into the probe's target. */
	draw(
		presenter: FramePresenter,
		scene: Scene,
		camera: PerspectiveCamera,
		inkLayer?: number | null,
	): Promise<Uint8Array>;
	/** Draw with the real renderer, outside the presenter (a capture unit). */
	raw(scene: Scene, camera: PerspectiveCamera): Promise<Uint8Array>;
	/**
	 * Draw through the Stage snapshot's production route: the presenter's explicit
	 * snapshot purpose around its ordinary draw and the authored scene seam.
	 */
	snapshot(
		scene: Scene,
		camera: PerspectiveCamera,
		presenter: FramePresenter,
		inspect?: () => boolean,
	): Promise<{ pixels: Uint8Array; inspected: boolean; snapshotDraws: number }>;
	half(bits: number): number;
};

type FixtureResult = {
	readonly gates: Readonly<Record<string, boolean>>;
	readonly detail: Readonly<Record<string, unknown>>;
};

function cameraAt(position: [number, number, number], lookAt: [number, number, number], fov = 50) {
	const camera = new PerspectiveCamera(fov, 1, 0.1, 20);
	camera.position.set(...position);
	camera.lookAt(...lookAt);
	camera.updateMatrixWorld(true);
	return camera;
}

function card(colour: string, width: number, height: number) {
	const mesh = new Mesh(
		new PlaneGeometry(width, height),
		new MeshBasicMaterial({ color: colour, side: DoubleSide, toneMapped: false }),
	);
	mesh.name = `card:${colour}`;
	return mesh;
}

/** The pane's own reflected camera, used only to place the witness pixels. */
function reflected(camera: PerspectiveCamera, normal: Vector3, constant: number) {
	const forward = camera.getWorldDirection(new Vector3());
	const up = camera.up.clone().applyQuaternion(camera.getWorldQuaternion(new Quaternion()));
	const reflectedPose = reflectCamera(
		{ normal: normal.toArray() as [number, number, number], constant },
		{
			position: camera.position.toArray() as [number, number, number],
			forward: [forward.x, forward.y, forward.z],
			up: [up.x, up.y, up.z],
		},
	);
	if (!reflectedPose) return null;
	const clone = camera.clone();
	clone.position.set(...reflectedPose.position);
	clone.up.set(...reflectedPose.up);
	clone.lookAt(
		reflectedPose.position[0] + reflectedPose.forward[0],
		reflectedPose.position[1] + reflectedPose.forward[1],
		reflectedPose.position[2] + reflectedPose.forward[2],
	);
	clone.updateMatrixWorld(true);
	return clone;
}

/** The pane pixel a marker at `point` occupies (its reflected image, x flipped). */
function panePixelOf(
	camera: PerspectiveCamera,
	plane: { normal: Vector3; constant: number },
	point: Vector3,
) {
	const view = reflected(camera, plane.normal, plane.constant);
	if (!view) return null;
	const ndc = point.clone().project(view);
	return {
		x: Math.round((-ndc.x * 0.5 + 0.5) * SIZE),
		y: Math.round((0.5 - ndc.y * 0.5) * SIZE),
	};
}

/** NDC to top-left pixel of the readback. */
function pixelOf(camera: Camera, point: Vector3) {
	const ndc = point.clone().project(camera);
	return {
		x: Math.round((ndc.x * 0.5 + 0.5) * SIZE),
		y: Math.round((0.5 - ndc.y * 0.5) * SIZE),
	};
}

function mean(frame: Uint8Array, x: number, y: number) {
	const at = (Math.min(SIZE - 1, Math.max(0, y)) * SIZE + Math.min(SIZE - 1, Math.max(0, x))) * 4;
	return [frame[at]!, frame[at + 1]!, frame[at + 2]!];
}

function benchGeometry() {
	const geometry = new PlaneGeometry(4, 4);
	const position = geometry.getAttribute('position');
	position.setZ(0, position.getZ(0) + 0.5);
	position.needsUpdate = true;
	geometry.computeBoundingSphere();
	return geometry;
}

function slabGeometry() {
	const geometry = new BufferGeometry();
	geometry.setAttribute(
		'position',
		new Float32BufferAttribute(
			[
				-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0,
				-1, -1, -0.02, 1, -1, -0.02, 1, 1, -0.02, -1, 1, -0.02,
			],
			3,
		),
	);
	geometry.setIndex([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]);
	geometry.computeVertexNormals();
	return geometry;
}

export async function runProductionFixture(context: FixtureContext): Promise<FixtureResult> {
	const store = createMaterialStore();
	const paneA = store.acquire(PANE);
	const paneB = store.acquire(PANE);
	const metalA = store.acquire(METAL);
	const metalB = store.acquire(METAL);
	const goldMetal = store.acquire(GOLD);
	const altPane = store.acquire(ALT_PANE);
	const redPane = store.acquire(RED_PANE);
	const sharedPane = paneA.material;
	const sharedMetal = metalA.material;
	const sharedRecipes = sharedPane === paneB.material && sharedMetal === metalB.material;

	const presenter = createFramePresenter({ renderer: context.renderer, rawRender: context.rawRender });

	// ------------------------------------------------- pane bindings, one recipe
	const scene = new Scene();
	scene.background = new Color(0x000000);
	const camera = cameraAt([0, 0, 5], [0, 0, -0.5]);
	const paneLeft = new Mesh(new PlaneGeometry(4, 4), sharedPane);
	paneLeft.position.set(0, 0, 0);
	const paneRight = new Mesh(new PlaneGeometry(2, 2), sharedPane);
	paneRight.position.set(4.2, 0, -1.5);
	paneRight.rotation.y = (25 * Math.PI) / 180;
	const marker = card('#ffffff', 0.25, 0.25);
	marker.position.set(0.5, 0.25, 4.6);
	scene.add(paneLeft, paneRight, marker);
	const leftExpected = panePixelOf(camera, { normal: new Vector3(0, 0, 1), constant: 0 }, marker.position)!;
	const firstFrame = await context.draw(presenter, scene, camera);
	const firstSources = presenter.sources();
	const leftPixel = mean(firstFrame, leftExpected.x, leftExpected.y);
	const panesDistinct =
		firstSources.panes.length === 2 &&
		firstSources.panes.every((pane) => pane.reflection !== null) &&
		firstSources.panes[0]!.meshUuid !== firstSources.panes[1]!.meshUuid;

	// -------------------------------------------------------- dominant mirror
	const mirrorScene = new Scene();
	mirrorScene.background = new Color(0x000000);
	const mirrorCamera = cameraAt([0.3, 0, 4], [0, 0, -1.2]);
	const mirrorLarge = new Mesh(new PlaneGeometry(4, 4), sharedMetal);
	mirrorLarge.position.set(0, 0, -1.2);
	const mirrorSmall = new Mesh(new PlaneGeometry(2, 2), sharedMetal);
	mirrorSmall.position.set(2.4, 0, -1.5);
	mirrorSmall.rotation.y = (25 * Math.PI) / 180;
	const red = card('#ff2000', 3, 3);
	red.position.set(0, 0, 6);
	mirrorScene.add(mirrorLarge, mirrorSmall, red);
	await context.draw(presenter, mirrorScene, mirrorCamera);
	const firstMirror = {
		large: mirrorLarge.material !== sharedMetal,
		small: mirrorSmall.material === sharedMetal,
		stats: presenter.stats().optics.mirror,
	};
	const mirrorTarget = presenter.sources().reflections[0]!;
	const mirrorPixels = (await context.read(mirrorTarget)) as Uint16Array;
	let redInReflection = 0;
	for (let i = 0; i < mirrorPixels.length; i += 4) {
		const r = context.half(mirrorPixels[i]!);
		const g = context.half(mirrorPixels[i + 1]!);
		if (r > 0.5 && g < 0.15) redInReflection += 1;
	}
	mirrorLarge.scale.setScalar(0.4);
	mirrorLarge.updateMatrixWorld(true);
	await context.draw(presenter, mirrorScene, mirrorCamera);
	const secondMirror = {
		large: mirrorLarge.material === sharedMetal,
		small: mirrorSmall.material !== sharedMetal,
		stats: presenter.stats().optics.mirror,
	};

	// A refused pane stays opaque in another receiver's resolved view. The
	// mirror is the receiver; the red pane is bent and must not disappear.
	const mirrorRedScene = new Scene();
	mirrorRedScene.background = new Color(0x000000);
	const mirrorRedTarget = new Mesh(new PlaneGeometry(4, 4), sharedMetal);
	mirrorRedTarget.position.set(0, 0, -1.2);
	const redRefused = new Mesh(benchGeometry(), redPane.material);
	redRefused.position.set(0, 0, 0.2);
	// The mirror sees the pane's back. A zero-thickness sheet has no outside
	// face, so the double-sided fallback must be visible from there.
	redRefused.castShadow = true;
	// The fallback is a lit surface: the scene must light it like any other.
	mirrorRedScene.add(mirrorRedTarget, redRefused, new AmbientLight(0xffffff, 3));
	await context.draw(presenter, mirrorRedScene, mirrorCamera);
	const redTarget = presenter.sources().reflections[0] ?? null;
	const redPixels = redTarget ? ((await context.read(redTarget)) as Uint16Array) : null;
	let redInMirror = 0;
	if (redPixels)
		for (let i = 0; i < redPixels.length; i += 4) {
			const r = context.half(redPixels[i]!);
			const g = context.half(redPixels[i + 1]!);
			if (r > 0.5 && g < 0.15) redInMirror += 1;
		}
	const redShadow = redRefused.castShadow;
	mirrorRedScene.remove(mirrorRedTarget, redRefused);

	// ------------------------------------------------------- refusal + parity
	const refusalScene = new Scene();
	refusalScene.background = new Color(0x000000);
	const refusalCamera = cameraAt([0, 0, 5], [0, 0, 0]);
	const bent = new Mesh(benchGeometry(), sharedPane);
	refusalScene.add(bent);
	const bentFrame = await context.draw(presenter, refusalScene, refusalCamera);
	const bentStats = presenter.stats().optics;
	const bentCentre = mean(bentFrame, SIZE / 2, SIZE / 2);
	const capture = createOpticalCapture();
	const bentCapture = await capture([refusalScene], EPOCH, null);
	const bentSurface = bentCapture.update.materials.find(
		(material) => material.surface.kind === 'unsupported',
	)?.surface;
	refusalScene.remove(bent);

	const slab = new Mesh(slabGeometry(), sharedPane);
	refusalScene.add(slab);
	await context.draw(presenter, refusalScene, refusalCamera);
	const slabStats = presenter.stats().optics;
	refusalScene.remove(slab);

	const overlapLeft = new Mesh(new PlaneGeometry(2, 2), sharedPane);
	overlapLeft.position.set(-0.5, 0, 0);
	const overlapRight = new Mesh(new PlaneGeometry(2, 2), sharedPane);
	overlapRight.position.set(0.5, 0, 0);
	refusalScene.add(overlapLeft, overlapRight);
	await context.draw(presenter, refusalScene, refusalCamera);
	const overlapStats = presenter.stats().optics;
	const overlapCapture = await capture([refusalScene], { ...EPOCH, source: 2 }, null);
	const overlapSurfaces = overlapCapture.update.materials
		.filter((material) => material.surface.kind === 'unsupported')
		.map((material) => (material.surface.kind === 'unsupported' ? material.surface.reason : ''));
	refusalScene.remove(overlapLeft, overlapRight);

	// ----------------------------------- distinct-plane projected overlap
	// The primary camera draws one sheet per pixel. Two panes on distinct
	// planes whose projections overlap must refuse, not show single-sheet
	// transmission where V1 crosses two interfaces.
	const stackScene = new Scene();
	stackScene.background = new Color(0x000000);
	const stackFront = new Mesh(new PlaneGeometry(3, 3), sharedPane);
	stackFront.position.set(0, 0, 0);
	stackFront.castShadow = true;
	const stackBack = new Mesh(new PlaneGeometry(1.5, 1.5), sharedPane);
	stackBack.position.set(0, 0, -1);
	stackBack.castShadow = true;
	stackScene.add(stackFront, stackBack);
	await context.draw(presenter, stackScene, refusalCamera);
	const stackRefused = presenter.stats().optics;
	const stackReasons = stackRefused.unsupported.filter((reason) =>
		reason.startsWith('pane-overlapping-view:'),
	);
	// A refusal releases both bindings in the same frame it refuses them.
	const stackReleased =
		stackFront.material === sharedPane &&
		stackBack.material === sharedPane &&
		stackFront.castShadow &&
		stackBack.castShadow;
	stackBack.position.set(0, 2.6, -1);
	stackBack.updateMatrixWorld(true);
	await context.draw(presenter, stackScene, refusalCamera);
	const stackRecovered = presenter.stats().optics;
	const stackRebound = stackFront.material !== sharedPane && stackBack.material !== sharedPane;
	stackScene.remove(stackFront, stackBack);

	refusalScene.remove(overlapLeft, overlapRight);

	// ------------------------------------------------- ink exclusion + clipping
	scene.add(marker);
	// Both cards are in front of the pane, inside the reflected view. The ink
	// card must be excluded by the **secondary camera actually rendered**; the
	// World card is the control that proves the view is not empty.
	const ink = card('#ff00ff', 0.45, 0.45);
	ink.position.set(-0.7, 0.5, 1);
	ink.layers.set(1);
	const inkControl = card('#00ff40', 0.45, 0.45);
	inkControl.position.set(0.7, 0.5, 1.1);
	scene.add(ink, inkControl);
	await context.draw(presenter, scene, camera, 1);
	const paneTarget = presenter
		.sources()
		.panes.find((pane) => pane.meshUuid === paneLeft.uuid)?.reflection;
	const inkPixels = paneTarget ? ((await context.read(paneTarget)) as Uint16Array) : null;
	let inkInReflection = 0;
	let worldInReflection = 0;
	if (inkPixels)
		for (let i = 0; i < inkPixels.length; i += 4) {
			const r = context.half(inkPixels[i]!);
			const g = context.half(inkPixels[i + 1]!);
			const b = context.half(inkPixels[i + 2]!);
			if (r > 0.3 && b > 0.3 && g < 0.15) inkInReflection += 1;
			if (g > 0.4 && r < 0.1) worldInReflection += 1;
		}
	scene.remove(ink, inkControl);
	const green = card('#00ff40', 3, 3);
	green.position.set(0.5, 0, -1);
	scene.add(green);
	await context.draw(presenter, scene, camera);
	const clipTarget = presenter
		.sources()
		.panes.find((pane) => pane.meshUuid === paneLeft.uuid)?.reflection ?? null;
	const background = presenter.sources().background;
	const clipPixels = clipTarget ? ((await context.read(clipTarget)) as Uint16Array) : null;
	const backgroundPixels = background ? ((await context.read(background)) as Uint16Array) : null;
	const scan = (pixels: Uint16Array | null, test: (r: number, g: number, b: number) => boolean) => {
		if (!pixels) return 0;
		let count = 0;
		for (let i = 0; i < pixels.length; i += 4)
			if (
				test(
					context.half(pixels[i]!),
					context.half(pixels[i + 1]!),
					context.half(pixels[i + 2]!),
				)
			)
				count += 1;
		return count;
	};
	const greenInReflection = scan(clipPixels, (r, g) => g > 0.4 && r < 0.1);
	const greenInBackground = scan(backgroundPixels, (r, g) => g > 0.4 && r < 0.1);
	scene.remove(green);

	// --------------------------------------- removal, reinsertion, independence
	await context.draw(presenter, scene, camera);
	const live = presenter.stats().optics;
	scene.remove(paneRight);
	await context.draw(presenter, scene, camera);
	const afterRemove = presenter.stats().optics;
	scene.remove(paneLeft);
	await context.draw(presenter, scene, camera);
	const empty = presenter.stats().optics;
	scene.add(paneLeft, paneRight);
	await context.draw(presenter, scene, camera);
	const reinserted = mean(
		await context.draw(presenter, scene, camera),
		leftExpected.x,
		leftExpected.y,
	);
	const reinsertedAdmitted = presenter.stats().optics.admittedPanes;

	// ------------------------------------ material replacement and transitions
	// Replacing the mesh material rebinds the new recipe; restoring the shared
	// material rebinds again, and a nonplanar edit falls back and recovers.
	const planarGeometry = paneLeft.geometry;
	paneLeft.material = altPane.material;
	await context.draw(presenter, scene, camera);
	const replaced =
		presenter.stats().optics.admittedPanes === 2 && paneLeft.material !== altPane.material;
	paneLeft.material = sharedPane;
	await context.draw(presenter, scene, camera);
	const replacedBack =
		presenter.stats().optics.admittedPanes === 2 && paneLeft.material !== sharedPane;
	// The authored shadow policy is the mesh's, never the stage's: a refusal
	// restores the authored material without touching `castShadow`.
	paneLeft.castShadow = true;
	paneLeft.geometry = benchGeometry();
	await context.draw(presenter, scene, camera);
	const transitionRefused = presenter.stats().optics;
	const transitionReleased = paneLeft.material === sharedPane && paneLeft.castShadow;
	paneLeft.geometry = planarGeometry;
	await context.draw(presenter, scene, camera);
	const recovered = mean(
		await context.draw(presenter, scene, camera),
		leftExpected.x,
		leftExpected.y,
	);
	const recoveredAdmitted = presenter.stats().optics.admittedPanes;

	const sceneB = new Scene();
	sceneB.background = new Color(0x000000);
	const otherLeft = new Mesh(new PlaneGeometry(4, 4), sharedPane);
	const otherRight = new Mesh(new PlaneGeometry(2, 2), sharedPane);
	otherRight.position.set(4.2, 0, -1.5);
	otherRight.rotation.y = (25 * Math.PI) / 180;
	const otherMarker = marker.clone();
	otherMarker.position.copy(marker.position);
	sceneB.add(otherLeft, otherRight, otherMarker);
	const presenterB = createFramePresenter({ renderer: context.renderer, rawRender: context.rawRender });
	await context.draw(presenterB, sceneB, camera);
	presenterB.dispose();
	await context.draw(presenter, scene, camera);
	const independent = {
		bDisposed: presenterB.stats().disposed,
		aAlive: !presenter.stats().disposed,
		aAdmitted: presenter.stats().optics.admittedPanes,
	};

	// -------------------------------------------------------------------- D1
	async function shadowThrough(kind: 'single' | 'double' | 'bent') {
		const root = new Scene();
		const receiver = new Mesh(
			new PlaneGeometry(2, 2),
			new MeshBasicMaterial({ color: '#808080', side: DoubleSide }),
		);
		receiver.position.z = -2;
		root.add(receiver);
		const near = new Mesh(new PlaneGeometry(4, 4), sharedPane);
		near.position.z = 0;
		root.add(near);
		if (kind === 'double') {
			const far = new Mesh(new PlaneGeometry(4, 4), sharedPane);
			far.position.z = -1;
			root.add(far);
		} else if (kind === 'bent') {
			near.geometry = benchGeometry();
			near.position.z = -1;
		}
		root.updateMatrixWorld(true);
		const captured = await capture([root], EPOCH, null);
		const optical = new OpticalScene();
		const install = optical.install(captured.update);
		if (install.status !== 'installed') return { value: null, uncertain: null };
		const light: DiffuseLight = { kind: 'distant', key: 'd', direction: [0, 0, 1], irradiance: [1, 1, 1] };
		const row = emptyShadow(1, light);
		const work: CastWork = { rays: 0, triangles: 0, uncertain: 0 };
		castShadow(
			optical,
			light,
			[0, 0, -1.9],
			[0, 0, 1],
			row,
			0,
			work,
		);
		const segment = queryOpticalScene(optical, {
			kind: 'segment',
			start: [0, 0, 1],
			// Past the receiver, so the receiver is an interior surface hit: D1
			// classifies this terminal segment as occluded, never T once more.
			end: [0, 0, -2.5],
			mip: 0,
		});
		return {
			value: row.value[0] ?? null,
			uncertain: row.uncertain[0]!,
			work,
			terminal: segment.status === 'segment' ? segment.termination : segment.status,
			segmentTransmission: segment.status === 'segment' ? segment.transmission[0]! : null,
		};
	}
	const single = await shadowThrough('single');
	const double = await shadowThrough('double');
	const refused = await shadowThrough('bent');

	// ---------------------------------- installed D1 and final composition
	// The rows above qualify one cast. The installed engine qualifies the
	// receiver's direct term and the display bank the raster actually reads.
	async function installedD1(kind: 'single' | 'double' | 'refused') {
		const root = new Scene();
		const receiver = new Mesh(
			new PlaneGeometry(2, 2),
			new MeshLambertMaterial({ color: '#808080', side: DoubleSide }),
		);
		receiver.position.z = -2;
		root.add(receiver);
		const near = new Mesh(new PlaneGeometry(4, 4), sharedPane);
		near.position.z = 0;
		root.add(near);
		if (kind === 'double') {
			const far = new Mesh(new PlaneGeometry(4, 4), sharedPane);
			far.position.z = -1;
			root.add(far);
		} else if (kind === 'refused') near.geometry = benchGeometry();
		root.updateMatrixWorld(true);
		const captured = await capture(
			[root],
			{ ...EPOCH, source: kind === 'single' ? 41 : kind === 'double' ? 42 : 43 },
			null,
		);
		const optical = new OpticalScene();
		if (optical.install(captured.update).status !== 'installed')
			return { direct: null as number | null, uncertain: null as number | null };
		const reflectance = new Map(
			captured.update.materials.map((material) => [
				material.id,
				{ rho: [0.5, 0.5, 0.5] as [number, number, number] },
			]),
		);
		const engine = new DiffuseEngine({ rays: 8, maxRays: 8, shadowRays: 1 });
		const result = await engine.update(optical, {
			reflectance,
			sources: {
				sky: null,
				lights: [
					{ kind: 'distant', key: 'd', direction: [0, 0, 1], irradiance: [1, 1, 1] },
				],
				key: 'd',
			},
			receivers: [{ position: [0, 0, -2], normal: [0, 0, 1] }],
			changes: [],
			gatherRays: 1,
		});
		if (result === 'cancelled') return { direct: null, uncertain: null };
		return {
			direct: result.receivers.direct[0]!,
			uncertain: result.work.shadow.uncertain,
		};
	}
	const installedSingle = await installedD1('single');
	const installedDouble = await installedD1('double');
	const installedRefused = await installedD1('refused');

	const tileNormals = paddedOctTile(IRRADIANCE_SIZE);
	let upNormal = 0;
	for (let index = 1; index < tileNormals.length; index += 1)
		if (tileNormals[index]![1] > tileNormals[upNormal]![1]) upNormal = index;
	const sky = uniformSky(10);
	async function installedDisplay(kind: 'single' | 'double' | 'refused') {
		const root = new Scene();
		const pane = new Mesh(new PlaneGeometry(4, 4), sharedPane);
		pane.rotation.x = Math.PI / 2;
		pane.position.y = 1;
		root.add(pane);
		if (kind === 'double') {
			const far = new Mesh(new PlaneGeometry(4, 4), sharedPane);
			far.rotation.x = Math.PI / 2;
			far.position.y = 0.5;
			root.add(far);
		} else if (kind === 'refused') pane.geometry = benchGeometry();
		const floor = new Mesh(
			new PlaneGeometry(4, 4),
			new MeshLambertMaterial({ color: '#000000', side: DoubleSide }),
		);
		floor.rotation.x = -Math.PI / 2;
		floor.position.y = -3;
		root.add(floor);
		root.updateMatrixWorld(true);
		const captured = await capture(
			[root],
			{ ...EPOCH, source: kind === 'single' ? 51 : kind === 'double' ? 52 : 53 },
			null,
		);
		const optical = new OpticalScene();
		if (optical.install(captured.update).status !== 'installed')
			return { value: null as number | null, uncertain: 0 };
		const reflectance = new Map(
			captured.update.materials.map((material) => [
				material.id,
				{
					rho:
						material.drawableId === floor.material.uuid
							? ([0, 0, 0] as [number, number, number])
							: ([0.5, 0.5, 0.5] as [number, number, number]),
				},
			]),
		);
		const engine = new DiffuseEngine({ rays: 8, maxRays: 8, shadowRays: 1 });
		const result = await engine.update(optical, {
			reflectance,
			sources: { sky, lights: [], key: 'sky' },
			receivers: [],
			changes: [],
			gatherRays: 1,
			display: { level: 'fine', sites: [[0, 0, 0]], charts: null, sky, components: true },
		});
		if (result === 'cancelled' || !result.display?.components)
			return { value: null, uncertain: 0 };
		return {
			value: result.display.components.sky[upNormal * 3]!,
			uncertain: result.display.stats.uncertain,
		};
	}
	const displaySingle = await installedDisplay('single');
	const displayDouble = await installedDisplay('double');
	const displayRefused = await installedDisplay('refused');

	// ----------------------------- raster direct light: the labelled omission
	// A shadow-casting raster source cannot transmit a sheet. Its shadow path is
	// an opaque segment, so an admitted pane keeps the authored shadow and every
	// admitted pane reports the unsupported label. The receiver is fully shadowed
	// and the frame never claims transmission it cannot apply.
	context.renderer.shadowMap.enabled = true;
	const sunScene = new Scene();
	sunScene.background = new Color(0x000000);
	const sunFloor = new Mesh(
		new PlaneGeometry(12, 12),
		new MeshStandardNodeMaterial({ color: 0x808080, roughness: 1, metalness: 0 }),
	);
	sunFloor.rotation.x = -Math.PI / 2;
	sunFloor.receiveShadow = true;
	const sun = new DirectionalLight(0xffffff, Math.PI);
	sun.position.set(0, 6, 0);
	sun.target.position.set(0, 0, 0);
	sun.castShadow = true;
	sun.shadow.mapSize.set(1024, 1024);
	sun.shadow.camera.left = -4;
	sun.shadow.camera.right = 4;
	sun.shadow.camera.top = 4;
	sun.shadow.camera.bottom = -4;
	sun.shadow.camera.near = 0.1;
	sun.shadow.camera.far = 20;
	sun.shadow.camera.updateProjectionMatrix();
	sunScene.add(sunFloor, sun, sun.target);
	const sunCamera = cameraAt([0, 0.7, 4], [0, 0, 0]);
	// The production Stage updates shadows on change. Keep the open baseline on
	// the same policy: one due map, then a stable frame.
	sun.shadow.autoUpdate = false;
	sun.shadow.needsUpdate = true;
	// The first shadowed frame also compiles the receiving pipeline; measure after it.
	await context.draw(presenter, sunScene, sunCamera);
	const sunOpen = mean(await context.draw(presenter, sunScene, sunCamera), SIZE / 2, SIZE / 2);
	const sunPane = new Mesh(new PlaneGeometry(4, 4), sharedPane);
	sunPane.rotation.x = -Math.PI / 2;
	sunPane.position.y = 1.5;
	sunPane.castShadow = true;
	sunScene.add(sunPane);
	// The caster set changed, so the light owner marks the map due. Every frame
	// after the first is one the optics stage requested through the surface; no
	// blind warm-up is allowed to stand in for production recovery.
	sun.shadow.needsUpdate = true;
	let sunRequests = 0;
	let sunFrames = 0;
	let sunFrame: Uint8Array | null = null;
	const sunValues: number[][] = [];
	presenter.setFrameRequester(() => {
		sunRequests += 1;
	});
	do {
		sunRequests = 0;
		sunFrame = await context.draw(presenter, sunScene, sunCamera);
		sunValues.push(mean(sunFrame, SIZE / 2, SIZE / 2));
		sunFrames += 1;
	} while (sunRequests > 0 && sunFrames < 4);
	presenter.setFrameRequester(null);
	const sunThrough = mean(sunFrame!, SIZE / 2, SIZE / 2);
	const sunStats = presenter.stats().optics;
	const sunSettled = sunValues[sunValues.length - 1]!;
	const rasterLabels = sunStats.unsupported.filter((reason) =>
		reason.startsWith('pane-raster-direct:'),
	);
	// The control: an ordinary lit sheet at the same place must cast the shadow,
	// so the witness distinguishes "shadows are off" from "this material cannot".
	// Its depth pipeline is warmed by a due map per frame; this is a control, not
	// the on-demand admission witness.
	sunPane.visible = false;
	const sunControl = new Mesh(
		new PlaneGeometry(4, 4),
		new MeshStandardNodeMaterial({ color: 0x808080, side: DoubleSide }),
	);
	sunControl.rotation.x = -Math.PI / 2;
	sunControl.position.y = 1.5;
	sunControl.castShadow = true;
	sunScene.add(sunControl);
	let sunOpaqueFrame: Uint8Array | null = null;
	for (let frame = 0; frame < 2; frame += 1) {
		sun.shadow.needsUpdate = true;
		sunOpaqueFrame = await context.draw(presenter, sunScene, sunCamera);
	}
	const sunOpaque = mean(sunOpaqueFrame!, SIZE / 2, SIZE / 2);
	const shadowMapState = {
		enabled: context.renderer.shadowMap.enabled,
		map: Boolean(sun.shadow.map),
		// The admitted pane keeps the authored shadow policy: the raster direct
		// term is an opaque block, labelled, never a silent hole.
		cast: sunPane.castShadow,
	};
	sunScene.remove(sunPane, sunControl, sun, sun.target, sunFloor);

	// ---------------------------------- a due map must not stay stale (W9)
	// The Stage renders shadow maps on change. Secondary passes hold a due map
	// off so the World draw can refresh it with the receivers visible; the pass
	// itself therefore samples the previous map. Without one follow-up frame the
	// pane keeps the stale shadow until an unrelated redraw.
	const w9Scene = new Scene();
	w9Scene.background = new Color(0x000000);
	const w9Floor = new Mesh(
		new PlaneGeometry(12, 12),
		new MeshStandardNodeMaterial({ color: 0x808080, roughness: 1, metalness: 0 }),
	);
	w9Floor.rotation.x = -Math.PI / 2;
	w9Floor.receiveShadow = true;
	const w9Sun = new DirectionalLight(0xffffff, Math.PI);
	w9Sun.position.set(0, 8, 0);
	w9Sun.target.position.set(0, 0, 0);
	w9Sun.castShadow = true;
	w9Sun.shadow.mapSize.set(1024, 1024);
	w9Sun.shadow.camera.left = -4;
	w9Sun.shadow.camera.right = 4;
	w9Sun.shadow.camera.top = 4;
	w9Sun.shadow.camera.bottom = -4;
	w9Sun.shadow.camera.near = 0.1;
	w9Sun.shadow.camera.far = 30;
	w9Sun.shadow.camera.updateProjectionMatrix();
	// The production Stage updates on change, not every frame.
	w9Sun.shadow.autoUpdate = false;
	w9Sun.shadow.needsUpdate = true;
	const w9Pane = new Mesh(new PlaneGeometry(4, 4), sharedPane);
	w9Pane.rotation.x = -Math.PI / 2;
	w9Pane.position.y = 2;
	w9Pane.castShadow = true;
	w9Scene.add(w9Floor, w9Pane, w9Sun, w9Sun.target);
	const w9Camera = cameraAt([0, 5, 0.01], [0, 0, 0]);
	for (let frame = 0; frame < 3; frame += 1) await context.draw(presenter, w9Scene, w9Camera);
	const w9Shadowed = mean(await context.draw(presenter, w9Scene, w9Camera), SIZE / 2, SIZE / 2);
	// Move the light: the floor under the pane is now lit, and the map is due.
	w9Sun.position.set(24, 8, 0);
	w9Sun.updateMatrixWorld(true);
	w9Sun.shadow.needsUpdate = true;
	let w9Requests = 0;
	presenter.setFrameRequester(() => {
		w9Requests += 1;
	});
	const w9First = mean(await context.draw(presenter, w9Scene, w9Camera), SIZE / 2, SIZE / 2);
	const w9FirstRequests = w9Requests;
	const w9Settled = mean(await context.draw(presenter, w9Scene, w9Camera), SIZE / 2, SIZE / 2);
	presenter.setFrameRequester(null);
	// The open control: hide the pane, refresh the map once, then read the same patch.
	w9Pane.visible = false;
	w9Sun.shadow.needsUpdate = true;
	const w9Open = mean(await context.draw(presenter, w9Scene, w9Camera), SIZE / 2, SIZE / 2);
	w9Scene.remove(w9Floor, w9Pane, w9Sun, w9Sun.target);

	// ------------------------------- a Stage snapshot draws the authored pane
	// The production host draws through the presentation owner: the facade calls
	// the presenter's ordinary draw, and the explicit snapshot purpose makes that
	// draw forward without resolving optics. The snapshot pose differs from the
	// live camera, so a live occurrence would sample the wrong pixel. The map is
	// due (a light move) before the fresh snapshot: its own full draw must refresh
	// it, not reuse the stale one.
	const snapScene = new Scene();
	snapScene.background = new Color(0x000000);
	const snapFloor = new Mesh(
		new PlaneGeometry(8, 8),
		new MeshStandardNodeMaterial({ color: 0x808080, roughness: 1, metalness: 0 }),
	);
	snapFloor.rotation.x = -Math.PI / 2;
	snapFloor.receiveShadow = true;
	const snapSun = new DirectionalLight(0xffffff, Math.PI);
	snapSun.position.set(0, 6, 0.001);
	snapSun.target.position.set(0, 0, 0);
	snapSun.castShadow = true;
	snapSun.shadow.mapSize.set(512, 512);
	snapSun.shadow.camera.left = -3;
	snapSun.shadow.camera.right = 3;
	snapSun.shadow.camera.top = 3;
	snapSun.shadow.camera.bottom = -3;
	snapSun.shadow.camera.near = 0.1;
	snapSun.shadow.camera.far = 20;
	snapSun.shadow.camera.updateProjectionMatrix();
	// The production Stage updates shadows on change, not every frame.
	snapSun.shadow.autoUpdate = false;
	snapSun.shadow.needsUpdate = true;
	const snapPane = new Mesh(new PlaneGeometry(1, 1), redPane.material);
	snapPane.rotation.x = -Math.PI / 2;
	snapPane.position.set(0, 1.5, 0);
	snapPane.castShadow = true;
	snapScene.add(snapFloor, snapPane, snapSun, snapSun.target);
	const snapCamera = cameraAt([0, 3, 3], [0, 0, 0]);
	// The live presenter admits the pane and refreshes the due map with the pane
	// visible. Follow exactly the frames the surface requests; this is the
	// production on-demand route, not a fixed warm-up.
	let snapRequests = 0;
	let snapFrames = 0;
	presenter.setFrameRequester(() => {
		snapRequests += 1;
	});
	do {
		snapRequests = 0;
		await context.draw(presenter, snapScene, snapCamera);
		snapFrames += 1;
	} while (snapRequests > 0 && snapFrames < 4);
	presenter.setFrameRequester(null);
	const snapLive = presenter.stats().optics;
	const snapshotCamera = cameraAt([2.4, 2.6, 3.2], [0, 0.35, 0]);
	const snapshotFloorAt = pixelOf(snapshotCamera, new Vector3(0, 0, 0));
	const snapshotPaneAt = pixelOf(snapshotCamera, new Vector3(0, 1.5, 0));
	// A pre-move snapshot at the snapshot pose: the authored pane on its shadow.
	const staleSnapshot = await context.snapshot(snapScene, snapshotCamera, presenter);
	const snapshotFloorStale = mean(
		staleSnapshot.pixels,
		snapshotFloorAt.x,
		snapshotFloorAt.y,
	);
	// Move the light: the origin is now lit along the new direction, and the map is
	// due. Only a snapshot that refreshes it can show the lit floor.
	snapSun.position.set(8, 6, 0);
	snapSun.updateMatrixWorld(true);
	snapSun.shadow.needsUpdate = true;
	let snapshotAuthored = false;
	const snapshot = await context.snapshot(snapScene, snapshotCamera, presenter, () => {
		snapshotAuthored = snapPane.material === redPane.material;
		return snapshotAuthored;
	});
	const snapshotFloor = mean(snapshot.pixels, snapshotFloorAt.x, snapshotFloorAt.y);
	const snapshotPane = mean(snapshot.pixels, snapshotPaneAt.x, snapshotPaneAt.y);
	// The snapshot purpose must leave the live binding and the live optical frame
	// where they were; the owner prepared for the presenting camera, not for the
	// snapshot pose.
	const snapLiveAfter = presenter.stats().optics;
	const snapPreserved = snapPane.material !== redPane.material;
	const snapRestored = await context.draw(presenter, snapScene, snapCamera);
	const restoredPaneAt = pixelOf(snapCamera, new Vector3(0, 1.5, 0));
	const snapshotPaneRestored = mean(snapRestored, restoredPaneAt.x, restoredPaneAt.y);
	snapScene.remove(snapFloor, snapPane, snapSun, snapSun.target);

	// ------------------- frustum eligibility follows the drawn clip convention
	// The side planes are shared, but the WebGPU [0, w] range and reversed depth
	// move the near and far planes. The helper must read the camera's declared
	// convention; a boundary sphere that only touches a plane stays eligible.
	const conventionCamera = (reversedDepth: boolean) => {
		const camera = new PerspectiveCamera(40, 1, 1, 10);
		camera.position.set(0, 0, 0);
		camera.lookAt(0, 0, -1);
		camera.coordinateSystem = context.renderer.coordinateSystem;
		(camera as unknown as { _reversedDepth: boolean })._reversedDepth = reversedDepth;
		camera.updateProjectionMatrix();
		camera.updateMatrixWorld(true);
		return camera;
	};
	const mirrorAt = (z: number) => {
		const mesh = new Mesh(new PlaneGeometry(0.16, 0.16), sharedMetal);
		mesh.position.z = z;
		return mesh;
	};
	const frustumScene = new Scene();
	const justInsideFar = mirrorAt(-9.4);
	const beyondFar = mirrorAt(-10.3);
	const justOutsideNear = mirrorAt(-0.4);
	const insideNear = mirrorAt(-1.8);
	frustumScene.add(justInsideFar, beyondFar, justOutsideNear, insideNear);
	const frustumOffscreen = (reversedDepth: boolean) => {
		const receivers = discoverOpticalReceivers(frustumScene, conventionCamera(reversedDepth));
		return {
			insideFar: receivers.offscreen.includes(`mirror-offscreen:${justInsideFar.uuid}`),
			outsideFar: receivers.offscreen.includes(`mirror-offscreen:${beyondFar.uuid}`),
			outsideNear: receivers.offscreen.includes(`mirror-offscreen:${justOutsideNear.uuid}`),
			insideNear: receivers.offscreen.includes(`mirror-offscreen:${insideNear.uuid}`),
		};
	};
	const frustumConvention = {
		standard: frustumOffscreen(false),
		reversed: frustumOffscreen(true),
	};
	const frustumGate =
		!frustumConvention.standard.insideFar &&
		frustumConvention.standard.outsideFar &&
		frustumConvention.standard.outsideNear &&
		!frustumConvention.standard.insideNear &&
		!frustumConvention.reversed.insideFar &&
		frustumConvention.reversed.outsideFar &&
		frustumConvention.reversed.outsideNear &&
		!frustumConvention.reversed.insideNear;
	frustumScene.remove(justInsideFar, beyondFar, justOutsideNear, insideNear);

	// ---------------------- off-screen receivers take no reflection slot (M1)
	// Two large panes behind the camera would sort first by area and consume the
	// reflection cap without drawing a pixel. Two small on-screen panes must keep
	// both slots. The same rule picks the largest mirror the camera can see.
	const offscreenScene = new Scene();
	offscreenScene.background = new Color(0x000000);
	const offscreenPane = (x: number, z: number, size: number) => {
		const mesh = new Mesh(new PlaneGeometry(size, size), sharedPane);
		mesh.position.set(x, 0, z);
		offscreenScene.add(mesh);
		return mesh;
	};
	const behindLeft = offscreenPane(-4, 20, 6);
	const behindRight = offscreenPane(4, 20, 6);
	const visibleLeft = offscreenPane(-1.2, 0, 0.8);
	const visibleRight = offscreenPane(1.2, 0, 0.8);
	const offscreenCamera = cameraAt([0, 0, 5], [0, 0, 0]);
	await context.draw(presenter, offscreenScene, offscreenCamera);
	const offscreenPanes = presenter.stats().optics;
	const offscreenPaneGate =
		offscreenPanes.offscreenPanes === 2 &&
		offscreenPanes.admittedPanes === 2 &&
		offscreenPanes.unsupported.every((reason) => !reason.startsWith('pane-reflection-cap:')) &&
		visibleLeft.material !== sharedPane &&
		visibleRight.material !== sharedPane &&
		behindLeft.material === sharedPane &&
		behindRight.material === sharedPane;
	const offscreenMirrorScene = new Scene();
	const offscreenLargeMirror = new Mesh(new PlaneGeometry(12, 12), sharedMetal);
	offscreenLargeMirror.position.set(0, 0, 20);
	const visibleSmallMirror = new Mesh(new PlaneGeometry(2, 2), sharedMetal);
	visibleSmallMirror.position.set(0, 0, -2);
	offscreenMirrorScene.add(offscreenLargeMirror, visibleSmallMirror, new AmbientLight(0xffffff, 2));
	await context.draw(presenter, offscreenMirrorScene, offscreenCamera);
	const offscreenMirrorStats = presenter.stats().optics;
	const offscreenMirrorGate =
		offscreenMirrorStats.offscreenMirror &&
		offscreenMirrorStats.mirror &&
		offscreenLargeMirror.material === sharedMetal &&
		visibleSmallMirror.material !== sharedMetal;
	offscreenMirrorScene.remove(offscreenLargeMirror, visibleSmallMirror);
	offscreenScene.remove(behindLeft, behindRight, visibleLeft, visibleRight);

	// -------------------- an orthographic camera keeps the authored fallback
	// The oblique near-plane clip needs a perspective projection. An orthographic
	// camera draws no optical pass and labels each qualified receiver instead of
	// showing the half-space behind the receiver as a silent wrong image.
	const orthoScene = new Scene();
	orthoScene.background = new Color(0x000000);
	const orthoPane = new Mesh(new PlaneGeometry(2, 2), sharedPane);
	const orthoMirror = new Mesh(new PlaneGeometry(4, 4), sharedMetal);
	orthoMirror.position.set(0, 0, -2);
	orthoScene.add(orthoPane, orthoMirror, new AmbientLight(0xffffff, 2));
	const orthoCamera = new OrthographicCamera(-2, 2, 2, -2, 0.1, 20);
	orthoCamera.position.set(0, 0, 5);
	orthoCamera.lookAt(0, 0, 0);
	orthoCamera.updateMatrixWorld(true);
	await context.draw(presenter, orthoScene, orthoCamera as unknown as PerspectiveCamera);
	const orthoStats = presenter.stats().optics;
	const orthoLabels = orthoStats.unsupported;
	const orthoFallback =
		orthoStats.admittedPanes === 0 &&
		orthoStats.fallbackPanes === 1 &&
		!orthoStats.mirror &&
		orthoStats.passes === 0 &&
		orthoStats.backgroundBytes === 0 &&
		orthoStats.reflectionBytes === 0 &&
		orthoPane.material === sharedPane &&
		orthoMirror.material === sharedMetal &&
		orthoLabels.includes(`pane-orthographic-clip:${orthoPane.uuid}`) &&
		orthoLabels.includes(`mirror-orthographic-clip:${orthoMirror.uuid}`);
	const orthoRecoveryFrame = await context.draw(
		presenter,
		orthoScene,
		cameraAt([0, 0, 5], [0, 0, 0]),
	);
	const orthoRecovered = presenter.stats().optics;
	const orthoRecovery =
		orthoRecovered.admittedPanes === 1 &&
		orthoRecovered.mirror &&
		orthoPane.material !== sharedPane &&
		orthoRecovered.unsupported.every((reason) => !reason.includes('orthographic-clip')) &&
		orthoRecoveryFrame.length === SIZE * SIZE * 4;
	orthoScene.remove(orthoPane, orthoMirror);

	// ------------------------------------------ an instanced pane is refused
	// One InstancedMesh has one transform per instance; the evaluated geometry
	// reads the mesh's own matrix. Two non-coplanar instances would otherwise be
	// reflected with one plane, so the occurrence is refused and labelled.
	const instancedPane = new InstancedMesh(new PlaneGeometry(2, 2), sharedPane, 2);
	instancedPane.setMatrixAt(0, new Matrix4());
	instancedPane.setMatrixAt(1, new Matrix4().makeRotationY(Math.PI / 2).setPosition(3, 0, 0));
	instancedPane.instanceMatrix.needsUpdate = true;
	refusalScene.add(instancedPane);
	await context.draw(presenter, refusalScene, refusalCamera);
	const instancedStats = presenter.stats().optics;
	const instancedReleased = instancedPane.material === sharedPane;
	refusalScene.remove(instancedPane);

	// --------------------------- cap and near clip settle before the hidden set
	// A qualified pane beyond the reflection cap falls back to opaque. That
	// fallback must also be opaque in the mirror's view: it is released before
	// any pass, so the mirror draws the authored lit sheet, never a hole.
	const capScene = new Scene();
	capScene.background = new Color(0x000000);
	const capMirror = new Mesh(new PlaneGeometry(10, 10), sharedMetal);
	capMirror.position.z = -2;
	capScene.add(capMirror, new AmbientLight(0xffffff, 3));
	const capPane = (x: number, size: number, material: typeof sharedPane) => {
		const mesh = new Mesh(new PlaneGeometry(size, size), material);
		mesh.rotation.x = -Math.PI / 2;
		mesh.position.set(x, -1.2, 0.5);
		capScene.add(mesh);
		return mesh;
	};
	const capWhiteA = capPane(-1.8, 1.4, sharedPane);
	const capWhiteB = capPane(1.8, 1.3, sharedPane);
	const capRed = capPane(0, 0.8, redPane.material);
	const capCamera = cameraAt([0, 0.4, 4], [0, -0.4, 0]);
	const countRed = (frame: Uint8Array) => {
		let count = 0;
		for (let i = 0; i < frame.length; i += 4)
			if (frame[i]! > 120 && frame[i + 1]! < 40) count += 1;
		return count;
	};
	const capFrame = await context.draw(presenter, capScene, capCamera);
	const capStats = presenter.stats().optics;
	const capMirrorTarget = presenter.sources().reflections[0] ?? null;
	const capMirrorPixels = capMirrorTarget
		? ((await context.read(capMirrorTarget)) as Uint16Array)
		: null;
	let capRedInMirror = 0;
	if (capMirrorPixels)
		for (let i = 0; i < capMirrorPixels.length; i += 4)
			if (context.half(capMirrorPixels[i]!) > 0.5 && context.half(capMirrorPixels[i + 1]!) < 0.15)
				capRedInMirror += 1;
	const capRedInPrimary = countRed(capFrame);
	const capReported = capStats.unsupported.includes(`pane-reflection-cap:${capRed.uuid}`);
	// The control: the same red pane refused for being bent instead of capped.
	capRed.geometry = benchGeometry();
	await context.draw(presenter, capScene, capCamera);
	const capControlTarget = presenter.sources().reflections[0] ?? null;
	const capControlPixels = capControlTarget
		? ((await context.read(capControlTarget)) as Uint16Array)
		: null;
	let controlRedInMirror = 0;
	if (capControlPixels)
		for (let i = 0; i < capControlPixels.length; i += 4)
			if (
				context.half(capControlPixels[i]!) > 0.5 &&
				context.half(capControlPixels[i + 1]!) < 0.15
			)
				controlRedInMirror += 1;
	capScene.remove(capWhiteA, capWhiteB, capRed);

	// ------------------------------- a pane in front of the dominant mirror
	// The background resolve keeps the mirror: the pane transmits the mirror's
	// resolved image, not the world behind the mirror.
	const mirrorPaneScene = new Scene();
	mirrorPaneScene.background = new Color(0x000000);
	const paneMirror = new Mesh(new PlaneGeometry(8, 8), sharedMetal);
	paneMirror.position.z = -2;
	const behindCamera = card('#ff2000', 8, 8);
	behindCamera.position.z = 7;
	const behindMirror = card('#00ff20', 8, 8);
	behindMirror.position.z = -3;
	mirrorPaneScene.add(paneMirror, behindCamera, behindMirror);
	const mirrorPaneCamera = cameraAt([0, 0, 4], [0, 0, 0]);
	const mirrorOpen = mean(
		await context.draw(presenter, mirrorPaneScene, mirrorPaneCamera),
		SIZE / 2,
		SIZE / 2,
	);
	const frontPane = new Mesh(new PlaneGeometry(2, 2), sharedPane);
	mirrorPaneScene.add(frontPane);
	const mirrorThrough = mean(
		await context.draw(presenter, mirrorPaneScene, mirrorPaneCamera),
		SIZE / 2,
		SIZE / 2,
	);
	const mirrorThroughStats = presenter.stats().optics;
	mirrorPaneScene.remove(frontPane, paneMirror, behindCamera, behindMirror);

	// ------------------------------ an admitted pane seen from its back face
	// A zero-thickness sheet has no outside: the back face is the same sheet.
	const backScene = new Scene();
	backScene.background = new Color(0x000000);
	const backCard = card('#00ffff', 6, 6);
	backCard.position.z = 3;
	backScene.add(backCard);
	const backCamera = cameraAt([0, 0, -4], [0, 0, 0]);
	const backOpen = mean(await context.draw(presenter, backScene, backCamera), SIZE / 2, SIZE / 2);
	const backPane = new Mesh(new PlaneGeometry(3, 3), redPane.material);
	backScene.add(backPane);
	const backThrough = mean(await context.draw(presenter, backScene, backCamera), SIZE / 2, SIZE / 2);
	const backStats = presenter.stats().optics;
	backScene.remove(backPane, backCard);

	// -------------------------- a capture draws the authored world, not a bind
	// A capture camera has its own screen coordinates, so a bound occurrence
	// samples the wrong place. Bound panes are hidden for the capture unit; the
	// capture then shows the same world the presented frame transmits.
	const captureScene = new Scene();
	captureScene.background = new Color(0x000000);
	const captureRed = card('#ff2000', 1, 1);
	captureRed.position.set(-1.5, 0, -2);
	const captureGreen = card('#00ff20', 1, 1);
	captureGreen.position.set(1.5, 0, -2);
	const capturePane = new Mesh(new PlaneGeometry(6, 6), sharedPane);
	captureScene.add(captureRed, captureGreen, capturePane);
	const capturePrimary = cameraAt([0, 0, 4], [0, 0, 0], 50);
	const captureFace = cameraAt([0, 0, 4], [0, 0, 0], 90);
	await context.draw(presenter, captureScene, capturePrimary);
	const boundBeforeCapture = presenter.sources().panes.length;
	const restoreCapture = beginCaptureScene(captureScene, []);
	let captured: Uint8Array;
	try {
		captured = await context.raw(captureScene, captureFace);
	} finally {
		restoreCapture();
	}
	captureScene.remove(capturePane);
	const captureReference = await context.draw(presenter, captureScene, captureFace);
	const redAt = pixelOf(captureFace, captureRed.position);
	const greenAt = pixelOf(captureFace, captureGreen.position);
	const capturedRed = mean(captured, redAt.x, redAt.y);
	const capturedGreen = mean(captured, greenAt.x, greenAt.y);
	const referenceRed = mean(captureReference, redAt.x, redAt.y);
	const referenceGreen = mean(captureReference, greenAt.x, greenAt.y);
	captureScene.remove(captureRed, captureGreen);

	// ---------------------------------------- one tint authority on the mirror
	// The clone adds plain reflected radiance; the physical model applies F0 once.
	const tintScene = new Scene();
	tintScene.background = new Color(0x000000);
	const tintMirror = new Mesh(new PlaneGeometry(8, 8), goldMetal.material);
	tintMirror.position.z = -2;
	const tintCard = card('#ffffff', 12, 12);
	tintCard.position.z = 7;
	tintScene.add(tintMirror, tintCard);
	const tintCamera = cameraAt([0, 0, 4], [0, 0, 0]);
	const tintPixel = mean(await context.draw(presenter, tintScene, tintCamera), SIZE / 2, SIZE / 2);
	const tintMirrorBound = presenter.stats().optics.mirror;
	tintScene.remove(tintMirror, tintCard);
	const goldF0 = [1, 0.578, 0.117];

	// The final rendered receiver: the pane must multiply the combined
	// background once, not twice and not zero times.
	const compScene = new Scene();
	compScene.background = new Color(0x000000);
	const compCamera = cameraAt([0, 0, 5], [0, 0, 0]);
	const compReceiver = new Mesh(
		new PlaneGeometry(2, 2),
		new MeshBasicMaterial({ color: '#808080', side: DoubleSide }),
	);
	compReceiver.position.z = -2;
	const compPane = new Mesh(new PlaneGeometry(4, 4), sharedPane);
	compScene.add(compReceiver, compPane);
	const throughPane = await context.draw(presenter, compScene, compCamera);
	compScene.remove(compPane);
	const withoutPane = await context.draw(presenter, compScene, compCamera);
	const ratio = (frame: Uint8Array) => {
		const pixel = mean(frame, SIZE / 2, SIZE / 2);
		return pixel[0]! + pixel[1]! + pixel[2]!;
	};
	const paneRatio = ratio(throughPane) / ratio(withoutPane);

	// The authoring lease is held by the fixture, not the stage; release after
	// both presenters so no material is disposed under a live binding.
	presenter.dispose();
	paneA.release();
	paneB.release();
	metalA.release();
	metalB.release();
	goldMetal.release();
	altPane.release();
	redPane.release();
	store.dispose();

	const gates = {
		sharedPaneRecipe: sharedRecipes,
		distinctPaneBindings: panesDistinct,
		markerOnFirstPane: leftPixel[0]! > 10 && leftPixel[0]! < 60,
		dominantMirrorFirst: firstMirror.large && firstMirror.small && firstMirror.stats,
		dominantMirrorReflection: redInReflection > 100,
		dominantMirrorSwap: secondMirror.large && secondMirror.small && secondMirror.stats,
		// A refused pane draws the authored lit surface. In an unlit scene that is
		// black, never a self-luminous flat colour.
		nonplanarFallback:
			bentStats.fallbackPanes === 1 &&
			bentStats.unsupported.some((reason) => reason.startsWith('pane-nonplanar:')) &&
			Math.max(...bentCentre) <= 2,
		fallbackShadowSide: (sharedPane as MeshStandardMaterial).shadowSide === DoubleSide,
		nonplanarCapture:
			bentSurface?.kind === 'unsupported' && bentSurface.reason === 'pane-nonplanar',
		thickFallback:
			slabStats.fallbackPanes === 1 &&
			slabStats.unsupported.some((reason) => reason.startsWith('pane-thick:')),
		overlapFallback:
			overlapStats.fallbackPanes === 2 &&
			overlapStats.unsupported.filter((reason) => reason.startsWith('pane-overlapping:')).length === 2,
		overlapCapture:
			overlapSurfaces.length > 0 && overlapSurfaces.every((reason) => reason === 'pane-overlapping'),
		instancedRefused:
			instancedStats.admittedPanes === 0 &&
			instancedStats.unsupported.filter((reason) => reason.startsWith('pane-instanced:')).length === 1 &&
			instancedReleased,
		frustumConvention: frustumGate,
		offscreenPanesSkipped: offscreenPaneGate,
		offscreenMirrorSkipped: offscreenMirrorGate,
		orthographicFallback: orthoFallback,
		orthographicRecovery: orthoRecovery,
		stageSnapshotAuthored:
			snapshot.inspected && snapshotAuthored && snapshotPane[0]! > 40 && snapshotPane[1]! < 80,
		stageSnapshotProductionRoute:
			staleSnapshot.snapshotDraws === 1 &&
			snapshot.snapshotDraws === 2 &&
			snapPreserved &&
			snapLiveAfter.passes === snapLive.passes &&
			snapFrames <= 3,
		stageSnapshotFreshShadow: snapshotFloorStale[0]! < 30 && snapshotFloor[0]! > 20,
		stageSnapshotLiveBinding:
			snapLive.admittedPanes === 1 &&
			snapLiveAfter.admittedPanes === 1 &&
			snapshotPaneRestored[0]! > 0,
		w9FollowUp: w9FirstRequests >= 1 && w9First[0]! < 3,
		// The follow-up frame must move the pane off the stale map without
		// exceeding the open control; the 8-bit patch makes a transmission ratio
		// a weaker assertion than this difference.
		w9SettledOnFreshMap: w9Settled[0]! > w9First[0]! + 8 && w9Settled[0]! <= w9Open[0]!,
		inkExcluded: inkPixels !== null && inkInReflection === 0 && worldInReflection > 50,
		stackViewRefusal: stackRefused.fallbackPanes === 2 && stackReasons.length === 2,
		stackViewRecovery: stackRecovered.admittedPanes === 2 && stackRecovered.fallbackPanes === 0,
		mirrorRefusedPane: redInMirror > 100 && redShadow,
		rasterAdmissionOnDemand:
			sunStats.admittedPanes === 1 &&
			sunFrames <= 3 &&
			sunRequests === 0 &&
			sunSettled[0]! < 3,
		rasterDirectShadowed:
			sunStats.admittedPanes === 1 && sunOpen[0]! > 40 && sunThrough[0]! < 3,
		rasterDirectControl: sunOpaque[0]! < 3,
		rasterDirectLabelled: rasterLabels.length === 1,
		refusalReleasesBinding: transitionReleased,
		overlapRefusalReleases: stackReleased && stackRebound,
		capFallbackPrimary: capReported && capRedInPrimary > 20,
		capFallbackMirror: capStats.admittedPanes === 2 && capRedInMirror > 20,
		capFallbackControl: controlRedInMirror > 20,
		mirrorBehindPane:
			mirrorThroughStats.admittedPanes === 1 &&
			mirrorOpen[0]! > 150 &&
			mirrorThrough[0]! > mirrorOpen[0]! * 0.85 &&
			mirrorThrough[1]! < mirrorThrough[0]! * 0.1,
		backFace:
			backStats.admittedPanes === 1 &&
			backThrough[0]! < 30 &&
			backThrough[1]! < backOpen[1]! * 0.3,
		captureQuiet:
			boundBeforeCapture === 1 &&
			capturedRed[0]! > 100 &&
			capturedRed[1]! < 40 &&
			capturedGreen[1]! > 100 &&
			Math.abs(capturedRed[0]! - referenceRed[0]!) < 40 &&
			Math.abs(capturedGreen[1]! - referenceGreen[1]!) < 40,
		mirrorTintOnce:
			tintMirrorBound &&
			tintPixel[0]! > 240 &&
			Math.abs(tintPixel[1]! - goldF0[1]! * 255) < 25 &&
			Math.abs(tintPixel[2]! - goldF0[2]! * 255) < 20,
		materialReplacement: replaced,
		materialRestoration: replacedBack,
		fallbackTransition:
			transitionRefused.fallbackPanes === 1 &&
			transitionRefused.unsupported.some((reason) => reason.startsWith('pane-nonplanar:')),
		fallbackRecovery: recovered[0]! > 10 && recovered[0]! < 60 && recoveredAdmitted === 2,
		boundedTransition: transitionRefused.reflectionBytes === SIZE * SIZE * 8,
		d1InstalledSingle:
			installedSingle.direct !== null &&
			Math.abs(installedSingle.direct - 12 / 13) < 1e-4 &&
			installedSingle.uncertain === 0,
		d1InstalledDouble:
			installedDouble.direct !== null &&
			Math.abs(installedDouble.direct - (12 / 13) ** 2) < 1e-4 &&
			installedDouble.uncertain === 0,
		d1InstalledRefused: (installedRefused.uncertain ?? 0) > 0 && installedRefused.direct === 0,
		d1DisplayOnce:
			displaySingle.value !== null &&
			Math.abs(displaySingle.value / (Math.PI * 10) - 12 / 13) < 0.02,
		d1DisplayStacked:
			displayDouble.value !== null &&
			displaySingle.value !== null &&
			displayDouble.value < displaySingle.value * 0.95,
		d1DisplayRefused:
			displayRefused.value !== null &&
			displaySingle.value !== null &&
			displayRefused.value < displaySingle.value * 0.5 &&
			displayRefused.uncertain > 0,
		finalPaneComposition: Math.abs(paneRatio - 12 / 13) < 0.03,
		clipExcludesBehind: clipPixels !== null && greenInReflection === 0,
		clipKeepsBackground: greenInBackground > 100,
		removalReleases: live.admittedPanes === 2 && afterRemove.admittedPanes === 1 && empty.admittedPanes === 0,
		removalBytes:
			afterRemove.reflectionBytes < live.reflectionBytes &&
			empty.reflectionBytes === 0 &&
			empty.backgroundBytes === 0,
		reinsertion: reinserted[0]! > 10 && reinserted[0]! < 60 && reinsertedAdmitted === 2,
		independentDisposal:
			independent.bDisposed && independent.aAlive && independent.aAdmitted === 2,
		d1Single: single.value !== null && Math.abs(single.value - 12 / 13) < 1e-6 && single.uncertain === 0,
		d1Double:
			double.value !== null && Math.abs(double.value - (12 / 13) ** 2) < 1e-6 && double.uncertain === 0,
		d1Refused: refused.uncertain === 1 && refused.value === 0,
		d1TerminalOnce:
			single.terminal === 'surface' &&
			single.segmentTransmission === 0 &&
			double.segmentTransmission === 0,
	};

	return {
		gates,
		detail: {
			sharedRecipes,
			leftExpected,
			leftPixel,
			panes: firstSources.panes.length,
			reflectionBytes: {
				live: live.reflectionBytes,
				afterRemove: afterRemove.reflectionBytes,
				empty: empty.reflectionBytes,
				background: empty.backgroundBytes,
			},
			inkInReflection,
			worldInReflection,
			redInMirror,
			redShadow,
			stack: { refused: stackRefused.unsupported, recovered: stackRecovered.admittedPanes },
			reinsertAdmitted: reinsertedAdmitted,
			recoveredAdmitted,
			transitionAdmitted: transitionRefused.admittedPanes,
			transitionFallback: transitionRefused.fallbackPanes,
			material: { replaced, replacedBack },
			transition: {
				unsupported: transitionRefused.unsupported,
				bytes: transitionRefused.reflectionBytes,
				recovered,
			},
			installed: {
				single: installedSingle,
				double: installedDouble,
				refused: installedRefused,
			},
			display: {
				single: displaySingle,
				double: displayDouble,
				refused: displayRefused,
			},
			paneRatio,
			panePixels: {
				through: mean(throughPane, SIZE / 2, SIZE / 2),
				clear: mean(withoutPane, SIZE / 2, SIZE / 2),
			},
			raster: {
				open: sunOpen,
				through: sunThrough,
				opaque: sunOpaque,
				shadowMap: shadowMapState,
				labels: rasterLabels,
				admitted: sunStats.admittedPanes,
				admission: {
					frames: sunFrames,
					pendingRequests: sunRequests,
					values: sunValues,
				},
			},
			cap: {
				reported: capReported,
				redInPrimary: capRedInPrimary,
				redInMirror: capRedInMirror,
				controlRedInMirror,
				admitted: capStats.admittedPanes,
			},
			mirrorThrough: { open: mirrorOpen, through: mirrorThrough },
			back: { open: backOpen, through: backThrough },
			capture: {
				boundBeforeCapture,
				capturedRed,
				capturedGreen,
				referenceRed,
				referenceGreen,
			},
			tint: { pixel: tintPixel, expected: goldF0.map((value) => value * 255) },
			fallback: {
				nonplanar: bentStats.unsupported,
				thick: slabStats.unsupported,
				overlap: overlapStats.unsupported,
				centre: bentCentre,
			},
			instanced: {
				admitted: instancedStats.admittedPanes,
				unsupported: instancedStats.unsupported,
			},
			w9: {
				shadowed: w9Shadowed,
				first: w9First,
				settled: w9Settled,
				open: w9Open,
				requests: w9FirstRequests,
			},
			frustum: frustumConvention,
			offscreen: {
				panes: offscreenPanes.offscreenPanes,
				admitted: offscreenPanes.admittedPanes,
				mirror: {
					offscreen: offscreenMirrorStats.offscreenMirror,
					bound: offscreenMirrorStats.mirror,
				},
			},
			orthographic: {
				unsupported: orthoLabels,
				admitted: orthoStats.admittedPanes,
				passes: orthoStats.passes,
				recovered: orthoRecovered.admittedPanes,
			},
			snapshot: {
				authored: snapshotAuthored,
				mode: 'presenter-drawSnapshot',
				draws: snapshot.snapshotDraws,
				live: snapLive.admittedPanes,
				after: snapLiveAfter.admittedPanes,
				preserved: snapPreserved,
				liveFrames: snapFrames,
				pane: snapshotPane,
				restoredPane: snapshotPaneRestored,
				floor: { stale: snapshotFloorStale, fresh: snapshotFloor },
				poses: {
					live: snapCamera.position.toArray(),
					snapshot: snapshotCamera.position.toArray(),
				},
			},
			greenInReflection,
			greenInBackground,
			independent,
			d1: { single, double, refused },
			store: store.stats(),
		},
	};
}
