/**
 * Glass stops the direct light of the renderer while the light that goes through it is on screen.
 *
 * A shadow map knows nothing of glass that lets light on: a body casts a full shadow or none, and an
 * author gives a window none, or its room would be dark. What photons bring through that window is
 * the same light once more, dimmed and tinted as it should be. So glass casts a shadow, whatever its
 * author chose, for as long as that light is shown, and then casts what its author chose again.
 */
import type { Object3D } from 'three';

type Drawn = Object3D & {
	readonly material?: { readonly userData?: Record<string, unknown> };
	readonly isLight?: boolean;
	readonly shadow?: { needsUpdate: boolean };
};

function isGlass({ material }: Drawn): boolean {
	const marks = material?.userData;
	return !!marks && ('biskiqOpticalPane' in marks || 'biskiqOpticalSolid' in marks);
}

export function createGlassShade() {
	/** Glass that casts a shadow here and not by its author's choice. */
	let shading = new Set<Drawn>();

	return {
		/** Before each picture, with whether light that went through glass is in it. */
		update(scene: Object3D | null, thrown: boolean): void {
			if (!thrown && !shading.size) return;
			let changed = false;
			const now = new Set<Drawn>();
			if (thrown)
				scene?.traverse((object) => {
					const glass = object as Drawn;
					if ((glass.castShadow && !shading.has(glass)) || !isGlass(glass)) return;
					changed ||= !glass.castShadow;
					glass.castShadow = true;
					now.add(glass);
				});
			for (const glass of shading) {
				if (now.has(glass)) continue;
				glass.castShadow = false;
				changed = true;
			}
			shading = now;
			// Shadow maps are drawn when asked for, not in each picture.
			if (changed)
				scene?.traverse((object) => {
					const { isLight, castShadow, shadow } = object as Drawn;
					if (isLight && castShadow && shadow) shadow.needsUpdate = true;
				});
		},
	};
}
