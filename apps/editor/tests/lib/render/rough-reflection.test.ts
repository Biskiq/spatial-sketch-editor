import { describe, expect, it } from 'vitest';
import { float, metalness, uniform, vec3 } from 'three/tsl';
import { MeshLambertNodeMaterial, MeshStandardNodeMaterial, type Node } from 'three/webgpu';
import { createMaterialBinding } from '$lib/render/skylight/environment-binding';

type Any = any;
const LIGHT = 3;

/** What the arithmetic of a node comes to, for a surface of so much metal. */
function valueOf(node: Any, metal: number): number {
	const of = (child: Any) => valueOf(child, metal);
	if (node === metalness) return metal;
	if (typeof node.value === 'number') return node.value;
	if (typeof node.value?.x === 'number') return node.value.x;
	if (node.method === 'step') return of(node.bNode) >= of(node.aNode) ? 1 : 0;
	if (node.method === 'oneMinus') return 1 - of(node.aNode);
	const does: Record<string, (a: number, b: number) => number> = {
		'+': (a, b) => a + b,
		'-': (a, b) => a - b,
		'*': (a, b) => a * b,
	};
	if (does[node.op]) return does[node.op]!(of(node.aNode), of(node.bNode));
	if (node.node) return of(node.node);
	if (node.nodes) return of(node.nodes[0]);
	throw new Error(`unknown node ${node.type}`);
}

/** What a surface is given to reflect, besides what it reads itself. */
function reflected(
	how: {
		readonly share?: number;
		readonly metal?: number;
		readonly geographic?: number;
		readonly ground?: boolean;
		readonly material?: MeshStandardNodeMaterial | MeshLambertNodeMaterial;
	} = {},
): number {
	const light = () => vec3(LIGHT, LIGHT, LIGHT) as unknown as Node<'vec3'>;
	const binding = createMaterialBinding({
		enabled: uniform(1) as Any,
		geographic: uniform(how.geographic ?? 1) as Any,
		display: light,
		direct: light,
		correction: light,
		ground: light,
	});
	const material = how.material ?? new MeshStandardNodeMaterial();
	material.setupEnvironment = () => null as never;
	if (how.ground) binding.bindExteriorGround(material);
	else binding.bind(material, 'own');
	const given: Any[] = [];
	const sink = (into?: Any[]) => ({
		addAssign: (node: Any) => into?.push(node),
		assign: () => {},
		mul: () => sink(),
		add: () => sink(),
	});
	const context = {
		radiance: sink(given),
		irradiance: sink(),
		iblIrradiance: sink(),
		reflectedLight: { directDiffuse: sink(), indirectDiffuse: sink() },
		...(how.share === undefined ? {} : { localReflectionShare: float(how.share) }),
	};
	(material.setupEnvironment({} as never) as Any).setup({ context });
	material.dispose();
	return given.reduce((sum, node) => sum + valueOf(node, how.metal ?? 0), 0);
}

describe('what rough surfaces reflect of a Room', () => {
	it('is the mean of all that arrives, where no picture of the Room is read', () => {
		expect(reflected()).toBeCloseTo(LIGHT / Math.PI, 6);
	});

	it('is only what a picture of the Room leaves out', () => {
		expect(reflected({ share: 1 })).toBeCloseTo(0, 6);
		expect(reflected({ share: 0.25 })).toBeCloseTo((0.75 * LIGHT) / Math.PI, 6);
	});

	it('is not for metal, which has its own reflection', () => {
		expect(reflected({ metal: 1 })).toBe(0);
	});

	it('is left to the environment map under a sky that is not geographic', () => {
		expect(reflected({ geographic: 0 })).toBe(0);
	});

	it('is not for the open ground, nor for a material without a sheen', () => {
		expect(reflected({ ground: true })).toBe(0);
		expect(reflected({ material: new MeshLambertNodeMaterial() })).toBe(0);
	});
});
