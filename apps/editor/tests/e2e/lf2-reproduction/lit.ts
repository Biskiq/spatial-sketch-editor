/**
 * The LF2 lit qualification scene: real Lambert surfaces under a white π
 * directional light (sky, fog and shadows off), and real P9 Artwork bodies built by
 * the product's own `describeSceneArtwork` + `buildArtworkBody` through the
 * product's `MaterialStore` and `GeometryStore`.
 *
 * Lambert with irradiance π reproduces albedo, so every patch has a closed-form
 * expectation: the sRGB tuple itself (Gate A's oracle).
 */
import { CanvasTexture, DirectionalLight, Group, Mesh, PlaneGeometry, SRGBColorSpace, TextureLoader } from 'three';
import { createGeometryStore } from '$lib/render/resources/geometry-store';
import { createMaterialStore } from '$lib/render/resources/material-store';
import { buildArtworkBody } from '$lib/render/artwork/artwork-render-body';
import { describeSceneArtwork } from '$lib/render/artwork/artwork-render-description';
import { DEFAULT_SOLID_WOOD_RECIPE } from '@portfolio/project-model/materials';
import { buildSolidWoodMaterialPlan } from '$lib/render/materials/solid-wood-plan';
import type { Rect } from './chart';

type Rgb = readonly [number, number, number];

/** Gate A's 18 patches (`1a669fb1`, `PATCH_VALUES`), verbatim. */
export const GATE_A_PATCHES: readonly (readonly [string, Rgb])[] = [
	['neutral-mid', [128, 128, 128]],
	['neutral-dark', [52, 52, 52]],
	['neutral-light', [220, 220, 220]],
	['skin-warm', [196, 150, 120]],
	['pigment-red', [178, 42, 38]],
	['pigment-blue', [40, 72, 158]],
	['pigment-green', [58, 118, 68]],
	['textile-dark', [42, 38, 52]],
	['paper-warm', [228, 214, 186]],
	['pigment-cyan', [40, 140, 150]],
	['pigment-magenta', [160, 50, 120]],
	['pigment-yellow', [220, 190, 60]],
	['near-black', [18, 18, 20]],
	['near-white', [240, 236, 230]],
	['metal-brass', [190, 150, 80]],
	['wood-warm', [110, 70, 40]],
	['grey-25', [64, 64, 64]],
	['grey-75', [192, 192, 192]],
];
/** The 16 mid-tones: Gate A excludes near-black and near-white from the mean. */
export const MID_TONE_IDS = GATE_A_PATCHES.map(([id]) => id).filter((id) => id !== 'near-black' && id !== 'near-white');

/** The print: 4 × 3 pigment blocks, warm and cool, with a near-white and a cool-white block. */
export const PRINT_BLOCKS: readonly Rgb[] = [
	[178, 42, 38], [40, 72, 158], [58, 118, 68], [40, 140, 150],
	[160, 50, 120], [220, 190, 60], [196, 150, 120], [240, 236, 230],
	[190, 150, 80], [110, 70, 40], [228, 214, 186], [226, 234, 240],
];

export const BRIGHT_BACKING: Rgb = [235, 235, 235];
export const DARK_BACKING: Rgb = [24, 24, 28];
export const CUT_RED: Rgb = [178, 42, 38];
export const CUT_BLUE: Rgb = [40, 72, 158];
export const HALF_ALPHA_SRGB: Rgb = [40, 72, 158];
export const HALF_ALPHA = 128 / 255;

