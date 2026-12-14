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
	BufferGeometry,
	Color,
	DoubleSide,
	Float32BufferAttribute,
	Mesh,
	MeshBasicMaterial,
	MeshLambertMaterial,
	PerspectiveCamera,
	PlaneGeometry,
	Quaternion,
	Scene,
	Vector3,
	type Camera,
	type Object3D,
	type RenderTarget,
} from 'three';
import type { WebGPURenderer } from 'three/webgpu';
import {
	createFramePresenter,
	type FramePresenter,
} from '../../../src/lib/render/presentation/frame-presenter';
import { createMaterialStore } from '../../../src/lib/render/resources/material-store';
import type { MaterialDescriptor } from '../../../src/lib/render/resources/material-descriptor';
import { reflectCamera } from '../../../src/lib/render/optical/mirror-geometry';
import { createOpticalCapture } from '../../../src/lib/render/optics/capture';
import { OpticalScene } from '../../../src/lib/render/optics/scene';
import { queryOpticalScene } from '../../../src/lib/render/optics/query';
import { castShadow, emptyShadow } from '../../../src/lib/render/diffuse/sources';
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
	half(bits: number): number;
};

type FixtureResult = {
	readonly gates: Readonly<Record<string, boolean>>;
	readonly detail: Readonly<Record<string, unknown>>;
};

function cameraAt(position: [number, number, number], lookAt: [number, number, number]) {
	const camera = new PerspectiveCamera(50, 1, 0.1, 20);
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
	// The mirror sees the pane's front, not its single-sided back.
	redRefused.rotation.y = Math.PI;
	redRefused.castShadow = true;
	mirrorRedScene.add(mirrorRedTarget, redRefused);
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
	const stackBack = new Mesh(new PlaneGeometry(1.5, 1.5), sharedPane);
	stackBack.position.set(0, 0, -1);
	stackScene.add(stackFront, stackBack);
	await context.draw(presenter, stackScene, refusalCamera);
	const stackRefused = presenter.stats().optics;
	const stackReasons = stackRefused.unsupported.filter((reason) =>
		reason.startsWith('pane-overlapping-view:'),
	);
	stackBack.position.x = 4.5;
	stackBack.updateMatrixWorld(true);
	await context.draw(presenter, stackScene, refusalCamera);
	const stackRecovered = presenter.stats().optics;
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
	paneLeft.geometry = benchGeometry();
	await context.draw(presenter, scene, camera);
	const transitionRefused = presenter.stats().optics;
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
		const row = emptyShadow(1);
		const work: CastWork = { rays: 0, triangles: 0, uncertain: 0 };
		castShadow(
			optical,
			{ kind: 'distant', key: 'd', direction: [0, 0, 1], irradiance: [1, 1, 1] },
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
		nonplanarFallback:
			bentStats.fallbackPanes === 1 &&
			bentStats.unsupported.some((reason) => reason.startsWith('pane-nonplanar:')) &&
			bentCentre.every((channel) => channel > 200),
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
		inkExcluded: inkPixels !== null && inkInReflection === 0 && worldInReflection > 50,
		stackViewRefusal: stackRefused.fallbackPanes === 2 && stackReasons.length === 2,
		stackViewRecovery: stackRecovered.admittedPanes === 2 && stackRecovered.fallbackPanes === 0,
		mirrorRefusedPane: redInMirror > 100 && redShadow,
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
			fallback: {
				nonplanar: bentStats.unsupported,
				thick: slabStats.unsupported,
				overlap: overlapStats.unsupported,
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
			greenInReflection,
			greenInBackground,
			independent,
			d1: { single, double, refused },
			store: store.stats(),
		},
	};
}
