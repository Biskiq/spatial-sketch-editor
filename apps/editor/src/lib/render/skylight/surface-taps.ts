import type { Node } from 'three/webgpu';
import { If, Loop, int, ivec2, select, textureLoad, uniformTexture, vec2, vec4 } from 'three/tsl';

/** Columns 0–4 of a chart row hold its frame; its cuts follow. */
export const CHART_CUT_COLUMN = 5;

type Vector2 = Node<'vec2'>;

function cross(a: Vector2, b: Vector2) {
	return a.x.mul(b.y).sub(a.y.mul(b.x));
}

function blocked(receiver: Vector2, point: Vector2, start: Vector2, end: Vector2) {
	const ray = point.sub(receiver);
	const edge = end.sub(start);
	const offset = start.sub(receiver);
	const determinant = cross(ray, edge).toVar();
	const sign = select(determinant.greaterThan(0), 1, -1);
	const scale = determinant.abs();
	const t = cross(offset, edge).mul(sign);
	const u = cross(offset, ray).mul(sign);
	const epsilon = scale.mul(1e-5);
	return scale
		.greaterThan(1e-10)
		.and(t.greaterThan(epsilon))
		.and(t.lessThanEqual(scale.add(epsilon)))
		.and(u.greaterThanEqual(epsilon.negate()))
		.and(u.lessThanEqual(scale.add(epsilon)));
}

/**
 * Keep bilinear support only on the receiver's side of every finite cut. A
 * chart's cuts sit in its row of `charts` from column `CHART_CUT_COLUMN`.
 */
export function chartTapWeights(
	charts: ReturnType<typeof uniformTexture>,
	row: Node<'int'>,
	count: Node<'float'>,
	rectangle: Node<'bool'>,
	receiver: Vector2,
	extent: Vector2,
	p: Vector2,
) {
	const a = p.floor();
	const z = p.ceil();
	const f = p.fract().toVar();
	const weights = vec4(
		f.x.oneMinus().mul(f.y.oneMinus()),
		f.x.mul(f.y.oneMinus()),
		f.x.oneMinus().mul(f.y),
		f.x.mul(f.y),
	).toVar();
	If(count.greaterThan(0), () => {
		const position = (tap: Vector2) => {
			const uv = tap.div(extent).mul(0.998).add(0.001).toVar();
			return vec2(select(rectangle, uv.x, uv.x.mul(uv.y.oneMinus())), uv.y).toVar();
		};
		const corners = [position(a), position(vec2(z.x, a.y)), position(vec2(a.x, z.y)), position(z)];
		const components = [weights.x, weights.y, weights.z, weights.w];
		Loop({ start: int(0), end: int(count) }, ({ i }) => {
			const cut = textureLoad(charts, ivec2(i.add(int(CHART_CUT_COLUMN)), row)).toVar();
			for (const [index, component] of components.entries()) {
				If(component.greaterThan(0).and(blocked(receiver, corners[index]!, cut.xy, cut.zw)), () => {
					component.assign(0);
				});
			}
		});
	});
	return weights;
}
