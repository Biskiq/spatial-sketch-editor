# API area context

Owns Fastify, Postgres persistence, local credentials and sessions, project and version writes,
model-resource staging and private R2 access. Shared domain shapes belong to their codecs;
persistence is [docs/reference/persistence.md](../../docs/reference/persistence.md).

- Scope every project, version, asset and publication query to the authenticated owner, and validate
  a client-supplied revision precondition against persisted state.
- Refuse an unknown envelope version and a mixed root at the codec; never convert one into the other.
- Keep model and image bytes in private object storage with metadata and ownership in Postgres;
  public releases expose visitor delivery only.

CI certifies `npm run check:api` and zero-skip DB-backed `npm run test:api`. Locally, run the focused
file you change against a test database (`npm run test:api:stack`).
