/**
 * A subject's base above its Level datum (format 16), floor-local metres.
 * Absent means zero; compiled records omit it at zero so G0 stays byte-identical.
 */
export type BaseOffsetField = { baseOffset?: number };
