import {
	Color,
	DoubleSide,
	Group,
	LinearSRGBColorSpace,
	Mesh,
	MeshBasicMaterial,
	PlaneGeometry,
	Scene,
	Vector3,
} from 'three';

export type Vec3 = [number, number, number];

export type PanelSpec = {
	readonly name: string;
	/** World axis (0 = X, 1 = Y, 2 = Z) of the panel's supporting plane. */
	readonly axis: 0 | 1 | 2;
	readonly sign: 1 | -1;
	/** Coordinates on the plane's other two axes, in panel-local order. */
	readonly u: number;
	readonly v: number;
	readonly half: number;
	readonly rgb: Vec3;
};

const DISTANCE = 2;

/**
 * A non-overlapping HDR specimen around the capture origin. Each panel sits
 * on one of the six planes at distance 2; every ray that misses all panels sees
 * the linear background. The CPU reference below evaluates this same analytic
 * scene without reading the GPU capture, so face orientation or shader
 * mistakes cannot hide inside a self-comparison.
 */
export const BACKGROUND: Vec3 = [0.04, 0.06, 0.08];

export const PANELS: readonly PanelSpec[] = [
	// The central HDR texel on +X: strong red highlight.
	{ name: 'hdr-red', axis: 0, sign: 1, u: 0, v: 0, half: 0.18, rgb: [8, 0.2, 0.1] },
	// Two differently coloured panels close to the +X/+Z cube seam.
	{ name: 'seam-green', axis: 0, sign: 1, u: 0, v: 1.55, half: 0.35, rgb: [0.1, 6, 0.2] },
	{ name: 'seam-blue', axis: 2, sign: 1, u: 1.55, v: 0, half: 0.35, rgb: [0.2, 0.4, 7] },
	// A broad whitish highlight on +Y for the rough-lobe check.
	{ name: 'rough-white', axis: 1, sign: 1, u: 0, v: 0, half: 0.45, rgb: [2.2, 2.4, 2.6] },
	// Reference panels on the remaining faces so every face carries energy.
	{ name: 'minus-x', axis: 0, sign: -1, u: 0, v: 0, half: 0.4, rgb: [0.8, 0.15, 0.8] },
	{ name: 'minus-y', axis: 1, sign: -1, u: 0, v: 0, half: 0.35, rgb: [0.15, 0.8, 0.8] },
	{ name: 'minus-z', axis: 2, sign: -1, u: 0, v: 0, half: 0.5, rgb: [0.9, 0.9, 0.2] },
];

/** World-space centre and orientation of a panel, matching `analyticRadiance`. */
function panelWorld(panel: PanelSpec): { position: Vec3; rotation: Vec3 } {
	const plane = panel.sign * DISTANCE;
	const rotation: Vec3 =
		panel.axis === 0
			? [0, Math.PI / 2, 0]
			: panel.axis === 1
				? [Math.PI / 2, 0, 0]
				: [0, 0, 0];
	const position: Vec3 =
		panel.axis === 0
			? [plane, panel.u, panel.v]
			: panel.axis === 1
				? [panel.u, plane, panel.v]
				: [panel.u, panel.v, plane];
	return { position, rotation };
}

export function createSpecimen(): { scene: Scene; root: Group } {
	const scene = new Scene();
	const background = new Color().setRGB(
		BACKGROUND[0],
		BACKGROUND[1],
		BACKGROUND[2],
		LinearSRGBColorSpace,
	);
	scene.background = background;
	const root = new Group();
	root.name = 'i1-specimen';
	for (const panel of PANELS) {
		const material = new MeshBasicMaterial({
			side: DoubleSide,
			toneMapped: false,
			depthWrite: true,
		});
		material.color.setRGB(panel.rgb[0], panel.rgb[1], panel.rgb[2], LinearSRGBColorSpace);
		const mesh = new Mesh(new PlaneGeometry(2 * panel.half, 2 * panel.half), material);
		mesh.name = panel.name;
		const { position, rotation } = panelWorld(panel);
		mesh.position.set(position[0], position[1], position[2]);
		mesh.rotation.set(rotation[0], rotation[1], rotation[2]);
		root.add(mesh);
	}
	scene.add(root);
	return { scene, root };
}

/** Analytic scene radiance for a unit direction: the independent source. */
export function analyticRadiance(direction: Vec3): Vec3 {
	const d = new Vector3(direction[0], direction[1], direction[2]).normalize();
	const components: Vec3 = [d.x, d.y, d.z];
	let nearest = Infinity;
	let rgb: Vec3 = BACKGROUND;
	for (const panel of PANELS) {
		const denominator = components[panel.axis] * panel.sign;
		if (denominator <= 1e-6) continue;
		const t = DISTANCE / denominator;
		if (t >= nearest) continue;
		const point: Vec3 = [d.x * t, d.y * t, d.z * t];
		const [uAxis, vAxis] =
			panel.axis === 0 ? ([1, 2] as const) : panel.axis === 1 ? ([0, 2] as const) : ([0, 1] as const);
		if (Math.abs(point[uAxis] - panel.u) > panel.half) continue;
		if (Math.abs(point[vAxis] - panel.v) > panel.half) continue;
		nearest = t;
		rgb = panel.rgb;
	}
	return [rgb[0], rgb[1], rgb[2]];
}

