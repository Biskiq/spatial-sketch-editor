/**
 * G3 navigation · browser GPU decode probe.
 *
 * Uses the production TSL table sampler (`createSolidNavigationMaterial` +
 * `createSolidNavigationTableTextures`) with a synthetic table whose lookup
 * maps every one of the 6 × 8 × 8 face cells to a unique patch id (including
 * boundary ids 254, 255, 256 and 383) and whose 5-texel records are unique for
 * every (patch, direction-row). It renders one pixel per (lookup cell,
 * direction node) pair = 384 × 216 = 82,944 queries on the selected backend and
 * compares every decoded field with the CPU mirror `sampleSolidExitTable`.
 */
import {
	HalfFloatType,
	LinearSRGBColorSpace,
	Mesh,
	MeshBasicNodeMaterial,
	NoToneMapping,
	OrthographicCamera,
	PlaneGeometry,
	RenderTarget,
	Scene,
	WebGPURenderer,
} from 'three/webgpu';
import { float, floor, select, uv, vec4 } from 'three/tsl';
import {
	octEncode,
	sampleSolidExitTable,
	SOLID_EXIT_DIRECTION_COUNT,
	SOLID_EXIT_DIRECTION_FACE_RES,
	SOLID_EXIT_DIRECTION_INTERVALS,
	SOLID_EXIT_INTERVALS_PER_FACE,
	SOLID_EXIT_LOOKUP_RES,
	SOLID_EXIT_TEXELS,
	type SolidExitTable,
} from '../../../src/lib/render/optics/solid-exit-table';
import {
	createSolidNavigationMaterial,
	createSolidNavigationTableTextures,
} from '../../../src/lib/render/resources/solid-navigation-material';
import { solidMedium } from '../../../src/lib/render/optical/solid-medium';

type V3 = readonly [number, number, number];
type Any = any;

const W = 6 * SOLID_EXIT_LOOKUP_RES * SOLID_EXIT_LOOKUP_RES; // 384 lookup cells
const H = SOLID_EXIT_DIRECTION_COUNT; // 216 direction nodes
const PATCHES = W;
const medium = solidMedium({
	transmittance: [1, 1, 1],
	distance: 1,
	refraction: { kind: 'constant', ior: 1.5 },
	roughness: 0,
});

const norm = (v: V3): V3 => {
	const l = Math.hypot(v[0], v[1], v[2]);
	return [v[0] / l, v[1] / l, v[2] / l];
};

function pointForCell(col: number): { point: V3; normal: V3 } {
	const face = Math.floor(col / (SOLID_EXIT_LOOKUP_RES * SOLID_EXIT_LOOKUP_RES));
	const cell = col % (SOLID_EXIT_LOOKUP_RES * SOLID_EXIT_LOOKUP_RES);
	const cx = cell % SOLID_EXIT_LOOKUP_RES;
	const cy = Math.floor(cell / SOLID_EXIT_LOOKUP_RES);
	const a = (cx * 2 + 1) / SOLID_EXIT_LOOKUP_RES - 1;
	const b = (cy * 2 + 1) / SOLID_EXIT_LOOKUP_RES - 1;
	switch (face) {
		case 0:
			return { point: [1, b, a], normal: [1, 0, 0] };
		case 1:
			return { point: [-1, b, -a], normal: [-1, 0, 0] };
		case 2:
			return { point: [a, 1, -b], normal: [0, 1, 0] };
		case 3:
			return { point: [a, -1, b], normal: [0, -1, 0] };
		case 4:
			return { point: [-a, b, 1], normal: [0, 0, 1] };
		default:
			return { point: [a, b, -1], normal: [0, 0, -1] };
	}
}