const PX_PER_METER = 100;
const hex = (rgb: Rgb): string => `#${rgb.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
/** World (origin centre, y up) → canvas CSS px rect for a centred box. */
const centred = (cx: number, cy: number, w: number, h: number): Rect => ({ x: Math.round(480 + cx - w / 2), y: Math.round(300 - cy - h / 2), w, h });

export type LitContent = {
	readonly group: Group;
	readonly regions: {
		readonly patches: readonly { readonly id: string; readonly rect: Rect; readonly srgb: Rgb }[];
		readonly print: readonly { readonly rect: Rect; readonly srgb: Rgb }[];
		/** Whole-artwork boxes: every pixel of the frame, mat, image and edges. */
		readonly artworks: readonly { readonly name: string; readonly rect: Rect }[];
		/** A sample inside the print's frame face and inside its Mat border. */
		readonly frameFace: Rect;
		readonly matBorder: Rect;
		readonly cutBright: { readonly redInterior: Rect; readonly blueInterior: Rect; readonly edge: Rect; readonly backing: Rect };
		readonly cutDark: { readonly redInterior: Rect; readonly blueInterior: Rect; readonly edge: Rect; readonly backing: Rect };
		readonly halfBright: { readonly interior: Rect; readonly backing: Rect };
		readonly halfDark: { readonly interior: Rect; readonly backing: Rect };
		readonly wood: Rect | null;
	};
	readonly stores: { readonly materials: ReturnType<typeof createMaterialStore>; readonly geometry: ReturnType<typeof createGeometryStore> };
	dispose(): void;
};

function patchPlane(unit: number, cx: number, cy: number, w: number, h: number, srgb: Rgb, stores: LitContent['stores'], z = 0): Mesh {
	const lease = stores.materials.acquire({ kind: 'lambert', color: hex(srgb) });
	const mesh = new Mesh(new PlaneGeometry(w * unit, h * unit), lease.material);
	mesh.position.set(cx * unit, cy * unit, z * unit);
	return mesh;
}

async function loadTexture(canvas: HTMLCanvasElement): Promise<CanvasTexture> {
	// Decoded like the product: a PNG through the TextureLoader, not a canvas upload.
	const texture = await new TextureLoader().loadAsync(canvas.toDataURL('image/png'));
	texture.colorSpace = SRGBColorSpace;
	return texture as unknown as CanvasTexture;
}

function printCanvas(): HTMLCanvasElement {
	const canvas = document.createElement('canvas');
	canvas.width = 120;
	canvas.height = 90;
	const g = canvas.getContext('2d') as CanvasRenderingContext2D;
	PRINT_BLOCKS.forEach((c, i) => {
		g.fillStyle = hex(c);
		g.fillRect((i % 4) * 30, Math.floor(i / 4) * 30, 30, 30);
	});
	return canvas;
}

/** Left half opaque red, top-right quadrant opaque blue, bottom-right transparent: pixel-aligned hard cuts. */
function cutCanvas(): HTMLCanvasElement {
	const canvas = document.createElement('canvas');
	canvas.width = 64;
	canvas.height = 64;
	const g = canvas.getContext('2d') as CanvasRenderingContext2D;
	g.fillStyle = hex(CUT_RED);
	g.fillRect(0, 0, 32, 64);
	g.fillStyle = hex(CUT_BLUE);
	g.fillRect(32, 0, 32, 32);
	return canvas;
}

function halfCanvas(): HTMLCanvasElement {
	const canvas = document.createElement('canvas');
	canvas.width = 64;
	canvas.height = 64;
	const g = canvas.getContext('2d') as CanvasRenderingContext2D;
	g.fillStyle = `rgba(${HALF_ALPHA_SRGB.join(',')},${HALF_ALPHA})`;
	g.fillRect(0, 0, 64, 64);
	return canvas;
}

export async function buildLit(unit: number): Promise<LitContent> {
	const stores = { materials: createMaterialStore(), geometry: createGeometryStore() };
	const group = new Group();
	const light = new DirectionalLight(0xffffff, Math.PI);
	light.position.set(0, 0, 50 * unit);
	group.add(light, light.target);
	// Black ground behind everything.
	group.add(patchPlane(unit, 0, 0, 1000, 640, [0, 0, 0], stores, -50));

	const patches = GATE_A_PATCHES.map(([id, srgb], i) => {
		const cx = -430 + (i % 6) * 84;
		const cy = 240 - Math.floor(i / 6) * 84;
		group.add(patchPlane(unit, cx, cy, 72, 72, srgb, stores));
		return { id, srgb, rect: centred(cx, cy, 40, 40) };
	});

	const artworks: { name: string; rect: Rect }[] = [];
	let frameFace: Rect = { x: 0, y: 0, w: 0, h: 0 };
	let matBorder: Rect = { x: 0, y: 0, w: 0, h: 0 };
	const place = async (
		name: string,
		canvas: HTMLCanvasElement,
		cx: number,
		cy: number,
		widthMeters: number,
		transparent: boolean,
		frame: boolean,
	): Promise<void> => {
		const entity = {
			id: name,
			kind: 'artwork',
			position: [0, 0, 0],
			rotation: [0, 0, 0],
			source: { kind: 'image', assetId: `00000000-0000-4000-8000-${String(artworks.length).padStart(12, '0')}`, mime: 'image/png', pixelWidth: canvas.width, pixelHeight: canvas.height, byteLength: 1 },
			widthMeters,
			...(frame ? { frame: { style: 'gallery', mat: true, color: 'walnut' } } : {}),
		};
		const item = describeSceneArtwork(entity as never);
		const holder = new Group();
		buildArtworkBody(holder, item, { texture: await loadTexture(canvas), transparent }, stores.materials, stores.geometry, false);
		holder.scale.setScalar(unit * PX_PER_METER);
		holder.position.set(cx * unit, cy * unit, 0.5 * unit);
		group.add(holder);
		const outer = frame && item.frame !== null && item.frame.geometry.kind === 'artwork-frame' ? item.frame.geometry : null;
		const w = (outer?.outerWidth ?? item.imageSize[0]) * PX_PER_METER;
		const h = (outer?.outerHeight ?? item.imageSize[1]) * PX_PER_METER;
		artworks.push({ name, rect: centred(cx, cy, Math.ceil(w), Math.ceil(h)) });
		if (outer !== null && item.mat !== null && item.mat.geometry.kind === 'artwork-mat') {
			const face = outer.faceMeters * PX_PER_METER;
			frameFace = centred(cx, cy + h / 2 - face / 2, Math.floor(w * 0.6), Math.max(2, Math.floor(face * 0.5)));
			const matH = item.mat.geometry.height * PX_PER_METER;
			const border = (matH - item.imageSize[1] * PX_PER_METER) / 2;
			matBorder = centred(cx, cy + (item.imageSize[1] * PX_PER_METER) / 2 + border / 2, Math.floor(w * 0.5), Math.max(2, Math.floor(border * 0.5)));
		}
	};

	// C1 coexistence witness (`?wood=1`): a lit solid-wood/v1 panel through the
	// product MaterialStore, outside every measured region. It must leave each
	// Artwork and chart reading unchanged under the plan's own thresholds.
	let wood: Rect | null = null;
	if (typeof location !== 'undefined' && new URLSearchParams(location.search).get('wood') === '1') {
		const lease = stores.materials.acquire({
			kind: 'standard',
			color: '#ffffff',
			roughness: 0.5,
			metalness: 0,
			solidWood: buildSolidWoodMaterialPlan({ recipe: DEFAULT_SOLID_WOOD_RECIPE, memberKey: 'lf2-coexistence' }),
		});
		const panel = new Mesh(new PlaneGeometry(1.2, 1.2), lease.material);
		panel.scale.setScalar(unit * PX_PER_METER);
		panel.position.set(390 * unit, -140 * unit, 0.5 * unit);
		group.add(panel);
		wood = centred(390, -140, 80, 80);
	}

	// The framed print.
	await place('print', printCanvas(), 200, 170, 1.6, false, true);
	const printCx = 200;
	const printCy = 170;
	const print = PRINT_BLOCKS.map((srgb, i) => ({
		srgb,
		// The image is 160 × 120 px at scale 100 px/m; each block is 40 × 40 px.
		rect: centred(printCx - 60 + (i % 4) * 40, printCy + 40 - Math.floor(i / 4) * 40, 20, 20),
	}));

	// Alpha-cut and half-alpha, each over a bright and a dark backing.
	const backing = (cx: number, srgb: Rgb): void => {
		group.add(patchPlane(unit, cx, -140, 150, 150, srgb, stores, -5));
	};
	/** The backing's visible strip beside the 120 px image. */
	const strip = (cx: number): Rect => centred(cx + 67, -140, 8, 100);
	const cutBrightX = -380;
	const cutDarkX = -200;
	const halfBrightX = -20;
	const halfDarkX = 160;
	backing(cutBrightX, BRIGHT_BACKING);
	backing(cutDarkX, DARK_BACKING);
	backing(halfBrightX, BRIGHT_BACKING);
	backing(halfDarkX, DARK_BACKING);
	await place('cut-bright', cutCanvas(), cutBrightX, -140, 1.2, true, false);
	await place('cut-dark', cutCanvas(), cutDarkX, -140, 1.2, true, false);
	await place('half-bright', halfCanvas(), halfBrightX, -140, 1.2, true, false);
	await place('half-dark', halfCanvas(), halfDarkX, -140, 1.2, true, false);

	// Image is 120 × 120 px: left half red, top-right blue, bottom-right transparent.
	const cut = (cx: number) => ({
		redInterior: centred(cx - 30, -140, 30, 70),
		blueInterior: centred(cx + 30, -140 + 30, 30, 20),
		// The hard vertical cut at the image's centre line, one pixel wide ± a band.
		edge: centred(cx, -140 - 30, 14, 40),
	});
	return {
		group,
		regions: {
			patches,
			print,
			artworks,
			frameFace,
			matBorder,
			cutBright: { ...cut(cutBrightX), backing: strip(cutBrightX) },
			cutDark: { ...cut(cutDarkX), backing: strip(cutDarkX) },
			halfBright: { interior: centred(halfBrightX, -140, 60, 60), backing: strip(halfBrightX) },
			halfDark: { interior: centred(halfDarkX, -140, 60, 60), backing: strip(halfDarkX) },
			wood,
		},
		stores,
		dispose() {
			stores.materials.dispose?.();
			stores.geometry.dispose?.();
		},
	};
}
