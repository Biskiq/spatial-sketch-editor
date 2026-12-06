/**
 * SP3 · floor-backed facts carried by a Room source and echoed on the compiled
 * Room, so readers can tell a floor-backed Space from a walled one.
 */
export type CompiledRoomFloorFacts = {
	/** The floor Region a floor-backed Space follows (SP3). Absent on a walled Space. */
	floorRegionId?: string;
	/**
	 * Level-relative height of this Space's floor above the Level datum: the
	 * floor Region's `elevation`. Absent on a walled Space.
	 */
	baseOffset?: number;
};
