# Built-in extensions

Built-in extensions are TypeScript modules imported by both application roots and compiled by their existing webpack pipelines. Add a module that exports an `ExtensionModule`, then register it with `BuiltinExtensionLoader` in the Web and Desktop roots. No FOXE package or separate extension build is needed. The Hello World example registers a panel through the standard `ExtensionContext`.

The loader supplies metadata and the module directly to the shared extension catalog. Registration, panel lifecycle, and contribution handling remain shared with external extensions. External FOXE loaders retain their source evaluation path. Built-in extensions ship with the application and cannot be installed or removed at runtime. Development source edits are watched by the application webpack build.

Built-in metadata carries `source: "builtin"`; IDs must remain unique among local extensions. The catalog protects built-ins from uninstall, while FOXE installation routes only to writable loaders. The Web and Desktop roots share the typed registry in `index.ts`.

Validation for PR #2 review: Yarn 4.17.0 was obtained from the npm Registry through the configured proxy, then `yarn install --immutable` completed. `yarn test packages/suite-base/src/providers/helpers/buildContributionPoints.test.ts packages/suite-base/src/providers/ExtensionCatalogProvider/ExtensionCatalogProvider.test.tsx --runInBand` passed (47 tests). `yarn run tsc --noEmit` passed. Targeted ESLint on changed source files passed. Web and Desktop interactive startup, panel rendering, and incremental rebuilding remain unverified in this environment.