function directionForRow(row: number): V3 {
	const dface = Math.floor(row / SOLID_EXIT_DIRECTION_FACE_RES ** 2);
	const rem = row % SOLID_EXIT_DIRECTION_FACE_RES ** 2;
	const diy = Math.floor(rem / SOLID_EXIT_DIRECTION_FACE_RES);
	const dix = rem % SOLID_EXIT_DIRECTION_FACE_RES;
	const u = dix / (SOLID_EXIT_DIRECTION_FACE_RES - 1);
	const v = diy / (SOLID_EXIT_DIRECTION_FACE_RES - 1);
	const x = u * 2 - 1;
	const y = v * 2 - 1;
	switch (dface) {
		case 0:
			return norm([1, y, x]);
		case 1:
			return norm([-1, y, -x]);
		case 2:
			return norm([x, 1, -y]);
		case 3:
			return norm([x, -1, y]);
		case 4:
			return norm([-x, y, 1]);
		default:
			return norm([x, y, -1]);
	}
}

function syntheticTable(): SolidExitTable {
	const lookup = new Float32Array(6 * SOLID_EXIT_LOOKUP_RES ** 2);
	for (let i = 0; i < lookup.length; i += 1) lookup[i] = i;
	const support = new Uint8Array(
		PATCHES * 6 * SOLID_EXIT_INTERVALS_PER_FACE,
	).fill(1);
	const width = PATCHES * SOLID_EXIT_TEXELS;
	const rows = SOLID_EXIT_DIRECTION_COUNT + 1;
	const table = new Float32Array(width * rows * 4);
	const patchReps = new Float32Array(PATCHES * 3);
	for (let p = 0; p < PATCHES; p += 1) {
		for (let r = 0; r < SOLID_EXIT_DIRECTION_COUNT; r += 1) {
			const base = (r * width + p * SOLID_EXIT_TEXELS) * 4;
			// Normal and final internal direction vary smoothly with (p, r).
			const theta = 0.1 + 0.15 * ((r % 12) / 11);
			const phi = 0.2 * (p % 8);
			const n: V3 = [Math.sin(theta) * Math.cos(phi), Math.sin(theta) * Math.sin(phi), Math.cos(theta)];
			const internal = norm([n[0] + 0.02, n[1] + 0.01, n[2] + 0.05]);
			const [nu, nv] = octEncode(n);
			const [iu, iv] = octEncode(internal);
			table[base] = p; // offset.x encodes patch id
			table[base + 1] = r; // offset.y encodes direction row
			table[base + 2] = 0;
			table[base + 3] = r + 1; // TIR-chain distance scalar
			table[base + 4] = nu;
			table[base + 5] = nv;
			table[base + 6] = iu;
			table[base + 7] = iv;
			// Offset gradients (only z nonzero so identifiers stay exact).
			table[base + 8] = 0;
			table[base + 9] = 0;
			table[base + 10] = 0.01 * ((p % 7) + 1);
			table[base + 11] = 0;
			table[base + 12] = 0;
			table[base + 13] = 0.01 * ((r % 5) + 1);
			// Tangent normal gradients.
			table[base + 14] = 0.002 * ((p % 5) - 2);
			table[base + 15] = 0.001 * ((r % 7) - 3);
			table[base + 16] = 0.003 * ((p % 3) - 1);
			table[base + 17] = 0.002 * ((r % 5) - 2);
			table[base + 18] = 3; // valid + TIR count 1
			table[base + 19] = p + 1; // branch tag constant across a patch
		}
	}
	const cpuBytes = lookup.byteLength + support.byteLength + table.byteLength;
	return {
		key: 'decode-synthetic|0|1.5',
		mesh: 'decode-synthetic',
		medium: medium.key,
		materialIndices: [0],
		bounds: { min: [-1, -1, -1], max: [1, 1, 1] },
		center: [0, 0, 0],
		half: [1, 1, 1],
		ior: 1.5,
		patchCount: PATCHES,
		patchRes: SOLID_EXIT_LOOKUP_RES,
		directionFaceRes: SOLID_EXIT_DIRECTION_FACE_RES,
		directionCount: SOLID_EXIT_DIRECTION_COUNT,
		lookup,
		support,
		table,
		patchReps,
		cpuBytes,
		gpuBytes: cpuBytes,
		bytes: cpuBytes * 2,
		scratchBytes: 0,
		transferBytes: cpuBytes,
		labels: ['solid-navigation-table'],
		stats: {
			triangles: 0,
			samples: 0,
			branches: PATCHES,
			patches: PATCHES,
			subdivisions: 0,
			discardedPatches: 0,
			maxDepth: 0,
			refusedNodes: 0,
			refusedIntervals: 0,
			invalidCells: 0,
			validationCasts: 0,
			casts: 0,
			scratchBytes: 0,
			milliseconds: 0,
		},
	};
}

