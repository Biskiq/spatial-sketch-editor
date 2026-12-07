# Light & Sky UX

**Status:** Retained historical design donor. Its 2026 owner approval records prior decisions, not visual authority for the forthcoming redesign. Keep the Light Card, colour and fixture interaction knowledge; the shell placement and celestial dial are superseded. See [Forest Atelier](../../docs/design-system/README.md) and [Light & Atmosphere](../../docs/design-system/disciplines/light-atmosphere.md).

`index.html` is the finalized target, moved here from the former `gallery-ux-recovery` roadmap
folder. It is self-contained: open it directly or serve `prototypes/` and open
<http://127.0.0.1:8870/prototypes/light-and-sky-ux/>.

The old specimen is useful evidence, not the new composition or interaction target. Domain meaning and limits stay with [Scene](../../docs/reference/scene.md) and [architecture](../../docs/reference/architecture.md); code and tests establish current behavior.

## D8s amendment: fixtures and saved groups (approved, 2026-11-28)

[`index.html#fixtures`](./index.html#fixtures) (§9) is the T2 D8s design specimen: the Lights
Library's conditional Fixtures row, ceiling, overhead and wall placement, group-first selection, the
Group Card's Save to My Objects, and detached-copy insertion from My objects, all as one compound
placement journey. `fixtures.js` and `fixtures.css` hold it; the Light Card is reused from §3
unchanged. The owner accepted it under D8 P6 on 2026-11-28, together with recommendations O1–O3.
D8p, D8d and D8f have landed (#447, #450); the integrated D8 creator journey is recorded in the
closeout pull request.

| Param | Effect |
| --- | --- |
| `d8=place&item=<lib id>` | Arm placement of a saved group, e.g. `lib-reading` |
| `d8=fixture&item=<fixture id>` | Arm a fixture, e.g. `fixture-wall-sconce` |

