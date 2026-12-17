// @vitest-environment jsdom
/**
 * T2 Stage/Preview tone-mapping correction — what each product Canvas actually runs.
 *
 * T2 S0 Gate A accepted `NoToneMapping` at exposure 1.0 with sRGB output and an
 * `srgb-linear` working space. Threlte's `<Canvas>` assigns its own `AgXToneMapping`
 * default to whatever renderer `createRenderer` returns, so the Stage, the Visitor
 * Preview and the published visit all name the accepted value at the one host they
 * share.
 */
import { describe, expect, it } from 'vitest';
import { ColorManagement, LinearSRGBColorSpace, NoToneMapping, SRGBColorSpace } from 'three';

import {
	CANVAS_TONE_MAPPING,
	createProductRenderer,
	type RendererSurface
} from '$lib/render/renderer-backend';

describe('the product renderer pipeline', () => {
	it.each(['stage', 'preview'] as const)(
		'runs NoToneMapping at exposure 1 with sRGB output on the %s surface',
		(surface: RendererSurface) => {
			const renderer = createProductRenderer(document.createElement('canvas'), 'auto', surface);
			expect(CANVAS_TONE_MAPPING).toBe(NoToneMapping);
			expect(renderer.toneMapping).toBe(NoToneMapping);
			expect(renderer.toneMappingExposure).toBe(1);
			expect(renderer.outputColorSpace).toBe(SRGBColorSpace);
			expect(ColorManagement.enabled).toBe(true);
			expect(ColorManagement.workingColorSpace).toBe(LinearSRGBColorSpace);
		}
	);
});
