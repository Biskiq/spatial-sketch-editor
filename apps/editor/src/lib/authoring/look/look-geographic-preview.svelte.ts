/**
 * One geographic dial preview and its single accepted instant write.
 *
 * Kept beside the Look authoring seam so `createLookAuthoring` remains inside
 * its shrink-only locality budget. The preview is presentation state only: the
 * accepted source changes when `update` succeeds, and a refusal clears the
 * preview without leaving an unaccepted sky on the Stage.
 */
import {
	isGeographicSky,
	type SceneGeographicSky,
	type SceneSkySource,
} from '@portfolio/project-model/units';

type Instant = SceneGeographicSky['instant'];

export function createGeographicPreview(input: {
	readonly update: (instant: Instant) => Promise<boolean>;
}) {
	let previewSky = $state.raw<SceneSkySource | null>(null);

	/** Preview one reachable geographic instant without writing it. */
	function previewGeographic(source: SceneSkySource): void {
		if (isGeographicSky(source)) previewSky = source;
	}

	/** The existing stylized sky gesture uses the same Stage-only preview. */
	function setPreview(source: SceneSkySource | null): void {
		previewSky = source;
	}

	function clearGeographicPreview(): void {
		previewSky = null;
	}

	/**
	 * One dial release: keep the preview on the Stage while the single instant
	 * write is in flight, then either the accepted source or the old source is
	 * shown again.
	 */
	async function commitGeographicInstant(source: SceneGeographicSky): Promise<boolean> {
		previewSky = source;
		try {
			return await input.update(source.instant);
		} finally {
			previewSky = null;
		}
	}

	return {
		get previewSky() {
			return previewSky;
		},
		get geographicPreviewing() {
			return previewSky !== null && isGeographicSky(previewSky);
		},
		previewGeographic,
		setPreview,
		clearGeographicPreview,
		commitGeographicInstant,
	};
}
