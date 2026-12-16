import { meter, study } from "./light-study";
let query;
self.onmessage = async ({ data: d }) => {
	try {
		if (d.kind === "meter")
			return self.postMessage({ id: d.id, ...meter(d.sky) });
		if (d.kind === "search") {
			query = await study(d);
			self.postMessage({ id: d.id, ...query.summary });
		} else
			self.postMessage({
				id: d.id,
				...query.accept(d.index, d.sky, d.revision, d.allowApproximate),
			});
	} catch {
		self.postMessage({ id: d.id, error: true });
	}
};