function halfToFloat(h: number) {
	const s = h & 0x8000 ? -1 : 1;
	const e = (h >> 10) & 0x1f;
	const f = h & 0x3ff;
	if (e === 0) return s * 2 ** -14 * (f / 1024);
	if (e === 31) return f ? Number.NaN : s * Number.POSITIVE_INFINITY;
	return s * 2 ** (e - 15) * (1 + f / 1024);
}

async function readPass(
	renderer: WebGPURenderer,
	sampler: (entry: Any, normal: Any, direction: Any) => Any,
	pass: number,
): Promise<Float32Array> {
	// Pixel coordinate (0..W-1, 0..H-1) chooses lookup cell and direction row.
	const px = floor(uv().x.mul(W));
	const py = floor(uv().y.mul(H));
	const col = px;
	const row = py;
	const face = floor(col.div(SOLID_EXIT_LOOKUP_RES ** 2));
	const cell = col.sub(face.mul(SOLID_EXIT_LOOKUP_RES ** 2));
	const cx = cell.sub(floor(cell.div(SOLID_EXIT_LOOKUP_RES)).mul(SOLID_EXIT_LOOKUP_RES));
	const cy = floor(cell.div(SOLID_EXIT_LOOKUP_RES));
	const a = cx.add(0.5).mul(2 / SOLID_EXIT_LOOKUP_RES).sub(1);
	const b = cy.add(0.5).mul(2 / SOLID_EXIT_LOOKUP_RES).sub(1);
	const f = face;
	const point: Any = select(
		f.lessThan(0.5),
		vec4(1, b, a, 0),
		select(
			f.lessThan(1.5),
			vec4(-1, b, a.negate(), 0),
			select(
				f.lessThan(2.5),
				vec4(a, 1, b.negate(), 0),
				select(
					f.lessThan(3.5),
					vec4(a, -1, b, 0),
					select(f.lessThan(4.5), vec4(a.negate(), b, 1, 0), vec4(a, b, -1, 0)),
				),
			),
		),
	).xyz;
	const normal: Any = select(
		f.lessThan(0.5),
		vec4(1, 0, 0, 0),
		select(
			f.lessThan(1.5),
			vec4(-1, 0, 0, 0),
			select(
				f.lessThan(2.5),
				vec4(0, 1, 0, 0),
				select(
					f.lessThan(3.5),
					vec4(0, -1, 0, 0),
					select(f.lessThan(4.5), vec4(0, 0, 1, 0), vec4(0, 0, -1, 0)),
				),
			),
		),
	).xyz;

	const dface = floor(row.div(SOLID_EXIT_DIRECTION_FACE_RES ** 2));
	const rem = row.sub(dface.mul(SOLID_EXIT_DIRECTION_FACE_RES ** 2));
	const diy = floor(rem.div(SOLID_EXIT_DIRECTION_FACE_RES));
	const dix = rem.sub(diy.mul(SOLID_EXIT_DIRECTION_FACE_RES));
	const u = dix.div(SOLID_EXIT_DIRECTION_FACE_RES - 1);
	const v = diy.div(SOLID_EXIT_DIRECTION_FACE_RES - 1);
	const dx = u.mul(2).sub(1);
	const dy = v.mul(2).sub(1);
	const dir: Any = select(
		dface.lessThan(0.5),
		vec4(1, dy, dx, 0),
		select(
			dface.lessThan(1.5),
			vec4(-1, dy, dx.negate(), 0),
			select(
				dface.lessThan(2.5),
				vec4(dx, 1, dy.negate(), 0),
				select(
					dface.lessThan(3.5),
					vec4(dx, -1, dy, 0),
					select(dface.lessThan(4.5), vec4(dx.negate(), dy, 1, 0), vec4(dx, dy, -1, 0)),
				),
			),
		),
	).xyz.normalize();

	const result = sampler(point, normal, dir);
	// Alpha is owned by material opacity, so all decoded values use RGB only.
	let color: Any;
	if (pass === 0) {
		const code = select(result.valid, float(1).sub(result.tir.div(16)), 0.0);
		color = vec4(code, result.offset.x.div(512), result.offset.y.div(256), 1);
	} else if (pass === 1)
		color = vec4(result.offset.z.div(128).add(0.5), result.distance.div(256), result.transmission, 1);
	else if (pass === 2)
		color = vec4(
			result.normal.x.mul(0.5).add(0.5),
			result.normal.y.mul(0.5).add(0.5),
			result.normal.z.mul(0.5).add(0.5),
			1,
		);
	else
		color = vec4(
			result.direction.x.mul(0.5).add(0.5),
			result.direction.y.mul(0.5).add(0.5),
			result.direction.z.mul(0.5).add(0.5),
			1,
		);

	const material = new MeshBasicNodeMaterial();
	material.colorNode = color;
	const scene = new Scene();
	const mesh = new Mesh(new PlaneGeometry(2, 2), material);
	scene.add(mesh);
	const camera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
	camera.position.set(0, 0, 1);
	const target = new RenderTarget(W, H, { type: HalfFloatType, colorSpace: LinearSRGBColorSpace });
	renderer.setRenderTarget(target);
	renderer.render(scene, camera);
	const data = (await renderer.readRenderTargetPixelsAsync(target, 0, 0, W, H)) as
		| Uint16Array
		| Float32Array;
	renderer.setRenderTarget(null);
	const out = new Float32Array(W * H * 4);
	if (data instanceof Float32Array) out.set(data.subarray(0, out.length));
	else for (let i = 0; i < out.length; i += 1) out[i] = halfToFloat(data[i]!);
	target.dispose();
	mesh.geometry.dispose();
	material.dispose();
	return out;
}

