# Biskiq

Biskiq combines spatial sketching, object arrangement and interactive visitor experiences in one browser editor. The working editor lets creators draw rooms and shapes, arrange objects, author Camera Views and Experience Guides, and run visitor Preview.

## Design and research

[Forest Atelier](docs/design-system/README.md) is the creative foundation for the next design, including an [application composition study](docs/design-system/atelier.html). It is a proposal, not the implemented editor or an approved definitive interface. The [documentation router](docs/README.md) separates current behavior, domain contracts, design direction and retained research.

[Technical research and retained donors](prototypes/README.md) lists runnable studies and their limits. Production code lives in `apps/` and `packages/`; the studies are separate and do not establish shipped capabilities.

## Development

One command starts the editor, API, PostgreSQL and local S3-compatible storage:

```sh
npm install
npm run dev:local
```

The editor is served at <http://localhost:5173> (or the next free port printed by the command). Open that URL to sign in as the worktree's persistent developer account. Use `npm run dev:local -- --manual-auth` for username/password sign-in or `npm run dev:local -- --guest` to start signed out. `npm run dev:local:stop` stops the stack and keeps local data; `npm run dev:local:prune` deletes the stacks of removed worktrees. To clear the local PostgreSQL database and object storage, run `npm run dev:local:reset`; the next start recreates both. Use `npm run dev:local:logs` and `npm run dev:local:status` for service logs and readiness.

- [Local development](docs/local-development.md)
- [Documentation](docs/README.md)
- [Tests](apps/editor/tests/README.md)
- [Active blueprints](docs/plans/README.md)
- [Agent context](AGENTS.md)
