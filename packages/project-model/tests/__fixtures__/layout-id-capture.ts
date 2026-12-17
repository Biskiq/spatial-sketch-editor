/** Package-local Layout test captures for project-model suites. */
import { mintLayoutIdCapture, type LayoutIdCapture } from '@portfolio/layout-core/plan';

/** One fresh capture. */
export function freshCapture(): LayoutIdCapture {
	return mintLayoutIdCapture();
}

/** A readable capture for a test that wants to derive expected ids. */
export function captureFor(nonce: string): LayoutIdCapture {
	return mintLayoutIdCapture(() => nonce);
}
