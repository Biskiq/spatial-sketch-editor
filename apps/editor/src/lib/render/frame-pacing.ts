/**
 * Frames that the GPU has not drawn yet.
 *
 * Nothing holds a page back that asks for frames faster than its GPU draws them: they queue up, and each
 * shows a view as old as the queue is long. So a tick of the loop waits while as many are under way as it
 * may be ahead. What asked for a frame still does at the next tick, which then draws the view of that moment.
 *
 * However long a frame takes, it is under way until the queue says otherwise: a slow GPU given more only
 * falls further behind. A lost device answers for all it had, and its loop ends with its renderer.
 */

/** One is drawn while the next is written down, which keeps a slow GPU busy and a hand two frames away. */
const AHEAD = 2;
/**
 * A page that was busy hears of frames that are long done only after its next tick. Within half a frame of
 * the screen that tick is made up for; left out, it would cost a whole turn of a page that is that busy.
 */
const LATE_MS = 8;
/**
 * A page that was busy for this long between two ticks could hear nothing of its frames, and the next
 * thing that it is given may keep it as long again. It may then be one more frame ahead, which counts
 * like every other: what moves under a hand would else stand still for each second turn of such a page.
 */
const DEAF_MS = 50;

export type FramePacer = {
	/** The loop with ticks left out while the GPU is behind; the one before it gets no more of them. */
	pace(tick: ((time: number) => void) | null): ((time: number) => void) | null;
	stats(): {
		readonly ahead: number;
		readonly waited: number /** How long the oldest frame has been under way. */;
		readonly oldestMs: number;
	};
};

export function createFramePacer(options: {
	/** Draws that went out so far: a tick without one is not a frame. */
	readonly drawn: () => number;
	/** Settles once the GPU is done with all it has been given; `null` where nothing can tell. */
	readonly done: () => Promise<unknown> | null;
	readonly ahead?: number;
	readonly now?: () => number;
}): FramePacer {
	const { drawn, done, ahead = AHEAD, now = () => performance.now() } = options;
	/** When each frame under way went out. */
	const flying = new Set<{ readonly at: number }>();
	let ticked = now();
	let waited = 0;
	/** The tick that was left out last. */
	let missed: { readonly at: number; run(): void } | null = null;

	function frameOf(tick: (time: number) => void, time: number): void {
		missed = null;
		const deaf = now() - ticked > DEAF_MS;
		ticked = now();
		if (flying.size >= ahead + (deaf ? 1 : 0)) {
			waited += 1;
			missed = { at: now(), run: () => frameOf(tick, time) };
			return;
		}
		const before = drawn();
		tick(time);
		if (drawn() === before) return;
		const work = done();
		if (work === null) return;
		const frame = { at: now() };
		flying.add(frame);
		const land = () => {
			if (flying.delete(frame) && missed && now() - missed.at < LATE_MS) missed.run();
		};
		void work.then(land, land);
	}

	return {
		pace(tick) {
			missed = null;
			return tick && ((time) => frameOf(tick, time));
		},
		stats: () => {
			const [oldest] = flying;
			return { ahead: flying.size, waited, oldestMs: oldest ? now() - oldest.at : 0 };
		},
	};
}
