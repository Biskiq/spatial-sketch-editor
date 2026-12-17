import { serveSceneHost } from './scene-host';

serveSceneHost(self as unknown as Parameters<typeof serveSceneHost>[0]);
