/**
 * Prop-only types of the dual-mode Material editor.
 *
 * Kept out of the component so the editor file stays about the surface and its
 * one write path. No runtime code lives here.
 */
import type { LibraryOpticalEdit } from '@portfolio/project-model/library';

export type DraftFooterStatus = {
	readonly canApply: boolean;
	readonly changed: boolean;
	readonly targetLabel: string | null;
	readonly reason: string | null;
	readonly canPaint: boolean;
	readonly paintReason: string | null;
};

/** The saved Finish's normalized optical family state, as the editor shows it. */
export type LibraryOpticalControls = {
	readonly profile: string;
	readonly alphaCutoff: number;
	readonly emissionColor: string;
	readonly emissionStrength: number;
	readonly cutoutUnavailable: string | null;
	/** A refused optical write, shown beside the family fields. */
	readonly refusal?: string | null;
};

export type LibraryOpticalHandler = (next: LibraryOpticalEdit) => void;