function normalize(v: Vec3): Vec3 {
	const length = Math.hypot(v[0], v[1], v[2]) || 1;
	return [v[0] / length, v[1] / length, v[2] / length];
}

function cross(a: Vec3, b: Vec3): Vec3 {
	return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function dot(a: Vec3, b: Vec3): number {
	return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function radicalInverse(index: number): number {
	let bits = index >>> 0;
	bits = ((bits << 16) | (bits >>> 16)) >>> 0;
	bits = (((bits & 0x55555555) << 1) | ((bits & 0xaaaaaaaa) >>> 1)) >>> 0;
	bits = (((bits & 0x33333333) << 2) | ((bits & 0xcccccccc) >>> 2)) >>> 0;
	bits = (((bits & 0x0f0f0f0f) << 4) | ((bits & 0xf0f0f0f0) >>> 4)) >>> 0;
	bits = (((bits & 0x00ff00ff) << 8) | ((bits & 0xff00ff00) >>> 8)) >>> 0;
	return bits * 2.3283064365386963e-10;
}

/**
 * Independent high-sample angular integration of the analytic scene for a
 * normal-aligned GGX prefilter kernel. Half vectors are sampled from the NDF
 * (not r187's direct visible-normal parameterisation), reflected about the
 * normal, and evaluated against the analytic panels; weight is N·L. With
 * V = N the induced reflected-direction density is D(h)/4, so this is the
 * standard split-sum prefilter integral.
 */
export function referencePrefilter(
	direction: Vec3,
	roughness: number,
	samples = 4096,
): Vec3 {
	const N = normalize(direction);
	if (roughness < 0.001) return analyticRadiance(N);
	const up: Vec3 = Math.abs(N[2]) < 0.999 ? [0, 0, 1] : [1, 0, 0];
	const tangent = normalize(cross(up, N));
	const bitangent = cross(N, tangent);
	const alpha = roughness * roughness;
	const alpha2 = alpha * alpha;
	let sum: Vec3 = [0, 0, 0];
	let weightSum = 0;
	for (let index = 0; index < samples; index += 1) {
		const u1 = (index + 0.5) / samples;
		const u2 = radicalInverse(index);
		// NDF sampling: D(h) * (N·H) distribution on the hemisphere.
		const cosTheta = Math.sqrt((1 - u2) / (1 + (alpha2 - 1) * u2));
		const sinTheta = Math.sqrt(Math.max(0, 1 - cosTheta * cosTheta));
		const phi = 2 * Math.PI * u1;
		const hx = sinTheta * Math.cos(phi);
		const hy = sinTheta * Math.sin(phi);
		const hz = cosTheta;
		const H: Vec3 = [
			tangent[0] * hx + bitangent[0] * hy + N[0] * hz,
			tangent[1] * hx + bitangent[1] * hy + N[1] * hz,
			tangent[2] * hx + bitangent[2] * hy + N[2] * hz,
		];
		const NdotH = dot(N, H);
		const L: Vec3 = [2 * NdotH * H[0] - N[0], 2 * NdotH * H[1] - N[1], 2 * NdotH * H[2] - N[2]];
		const NdotL = dot(N, L);
		if (NdotL <= 0) continue;
		const rgb = analyticRadiance(L);
		sum[0] += rgb[0] * NdotL;
		sum[1] += rgb[1] * NdotL;
		sum[2] += rgb[2] * NdotL;
		weightSum += NdotL;
	}
	if (weightSum === 0) return [0, 0, 0];
	return [sum[0] / weightSum, sum[1] / weightSum, sum[2] / weightSum];
}

/** Uniform spherical quadrature of the analytic scene's source energy. */
export function analyticEnergy(latCount = 256, lonCount = 512): Vec3 {
	const sum: Vec3 = [0, 0, 0];
	const dTheta = Math.PI / latCount;
	const dPhi = (2 * Math.PI) / lonCount;
	for (let lat = 0; lat < latCount; lat += 1) {
		const theta = (lat + 0.5) * dTheta;
		const sinTheta = Math.sin(theta);
		const cosTheta = Math.cos(theta);
		const weight = sinTheta * dTheta * dPhi;
		for (let lon = 0; lon < lonCount; lon += 1) {
			const phi = (lon + 0.5) * dPhi;
			const rgb = analyticRadiance([
				sinTheta * Math.cos(phi),
				sinTheta * Math.sin(phi),
				cosTheta,
			]);
			sum[0] += rgb[0] * weight;
			sum[1] += rgb[1] * weight;
			sum[2] += rgb[2] * weight;
		}
	}
	return sum;
}
