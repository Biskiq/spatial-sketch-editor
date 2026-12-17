/**
 * X2 Preview presentation and lens state. Both are view-only: the accepted
 * Scene record and the evaluated Camera facts passed by the director.
 */
import type { RuntimeScene } from '@portfolio/project-model/scene';
import type { SceneSkySource } from '@portfolio/project-model/units';
import { previewWorldPresentation, previewWorldShown } from '$lib/render/presentation/lens-camera';
import { resolveDisplayResponse } from '$lib/render/presentation/reproduction';
import type { LensCameraSample } from '$lib/render/presentation/optics/thin-lens';

export class VisitorLensState {
	lens = $state<LensCameraSample | null>(null);

	presentation(scene: RuntimeScene, sky: SceneSkySource | null) {
		return previewWorldPresentation(scene, sky);
	}

	displayResponse(scene: RuntimeScene, sky: SceneSkySource | null) {
		return resolveDisplayResponse(scene.environment, { worldShown: previewWorldShown(sky) });
	}

	set(lens: LensCameraSample | null): void {
		this.lens = lens;
	}
}
