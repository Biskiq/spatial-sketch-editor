/**
 * LF3 numerical qualification.
 *
 * The page drives the product owner (`provideWorldReflections`), the real
 * six-face capture, MaterialStore and the inspection transfer. The probes are
 * independent readings of the installed product:
 *
 * - the six captured faces, read back as scene-linear floats;
 * - two translated camera poses, with the shader's projected exit compared with
 *   `localReflectionExit` and its raw reflected direction;
 * - a controlled chart for metal contrast, matte/Artwork ΔE00, dielectric lobe
 *   accounting and moving normal/roughness maps;
 * - emissive feedback, a lifted physical caster, and LF2 response independence;
 * - receiver, Room and fallback boundaries, cancellation and final disposal.
 */
import {
	Box3,
	BoxGeometry,
	Color,
	DataTexture,
	DirectionalLight,
	DoubleSide,
	Group,
	Mesh,
	Material,
	HalfFloatType,
	UnsignedByteType,
	MeshBasicMaterial,
	Quaternion,
	MeshStandardMaterial,
	PerspectiveCamera,
	PCFShadowMap,
	PlaneGeometry,
	Scene,
	RepeatWrapping,
	SRGBColorSpace,
	Vector3,
	type Object3D,
	type Texture,
} from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { CubeRenderTarget, WebGPURenderer } from 'three/webgpu';
import { captureCamera } from '$lib/render/resources/local-reflection-capture-basis';
import { renderInspectionFrame } from '$lib/render/materials/inspection';
import { createInspectionReflections } from '$lib/render/materials/inspection-reflections';
import { modelReflection } from '$lib/render/scene-item-bounds';
import type { SceneModelItem } from '$lib/render/resources/scene-render-item';
import {
	createMaterialStore,
	type MaterialLease,
	type MaterialStore,
} from '$lib/render/resources/material-store';
import type { MaterialDescriptor } from '$lib/render/resources/material-descriptor';
import {
	localReflectionExit,
	qualifiedLocalRooms,
	type LocalBounds3,
	type LocalReflectionBox,
} from '$lib/render/reflection/local-reflection-geometry';
import { localReflectionLiveProducts } from '$lib/render/resources/local-reflection-capture';
import type { provideWorldReflections } from '$lib/render/world-reflection-context.svelte';
import type { ReflectionBinding } from '$lib/render/resources/reflection-store';
import type { DisplayResponse } from '$lib/render/presentation/reproduction';
import { withSecondRoom, type QualificationFixture } from './qualification-fixture';

type Stage = ReturnType<typeof provideWorldReflections>;

async function loadFixtureModel(path: string) {
	const loader = new GLTFLoader();
	loader.setMeshoptDecoder(MeshoptDecoder);
	return loader.loadAsync(path);
}
type Control = {
	setEnabled(enabled: boolean): void;
	setProjectionEnabled(enabled: boolean): void;
	settled(): Promise<void>;
	state(): LocalState;
	faces(): Promise<FaceReport | null>;
	facePixels(face: number): Promise<number[] | null>;
	disposeLocal(): Promise<void>;
};
type LocalState = {
	store: {
		builds: number;
		failures: number;
		ready: number;
		peakReady: number;
		staleResults: number;
		superseded: number;
	};
	local: {
		captures: number;
		faces: number;
		filterRuns: number;
		filterMs: number;
		cancelledFaces: number;
		staleCaptures: number;
		installs: number;
		peakLiveBytes: number;
		liveBytes: number;
		liveTargets: number;
		pendingRetirements: number;
		lastOriginChoice: string | null;
		lastFar: number | null;
		resources: {
			activeBytes: number;
			stagingBytes: number;
			pooledBytes: number;
			pendingRetirementBytes: number;
			scratchBytes: number;
			activeTargets: number;
			stagingTargets: number;
			pooledTargets: number;
			pendingRetirementTargets: number;
			scratchTargets: number;
			totalBytes: number;
			totalTargets: number;
			peakTotalBytes: number;
			peakTotalTargets: number;
			peakStagingTargets: number;
		};

	};
	phase: 'none' | 'fallback' | 'local';
	key: string | null;
	originChoice: string | null;
	roomId: string | null;
	globalLiveProducts: number;
	roots: { role: string; name: string; tagged: number }[];
};
type FaceReport = {
	size: number;
	backend: 'webgpu' | 'webgl2';
	contentKey: string;
	origin?: readonly [number, number, number];
	box?: LocalReflectionBox;
	perFace: {
		max: number;
		mean: number;
		meanRgb: [number, number, number];
		finite: boolean;
	}[];
};
type Frame = { width: number; height: number; pixels: Uint8Array; png: string };

const COLORS = {
	px: '#e01818',
	nx: '#18d018',
	py: '#2038d8',
	ny: '#6e6e6e',
	pz: '#d0a018',
	nz: '#1890d0',
} as const;
const PATCH_COLOR = {
	px: [0.878, 0.094, 0.094],
	nx: [0.094, 0.816, 0.094],
	py: [0.125, 0.22, 0.85],
	ny: [0.38, 0.38, 0.38],
	pz: [0.816, 0.627, 0.094],
	nz: [0.094, 0.565, 0.816],
} as const;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function png(frame: { width: number; height: number; pixels: ArrayLike<number> }): string {
	const canvas = document.createElement('canvas');
	canvas.width = frame.width;
	canvas.height = frame.height;
	const context = canvas.getContext('2d');
	if (context === null) throw new Error('no 2d context');
	context.putImageData(new ImageData(new Uint8ClampedArray(frame.pixels), frame.width, frame.height), 0, 0);
	return canvas.toDataURL('image/png').split(',')[1]!;
}
function boundsOf(mesh: Mesh): LocalBounds3 {
	const box = new Box3().setFromObject(mesh);
	return { min: [box.min.x, box.min.y, box.min.z], max: [box.max.x, box.max.y, box.max.z] };
}
function meshPoint(mesh: Mesh): [number, number, number] {
	const point = new Vector3();
	mesh.getWorldPosition(point);
	return [point.x, point.y, point.z];
}
function nearestPatch(rgb: readonly number[]): keyof typeof PATCH_COLOR {
	let best: keyof typeof PATCH_COLOR = 'nz';
	let distance = Infinity;
	for (const [key, value] of Object.entries(PATCH_COLOR) as [keyof typeof PATCH_COLOR, readonly number[]][]) {
		const next = (rgb[0]! - value[0]!) ** 2 + (rgb[1]! - value[1]!) ** 2 + (rgb[2]! - value[2]!) ** 2;
		if (next < distance) { distance = next; best = key; }
	}
	return best;
}
function luma(pixel: readonly number[]): number {
	return 0.2126 * pixel[0]! + 0.7152 * pixel[1]! + 0.0722 * pixel[2]!;
}
function srgbToLinear(value: number): number {
	return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}
function lab(rgb: readonly number[]): [number, number, number] {
	const r = srgbToLinear(rgb[0]!);
	const g = srgbToLinear(rgb[1]!);
	const b = srgbToLinear(rgb[2]!);
	const x = (0.4124564 * r + 0.3575761 * g + 0.1804375 * b) / 0.95047;
	const y = 0.2126729 * r + 0.7151522 * g + 0.072175 * b;
	const z = (0.0193339 * r + 0.119192 * g + 0.9503041 * b) / 1.08883;
	const f = (value: number) =>
		value > (6 / 29) ** 3 ? Math.cbrt(value) : value / (3 * (6 / 29) ** 2) + 4 / 29;
	return [116 * f(y) - 16, 500 * (f(x) - f(y)), 200 * (f(y) - f(z))];
}
/** Sharma/Wu/Dalal CIEDE2000 for the matched-patch oracle. */
function deltaE00(leftRgb: readonly number[], rightRgb: readonly number[]): number {
	const [l1, a1, b1] = lab(leftRgb);
	const [l2, a2, b2] = lab(rightRgb);
	const c1 = Math.hypot(a1, b1);
	const c2 = Math.hypot(a2, b2);
	const cBar = (c1 + c2) / 2;
	const g = 0.5 * (1 - Math.sqrt(cBar ** 7 / (cBar ** 7 + 25 ** 7)));
	const a1p = (1 + g) * a1;
	const a2p = (1 + g) * a2;
	const c1p = Math.hypot(a1p, b1);
	const c2p = Math.hypot(a2p, b2);
	const hue = (a: number, b: number) => (a === 0 && b === 0 ? 0 : (Math.atan2(b, a) * 180 / Math.PI + 360) % 360);
	const h1p = hue(a1p, b1);
	const h2p = hue(a2p, b2);
	let deltahp = c1p * c2p === 0 ? 0 : h2p - h1p;
	if (deltahp > 180) deltahp -= 360;
	else if (deltahp < -180) deltahp += 360;
	const deltaHp = 2 * Math.sqrt(c1p * c2p) * Math.sin((deltahp * Math.PI) / 360);
	const lBar = (l1 + l2) / 2;
	const cBarp = (c1p + c2p) / 2;
	let hBarp = h1p + h2p;
	if (c1p * c2p !== 0) {
		if (Math.abs(h1p - h2p) <= 180) hBarp = (h1p + h2p) / 2;
		else if (h1p + h2p < 360) hBarp = (h1p + h2p + 360) / 2;
		else hBarp = (h1p + h2p - 360) / 2;
	}
	const t = 1 - 0.17 * Math.cos(((hBarp - 30) * Math.PI) / 180) +
		0.24 * Math.cos(((2 * hBarp) * Math.PI) / 180) +
		0.32 * Math.cos(((3 * hBarp + 6) * Math.PI) / 180) -
		0.2 * Math.cos(((4 * hBarp - 63) * Math.PI) / 180);
	const theta = 30 * Math.exp(-(((hBarp - 275) / 25) ** 2));
	const rc = 2 * Math.sqrt(cBarp ** 7 / (cBarp ** 7 + 25 ** 7));
	const sl = 1 + (0.015 * (lBar - 50) ** 2) / Math.sqrt(20 + (lBar - 50) ** 2);
	const sc = 1 + 0.045 * cBarp;
	const sh = 1 + 0.015 * cBarp * t;
	const rt = -Math.sin((2 * theta * Math.PI) / 180) * rc;
	const lTerm = (l2 - l1) / sl;
	const cTerm = (c2p - c1p) / sc;
	const hTerm = deltaHp / sh;
	return Math.sqrt(lTerm ** 2 + cTerm ** 2 + hTerm ** 2 + rt * cTerm * hTerm);
}
function sample(frame: Frame, [x, y]: readonly [number, number], radius = 2): number[] {
	let r = 0, g = 0, b = 0, count = 0;
	for (let row = y - radius; row <= y + radius; row += 1) {
		for (let column = x - radius; column <= x + radius; column += 1) {
			if (column < 0 || row < 0 || column >= frame.width || row >= frame.height) continue;
			const offset = (row * frame.width + column) * 4;
			r += frame.pixels[offset]!;
			g += frame.pixels[offset + 1]!;
			b += frame.pixels[offset + 2]!;
			count += 1;
		}
	}
	return [r / count / 255, g / count / 255, b / count / 255];
}
function projected(camera: PerspectiveCamera, point: Vector3, width: number, height: number): [number, number] {
	const next = point.clone().project(camera);
	return [(next.x + 1) * width * 0.5 - 0.5, (1 - next.y) * height * 0.5 - 0.5];
}
function faceOfExit(box: LocalReflectionBox, exit: { readonly exit: readonly [number, number, number] }): keyof typeof PATCH_COLOR {
	const local = [exit.exit[0] - box.center[0], exit.exit[1] - box.center[1], exit.exit[2] - box.center[2]];
	const scaled = [Math.abs(local[0]!) / box.halfExtents[0], Math.abs(local[1]!) / box.halfExtents[1], Math.abs(local[2]!) / box.halfExtents[2]];
	const axis = scaled.indexOf(Math.max(...scaled));
	const positive = local[axis]! >= 0;
	if (axis === 0) return positive ? 'px' : 'nx';
	if (axis === 1) return positive ? 'py' : 'ny';
	return positive ? 'pz' : 'nz';
}
function faceOfDirection(direction: readonly [number, number, number]): keyof typeof PATCH_COLOR {
	const magnitudes = direction.map(Math.abs);
	const axis = magnitudes.indexOf(Math.max(...magnitudes));
	const positive = direction[axis]! >= 0;
	if (axis === 0) return positive ? 'px' : 'nx';
	if (axis === 1) return positive ? 'py' : 'ny';
	return positive ? 'pz' : 'nz';
}

