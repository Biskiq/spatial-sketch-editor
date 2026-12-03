/** The exact key sets the Finish reader and the shared metric/UV readers use. */

export const FINISH_KEYS = ['id', 'name', 'base', 'overrides'] as const;
export const OVERRIDE_KEYS = [
	'color',
	'roughness',
	'metalness',
	'occlusionStrength',
	'normalScale',
	'mapping',
	'maps',
] as const;
export const METRIC_KEYS = ['tileMeters', 'rotation', 'offset'] as const;
export const UV_KEYS = ['kind', 'set', 'repeat', 'rotation', 'offset'] as const;
export const ROLE_SELECTORS = ['convention', 'component', 'invert'] as const;
