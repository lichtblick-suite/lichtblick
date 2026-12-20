# Built-in extensions

Built-in extensions are TypeScript or TSX modules imported by the application and compiled by the existing Web and Desktop webpack pipelines. Add the module and one entry to the typed registry in `index.ts`; both application roots use that registry. No FOXE package or separate extension build is needed. The Hello World example registers a panel through the standard `ExtensionContext`.

The built-in loader supplies metadata and modules directly to the shared catalog. A normal catalog refresh activates each built-in module once, records its contribution points, and uses the resulting ID and panel keys for collision checks. Install, lookup, and collision checks do not call `activate()`. External FOXE loaders retain their source evaluation path.

The catalog assigns `source: "builtin"` only for the built-in loader and discards any `source` field supplied by external FOXE metadata. Built-ins cannot be installed or removed at runtime. On refresh, the catalog loads built-ins first and skips external extensions whose local ID or panel ID conflicts with a built-in. On install, conflicting external files remain stored but inactive; the result reports a conflict. There is currently no recovery UI for these retained files. The user must remove or replace the conflicting package outside this catalog flow; the catalog does not delete user files.

## Validation

Yarn 4.17.0 and project dependencies were installed through the environment proxy. Targeted catalog, contribution, details, and list unit tests passed (86 tests after the latest lifecycle coverage). `yarn run tsc --noEmit` and targeted ESLint passed. `yarn web:serve` compiled and served the page; touching `HelloWorld.tsx` triggered a successful incremental rebuild. `yarn desktop:serve` compiled successfully. The owner will perform interactive Web and Desktop acceptance locally.
