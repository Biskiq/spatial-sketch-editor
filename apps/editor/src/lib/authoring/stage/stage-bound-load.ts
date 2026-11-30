/**
 * The Stage's bound-load helper, split out of the 1088-line session host.
 *
 * Its contract is unchanged: see the moved doc comments in the session tests.
 */
import type { StageSession } from './stage-session';

/**
 * Run one cloud read as a **bound load**.
 *
 * The load registers itself in the session's cancellation registry, so a
 * replacement or teardown aborts the request exactly once instead of leaving it
 * to resolve into a stage that has moved on. Its result is returned only when the
 * epoch it started under is still the current one — a completion that lands after
 * a replacement is `null`, never an install.
 *
 * This is the mechanism the session's contract already names ("every registered
 * load... is cancelled exactly once", "a prior-epoch load... is refused rather
 * than installed"); the route must use it rather than holding a private
 * `AbortController` nobody cancels.
 */
export async function runBoundLoad<T>(
	session: StageSession,
	start: (signal: AbortSignal) => Promise<T>,
): Promise<T | null> {
	const token = session.token();
	const controller = new AbortController();
	const unregister = session.writers().register('load', token, () => controller.abort());
	try {
		const value = await start(controller.signal);
		if (controller.signal.aborted || !session.isCurrent(token)) return null;
		return value;
	} finally {
		unregister();
	}
}
