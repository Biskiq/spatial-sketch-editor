import type { ShapeReader } from '../strict-shape';
type Triple = readonly [number, number, number];

export type CloudLayer = {
	readonly base: number;
	readonly top: number;
	readonly coverage: number;
	readonly opticalDepth: number;
	readonly seed: number;
	readonly originX: number;
	readonly originZ: number;
	/** Saved horizontal displacement in metres. */
	readonly phaseX: number;
	readonly phaseZ: number;
	readonly precipitation: number;
};
export type FogVolume = {
	readonly id: string;
	readonly center: Triple;
	readonly halfSize: Triple;
	readonly yaw: number;
	readonly density: number;
	readonly albedo: Triple;
	readonly g: number;
};

export function readCloud(reader: ShapeReader, input: unknown, path: string): CloudLayer {
	const limits = {
		base: [1, 12000],
		top: [1, 16000],
		coverage: [0, 1],
		opticalDepth: [0, 100],
		seed: [0, 4294967295],
		originX: [-1e6, 1e6],
		originZ: [-1e6, 1e6],
		phaseX: [-1e6, 1e6],
		phaseZ: [-1e6, 1e6],
		precipitation: [0, 1],
	} as const;
	const record = reader.object(input, path, Object.keys(limits));
	const result = Object.fromEntries(
		Object.entries(limits).map(([key, [min, max]]) => {
			const v = reader.number(record?.[key], path + '.' + key) ?? 0;
			if (v < min || v > max || (key === 'seed' && !Number.isInteger(v)))
				reader.problem(path + '.' + key, 'invalid_weather', 'Out of range');
			return [key, v + 0];
		}),
	) as CloudLayer;
	if (result.top - result.base < 1)
		reader.problem(path, 'invalid_weather', 'Cloud thickness must be at least one metre');
	return result;
}

export function readFog(reader: ShapeReader, input: unknown): FogVolume[] {
	const ids = new Set<string>();
	if (!Array.isArray(input) || input.length > 32) {
		reader.problem('$.fog', 'invalid_fog', 'Expected at most 32 fog occurrences');
		return [];
	}
	const volumes = input.map((item, i) => {
		const path = '$.fog[' + i + ']';
		const r = reader.object(item, path, [
			'id',
			'center',
			'halfSize',
			'yaw',
			'density',
			'albedo',
			'g',
		]);
		const id = typeof r?.id === 'string' ? r.id : '';
		if (!id.trim() || id.length > 128 || ids.has(id))
			reader.problem(path + '.id', 'invalid_fog', 'Expected unique occurrence ID');
		ids.add(id);
		function number(key: string, min: number, max: number, value: unknown = r?.[key]) {
			const v = reader.number(value, path + '.' + key) ?? 0;
			if (v < min || v > max) reader.problem(path + '.' + key, 'invalid_fog', 'Out of range');
			return v + 0;
		}
		function vector(key: string, min: number, max: number): Triple {
			const v = r?.[key];
			if (!Array.isArray(v) || v.length !== 3) {
				reader.problem(path + '.' + key, 'invalid_fog', 'Expected three components');
				return [0, 0, 0];
			}
			return [
				number(key, min, max, v[0]),
				number(key, min, max, v[1]),
				number(key, min, max, v[2]),
			];
		}
		return {
			id,
			center: vector('center', -1e6, 1e6),
			halfSize: vector('halfSize', 0.001, 1e4),
			yaw: number('yaw', -Math.PI, Math.PI),
			density: number('density', 0, 100),
			albedo: vector('albedo', 0, 1),
			g: number('g', -0.99, 0.99),
		};
	});
	if (!fogFitsGrid(volumes))
		reader.problem('$.fog', 'invalid_fog', 'Fog occurrences exceed the spatial sampling budget');
	return volumes;
}
// Require the inscribed box of each occurrence to span two coarse cells
// on every axis. Rotation couples the two horizontal cell widths.
export function fogFitsGrid(volumes: readonly FogVolume[], n = 10) {
	if (!volumes.length) return true;
	const boxes = volumes.map((v) => {
		const c = Math.abs(Math.cos(v.yaw)),
			s = Math.abs(Math.sin(v.yaw));
		const [x, y, z] = v.halfSize;
		return { c, s, r: [x * c + z * s, y, x * s + z * c] };
	});
	const widths = [0, 1, 2].map(
		(i) =>
			Math.max(
				0.01,
				Math.max(...boxes.map((b, j) => volumes[j]!.center[i]! + b.r[i]!)) -
					Math.min(...boxes.map((b, j) => volumes[j]!.center[i]! - b.r[i]!)),
			) / n,
	);
	return boxes.every(({ c, s }, j) => {
		const [x, y, z] = volumes[j]!.halfSize;
		return (
			x >= c * widths[0]! + s * widths[2]! &&
			y >= widths[1]! &&
			z >= s * widths[0]! + c * widths[2]!
		);
	});
}