declare global {
	interface Window {
		runG3DecodeProbe(backend: 'webgpu' | 'webgl2'): Promise<unknown>;
	}
}

window.runG3DecodeProbe = async (backend) => {
	const canvas = document.createElement('canvas');
	canvas.width = W;
	canvas.height = H;
	document.body.append(canvas);
	const renderer = new WebGPURenderer({ canvas, antialias: false, forceWebGL: backend === 'webgl2' });
	renderer.setPixelRatio(1);
	renderer.setSize(W, H);
	await renderer.init();
	renderer.toneMapping = NoToneMapping;
	renderer.outputColorSpace = LinearSRGBColorSpace;
	const active = (renderer.backend as { isWebGPUBackend?: boolean }).isWebGPUBackend ? 'webgpu' : 'webgl2';
	const table = syntheticTable();
	const textures = createSolidNavigationTableTextures(table);
	const original = new MeshBasicNodeMaterial();
	const navigation = createSolidNavigationMaterial({ table, textures, medium, original });
	const passes: Float32Array[] = [];
	for (let pass = 0; pass < 4; pass += 1) {
		passes.push(await readPass(renderer, navigation.sampleTable, pass));
	}
	const expected: Float32Array[] = [
		new Float32Array(W * H * 4),
		new Float32Array(W * H * 4),
		new Float32Array(W * H * 4),
		new Float32Array(W * H * 4),
	];
	let invalidCpu = 0;
	for (let row = 0; row < H; row += 1) {
		const direction = directionForRow(row);
		for (let col = 0; col < W; col += 1) {
			const { point, normal } = pointForCell(col);
			const q = sampleSolidExitTable(table, point, normal, direction);
			const i = (row * W + col) * 4;
			if (!q.valid) invalidCpu += 1;
			expected[0]![i] = q.valid ? 1 - q.tir / 16 : 0;
			expected[0]![i + 1] = q.offset[0] / 512;
			expected[0]![i + 2] = q.offset[1] / 256;
			expected[1]![i] = q.offset[2] / 128 + 0.5;
			expected[1]![i + 1] = q.distance / 256;
			expected[1]![i + 2] = q.transmission;
			expected[1]![i + 3] = 0;
			expected[2]![i] = q.normal[0] * 0.5 + 0.5;
			expected[2]![i + 1] = q.normal[1] * 0.5 + 0.5;
			expected[2]![i + 2] = q.normal[2] * 0.5 + 0.5;
			expected[3]![i] = q.direction[0] * 0.5 + 0.5;
			expected[3]![i + 1] = q.direction[1] * 0.5 + 0.5;
			expected[3]![i + 2] = q.direction[2] * 0.5 + 0.5;
		}
	}
	// Determine readback row order (WebGL2 is bottom-up, WebGPU top-down).
	const rowErrors = (flip: boolean) => {
		let error = 0;
		for (let y = 0; y < H; y += 1) {
			const sy = flip ? y : H - 1 - y;
			for (let x = 0; x < W; x += 1) {
				const raw = (y * W + x) * 4;
				const exp = (sy * W + x) * 4;
				// Row id lives in channel 2; compare it so vertical order is unambiguous.
				error += Math.abs(passes[0]![raw + 1]! - expected[0]![exp + 1]!);
				error += Math.abs(passes[0]![raw + 2]! - expected[0]![exp + 2]!);
			}
		}
		return error;
	};
	const flipped = rowErrors(true) <= rowErrors(false);
	const maxError = [0, 0, 0, 0];
	const mismatches = [0, 0, 0, 0];
	const tolerances = [
		[0.01, 2 / 512, 2 / 256, 0.01],
		[0.005, 2 / 256, 0.005, 0.01],
		[0.006, 0.006, 0.006, 0.01],
		[0.006, 0.006, 0.006, 0.01],
	];
	let boundaryVerified = 0;
	const boundaryIds = [254, 255, 256, 383];
	const seenBoundary = new Set<number>();
	for (let y = 0; y < H; y += 1) {
		const sy = flipped ? y : H - 1 - y;
		for (let x = 0; x < W; x += 1) {
			const raw = (y * W + x) * 4;
			const exp = (sy * W + x) * 4;
			for (let pass = 0; pass < 4; pass += 1) {
				for (let c = 0; c < 3; c += 1) {
					const e = Math.abs(passes[pass]![raw + c]! - expected[pass]![exp + c]!);
					if (e > maxError[pass]!) maxError[pass] = e;
					if (e > tolerances[pass]![c]!) mismatches[pass] += 1;
				}
			}
			const decodedPatch = Math.round(passes[0]![raw + 1]! * 512);
			const decodedRow = Math.round(passes[0]![raw + 2]! * 256);
			const expectedPatch = Math.round(expected[0]![exp + 1]! * 512);
			const expectedRow = Math.round(expected[0]![exp + 2]! * 256);
			if (decodedPatch !== x || decodedPatch !== expectedPatch || decodedRow !== expectedRow)
				mismatches[0] += 1;
			if (boundaryIds.includes(decodedPatch)) seenBoundary.add(decodedPatch);
		}
	}
	for (const id of boundaryIds) if (seenBoundary.has(id)) boundaryVerified += 1;
	const gates = {
		cpuSamplesValid: invalidCpu === 0,
		everyPixelCompared: passes.every((pass) => pass.length === W * H * 4),
		boundaryIdsVerified: boundaryVerified === boundaryIds.length,
		zeroDecodeMismatches: mismatches.every((count) => count === 0),
	};
	const result = {
		backend,
		active,
		width: W,
		height: H,
		queries: W * H,
		lookupCells: W,
		directionNodes: H,
		faces: 6,
		boundaryPatchIds: boundaryIds,
		boundaryVerified,
		readbackFlipped: flipped,
		invalidCpu,
		maxError: maxError.map((value) => +value.toFixed(6)),
		mismatches,
		gates,
		pass: Object.values(gates).every(Boolean),
		errors: [],
	};
	navigation.dispose();
	textures.dispose();
	original.dispose();
	renderer.dispose();
	canvas.remove();
	return result;
};
