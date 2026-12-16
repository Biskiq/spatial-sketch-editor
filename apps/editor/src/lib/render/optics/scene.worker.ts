import type { Request } from './protocol';
import { createSceneWorkerHandler } from './scene-handler';

const handle = createSceneWorkerHandler((response, transfer = []) =>
	self.postMessage(response, { transfer }),
);

self.onmessage = ({ data }: MessageEvent<Request>) => handle(data);
