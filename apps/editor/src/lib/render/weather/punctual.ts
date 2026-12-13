import { Vector3, Vector4, type PointLight, type SpotLight } from 'three';
import {
	Fn,
	Loop,
	float,
	max,
	min,
	positionWorld,
	step,
	uniform,
	uniformArray,
	vec3,
} from 'three/tsl';
import { weatherScenes } from './playback';

// One shared packed occurrence buffer per shader, regardless of the number of
// punctual lights. Read the rendering Scene afresh for captures and Preview.
const rows = Array.from({ length: 96 }, () => new Vector4());
const boxes = uniformArray(rows, 'vec4' as const);
const count = uniform(0, 'int').onRenderUpdate(({ scene }) => {
	const fog = scene && weatherScenes.get(scene)?.volumes;
	if (!fog?.length) return 0;
	fog.forEach((v, i) => {
		rows[3 * i]!.set(...v.center, v.density);
		rows[3 * i + 1]!.set(...v.halfSize, Math.cos(v.yaw));
		rows[3 * i + 2]!.x = Math.sin(v.yaw);
	});
	boxes.updateBuffer();
	return fog.length;
});
export function mediumLight<T extends PointLight | SpotLight>(light: T): T {
	const source = uniform(new Vector3()).onRenderUpdate(function () {
		return light.getWorldPosition(this.value);
	});
	const radiant = uniform(new Vector3()).onRenderUpdate(function () {
		const { r, g, b } = light.color;
		return this.value.set(r, g, b).multiplyScalar(light.intensity);
	});
	const colorNode = Fn(() => {
		const tau = float(0).toVar();
		Loop(count, ({ i }) => {
			const j = i.mul(3);
			const center = boxes.element(j),
				box = boxes.element(j.add(1)),
				s = boxes.element(j.add(2)).x;
			const rotate = (p: typeof positionWorld) =>
				vec3(p.x.mul(box.w).sub(p.z.mul(s)), p.y, p.x.mul(s).add(p.z.mul(box.w)));
			const o = rotate(positionWorld.sub(center.xyz)),
				d = rotate(source.sub(positionWorld));
			const inv = step(vec3(0), d).mul(2).sub(1).div(max(d.abs(), 1e-8));
			const a = box.xyz.negate().sub(o).mul(inv),
				b = box.xyz.sub(o).mul(inv),
				lo = min(a, b),
				hi = max(a, b);
			const start = max(0, max(lo.x, max(lo.y, lo.z))),
				end = min(1, min(hi.x, min(hi.y, hi.z)));
			tau.addAssign(max(0, end.sub(start)).mul(d.length()).mul(center.w));
		});
		return radiant.mul(tau.negate().exp());
	})();
	return Object.assign(light, { colorNode });
}
