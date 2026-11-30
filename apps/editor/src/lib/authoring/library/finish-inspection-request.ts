import type { EditorDisplayMode } from '$lib/authoring/look/finish-editor.svelte';
import type { FinishTileSource } from '$lib/render/materials/finish-tiles.svelte';
import type {
	InspectionDisplay,
	InspectionLightingMode,
} from '$lib/render/materials/inspection-host';
import type { InspectionSubject } from '$lib/render/materials/inspection-subject';
import type { WorldLightSample } from '$lib/render/materials/inspection-world';
import type { LibraryInspectionLighting } from './library-inspection';

/** A tile source as the inspection host's subject, or none for a missing source. */
export function inspectionSubjectOf(source: FinishTileSource | null): InspectionSubject | null {
	if (source === null) return null;
	return source.kind === 'catalogue' ? { kind: 'catalogue', id: source.id } : source.subject;
}

/** The Card's display word as the inspection channel request. */
export function inspectionDisplayOf(mode: EditorDisplayMode): InspectionDisplay {
	if (mode === 'lit' || mode === 'unlit-color') return mode;
	return { solo: mode };
}

/** The chosen Light row, with a World sample only while its anchor qualifies. */
export function inspectionLightingOf(
	lighting: LibraryInspectionLighting,
	world: WorldLightSample | null,
): InspectionLightingMode {
	return lighting === 'world' && world !== null
		? { world }
		: lighting === 'grazing'
			? 'library-grazing'
			: 'library-studio';
}
