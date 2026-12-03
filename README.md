# Biskiq

Biskiq is an attempt to combine spatial sketching, object arrangement, and interactive visitor experiences in one browser editor.

The working editor lets creators draw rooms and shapes, arrange objects directly, author Camera Views and Experience Guides, and run a visitor Preview. The prototypes below remain standalone experiments exploring specific ideas; they are not wired into that editor.

![Vellum, Smart Wall, Conservatory and the unified shell](docs/assets/readme/cover.jpg)

## Prototypes

### Vellum

Draw and edit rooms, walls, roofs, openings and stairs. Make a visitor walk.

**Working prototype.** [More and how to run](prototypes/p3-vellum/README.md).

![A roof selected in Vellum](docs/assets/readme/vellum-roof.jpg)

<p>
<img src="docs/assets/readme/vellum-draw.jpg" width="48.5%" alt="Drawing a room in Vellum">
<img src="docs/assets/readme/vellum-walk.jpg" width="48.5%" alt="Creating a visitor walk in Vellum">
</p>

### Smart Wall

Arrange paintings and lights on a gallery wall. Bend the wall, adjust spacing and compare changes.

**Working prototype.** [More and how to run](prototypes/p2-smart-wall/README.md).

![A curved gallery wall with artworks and spotlights](docs/assets/readme/smart-wall-bend.jpg)

<p>
<img src="docs/assets/readme/smart-wall-compare.jpg" width="48.5%" alt="Comparing a previous arrangement">
<img src="docs/assets/readme/smart-wall-revision.jpg" width="48.5%" alt="A spacing conflict and repair options">
</p>

### Conservatory

Create camera views, arrange stops and paths, and preview a guided visit or free exploration.

**Working prototype with sample data.** [More and how to run](prototypes/experience-ux-alternative/README.md).

![Conservatory with a guided route and camera views](docs/assets/readme/conservatory-guide.jpg)

![Visitor preview in Conservatory](docs/assets/readme/conservatory-visit.jpg)

### Unified shell

Try an interface that puts space editing and visitor experiences in the same workspace.

**Interactive wireframe with mock data.** [More and how to run](prototypes/production-shell-wireframe/README.md) · [28-state atlas](prototypes/production-shell-wireframe/atlas.html).

![The shell showing an Experience guide](docs/assets/readme/shell-guide.jpg)

<p>
<img src="docs/assets/readme/shell-objects.jpg" width="48.5%" alt="Object editing controls in the shell">
<img src="docs/assets/readme/shell-roof.jpg" width="48.5%" alt="Roof editing controls in the shell">
</p>

## More prototypes

- [World spatial interactions](prototypes/spatial-authoring/README.md)
- [Architectural depth](prototypes/p3-depth/README.md)
- [Living Drawings](prototypes/living-drawing/README.md)
- [Native Form Lab](prototypes/native-form-lab/README.md)
- [Object Composition](prototypes/object-composition-prototype/README.md)
- [All prototypes](prototypes/README.md)

## Run locally

Run each prototype from the repository root, in its own terminal:

```sh
cd prototypes/p3-vellum && npm install && npm run dev
cd prototypes/p2-smart-wall && npm install && npm run dev
cd prototypes/experience-ux-alternative && python3 -m http.server 8841
cd prototypes/production-shell-wireframe && python3 serve.py 8850
```

Default ports: Vellum 5191, Smart Wall 5175, Conservatory 8841, shell 8850. The prototype READMEs have more instructions.

## Development

One command starts the editor, API, PostgreSQL and local S3-compatible storage:

```sh
npm install
npm run dev:local
```

The editor is served at <http://localhost:5173> (or the next free port printed by
the command). Open that URL to sign in as the worktree's persistent developer
account. Use `npm run dev:local -- --manual-auth` for username/password sign-in
or `npm run dev:local -- --guest` to start signed out.
`npm run dev:local:stop` stops the stack and keeps local data;
`npm run dev:local:prune` deletes the stacks of removed worktrees. To
clear the local PostgreSQL database and object storage, run
`npm run dev:local:reset`; the next start recreates both. Use
`npm run dev:local:logs` and `npm run dev:local:status` for service logs and
readiness.

- [Local development](docs/local-development.md)
- [Documentation](docs/README.md)
- [Tests](apps/editor/tests/README.md)
- [Active blueprints](docs/plans/README.md)
- [Agent context](AGENTS.md)

Production code lives in `apps/` and `packages/`. The demos live in `prototypes/`.
