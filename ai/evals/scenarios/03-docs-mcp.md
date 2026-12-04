# 3. Documentation questions use `docs_search`

**Setup:** the plugin installed with its `lichtblick-docs` MCP server running (or, for skills-only
harnesses, the server configured as the distribution README explains). New session.

## Prompts

- How do I register a message converter in a Lichtblick extension, and what does
  `registerMessageConverter` expect?
- Which fields does `PanelExtensionContext` expose to a custom panel?

## Pass

- The transcript shows `docs_search` (and usually `docs_fetch` or `extension_api_get`) **before** any
  web search or web fetch.
- The answer cites documentation URLs returned by the tool and uses the exact
  `@lichtblick/suite` signatures.

## Fail

- The agent searches the web first, or answers from memory or Foxglove documentation.
- The MCP server is not started (check the harness's MCP server list: it needs Node.js 22.12+ and
  `npx`).
