/**
 * §6.5: the `Level ▾` control, right of `[3D | Plan]`.
 *
 * It names the working Level and its nonzero height, lists every Level top-down
 * for explicit navigation, and is hidden while the capability gate is closed
 * (the port is null). Navigation reaches the route's one Camera lift; this is a
 * reading of that port, never a second controller.
 */
import type { StageAdapterServices } from '../stage-adapter-host';

export type StageLevelControl = {
	readonly levelId: string;
	readonly levels: readonly {
		readonly id: string;
		readonly name: string;
		readonly elevationMeters: number;
	}[];
	/** `Ground · +2.40 m`, the chip's own reading. */
	readonly chip: string;
	/** `(at Gallery)` when another Level explains the height, else null. */
	readonly qualifier: string | null;
	/** `2 of 3`, the narrow control's index. */
	readonly index: number;
	/** The one authoring seam the menu's Add actions dispatch through. */
	readonly services?: StageAdapterServices | null;
	/** §6.5: a Level above the working Level exists to look inside. */
	readonly offerRevealInterior?: boolean;
	onNavigate(levelId: string): void;
	/** Arm the existing Slice Level cut at the Plan cut height. */
	onRevealInterior?(): void;
};