export function createQualification(input: {
	readonly renderer: WebGPURenderer;
	readonly backend: 'webgpu' | 'webgl2';
	readonly scene: Scene;
	readonly stage: Stage;
	readonly fixture: QualificationFixture;
	readonly generation?: number;
	readonly rendererId?: number;
}) {
	const { renderer, backend, scene, stage, fixture, generation = 0, rendererId = 0 } = input;
	const installedControl = (window as Window & { __biskiqLocalReflectionControl?: Control })
		.__biskiqLocalReflectionControl;
	if (installedControl === undefined) throw new Error('LF3 DEV control is not installed');
	const control: Control = installedControl;
	const materials: MaterialStore = createMaterialStore();
	const root = new Group();
	root.name = 'LF3Qualification';
	const shell = new Group();
	shell.name = 'LF3QualificationShell';
	const contentRoot = new Group();
	contentRoot.name = 'LF3QualificationContent';
	const chart = new Group();
	chart.name = 'LF3QualificationChart';
	const mirrorGroup = new Group();
	mirrorGroup.name = 'LF3QualificationMirror';
	root.add(shell, contentRoot, chart, mirrorGroup);
	scene.add(root);
	const leases = new Map<string, MaterialLease>();
	const descriptors = new Map<string, { descriptor: MaterialDescriptor; maps?: Record<string, Texture>; mesh: Mesh }>();
	let box: LocalReflectionBox | null = null;
	let mirror: Mesh | null = null;
	let caster: Mesh | null = null;
	let marker: Mesh | null = null;
	let liftedPanel: Mesh | null = null;
	let lateArrival: Object3D | null = null;
	let emissive: MeshStandardMaterial | null = null;
	let sun: DirectionalLight | null = null;
	let emissiveCard: Mesh | null = null;
	let chartCamera: PerspectiveCamera | null = null;
	let viewA: PerspectiveCamera | null = null;
	let viewB: PerspectiveCamera | null = null;
	let disposeShellRegistration: (() => void) | null = null;
	let disposeContentRegistration: (() => void) | null = null;
	let disposeChartRegistration: (() => void) | null = null;
	let disposeMirrorRegistration: (() => void) | null = null;
	let running = false;

	function waitForState(predicate: (state: LocalState) => boolean, label: string, timeout = 90_000) {
		const started = performance.now();
		return new Promise<LocalState>((resolve, reject) => {
			const poll = async (): Promise<void> => {
				try {
					const state = control.state();
					if (predicate(state)) { resolve(state); return; }
					if (performance.now() - started > timeout) {
						reject(new Error(`${label}: ${JSON.stringify(state)}`));
						return;
					}
					await sleep(100);
					await poll();
				} catch (error) { reject(error); }
			};
			void poll();
		});
	}
	async function gpuSettled(): Promise<void> {
		const device = (renderer as unknown as { backend?: { device?: { queue?: { onSubmittedWorkDone?: () => Promise<void> } } } }).backend?.device;
		await device?.queue?.onSubmittedWorkDone?.();
	}
	async function settle(): Promise<void> {
		await control.settled();
		await stage.settled();
		await gpuSettled();
		await sleep(250);
	}
	async function faces(label: string): Promise<FaceReport> {
		for (let attempt = 0; attempt < 20; attempt += 1) {
			const report = await control.faces();
			if (report !== null) return report;
			await sleep(150);
		}
		throw new Error(`no local faces for ${label}: ${JSON.stringify(control.state())}`);
	}
	function shellPlane(width: number, height: number, color: string, position: [number, number, number], rotation: [number, number, number]): Mesh {
		const mesh = new Mesh(new PlaneGeometry(width, height), new MeshBasicMaterial({ color, side: DoubleSide }));
		mesh.position.set(...position);
		mesh.rotation.set(...rotation);
		shell.add(mesh);
		return mesh;
	}
	function patchMesh(id: string, descriptor: MaterialDescriptor, maps: Record<string, Texture> | undefined, position: [number, number, number]) {
		const mesh = new Mesh(new PlaneGeometry(0.55, 0.72), new MeshBasicMaterial({ color: '#333' }));
		mesh.name = `LF3Patch:${id}`;
		mesh.position.set(...position);
		chart.add(mesh);
		descriptors.set(id, { descriptor, maps, mesh });
		return mesh;
	}
	function bindingFor(mesh: Mesh): ReflectionBinding | null {
		return stage.at(meshPoint(mesh), fixture.geometry, boundsOf(mesh));
	}
	function bind(id: string) {
		const entry = descriptors.get(id);
		if (entry === undefined) return;
		const previous = leases.get(id);
		const next = materials.acquire(entry.descriptor, entry.maps, undefined, {}, bindingFor(entry.mesh));
		entry.mesh.material = next.material;
		previous?.release();
		leases.set(id, next);
	}
	function bindAll(): void {
		for (const id of descriptors.keys()) bind(id);
	}
	function build(): void {
		const geometry = withSecondRoom(fixture.geometry);
		const [qualified] = qualifiedLocalRooms(geometry);
		if (qualified === undefined) throw new Error('qualification Room is not a qualified local box');
		box = qualified.box;
		if (
			Math.abs(box.axisX[1]) > 1e-9 || Math.abs(box.axisZ[0]) > 1e-9 ||
			Math.abs(Math.abs(box.axisX[0]) - 1) > 1e-9 || Math.abs(Math.abs(box.axisZ[1]) - 1) > 1e-9
		) throw new Error(`probe assumes world-axis Room: ${JSON.stringify({ axisX: box.axisX, axisZ: box.axisZ })}`);
		const center: [number, number, number] = [...box.center];
		const half: [number, number, number] = [...box.halfExtents];
		const minX = center[0] - half[0], maxX = center[0] + half[0];
		const minZ = center[2] - half[2], maxZ = center[2] + half[2];
		const floorY = box.floorElevation, ceilingY = box.ceilingElevation;

		const floor = new Mesh(new PlaneGeometry(maxX - minX, maxZ - minZ), new MeshStandardMaterial({ color: '#707070', roughness: 0.88, metalness: 0 }));
		floor.rotation.x = -Math.PI / 2;
		floor.position.set(center[0], floorY + 0.005, center[2]);
		floor.receiveShadow = true;
		shell.add(floor);
		shellPlane(maxX - minX, ceilingY - floorY, COLORS.px, [maxX - 0.01, center[1], center[2]], [0, -Math.PI / 2, 0]);
		shellPlane(maxX - minX, ceilingY - floorY, COLORS.nx, [minX + 0.01, center[1], center[2]], [0, Math.PI / 2, 0]);
		shellPlane(maxX - minX, maxZ - minZ, COLORS.py, [center[0], ceilingY - 0.01, center[2]], [Math.PI / 2, 0, 0]);
		shellPlane(maxZ - minZ, ceilingY - floorY, COLORS.pz, [center[0], center[1], maxZ - 0.01], [0, Math.PI, 0]);
		shellPlane(maxX - minX, ceilingY - floorY, COLORS.nz, [center[0], center[1], minZ + 0.01], [0, 0, 0]);

		mirror = new Mesh(new PlaneGeometry(1.2, 1.2), new MeshBasicMaterial({ color: '#333' }));
		mirror.name = 'LF3QualificationMirror';
		mirror.position.set(center[0], center[1], center[2]);
		mirrorGroup.add(mirror);
		// A known planar marker flush on the +Z wall (off-camera from the mirror
		// views), plus a contrasting panel on +Z so the two inspection anchors
		// reflect distinct surroundings.
		marker = new Mesh(
			new PlaneGeometry(0.4, 0.4),
			new MeshBasicMaterial({ color: '#ff00ff', side: DoubleSide }),
		);
		marker.name = 'LF3PlanarMarker';
		marker.position.set(center[0] + 0.35, center[1] + 0.25, maxZ - 0.015);
		marker.rotation.y = Math.PI;
		shell.add(marker);
		const contrastPanel = new Mesh(
			new PlaneGeometry(1.2, 1.8),
			new MeshBasicMaterial({ color: '#1890d0', side: DoubleSide }),
		);
		contrastPanel.name = 'LF3ContrastWallPanel';
		contrastPanel.position.set(center[0] + 1.4, center[1], maxZ - 0.014);
		contrastPanel.rotation.y = Math.PI;
		shell.add(contrastPanel);
		descriptors.set('mirror', {
			descriptor: { kind: 'standard', color: '#ffffff', roughness: 0.04, metalness: 1 },
			mesh: mirror,
		});

		// Transparent occupied bounds choose a deterministic quarter origin. They
		// are real non-shell participants for clearance, but write no colour or
		// depth: the controlled chart and mirror see the room, not the probes.
		const occupy = (x: number, z: number, size: number) => {
			const material = new MeshBasicMaterial({ color: '#000000', transparent: true, opacity: 0, depthWrite: false, colorWrite: false });
			const mesh = new Mesh(new BoxGeometry(size, size, size), material);
			mesh.position.set(x, center[1], z);
			mesh.castShadow = false;
			mesh.receiveShadow = false;
			contentRoot.add(mesh);
		};
		occupy(center[0], center[2], 0.5);
		occupy(center[0] + 2, center[2] + 1.5, 0.4);
		occupy(center[0] + 2, center[2] - 1.5, 0.4);
		occupy(center[0] - 2, center[2] + 1.5, 0.4);

		const wallZ = minZ + 0.025;
		const y = center[1] + 0.1;
		const x = center[0];
		const normalData = new Uint8Array(8 * 8 * 4);
		for (let index = 0; index < 8 * 8; index += 1) {
			normalData[index * 4] = 128; normalData[index * 4 + 1] = 128;
			normalData[index * 4 + 2] = 255; normalData[index * 4 + 3] = 255;
		}
		const normalMap = new DataTexture(normalData, 8, 8);
		normalMap.wrapS = normalMap.wrapT = RepeatWrapping;
		normalMap.needsUpdate = true;
		const roughnessMap = new DataTexture(new Uint8Array(8 * 8 * 4).fill(255), 8, 8);
		roughnessMap.needsUpdate = true;

		const art = new DataTexture(new Uint8Array([
			210, 198, 174, 255, 245, 239, 229, 255,
			145, 103, 88, 255, 205, 201, 190, 255,
		]), 2, 2);
		art.colorSpace = SRGBColorSpace;
		art.needsUpdate = true;
		patchMesh('mapped', { kind: 'standard', color: '#c0c8d0', roughness: 0.3, metalness: 1, textures: { normalMap: 'lf3-normal', roughnessMap: 'lf3-roughness' } }, { normalMap, roughnessMap }, [x - 1.8, y, wallZ]);
		patchMesh('matte', { kind: 'standard', color: '#cfc5ad', roughness: 0.9, metalness: 0 }, undefined, [x - 1.2, y, wallZ]);
		patchMesh('artwork', { kind: 'lambert', map: 'lf3-artwork', transparent: false, depthWrite: true, opacity: 1 }, { map: art }, [x - 0.6, y, wallZ]);
		patchMesh('dielectric45', { kind: 'standard', color: '#aab7c6', roughness: 0.45, metalness: 0.1 }, undefined, [x, y, wallZ]);
		patchMesh('dielectric55', { kind: 'standard', color: '#aab7c6', roughness: 0.55, metalness: 0.1 }, undefined, [x + 0.6, y, wallZ]);
		patchMesh('steel', { kind: 'standard', color: '#b2bcc7', roughness: 0.18, metalness: 1 }, undefined, [x + 1.2, y, wallZ]);
		patchMesh('brass', { kind: 'standard', color: '#ceab68', roughness: 0.18, metalness: 1 }, undefined, [x + 1.8, y, wallZ]);

		caster = new Mesh(new BoxGeometry(1.1, 0.18, 1.1), new MeshStandardMaterial({ color: '#555555', roughness: 0.7, metalness: 0 }));
		caster.position.set(center[0], floorY + 1.9, center[2] + 1.1);
		caster.castShadow = true;
		caster.receiveShadow = false;
		caster.layers.set(3);
		shell.add(caster);
		// Lifted/sectioned content stays on the reserved layer, not the capture
		// layer. It is visible to the capture camera and must contribute radiance.
		liftedPanel = new Mesh(
			new BoxGeometry(0.5, 0.5, 0.08),
			new MeshBasicMaterial({ color: '#00ffff' }),
		);
		liftedPanel.name = 'LF3LiftedSectionedPanel';
		liftedPanel.position.set(center[0] - 1.1, center[1] + 0.9, center[2] + 0.15);
		liftedPanel.layers.set(3);
		shell.add(liftedPanel);

		emissive = new MeshStandardMaterial({ color: '#000000', roughness: 1, metalness: 0, emissive: new Color('#ff00aa'), emissiveIntensity: 0 });
		emissiveCard = new Mesh(new PlaneGeometry(0.7, 0.7), emissive);
		emissiveCard.position.set(center[0] + 1.4, ceilingY - 0.04, center[2] + 0.7);
		emissiveCard.rotation.x = Math.PI / 2;
		shell.add(emissiveCard);

		sun = new DirectionalLight('#fff4e2', 3.2);
		sun.position.set(center[0] + 5, ceilingY + 8, center[2] + 4);
		sun.target.position.set(center[0], floorY, center[2]);
		sun.target.updateMatrixWorld();
		sun.castShadow = true;
		sun.shadow.mapSize.set(1024, 1024);
		sun.shadow.camera.left = -8; sun.shadow.camera.right = 8;
		sun.shadow.camera.top = 8; sun.shadow.camera.bottom = -8;
		sun.shadow.camera.near = 0.5; sun.shadow.camera.far = 30;
		sun.shadow.camera.layers.enable(3);
		sun.shadow.bias = -0.0005;
		sun.shadow.normalBias = 0.02;
		shell.add(sun, sun.target);
		sun.shadow.autoUpdate = true;
		renderer.shadowMap.enabled = true;
		renderer.shadowMap.type = PCFShadowMap;

		chartCamera = new PerspectiveCamera(50, 1, 0.05, 30);
		chartCamera.position.set(center[0], center[1] + 0.2, maxZ - 1.6);
		chartCamera.lookAt(center[0], center[1] + 0.15, minZ);
		viewA = new PerspectiveCamera(35, 1, 0.05, 30);
		viewA.position.set(center[0] + 1.5, center[1], center[2] + 2.0);
		viewA.lookAt(center[0], center[1], center[2]);
		viewB = new PerspectiveCamera(35, 1, 0.05, 30);
		viewB.position.set(center[0] - 2.25, center[1], center[2] + 1.15);
		viewB.lookAt(center[0], center[1], center[2]);

		root.updateMatrixWorld(true);
		disposeShellRegistration = stage.registerCaptureRoot(shell, 'shell') ?? null;
		disposeContentRegistration = stage.registerCaptureRoot(contentRoot, 'content') ?? null;
		disposeChartRegistration = stage.registerCaptureRoot(chart, 'content') ?? null;
		disposeMirrorRegistration = stage.registerCaptureRoot(mirrorGroup, 'content') ?? null;
		bindAll();
	}
	async function renderScene(target: Scene, camera: PerspectiveCamera, label: string, width = 512, height = 512): Promise<Frame> {
		const frame = await renderInspectionFrame({ renderer, scene: target, camera, size: width, width, height });
		if (frame === null) throw new Error(`no frame for ${label}`);
		await gpuSettled();
		return { width, height, pixels: new Uint8Array(frame.pixels), png: png(frame) };
	}
	async function render(camera: PerspectiveCamera, label: string, width = 512, height = 512): Promise<Frame> {
		return renderScene(scene, camera, label, width, height);
	}
	function patchPositions(camera: PerspectiveCamera): Record<string, [number, number]> {
		const result: Record<string, [number, number]> = {};
		for (const [id, entry] of descriptors) {
			if (id === 'mirror') continue;
			const [px, py] = projected(camera, entry.mesh.getWorldPosition(new Vector3()), 512, 512);
			result[id] = [Math.round(px), Math.round(py)];
		}
		return result;
	}
	function reflectedDirection(camera: PerspectiveCamera, point: Vector3, normal: Vector3): [number, number, number] {
		const direction = point.clone().sub(camera.position).normalize();
		direction.reflect(normal);
		return [direction.x, direction.y, direction.z];
	}

	async function run() {
		if (running) throw new Error('qualification already ran');
		running = true;
		const started = performance.now();
		const result: Record<string, unknown> = { backend, generation, rendererId, frames: {} };
		try {
			build();
			const initial = await waitForState((state) => state.phase === 'local' && state.local.installs > 0, 'first local install');
			await settle();
			bindAll();
			await settle();
			result.initial = initial;
			result.faces = await faces('initial');
			const firstFaces = result.faces as FaceReport;
			result.facesClassified = {
				backend,
				faceOrder: ['px', 'nx', 'py', 'ny', 'pz', 'nz'],
				perFace: firstFaces.perFace.map((face) => face.meanRgb),
			};

			// Lifted/sectioned Stage content is on layer 3 only. It must reach the
			// captured cube even though the presenting camera and capture camera
			// select different layers.
			if (liftedPanel === null) throw new Error('missing lifted panel');
			const liftInstalls = control.state().local.installs;
			liftedPanel.visible = false;
			stage.markWorldChanged();
			await waitForState(
				(state) => state.phase === 'local' && state.local.installs > liftInstalls,
				'lifted panel hidden capture',
			);
			await settle();
			const withoutLifted = await faces('lifted-hidden');
			const hiddenInstalls = control.state().local.installs;
			liftedPanel.visible = true;
			stage.markWorldChanged();
			await waitForState(
				(state) => state.phase === 'local' && state.local.installs > hiddenInstalls,
				'lifted panel visible capture',
			);
			await settle();
			const withLifted = await faces('lifted-visible');
			result.liftedSectioned = {
				layer: liftedPanel.layers.mask,
				without: withoutLifted.perFace.map((face) => face.mean),
				with: withLifted.perFace.map((face) => face.mean),
				delta: withLifted.perFace.map((face, index) =>
					Number((face.mean - withoutLifted.perFace[index]!.mean).toFixed(6)),
				),
				installs: [liftInstalls, hiddenInstalls, control.state().local.installs],
				keyChanged: withLifted.contentKey !== withoutLifted.contentKey,
			};

			// A late asset arrival into an already-registered capture root. The
			// accepted epoch changes, the new capture must include it, and the
			// previous product must be retired.
			const lateInstalls = control.state().local.installs;
			// A real asynchronous GLB arrival after the initial capture, not an
			// inline placeholder. The loader resolves into the already-registered
			// root and the next accepted epoch must recapture it.
			const lateAsset = await loadFixtureModel(
				'/models/fixtures/fixture-hanging-industrial.glb',
			);
			lateArrival = lateAsset.scene;
			lateArrival.scale.setScalar(1.5);
			lateArrival.position.set(
				box!.center[0] + 1.4,
				box!.center[1] + 1.0,
				box!.center[2] - 0.2,
			);
			// The fixture's authored materials are deliberately dark; the arrival
			// signal is the loaded geometry entering the accepted root, so give it
			// a controlled bright surface without replacing any geometry.
			lateArrival.traverse((object) => {
				const mesh = object as Mesh;
				if (mesh.isMesh === true) mesh.material = new MeshBasicMaterial({ color: '#ffe066' });
			});
			contentRoot.add(lateArrival);
			stage.markWorldChanged();
			await waitForState(
				(state) => state.phase === 'local' && state.local.installs > lateInstalls,
				'late asset arrival capture',
			);
			await settle();
			const withLate = await faces('late-arrival');
			result.lateAsset = {
				beforeInstalls: lateInstalls,
				afterInstalls: control.state().local.installs,
				keyChanged: withLifted.contentKey !== withLate.contentKey,
				faceMeanDelta: withLifted.perFace.map((face, index) =>
					Number((face.mean - withLate.perFace[index]!.mean).toFixed(6)),
				),
				liveProducts: localReflectionLiveProducts(),
			};
			if (lateArrival !== null) {
				const currentInstalls = control.state().local.installs;
				contentRoot.remove(lateArrival);
				lateArrival.traverse((object) => {
					const mesh = object as Mesh;
					mesh.geometry?.dispose();
					const material = mesh.material;
					if (Array.isArray(material)) for (const entry of material) entry.dispose();
					else material?.dispose();
				});
				lateArrival = null;
				stage.markWorldChanged();
				await waitForState(
					(state) => state.phase === 'local' && state.local.installs > currentInstalls,
					'late asset removal capture',
				);
				await settle();
			}

			// Producer toggle: disable the producer, accept the analytic fallback
			// and retire the local targets; re-enable and rebuild. (Real Canvas
			// generation recovery is executed by run.mjs via lf3RemountGeneration.)
			const beforeRecovery = control.state();
			control.setEnabled(false);
			const fallbackState = await waitForState(
				(state) => state.phase !== 'local',
				'producer fallback',
			);
			control.setEnabled(true);
			const recovered = await waitForState(
				(state) =>
					state.phase === 'local' &&
					state.local.installs > beforeRecovery.local.installs &&
					state.key !== fallbackState.key,
				'producer recovery',
			);
			await settle();
			result.producerToggle = {
				before: beforeRecovery.local,
				fallback: fallbackState.local,
				recovered: recovered.local,
				staleCaptures: recovered.local.staleCaptures - beforeRecovery.local.staleCaptures,
				cancelledFaces: recovered.local.cancelledFaces - beforeRecovery.local.cancelledFaces,
				globalLiveProducts: recovered.globalLiveProducts,
			};

			// The actual loaded template extent replaces the authored envelope in
			// the browser admission path, not only in the unit fixture.
			const extentItem = {
				id: 'lf3-imported-extent',
				assetId: 'lf3-imported-extent',
				catalogueUrl: null,
				sourceKey: 'lf3',
				placementKey: 'lf3',
				fallbackKey: 'lf3',
				styleKey: 'lf3',
				transform: { position: [...box!.center], rotation: [0, 0, 0], scale: [1, 1, 1] },
				visible: true,
				presentation: { rotation: [0, 0, 0], scale: 1 },
				fallback: {
					kind: 'generic',
					dimensions: [0.6, 0.6, 0.6],
					parts: [],
					castShadow: false,
					receiveShadow: false,
				},
				look: null,
				wireframe: false,
				castShadow: false,
				receiveShadow: false,
			} as unknown as SceneModelItem;
			const reflectAt = (
				anchor: readonly [number, number, number],
				layout?: Parameters<Stage['at']>[1],
				bounds?: LocalBounds3,
			) => stage.at(anchor, layout ?? fixture.geometry, bounds);
			// Measure the actual loaded GLB, not a hand-built box: the same
			// template bytes the Stage imports, with its world transform baked in.
			const imported = await loadFixtureModel(
				'/models/fixtures/fixture-hanging-industrial.glb',
			);
			imported.scene.updateMatrixWorld(true);
			const loadedBounds = new Box3().setFromObject(imported.scene);
			const oversizedBounds = new Box3(
				loadedBounds.min.clone().multiplyScalar(50),
				loadedBounds.max.clone().multiplyScalar(50),
			);
			const smallExtent = modelReflection(
				{ reflectionAt: reflectAt, reflectionLayout: fixture.geometry },
				extentItem,
				loadedBounds,
			);
			const oversizedExtent = modelReflection(
				{ reflectionAt: reflectAt, reflectionLayout: fixture.geometry },
				extentItem,
				oversizedBounds,
			);
			result.importedExtent = {
				authored: reflectAt([...box!.center], fixture.geometry, {
					min: [box!.center[0] - 0.3, box!.center[1] - 0.3, box!.center[2] - 0.3],
					max: [box!.center[0] + 0.3, box!.center[1] + 0.3, box!.center[2] + 0.3],
				})?.kind ?? null,
				smallLoaded: smallExtent?.kind ?? null,
				oversizedLoaded: oversizedExtent?.kind ?? null,
				loadedBounds: {
					min: loadedBounds.min.toArray(),
					max: loadedBounds.max.toArray(),
				},
			};

			// A direct shadow control: the same renderer, a plain standard floor
			// and one caster. If this differs, a zero capture delta is specific to
			// the capture path rather than a missing shadow implementation.
			{
				const shadowScene = new Scene();
				shadowScene.background = new Color('#808080');
				const shadowFloor = new Mesh(new PlaneGeometry(12, 12), new MeshStandardMaterial({ color: '#808080', roughness: 0.9, metalness: 0 }));
				shadowFloor.rotation.x = -Math.PI / 2;
				shadowFloor.receiveShadow = true;
				shadowScene.add(shadowFloor);
				const shadowCaster = new Mesh(new BoxGeometry(1.5, 1.5, 1.5), new MeshStandardMaterial({ color: '#606060', roughness: 0.8, metalness: 0 }));
				shadowCaster.position.set(0, 1, 0);
				shadowCaster.castShadow = true;
				shadowScene.add(shadowCaster);
				const light = new DirectionalLight('#ffffff', 3);
				light.position.set(3, 6, 3);
				light.target.position.set(0, 0, 0);
				light.castShadow = true;
				light.shadow.mapSize.set(512, 512);
				light.shadow.camera.left = -6; light.shadow.camera.right = 6;
				light.shadow.camera.top = 6; light.shadow.camera.bottom = -6;
				shadowScene.add(light, light.target);
				const camera = new PerspectiveCamera(45, 1, 0.1, 30);
				camera.position.set(0, 5, 7);
				camera.lookAt(0, 0, 0);
				const mean = (frame: Frame) => {
					let sum = 0;
					for (let index = 0; index < frame.pixels.length; index += 4) sum += luma([frame.pixels[index]! / 255, frame.pixels[index + 1]! / 255, frame.pixels[index + 2]! / 255]);
					return sum / (frame.pixels.length / 4);
				};
				renderer.shadowMap.enabled = true;
				renderer.shadowMap.type = PCFShadowMap;
				light.shadow.autoUpdate = true;
				light.shadow.needsUpdate = true;
				const withCaster = await renderScene(shadowScene, camera, 'direct-shadow-with');
				shadowCaster.visible = false;
				const withoutCaster = await renderScene(shadowScene, camera, 'direct-shadow-without');
				result.directShadow = { withCaster: mean(withCaster), withoutCaster: mean(withoutCaster), delta: mean(withoutCaster) - mean(withCaster), enabled: renderer.shadowMap.enabled };
				const cube = new CubeRenderTarget(64, { type: UnsignedByteType, depthBuffer: true, generateMipmaps: false });
				const down = new PerspectiveCamera(90, 1, 0.05, 30);
				down.position.set(0, 4, 0);
				down.up.set(0, 0, -1);
				down.lookAt(0, 3, 0);
				const cubeMean = async (): Promise<number> => {
					const previous = renderer.getRenderTarget();
					renderer.setRenderTarget(cube, 3);
					renderer.render(shadowScene, down);
					const pixels = (await renderer.readRenderTargetPixelsAsync(cube, 0, 0, 64, 64, 0, 3)) as Uint8Array;
					renderer.setRenderTarget(previous);
					let sum = 0;
					for (let index = 0; index < pixels.length; index += 4) sum += luma([pixels[index]! / 255, pixels[index + 1]! / 255, pixels[index + 2]! / 255]);
					return sum / (pixels.length / 4);
				};
				shadowCaster.visible = true;
				const cubeWith = await cubeMean();
				shadowCaster.visible = false;
				const cubeWithout = await cubeMean();
				cube.dispose();
				result.directCubeShadow = { withCaster: cubeWith, withoutCaster: cubeWithout, delta: cubeWithout - cubeWith };
			}

			// Clean face orientation: chart/caster/card are hidden; the mirror is a
			// small receiver and adds one reflected spot, not a wall-scale colour.
			if (chartCamera === null) throw new Error('missing chart camera');
			if (caster !== null) caster.visible = false;
			if (emissiveCard !== null) emissiveCard.visible = false;
			const clean = await faces('clean');
			result.cleanFaces = {
				perFace: clean.perFace.map((face) => face.meanRgb),
				dominant: clean.perFace.map((face) => {
					const [r, g, b] = face.meanRgb;
					const maximum = Math.max(r, g, b);
					return maximum === r ? 'r' : maximum === g ? 'g' : 'b';
				}),
			};

			// Controlled chart. The mirror is hidden so no reflection absorbs the
			// patches; the patches still supply the receiver area that keeps the
			// Room selected.
			if (caster !== null) caster.visible = true;
			if (emissiveCard !== null) emissiveCard.visible = true;
			chart.visible = true;
			mirrorGroup.visible = false;
			stage.markWorldChanged();
			await settle();
			bindAll();
			await settle();
			const chartPatches = patchPositions(chartCamera);
			const localChart = await render(chartCamera, 'chart-local');
			const localSamples: Record<string, number[]> = {};
			for (const [id, position] of Object.entries(chartPatches)) localSamples[id] = sample(localChart, position);
			result.metalContrast = {
				steel: luma(localSamples.steel!),
				brass: luma(localSamples.brass!),
				separation: Math.abs(luma(localSamples.steel!) - luma(localSamples.brass!)),
			};
			result.localSamples = localSamples;
			result.chartPatches = chartPatches;

			control.setEnabled(false);
			await waitForState((state) => state.phase !== 'local', 'producer disable');
			await settle();
			bindAll();
			await settle();
			const fallbackChart = await render(chartCamera, 'chart-fallback');
			const fallbackSamples: Record<string, number[]> = {};
			for (const [id, position] of Object.entries(chartPatches)) fallbackSamples[id] = sample(fallbackChart, position);
			result.fallbackSamples = fallbackSamples;

			control.setEnabled(true);
			await waitForState((state) => state.phase === 'local', 'producer re-enable');
			await settle();
			bindAll();
			await settle();
			const localChart2 = await render(chartCamera, 'chart-local-2');
			const local2Samples: Record<string, number[]> = {};
			for (const [id, position] of Object.entries(chartPatches)) local2Samples[id] = sample(localChart2, position);
			const changed = (a: number[], b: number[]) => Math.abs(a[0]! - b[0]!) + Math.abs(a[1]! - b[1]!) + Math.abs(a[2]! - b[2]!);
			result.lobes = {
				dielectric45: changed(local2Samples.dielectric45!, fallbackSamples.dielectric45!),
				dielectric55: changed(local2Samples.dielectric55!, fallbackSamples.dielectric55!),
				matte: changed(local2Samples.matte!, fallbackSamples.matte!),
				artwork: changed(local2Samples.artwork!, fallbackSamples.artwork!),
				steel: changed(local2Samples.steel!, fallbackSamples.steel!),
			};

			// A map arrival is a material write: it changes the shaded metal and
			// does not request or install a capture.
			const mapped = descriptors.get('mapped');
			if (mapped === undefined || mapped.maps === undefined) throw new Error('missing mapped patch');
			const normal = mapped.maps.normalMap as DataTexture;
			const roughness = mapped.maps.roughnessMap as DataTexture;
			const normalData = normal.image.data as Uint8Array;
			const roughnessData = roughness.image.data as Uint8Array;
			const installsBeforeMaps = control.state().local.installs;
			for (let index = 0; index < normalData.length; index += 4) {
				normalData[index] = 210;
				normalData[index + 1] = 80;
				normalData[index + 2] = 255;
				normalData[index + 3] = 255;
			}
			roughnessData.fill(35);
			normal.needsUpdate = true;
			roughness.needsUpdate = true;
			const movedChart = await render(chartCamera, 'chart-moved-maps');
			const movedSample = sample(movedChart, chartPatches.mapped!);
			result.movingMaps = {
				before: local2Samples.mapped,
				after: movedSample,
				delta: changed(local2Samples.mapped!, movedSample),
				installsBefore: installsBeforeMaps,
				installsAfter: control.state().local.installs,
			};

			// Moving highlight fidelity: move the accepted key light without
			// changing the accepted world. Both the unmapped steel and the
			// normal/roughness-mapped patch must respond without rebuilding the cube.
			if (sun === null) throw new Error('missing highlight light');
			const highlightInstalls = control.state().local.installs;
			const highlightKey = control.state().key;
			const oldSun = sun.position.clone();
			sun.position.set(box!.center[0] - 6, box!.ceilingElevation + 7, box!.center[2] - 5);
			sun.shadow.needsUpdate = true;
			const movedHighlight = await render(chartCamera!, 'chart-moving-highlight');
			const highlightAfter = sample(movedHighlight, chartPatches.steel!);
			const mappedHighlightAfter = sample(movedHighlight, chartPatches.mapped!);
			sun.position.copy(oldSun);
			sun.shadow.needsUpdate = true;
			const steelHighlightDelta = changed(local2Samples.steel!, highlightAfter);
			const mappedHighlightDelta = changed(movedSample, mappedHighlightAfter);
			result.movingHighlight = {
				before: local2Samples.steel,
				after: highlightAfter,
				steelDelta: steelHighlightDelta,
				mappedBefore: movedSample,
				mappedAfter: mappedHighlightAfter,
				mappedDelta: mappedHighlightDelta,
				delta: Math.max(steelHighlightDelta, mappedHighlightDelta),
				installsBefore: highlightInstalls,
				installsAfter: control.state().local.installs,
				keyUnchanged: highlightKey === control.state().key,
			};

			// Two translated poses: projected shader reading, raw reflected
			// direction, and the CPU exit from the product's own capture origin.
			chart.visible = false;
			mirrorGroup.visible = true;
			stage.markWorldChanged();
			await waitForState((state) => state.phase === 'local' && state.local.installs >= 0, 'mirror capture');
			await settle();
			bindAll();
			await settle();
			const viewFrames: Record<string, Frame> = {};
			const readings: Record<string, Record<string, unknown>> = {};
			const readView = async (label: string, camera: PerspectiveCamera, projection: boolean) => {
				const frame = await render(camera, `view-${label}-${projection ? 'projected' : 'raw'}`);
				viewFrames[`${label}-${projection ? 'projected' : 'raw'}`] = frame;
				const pixel = sample(frame, [Math.round(frame.width / 2), Math.round(frame.height / 2)], 3);
				const mirrorPoint = mirror === null ? new Vector3(...box!.center) : mirror.getWorldPosition(new Vector3());
				const direction = reflectedDirection(camera, mirrorPoint, new Vector3(0, 0, 1));
				const report = await faces(`view-${label}`);
				if (report.origin === undefined || report.box === undefined) throw new Error('faces do not expose placement');
				const exit = localReflectionExit(report.box, report.origin, [mirrorPoint.x, mirrorPoint.y, mirrorPoint.z], direction);
				if (exit === null) throw new Error('CPU exit is missing');
				// Raw mode samples the reflected direction; projected mode samples
				// from the capture origin to the forward exit. The independent CPU
				// twin therefore names each sample direction separately.
				const exitFace = faceOfExit(report.box, exit);
				const rawExit = localReflectionExit(report.box, report.origin, report.origin, direction);
				const rawExpected = rawExit === null ? faceOfDirection(direction) : faceOfExit(report.box, rawExit);
				const projectedExpected = exitFace;
				const actual = nearestPatch(pixel);
				return {
					pixel, luma: luma(pixel), exitFace, rawExpected, projectedExpected, actual,
					projectedMatch: actual === projectedExpected,
					rawMatch: actual === rawExpected,
					origin: report.origin, exit, direction, contentKey: report.contentKey,
				};
			};
			for (const [label, camera] of [['A', viewA], ['B', viewB]] as const) {
				if (camera === null) throw new Error('missing view camera');
				control.setProjectionEnabled(false);
				readings[`${label}-raw`] = await readView(label, camera, false);
				control.setProjectionEnabled(true);
				await sleep(100);
				readings[`${label}-projected`] = await readView(label, camera, true);
			}
			if (mirror === null) throw new Error('missing mirror');
			result.mirrorDebug = {
				groupVisible: mirrorGroup.visible, visible: mirror.visible,
				materialType: (mirror.material as Material).type, transparent: (mirror.material as Material).transparent,
				opacity: (mirror.material as unknown as { opacity?: number }).opacity ?? null,
				colorWrite: (mirror.material as Material).colorWrite, depthWrite: (mirror.material as Material).depthWrite,
				frustumCulled: mirror.frustumCulled, scale: mirror.scale.toArray(),
				world: mirror.getWorldPosition(new Vector3()).toArray(),
				quaternion: mirror.getWorldQuaternion(new Quaternion()).toArray(),
			};
			const savedMaterial = mirror.material;
			mirror.material = new MeshBasicMaterial({ color: '#ff00ff' });
			mirror.frustumCulled = false;
			const debugView = await render(viewA!, 'mirror-debug');
			(result.frames as Record<string, string>)['mirror-debug'] = debugView.png;
			mirror.material = savedMaterial;
			mirror.frustumCulled = true;
			chart.visible = true;
			result.parallax = {
				readings,
				separation: Math.abs((readings['A-projected'] as { luma: number }).luma - (readings['B-projected'] as { luma: number }).luma),
			};
			const markerResult = await planarMarker();
			for (const pose of markerResult.poses) {
				(result.frames as Record<string, string>)[`planar-marker-${pose.pose}`] = pose.png;
			}
			result.planarMarker = {
				...markerResult,
				poses: markerResult.poses.map(({ png: _png, ...rest }) => rest),
			};
			// Matched-patch oracle: the Stage's local binding shades the Stage
			// mesh at two anchors in the Stage's renderer, while This World's
			// transferred binding shades a separate swatch at (0,0,0) in an
			// independent second WebGPURenderer generation.
			chart.visible = false;
			mirrorGroup.visible = false;
			const oracleAnchor: [number, number, number] = [...box!.center];
			const oracle: Mesh<PlaneGeometry, Material> = new Mesh(
				new PlaneGeometry(0.8, 0.8),
				new MeshBasicMaterial({ color: '#000000' }),
			);
			oracle.name = 'LF3MatchedPatchOracle';
			oracle.position.set(...oracleAnchor);
			oracle.updateMatrixWorld(true);
			scene.add(oracle);
			const oracleCamera = new PerspectiveCamera(32, 1, 0.05, 20);
			oracleCamera.position.set(oracleAnchor[0], oracleAnchor[1], oracleAnchor[2] + 1.8);
			oracleCamera.lookAt(new Vector3(...oracleAnchor));
			const stageBinding = stage.at(oracleAnchor, fixture.geometry, boundsOf(oracle));
			if (stageBinding === null || stageBinding.kind !== 'local')
				throw new Error(`matched patch has no local Stage binding: ${String(stageBinding?.kind)}`);
			const localKey = control.state().key;
			if (localKey === null) throw new Error('matched patch has no accepted local key');

			const inspectionCanvas = document.createElement('canvas');
			inspectionCanvas.width = 256;
			inspectionCanvas.height = 256;
			const inspectionRenderer = new WebGPURenderer({
				canvas: inspectionCanvas,
				antialias: true,
				forceWebGL: backend === 'webgl2',
			});
			await inspectionRenderer.init();
			const inspectionScene = new Scene();
			const inspectionSun = new DirectionalLight('#fff4e2', 3.2);
			inspectionSun.position.set(
				sun!.position.x - sun!.target.position.x,
				sun!.position.y - sun!.target.position.y,
				sun!.position.z - sun!.target.position.z,
			);
			inspectionSun.target.position.set(0, 0, 0);
			inspectionScene.add(inspectionSun, inspectionSun.target);
			const inspectionMaterials = createMaterialStore();
			const inspectionMesh: Mesh<PlaneGeometry, Material> = new Mesh(
				new PlaneGeometry(0.8, 0.8),
				new MeshBasicMaterial({ color: '#000000' }),
			);
			inspectionScene.add(inspectionMesh);
			const inspectionCamera = new PerspectiveCamera(32, 1, 0.05, 20);
			inspectionCamera.position.set(0, 0, 1.8);
			inspectionCamera.lookAt(new Vector3(0, 0, 0));
			const inspection = createInspectionReflections(inspectionRenderer);
			try {
				const inspectionBinding = await inspection.bindingFor(
					{ selection: 'interior', source: null, acceptedSkyKey: null, localKey } as never,
					oracleAnchor,
					new AbortController().signal,
				);
				if (inspectionBinding === null || inspectionBinding.kind !== 'local')
					throw new Error('matched patch has no transferred inspection binding');
				const stagePatch = async (descriptor: MaterialDescriptor, binding: ReflectionBinding, saveAs?: string) => {
					const lease = materials.acquire(descriptor, undefined, undefined, {}, binding);
					oracle.material = lease.material;
					try {
						const frame = await renderScene(scene, oracleCamera, 'matched-patch-stage', 256, 256);
						if (saveAs !== undefined) (result.frames as Record<string, string>)[saveAs] = frame.png;
						return sample(frame, [128, 128], 10);
					} finally {
						lease.release();
					}
				};
				const inspectionPatch = async (descriptor: MaterialDescriptor, binding: ReflectionBinding, saveAs?: string) => {
					const lease = inspectionMaterials.acquire(descriptor, undefined, undefined, {}, binding);
					inspectionMesh.material = lease.material;
					try {
						const frame = await renderInspectionFrame({
							renderer: inspectionRenderer,
							scene: inspectionScene,
							camera: inspectionCamera,
							size: 256,
							width: 256,
							height: 256,
						});
						if (frame === null) throw new Error('inspection frame is null');
						const inspectionDevice = (
							inspectionRenderer as unknown as {
								backend?: { device?: { queue?: { onSubmittedWorkDone?: () => Promise<void> } } };
							}
						).backend?.device;
						await inspectionDevice?.queue?.onSubmittedWorkDone?.();
						const packed = { width: 256, height: 256, pixels: new Uint8Array(frame.pixels), png: '' };
						if (saveAs !== undefined) (result.frames as Record<string, string>)[saveAs] = png(packed);
						return sample(
							packed,
							[128, 128],
							10,
						);
					} finally {
						lease.release();
					}
				};
				const steel = descriptors.get('steel')?.descriptor;
				const dielectric = descriptors.get('dielectric45')?.descriptor;
				if (steel === undefined || dielectric === undefined)
					throw new Error('matched patch descriptors are missing');
				const stageSteel = await stagePatch(steel, stageBinding);
				const inspectionSteel = await inspectionPatch(steel, inspectionBinding);
				const stageDielectric = await stagePatch(dielectric, stageBinding);
				const inspectionDielectric = await inspectionPatch(dielectric, inspectionBinding);
				// Second anchor in the same Room: the inspection cache must not reuse
				// the first anchor's placement. The +Z contrast panel ensures anchor 1
				// and anchor 2 reflect genuinely different surroundings.
				const oracleAnchor2: [number, number, number] = [
					oracleAnchor[0] + 1.4,
					oracleAnchor[1],
					oracleAnchor[2],
				];
				oracle.position.set(...oracleAnchor2);
				oracle.updateMatrixWorld(true);
				oracleCamera.position.set(
					oracleAnchor2[0],
					oracleAnchor2[1],
					oracleAnchor2[2] + 1.8,
				);
				oracleCamera.lookAt(new Vector3(...oracleAnchor2));
				const stageBinding2 = stage.at(oracleAnchor2, fixture.geometry, boundsOf(oracle));
				if (stageBinding2 === null || stageBinding2.kind !== 'local')
					throw new Error('second matched patch has no local Stage binding');
				const inspectionBinding2 = await inspection.bindingFor(
					{ selection: 'interior', source: null, acceptedSkyKey: null, localKey } as never,
					oracleAnchor2,
					new AbortController().signal,
				);
				if (inspectionBinding2 === null || inspectionBinding2.kind !== 'local')
					throw new Error('second matched patch has no transferred inspection binding');
				const stageSteel2 = await stagePatch(steel, stageBinding2, 'matched-patch-stage-2');
				const inspectionSteel2 = await inspectionPatch(steel, inspectionBinding2, 'matched-patch-inspection-2');
				const stats = (globalThis as typeof globalThis & {
					__biskiqInspectionReflection?: () => {
						localBuilds: number;
						localHits: number;
						localStale: number;
						localCancelled: number;
						resources?: LocalState['local']['resources'];
					};
				}).__biskiqInspectionReflection?.();
				await inspection.dispose();
				const afterDisposeStats = (globalThis as typeof globalThis & {
					__biskiqInspectionReflection?: () => {
						resources?: LocalState['local']['resources'];
					};
				}).__biskiqInspectionReflection?.();
				result.inspectionOracle = {
					separateRenderer: (inspectionRenderer as unknown) !== (renderer as unknown),
					steel: {
						stage: stageSteel,
						inspection: inspectionSteel,
						deltaE00: +deltaE00(stageSteel, inspectionSteel).toFixed(4),
						channelDelta: stageSteel.map((value, index) => +Math.abs(value - inspectionSteel[index]!).toFixed(5)),
					},
					dielectric: {
						stage: stageDielectric,
						inspection: inspectionDielectric,
						deltaE00: +deltaE00(stageDielectric, inspectionDielectric).toFixed(4),
						channelDelta: stageDielectric.map((value, index) => +Math.abs(value - inspectionDielectric[index]!).toFixed(5)),
					},
					anchor2: {
						anchor: oracleAnchor2,
						stage: stageSteel2,
						inspection: inspectionSteel2,
						deltaE00: +deltaE00(stageSteel2, inspectionSteel2).toFixed(4),
					},
					anchorSeparationDeltaE00: +deltaE00(stageSteel, stageSteel2).toFixed(4),
					localBuilds: stats?.localBuilds ?? null,
					localHits: stats?.localHits ?? null,
					localStale: stats?.localStale ?? null,
					localCancelled: stats?.localCancelled ?? null,
					inspectionTeardown: afterDisposeStats?.resources ?? null,
				};
			} finally {
				await inspection.dispose();
				inspectionMaterials.dispose();
				inspectionScene.remove(inspectionMesh);
				(inspectionMesh.geometry as PlaneGeometry).dispose();
				(inspectionMesh.material as Material).dispose();
				inspectionRenderer.dispose();
				scene.remove(oracle);
				(oracle.geometry as PlaneGeometry).dispose();
				(oracle.material as Material).dispose();
			}
			Object.assign(result.frames as Record<string, string>, Object.fromEntries(Object.entries(viewFrames).map(([name, frame]) => [`view-${name}`, frame.png])));
			(result.frames as Record<string, string>)['chart-local'] = localChart.png;
			(result.frames as Record<string, string>)['chart-fallback'] = fallbackChart.png;
			(result.frames as Record<string, string>)['chart-local-2'] = localChart2.png;
			(result.frames as Record<string, string>)['chart-moved-maps'] = movedChart.png;

			// Feedback: emission is muted during the capture, so raising it cannot
			// brighten the captured faces. Ensure chart/mirror visibility is
			// unchanged across the pair, and trigger a fresh capture before reading.
			if (emissive === null) throw new Error('missing emissive card');
			chart.visible = true;
			mirrorGroup.visible = false;
			stage.markWorldChanged();
			await settle();
			const beforeFeedback = await faces('feedback-before');
			emissive.emissiveIntensity = 4;
			emissive.needsUpdate = true;
			stage.markWorldChanged();
			await settle();
			const afterFeedback = await faces('feedback-after');
			result.feedback = {
				originBefore: beforeFeedback.origin, originAfter: afterFeedback.origin,
				keyBefore: beforeFeedback.contentKey, keyAfter: afterFeedback.contentKey,
				faceMeanDelta: beforeFeedback.perFace.map((face, index) => Number((face.mean - afterFeedback.perFace[index]!.mean).toFixed(6))),
			};

			if (caster === null) throw new Error('missing lifted caster');
			const touchShadow = () => {
				(renderer.shadowMap as unknown as { needsUpdate?: boolean; autoUpdate?: boolean }).needsUpdate = true;
				(renderer.shadowMap as unknown as { needsUpdate?: boolean; autoUpdate?: boolean }).autoUpdate = true;
				if (sun !== null) sun.shadow.needsUpdate = true;
				stage.markWorldChanged();
			};
			caster.visible = false;
			const installsBeforeWithout = control.state().local.installs;
			touchShadow();
			await settle();
			const withoutCaster = await faces('shadow-without');
			const installsAfterWithout = control.state().local.installs;
			caster.visible = true;
			const installsBeforeWith = installsAfterWithout;
			touchShadow();
			await settle();
			const withCaster = await faces('shadow-with');
			const installsAfterWith = control.state().local.installs;
			const shadowFace = (face: FaceReport) => face.perFace[3]!;
			if (sun === null) throw new Error('missing sun');
			const shadowInfo = {
				map: sun.shadow.map !== null,
				mapSize: sun.shadow.map === null ? null : [sun.shadow.map.width, sun.shadow.map.height],
				cameraLayers: sun.shadow.camera.layers.mask,
				autoUpdate: sun.shadow.autoUpdate,
				needsUpdate: sun.shadow.needsUpdate,
				lightLayers: sun.layers.mask,
				enabled: renderer.shadowMap.enabled,
				type: renderer.shadowMap.type,
			};
			const floorCamera = new PerspectiveCamera(50, 1, 0.05, 20);
			floorCamera.position.set(box!.center[0] - 1.2, 0.9, box!.center[2] + 0.15);
			floorCamera.lookAt(box!.center[0] - 1.2, 0, box!.center[2] + 0.15);
			const presentedWith = await render(floorCamera, 'presented-shadow-with');
			caster.visible = false;
			touchShadow();
			await settle();
			const presentedWithout = await render(floorCamera, 'presented-shadow-without');
			caster.visible = true;
			const frameMean = (frame: Frame) => {
				let sum = 0;
				for (let index = 0; index < frame.pixels.length; index += 4) sum += luma([frame.pixels[index]! / 255, frame.pixels[index + 1]! / 255, frame.pixels[index + 2]! / 255]);
				return sum / (frame.pixels.length / 4);
			};
			const presentedDelta = frameMean(presentedWithout) - frameMean(presentedWith);
			const captureLike = new PerspectiveCamera(90, 1, 0.05, 30);
			captureLike.position.set(box!.center[0], box!.center[1], box!.center[2]);
			captureLike.up.set(0, 0, -1);
			captureLike.lookAt(box!.center[0], box!.center[1] - 1, box!.center[2]);
			captureLike.layers.set(1);
			captureLike.layers.enable(3);
			caster.visible = true;
			touchShadow();
			await settle();
			const probeWith = await render(captureLike, 'shadow-probe-with');
			caster.visible = false;
			touchShadow();
			await settle();
			const probeWithout = await render(captureLike, 'shadow-probe-without');
			caster.visible = true;
			const captureLikeDelta = frameMean(probeWithout) - frameMean(probeWith);
			const cube = new CubeRenderTarget(64, { type: UnsignedByteType, depthBuffer: true, generateMipmaps: false });
			const cubeMean = async (): Promise<number> => {
				const previous = renderer.getRenderTarget();
				renderer.setRenderTarget(cube, 3);
				renderer.render(scene, captureLike);
				const pixels = (await renderer.readRenderTargetPixelsAsync(cube, 0, 0, 64, 64, 0, 3)) as Uint8Array;
				renderer.setRenderTarget(previous);
				let sum = 0;
				for (let index = 0; index < pixels.length; index += 4) sum += luma([pixels[index]! / 255, pixels[index + 1]! / 255, pixels[index + 2]! / 255]);
				return sum / (pixels.length / 4);
			};
			caster.visible = true;
			touchShadow();
			await settle();
			const cubeWith = await cubeMean();
			caster.visible = false;
			touchShadow();
			await settle();
			const cubeWithout = await cubeMean();
			caster.visible = true;
			caster.layers.set(0);
			touchShadow();
			await settle();
			const cubeLayer0 = await cubeMean();
			caster.visible = false;
			touchShadow();
			await settle();
			const cubeLayer0Without = await cubeMean();
			caster.visible = true;
			caster.layers.set(3);
			touchShadow();
			await settle();
			cube.dispose();
			const cubeShadowDelta = cubeWithout - cubeWith;
			const cubeLayer0Delta = cubeLayer0Without - cubeLayer0;
			const xCamera = new PerspectiveCamera(90, 1, 0.02, 30);
			xCamera.position.set(box!.center[0], box!.center[1], box!.center[2]);
			xCamera.up.set(0, -1, 0);
			xCamera.lookAt(box!.center[0] - 1, box!.center[1], box!.center[2]);
			xCamera.layers.set(1);
			xCamera.layers.enable(3);
			const faceXFrame = await render(xCamera, 'face-x-regular');
			const faceX = sample(faceXFrame, [256, 256], 2);
			const exact0 = captureCamera(0.02, 30, 0, [box!.center[0], box!.center[1], box!.center[2]], renderer.coordinateSystem);
			exact0.layers.enable(1);
			const exact0Frame = await render(exact0, 'face0-capture-camera');
			const exact0Pixel = sample(exact0Frame, [256, 256], 2);
			const cubeHalf = new CubeRenderTarget(64, { type: HalfFloatType, depthBuffer: true, generateMipmaps: false });
			const halfMean = async (): Promise<number> => {
				const previous = renderer.getRenderTarget();
				renderer.setRenderTarget(cubeHalf, 3);
				renderer.render(scene, captureLike);
				const pixels = (await renderer.readRenderTargetPixelsAsync(cubeHalf, 0, 0, 64, 64, 0, 3)) as Uint16Array;
				renderer.setRenderTarget(previous);
				let sum = 0;
				for (let index = 0; index < pixels.length; index += 4) {
					sum += luma([pixels[index]! / 65535, pixels[index + 1]! / 65535, pixels[index + 2]! / 65535]);
				}
				return sum / (pixels.length / 4);
			};
			caster.visible = true;
			touchShadow();
			await settle();
			const halfWith = await halfMean();
			caster.visible = false;
			touchShadow();
			await settle();
			const halfWithout = await halfMean();
			caster.visible = true;
			cubeHalf.dispose();
			const cubeHalfShadow = halfWithout - halfWith;
			caster.layers.set(0);
			touchShadow();
			await settle();
			const openLayer = await faces('shadow-layer0');
			caster.layers.set(3);
			touchShadow();
			await settle();
			const lifted = await faces('shadow-layer3');
			result.shadow = {
				floorMeanWithout: shadowFace(withoutCaster).mean,
				floorMeanWith: shadowFace(withCaster).mean,
				delta: shadowFace(withoutCaster).mean - shadowFace(withCaster).mean,
				layer0Delta: shadowFace(withoutCaster).mean - shadowFace(openLayer).mean,
				liftedDelta: shadowFace(withoutCaster).mean - shadowFace(lifted).mean,
				casterLayers: caster.layers.mask,
				shadowInfo,
				installs: { without: [installsBeforeWithout, installsAfterWithout], with: [installsBeforeWith, installsAfterWith] },
				presentedDelta,
				captureLikeDelta,
				cubeShadowDelta,
				cubeLayer0Delta,
				faceX,
				exact0Pixel,
				cubeHalfShadow,
			};

			// LF2 response change must not install, rebuild, evict or retone the
			// captured radiance.
			const beforeDisplay = await faces('display-before');
			const installsBefore = control.state().local.installs;
			(window as Window & { lf3SetResponse?(value: DisplayResponse): void }).lf3SetResponse?.({ kind: 'spatial-v1', exposureEV: 1.5 });
			await sleep(500);
			const afterDisplay = await faces('display-after');
			result.displayIndependence = {
				installsBefore,
				installsAfter: control.state().local.installs,
				faceMeanDelta: beforeDisplay.perFace.map((face, index) => Number((face.mean - afterDisplay.perFace[index]!.mean).toFixed(6))),
			};

			// Receiver boundaries: inside local, outside/spanning analytic, the
			// second qualified Room analytic, and no global scene environment.
			const geometry = withSecondRoom(fixture.geometry);
			const mirrorMesh = mirror;
			if (mirrorMesh === null) throw new Error('missing mirror');
			const mirrorBounds = boundsOf(mirrorMesh);
			const inside = stage.at(meshPoint(mirrorMesh), geometry, mirrorBounds);
			const outsideCenter: [number, number, number] = [meshPoint(mirrorMesh)[0] + 20, meshPoint(mirrorMesh)[1], meshPoint(mirrorMesh)[2]];
			const outsideBounds: LocalBounds3 = {
				min: [mirrorBounds.min[0] + 20, mirrorBounds.min[1], mirrorBounds.min[2]],
				max: [mirrorBounds.max[0] + 20, mirrorBounds.max[1], mirrorBounds.max[2]],
			};
			const outside = stage.at(outsideCenter, geometry, outsideBounds);
			const spanning: LocalBounds3 = {
				min: [mirrorBounds.min[0] - 5, mirrorBounds.min[1], mirrorBounds.min[2]],
				max: [mirrorBounds.max[0] + 5, mirrorBounds.max[1], mirrorBounds.max[2]],
			};
			const spanningBinding = stage.at(meshPoint(mirrorMesh), geometry, spanning);
			const secondRoom = stage.at(outsideCenter, geometry);
			result.boundaries = {
				inside: inside?.kind ?? null,
				outside: outside?.kind ?? null,
				spanning: spanningBinding?.kind ?? null,
				secondRoom: secondRoom?.kind ?? null,
				globalEnvironment: scene.environment !== null,
			};

			// Cancellation/late arrival: several accepted epochs in flight.
			const beforeChurn = control.state();
			for (let index = 0; index < 4; index += 1) {
				stage.markWorldChanged();
				await sleep(40);
			}
			await settle();
			const afterChurn = await waitForState((state) => state.local.installs >= beforeChurn.local.installs + 1 && state.phase === 'local', 'churn install');
			result.churn = { before: beforeChurn, after: afterChurn };

			// Removal: with a read lease in flight, retire the local product and
			// dispose the capture owner; all five ledger kinds must reach zero.
			await gpuSettled();
			const concurrentRead = control.faces().catch(() => null);
			disposeShellRegistration?.();
			disposeShellRegistration = null;
			disposeContentRegistration?.();
			disposeContentRegistration = null;
			disposeChartRegistration?.();
			disposeChartRegistration = null;
			disposeMirrorRegistration?.();
			disposeMirrorRegistration = null;
			root.removeFromParent();
			stage.markWorldChanged();
			await settle();
			for (let attempt = 0; attempt < 40 && localReflectionLiveProducts() > 0; attempt += 1) await sleep(100);
			// Retire the capture owner's pool, generator source and any remaining
			// product target through the submitted queue, then read the ledger at
			// the actual teardown point instead of leaving idle allocations behind.
			await control.disposeLocal();
			await concurrentRead;
			await settle();
			result.teardown = {
				liveProducts: localReflectionLiveProducts(),
				state: control.state(),
				sceneEnvironment: scene.environment === null ? null : 'set',
			};
			result.elapsedMs = Math.round(performance.now() - started);
			result.final = control.state();
			return result;
		} finally { running = false; }
	}

	async function planarMarker() {
		if (marker === null || mirror === null) throw new Error('missing planar marker or mirror');
		const savedChart = chart.visible;
		const savedMirror = mirrorGroup.visible;
		const savedMarker = marker.visible;
		const savedCaster = caster?.visible ?? true;
		chart.visible = false;
		mirrorGroup.visible = true;
		marker.visible = true;
		if (caster !== null) caster.visible = false;
		try {
			control.setProjectionEnabled(true);
			stage.markWorldChanged();
			await settle();
			bindAll();
			await settle();
			const report = await faces('planar-marker');
			if (report.origin === undefined || report.box === undefined)
				throw new Error('planar marker capture has no placement');
			const markerPos = marker.getWorldPosition(new Vector3());
			const mirrorPos = mirror.getWorldPosition(new Vector3());
			const virtualImage = new Vector3(
				markerPos.x,
				markerPos.y,
				2 * mirrorPos.z - markerPos.z,
			);
			const poses = [
				{
					name: 'A',
					position: new Vector3(mirrorPos.x + 0.55, mirrorPos.y - 0.1, mirrorPos.z + 1.8),
				},
				{
					name: 'B',
					position: new Vector3(mirrorPos.x - 0.45, mirrorPos.y + 0.15, mirrorPos.z + 1.8),
				},
			];
			const poseResults: {
				pose: string;
				expected: [number, number];
				centroid: [number, number];
				pixels: number;
				errorPx: number;
				tolerancePx: number;
				exitErrorM: number;
				png: string;
			}[] = [];
			const focalPx = 256 / Math.tan((35 * Math.PI) / 360);
			const captureDistance = markerPos.distanceTo(new Vector3(...report.origin));
			const captureTexelWorld = (2 * captureDistance) / report.size;

			for (const pose of poses) {
				const poseCamera = new PerspectiveCamera(35, 1, 0.05, 30);
				poseCamera.position.copy(pose.position);
				poseCamera.lookAt(mirrorPos);
				poseCamera.updateMatrixWorld(true);
				const tMirror = (mirrorPos.z - pose.position.z) / (virtualImage.z - pose.position.z);
				const mirrorHit = pose.position.clone().lerp(virtualImage, tMirror);
				const incoming = mirrorHit.clone().sub(pose.position).normalize();
				const reflected: [number, number, number] = [incoming.x, incoming.y, -incoming.z];
				const exit = localReflectionExit(
					report.box,
					report.origin,
					[mirrorHit.x, mirrorHit.y, mirrorHit.z],
					reflected,
				);
				if (exit === null) throw new Error(`planar marker pose ${pose.name} has no box exit`);
				const exitErrorM = new Vector3(...exit.exit).distanceTo(markerPos);
				const expected = projected(poseCamera, mirrorHit, 512, 512);
				const viewDistance = virtualImage.distanceTo(pose.position);
				const projectedTexelPx = focalPx * (captureTexelWorld / viewDistance);
				const tolerancePx = +Math.max(2, projectedTexelPx).toFixed(3);

				const frame = await render(poseCamera, `planar-marker-${pose.name}`);
				let count = 0;
				let sx = 0;
				let sy = 0;
				for (let row = 0; row < frame.height; row += 1) {
					for (let column = 0; column < frame.width; column += 1) {
						const offset = (row * frame.width + column) * 4;
						const r = frame.pixels[offset]! / 255;
						const g = frame.pixels[offset + 1]! / 255;
						const b = frame.pixels[offset + 2]! / 255;
						if (r > 0.45 && b > 0.45 && r - g > 0.25 && b - g > 0.25) {
							count += 1;
							sx += column;
							sy += row;
						}
					}
				}
				if (count === 0) throw new Error(`planar marker pose ${pose.name} reflected 0 pixels`);
				const centroid: [number, number] = [+(sx / count).toFixed(3), +(sy / count).toFixed(3)];
				const errorPx = +Math.hypot(centroid[0] - expected[0], centroid[1] - expected[1]).toFixed(3);
				poseResults.push({
					pose: pose.name,
					expected: [+expected[0].toFixed(3), +expected[1].toFixed(3)],
					centroid,
					pixels: count,
					errorPx,
					tolerancePx,
					exitErrorM: +exitErrorM.toFixed(4),
					png: frame.png,
				});
			}
			const poseShiftPx = +Math.hypot(
				poseResults[0]!.centroid[0] - poseResults[1]!.centroid[0],
				poseResults[0]!.centroid[1] - poseResults[1]!.centroid[1],
			).toFixed(3);
			const maxErrorPx = Math.max(...poseResults.map((entry) => entry.errorPx));
			const maxTolerancePx = Math.max(...poseResults.map((entry) => entry.tolerancePx));
			return {
				poses: poseResults,
				poseShiftPx,
				pixels: Math.min(...poseResults.map((entry) => entry.pixels)),
				errorPx: +maxErrorPx.toFixed(3),
				tolerancePx: +maxTolerancePx.toFixed(3),
				size: 512,
				captureSize: report.size,
			};
		} finally {
			chart.visible = savedChart;
			mirrorGroup.visible = savedMirror;
			marker.visible = savedMarker;
			if (caster !== null) caster.visible = savedCaster;
		}
	}

	async function verifyRecovery() {
		build();
		const recovered = await waitForState(
			(state) => state.phase === 'local' && state.local.installs > 0,
			'generation recovery rebuild',
		);
		await settle();
		const faceReport = await faces('generation-recovery');
		disposeShellRegistration?.();
		disposeShellRegistration = null;
		disposeContentRegistration?.();
		disposeContentRegistration = null;
		disposeChartRegistration?.();
		disposeChartRegistration = null;
		disposeMirrorRegistration?.();
		disposeMirrorRegistration = null;
		root.removeFromParent();
		stage.markWorldChanged();
		await settle();
		await control.disposeLocal();
		await settle();
		return {
			generation,
			rendererId,
			installs: recovered.local.installs,
			staleCaptures: recovered.local.staleCaptures,
			activeTargets: recovered.local.resources.activeTargets,
			globalLiveProducts: recovered.globalLiveProducts,
			faceCount: faceReport.perFace.length,
			afterTeardownTargets: control.state().local.resources.totalTargets,
		};
	}

	return { run, planarMarker, verifyRecovery, state: () => control.state() };
}
