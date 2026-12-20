# Built-in extensions

Built-in extensions are TypeScript modules imported by both application roots and compiled by their existing webpack pipelines. Add a module that exports an `ExtensionModule`, then register it with `BuiltinExtensionLoader` in the Web and Desktop roots. No FOXE package or separate extension build is needed. The Hello World example registers a panel through the standard `ExtensionContext`.

The loader supplies metadata and the module directly to the shared extension catalog. Registration, panel lifecycle, and contribution handling remain shared with external extensions. External FOXE loaders retain their source evaluation path. Built-in extensions ship with the application and cannot be installed or removed at runtime. Development source edits are watched by the application webpack build.
