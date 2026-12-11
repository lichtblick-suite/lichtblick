# Contributing Guidelines

Welcome, and thank you for your interest in contributing to Lichtblick! We value your contributions and want to make the contributing experience enjoyable and rewarding for you.

Lichtblick is an integrated visualization and diagnosis tool for robotics, built primarily with **TypeScript** and **React**. It is available as a desktop app (Electron) and a web app.

## Table of Contents

- [Code of Conduct](#code-of-conduct)
- [Prerequisites](#prerequisites)
- [Getting Started](#getting-started)
- [Project Structure](#project-structure)
- [Component Structure](#component-structure)
- [Development Workflow](#development-workflow)
- [Branching Strategy](#branching-strategy---git-flow)
- [Code Style & Standards](#code-style--standards)
- [Testing](#testing)
- [AI-Assisted Development](#ai-assisted-development)
- [Pull Request Guidelines](#pull-request-guidelines)
- [Reporting Issues](#reporting-issues)
- [Version Increment](#version-increment)
- [Localization](#localization)
- [License](#license)
- [Credits](#credits)

---

## Code of Conduct

This project adheres to the [Contributor Covenant Code of Conduct](CODE_OF_CONDUCT.md). By participating, you are expected to uphold this code. Please report unacceptable behavior to [lichtblick@bmwgroup.com](mailto:lichtblick@bmwgroup.com).

---

## Prerequisites

Before contributing, ensure you have the following installed:

| Tool                                             | Version                   | Notes                                                                                          |
| ------------------------------------------------ | ------------------------- | ---------------------------------------------------------------------------------------------- |
| [Node.js](https://nodejs.org/)                   | >= 24                     | LTS recommended                                                                                |
| [Corepack](https://nodejs.org/api/corepack.html) | (bundled with Node.js 24) | Must be enabled: `corepack enable`. On Node.js 25+ install it first: `npm install -g corepack` |
| [Yarn](https://yarnpkg.com/)                     | 3.6.3                     | Managed via Corepack — do **not** install separately                                           |
| [Git](https://git-scm.com/)                      | Latest                    | Required for version control                                                                   |

> **Note:** If you encounter issues with Corepack after enabling it, try uninstalling and reinstalling Node.js. Ensure Yarn is installed _via_ Corepack, not from another source.

---

## Getting Started

### For community contributors (external)

External contributors do not have write access to the repository. To contribute, you must **fork** the project and open a Pull Request from your fork:

1. **Fork** the repository on GitHub.
2. **Clone your fork:**

   ```sh
   git clone https://github.com/<your-username>/lichtblick.git
   cd lichtblick
   ```

3. **Add the upstream remote** (to keep your fork up to date):

   ```sh
   git remote add upstream https://github.com/lichtblick-suite/lichtblick.git
   ```

### For internal team members

Core team members with write access can clone the repository directly and create branches following the [Branching Strategy](#branching-strategy---git-flow):

```sh
git clone https://github.com/lichtblick-suite/lichtblick.git
cd lichtblick
```

### Setup

1. **Enable Corepack** and install dependencies:

   ```sh
   corepack enable
   yarn install
   ```

2. **Launch the development environment:**

   ```sh
   # Desktop app (run in separate terminals):
   yarn desktop:serve        # Start webpack dev server
   yarn desktop:start        # Launch Electron (wait for desktop:serve to finish)

   # Web app:
   yarn web:serve            # Available at http://localhost:8080
   ```

3. **Explore available commands:**

   ```sh
   yarn run                  # List all available commands
   ```

### Other useful commands

```sh
# Launch Storybook for component development
yarn storybook

# Lint all files (with auto-fix)
yarn lint

# Run all unit tests
yarn test

# Run tests in watch mode (for active development)
yarn test:watch

# Run E2E tests
yarn test:e2e:desktop
yarn test:e2e:web
```

### Advanced: remote webpack + Electron

```sh
# Running webpack and Electron on different machines on the same network
yarn desktop:serve --host 192.168.xxx.yyy
yarn dlx electron@22.1.0 .webpack
```

---

## Project Structure

Lichtblick is organized as a **monorepo** managed with Yarn Workspaces:

```
lichtblick/
├── desktop/               # Electron desktop app entry points
│   ├── main/              # Main process
│   ├── preload/           # Preload scripts
│   ├── renderer/          # Renderer process
│   └── quicklook/         # Quick Look support
├── web/                   # Web app entry point
├── packages/
│   ├── suite/             # Core application logic
│   ├── suite-base/        # Shared base components, panels, and players
│   ├── suite-desktop/     # Desktop-specific functionality
│   ├── suite-web/         # Web-specific functionality
│   ├── theme/             # Theming and styling
│   ├── hooks/             # Shared React hooks
│   ├── log/               # Logging utilities
│   ├── den/               # Data utilities and async helpers
│   ├── mcap-support/      # MCAP file format support
│   ├── message-path/      # Message path parsing
│   └── ...                # Other internal packages
├── e2e/                   # End-to-end tests (Playwright)
├── benchmark/             # Performance benchmarks
└── ci/                    # CI scripts and utilities
```

---

## Component Structure

To ensure consistency, scalability, and a clear separation of concerns, all React components should follow the structure outlined below.

### File organization per component

| File / Directory         | Purpose                                                                                                                                           |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `index.tsx`              | Entry point — manages exports and provides a simplified integration interface                                                                     |
| `ComponentName.tsx`      | Primary logic and rendering of the component                                                                                                      |
| `ComponentName.test.tsx` | Unit tests for the component                                                                                                                      |
| `ComponentName.style.ts` | Styles specific to the component (using [tss-react](https://www.tss-react.dev/))                                                                  |
| `<name>.types.ts`        | Type definitions scoped exclusively to a single file — applicable to components, hooks, utils, etc (e.g. `Plot.types.ts`, `usePlotData.types.ts`) |
| `types.ts`               | TypeScript type definitions, interfaces, and enums shared across the component and its sub-files                                                  |
| `constants.ts`           | Constants specific to the component (avoids magic numbers and scattered hardcoded values)                                                         |
| `hooks/`                 | Custom hooks related to the component (e.g., `useComponentData.ts`)                                                                               |
| `builders/`              | Builder classes for creating mock data, test props, and reusable configurations                                                                   |
| `utils/`                 | Utility functions specific to the component                                                                                                       |
| `shared/`                | Shared functionalities reusable across sibling components                                                                                         |

### Example directory tree

```
panels/
├── Plot/
│   ├── index.tsx                        # Entry point for exposing the component
│   ├── Plot.tsx                         # Primary logic and rendering
│   ├── Plot.style.ts                    # Styles specific to the Plot component
│   ├── Plot.test.tsx                    # Unit tests for the Plot component
│   ├── Plot.types.ts                    # Types scoped only to Plot.tsx
│   ├── PlotLegend.tsx                   # Sub-component: logic and rendering
│   ├── PlotLegend.style.ts              # Styles for the PlotLegend sub-component
│   ├── PlotLegend.test.tsx              # Unit tests for the PlotLegend sub-component
│   ├── types.ts                         # Contracts/Schemas for Plot components
│   ├── constants.ts                     # Constants specific to Plot components
│   ├── hooks/
│   │   ├── usePlotData.ts               # Custom hook for the Plot component
│   │   ├── usePlotData.types.ts         # Types scoped only to usePlotData.ts
│   │   └── usePlotData.test.ts          # Unit tests for the hook
│   ├── builders/
│   │   ├── PlotBuilder.ts               # Builder for mock data and test props
│   │   └── PlotBuilder.test.ts          # Unit tests for the builder
│   └── utils/
│       ├── formatPlotValues.ts          # Utility function for the Plot component
│       └── formatPlotValues.test.ts     # Unit tests for the utility
└── shared/
    ├── formatDate.ts                    # Shared function across panel components
    └── formatDate.test.ts               # Unit tests for the shared function
```

### Key principles

- **`index.tsx`** should focus exclusively on managing exports. Primary component logic belongs in `ComponentName.tsx`.
- **`types.ts`** centralizes type definitions shared across a component and its sub-files, making them easily accessible and reusable.
- **`<name>.types.ts`** holds type definitions scoped exclusively to a single file — this pattern applies to components, hooks, and utils alike (e.g., `Plot.types.ts`, `usePlotData.types.ts`, `formatPlotValues.types.ts`). Use it when types are internal implementation details not intended to be shared or re-exported outside that file.
- **`constants.ts`** and **`*.style.ts`** files can be excluded from code coverage tools (e.g., SonarQube) to focus metrics on relevant files.
- **Builders** follow the [Builder pattern](https://refactoring.guru/design-patterns/builder) to simplify creation of complex objects step-by-step — especially useful for test setups.
- **`shared/`** promotes reusability across sibling components and reduces duplication of common logic.

---

## Development Workflow

### 1. Create a branch

- **Internal team:** Create a branch directly in the repository following the [Branching Strategy](#branching-strategy---git-flow). Always branch off `develop` for features and bugfixes.
- **Community contributors:** Create a branch in your **fork**. When opening a PR, target the `develop` branch of the upstream repository.

### 2. Make your changes

- Write clean, well-documented TypeScript code.
- Follow the [Code Style & Standards](#art-code-style--standards) and [Component Structure](#component-structure).
- Add or update unit tests for your changes.
- If your change affects the UI, verify it in both **web** and **desktop** modes.

### 3. Validate locally

Before pushing, ensure your changes pass all checks:

```sh
yarn format                 # Formatting (Biome)
yarn lint                   # Linting (ESLint)
yarn test                   # Unit tests (Jest)
yarn run tsc --noEmit       # TypeScript type checking
```

> Formatting and linting also run automatically via Git hooks — see [Git Hooks](#git-hooks).

### 4. Open a Pull Request

- **Community contributors:** Open a PR **from your fork** targeting the `develop` branch of the upstream repository.
- **Internal team:** Open a PR directly in the repository targeting `develop` for features/bugfixes, or `main` for `release/major/`, `release/minor/`, and `hotfix/` branches.
- Fill in the [PR template](#pull-request-guidelines) completely.
- Ensure CI checks pass.

#### Keeping your fork in sync (community contributors)

Before opening a PR, rebase your feature branch on upstream `develop` to avoid merge conflicts:

```sh
git fetch upstream
git checkout develop
git rebase upstream/develop
git push origin develop

git checkout feature/my-feature
git rebase develop
git push origin feature/my-feature --force-with-lease
```

---

## Branching Strategy - Git flow

Branch naming is **enforced by CI**. PRs with non-compliant branch names will be automatically rejected.

### Targeting `develop`

| Prefix        | Purpose                                  | Example                       |
| ------------- | ---------------------------------------- | ----------------------------- |
| `feature/`    | New features or significant improvements | `feature/user-authentication` |
| `bugfix/`     | Non-critical bug fixes                   | `bugfix/fix-login-redirect`   |
| `dependabot/` | Automated dependency updates             | _(auto-generated)_            |

### Targeting `main`

| Prefix           | Purpose                                                            | Example                 |
| ---------------- | ------------------------------------------------------------------ | ----------------------- |
| `release/major/` | Major production releases (breaking changes or reworked APIs)      | `release/major/2.0.0`   |
| `release/minor/` | Minor production releases (new functionality, no breaking changes) | `release/minor/1.3.0`   |
| `hotfix/`        | Urgent critical fixes                                              | `hotfix/security-patch` |

---

## Code Style & Standards

Code quality is enforced through automated tooling. All checks run in CI and must pass before merging.

### Formatting

- **Biome** is used for code formatting with a `lineWidth` of **100** characters (see `biome.json`).
- Run `yarn format` to auto-format locally; `yarn format:ci` checks formatting in CI.

### Linting

- **ESLint** with the `@lichtblick` plugin suite enforces consistent code patterns.
- Run `yarn lint` to auto-fix issues locally.

### Git Hooks

Git hooks are managed by [Husky](https://typicode.github.io/husky/) and are **installed automatically** the first time you run `yarn install` (via the `prepare` script). No manual setup is required.

| Hook         | When it runs | What it does                                                                                                                                                                                                                          |
| ------------ | ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pre-commit` | `git commit` | Runs [lint-staged](https://github.com/lint-staged/lint-staged) on **staged** `*.{js,jsx,mjs,cjs,ts,tsx, json}` files: `eslint --fix` then `biome format --write`. Auto-fixes are re-staged; non-fixable lint errors block the commit. |

Notes:

- Only staged JavaScript/TypeScript files are formatted and linted on commit, so hooks stay fast.
- Type checking runs on `pre-push` rather than `pre-commit` because TypeScript needs the whole project (it cannot be reliably scoped to individual files).
- If hooks are not running, re-run `yarn install` (or `yarn prepare`) to reinstall them.

### TypeScript Conventions

- **Strict mode** is enabled — avoid `any` types where possible.
- Prefer `undefined` over `null`. When required for React refs, use the `ReactNull` alias.
- Do not use property getters or setters — use function syntax instead.
- Unused variables must have a `_` prefix (e.g., `_unusedParam`).
- Avoid `@emotion/styled` and MUI's `styled`/`sx`/`Box` — use **tss-react/mui** for styling instead.
- Use `@lichtblick/den/async` `race` instead of `Promise.race` (see [V8 bug](https://bugs.chromium.org/p/v8/issues/detail?id=9858)).
- Allowed console methods: `console.warn`, `console.error`, `console.debug`, `console.assert`.

### License Headers

All source files must include the **MPL-2.0** license header. This is enforced by ESLint via the `@lichtblick/license-header` rule.

### File Organization

- Keep constants in `constants.ts`, types in `types.ts`, and styles in `*.style.ts` files.
- Organize styles using [tss-react](https://www.tss-react.dev/).
- See the [Component Structure](#component-structure) section for a complete reference.

---

## Testing

### General Principles

- All tests should follow the **Given-When-Then (GWT)** structure for improved readability and maintainability. This pattern is used consistently across both unit and E2E tests.
- Use **reusable mock builders** to create test data instead of manually setting up mocks in each test. Builders are centralized in `builders/` directories and provide consistent, flexible, and configurable data for all test levels.

### Mock Builders

The project uses a **Builder pattern** to streamline the creation of test data across unit, integration, and E2E tests:

```
/testing
├── builders/
│   ├── BasicBuilder.ts         # Basic mocks (dates, strings, lists, floats, etc.)
│   └── EntityBuilder.ts        # Mocks for specific application entities
```

- **`BasicBuilder`** provides foundational mock data types.
- **Entity builders** generate consistent domain-specific mock data.
- Component-specific builders live in the component's own `builders/` directory (see [Component Structure](#component-structure)).

### Unit Tests (Jest)

- All new features and bug fixes should be covered by unit tests.
- Tests are located alongside source files with the `.test.ts` / `.test.tsx` extension.
- Run tests:

  ```sh
  yarn test                   # Run all tests
  yarn test:watch             # Run tests on changed files
  yarn test:coverage          # Run tests with coverage report
  yarn test:debug             # Run tests with debugger attached
  ```

### End-to-End Tests (Playwright)

E2E tests cover both desktop (Electron) and web versions, with the following strategy:

- **Primary focus on desktop testing** — The desktop version is the final stage of the software, so the majority of E2E tests target it.
- **Web-specific tests only when necessary** — Tests are written for the web version only when there is a distinct behavior that needs separate validation.
- **Shared test architecture** — Page Object Models (POM) and helper functions are reused across both platforms.
- **Playwright** is the chosen E2E framework.

#### Filename pattern

```
{feature-name}.{platform}.spec.ts
```

Example: `install-multiple-extensions.web.spec.ts`

#### E2E directory structure

```
e2e/
├── tests/
│   ├── desktop/                          # Desktop E2E tests
│   │   ├── open-files/
│   │   │   └── open-mcap-via-ui.desktop.spec.ts
│   │   ├── sidebar/
│   │   ├── layout/
│   │   ├── extension/
│   │   ├── panel/
│   │   ├── utils/                        # Shared desktop test utilities
│   │   └── playwright.config.ts          # Desktop Playwright configuration
│   └── web/                              # Web E2E tests
│       ├── open-files/
│       │   └── open-mcap-via-url.web.spec.ts
│       ├── utils/
│       └── playwright.config.ts          # Web Playwright configuration
├── fixtures/                             # Test fixtures and data mocks
└── helpers/                              # Generic test helper functions
```

#### Running E2E tests

```sh
yarn test:e2e:desktop           # Desktop E2E tests
yarn test:e2e:web               # Web E2E tests
yarn test:e2e:desktop:debug     # Desktop E2E with debug mode
yarn test:e2e:web:debug         # Web E2E with debug mode
```

### CI Pipeline

The following checks run automatically on every PR:

| Check           | Description                                                                                     |
| --------------- | ----------------------------------------------------------------------------------------------- |
| **npm audit**   | Security vulnerability scan                                                                     |
| **lint**        | License check, dedup check, TypeScript type checking, ESLint, unused exports, dependency checks |
| **packages**    | Build all internal packages                                                                     |
| **web**         | Production web build                                                                            |
| **desktop**     | Production desktop build                                                                        |
| **benchmark**   | Production benchmark build                                                                      |
| **test**        | Full unit test suite                                                                            |
| **e2e-desktop** | Desktop E2E tests (parallelized across 4 shards)                                                |
| **e2e-web**     | Web E2E tests                                                                                   |

> All CI checks must pass before a PR can be merged.

---

## AI-Assisted Development

The project ships its AI skills, agents and SDD workflows as the **`lichtblick-dev` agent plugin**, which works in GitHub Copilot (VS Code, CLI and app), Claude Code, Codex, Cursor and other harnesses that read [Agent Skills](https://agentskills.io). The sources live in `ai/` and are published to [lichtblick-agent-plugins](https://github.com/lichtblick-suite/lichtblick-agent-plugins) at every release. If you change code that a skill describes, update the skill under `ai/skills/` in the same pull request and run `yarn ai:build` (see [ai/README.md](ai/README.md)).

### Available Agents

| Agent                 | Invocation     | Purpose                                                                                                              |
| --------------------- | -------------- | -------------------------------------------------------------------------------------------------------------------- |
| `Lichtblick E2E Test` | `@lb-e2e-test` | Creates Playwright E2E tests for desktop (Electron) and web, using the Playwright MCP browser for web UI exploration |

For the full agent catalog see [docs/ai-agents/README.md](docs/ai-agents/README.md).

### SDD Workflow Skills

Workflow skills, run as slash commands, implement a Specify → Setup → Plan → Tasks → Implement cycle:

| Command                       | Purpose                                                 |
| ----------------------------- | ------------------------------------------------------- |
| `/lichtblick-feature-develop` | Feature development end-to-end                          |
| `/lichtblick-bug-fix`         | Root-cause-driven bug fixes                             |
| `/lichtblick-upstream-sync`   | Upstream merge with risk analysis                       |
| `/lichtblick-feature-adopt`   | Adopt a specific upstream feature                       |
| `/lichtblick-open-pr`         | Create a well-structured PR (fork-aware)                |
| `/lichtblick-review-pr`       | Structured review integrating CodeRabbit                |
| `/lichtblick-setup-worktree`  | Git worktree for parallel work or PR review             |
| `/lichtblick-release`         | Release runbook and post-release verification           |

> **Fork-aware PR creation:** The `open-pr` and SDD workflows auto-detect whether the contributor is working from a fork or a direct clone. The correct `head` value (`owner:branch` for forks, `branch` for direct) is used whether the PR is created through a GitHub MCP server or the `gh` CLI.

### MCP Servers

Configured in `.mcp.json` at the repo root. Placing the config at the root makes it recognized by any MCP-compatible tool — VS Code Copilot, Claude Code, Cursor, and others. Two servers are available, and the `lichtblick-dev` plugin adds a third:

| Server            | Purpose                                                                                       |
| ----------------- | --------------------------------------------------------------------------------------------- |
| `github`          | Read/create GitHub Issues and PRs. Authenticated automatically via GitHub Copilot.            |
| `playwright`      | Drive Chrome for web app exploration and E2E test scaffold generation.                        |
| `lichtblick-docs` | Lichtblick documentation and `@lichtblick/suite` API search (bundled in the plugin, pinned).  |

### Skills

Skills are reusable domain knowledge files that agents and models load when a task needs them. The testing ones are:

| Skill                           | Location                                              | Scope                                                                                     |
| ------------------------------- | ----------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `lichtblick-test-conventions`   | `ai/skills/lichtblick-test-conventions/SKILL.md`   | GWT pattern, quality rules, and test-writing workflow for all test types                  |
| `lichtblick-e2e-playwright-mcp` | `ai/skills/lichtblick-e2e-playwright-mcp/SKILL.md` | E2E-specific: fixture reference, selector strategy, MCP usage, and source instrumentation |

See [docs/ai-agents/README.md](docs/ai-agents/README.md) for all 39 skills.

### Global Context

`.github/copilot-instructions.md` is auto-loaded at the start of every Copilot Chat session. It defines project-wide rules for code style, testing, available agents, and MCP servers.

### Playwright MCP Server

The Playwright MCP server (configured in `.mcp.json`) enables AI agents to explore the running web app via accessibility snapshots, discover stable selectors, and generate test scaffolds interactively.

> **Note**: The MCP server drives Chrome (web) only — it cannot automate the Electron desktop app. See `e2e/README.md` for detailed workflow documentation.

---

## Pull Request Guidelines

> :lock: **Direct PRs to the repository** are restricted to the internal development team. Community contributors must submit PRs **from a fork** of the repository. All contributions — internal and external — follow the same review and CI requirements.

When opening a PR, fill in the template provided:

### Required checklist

- [ ] The **web version** was tested and is running correctly
- [ ] The **desktop version** was tested and is running correctly
- [ ] Changes are covered by **unit tests**
- [ ] Files `constants.ts`, `types.ts`, and `*.style.ts` have been checked — relevant code snippets have been relocated appropriately

### PR best practices

- **Title:** Use a clear, descriptive title summarizing the change.
- **User-Facing Changes:** Describe changes visible to end users — this will be used as a changelog entry.
- **Description:** Link relevant GitHub issues. Add the `docs` label if documentation updates are needed.
- **Size:** Keep PRs focused. Smaller PRs are reviewed faster and have fewer merge conflicts.
- **Reviewers:** PRs require at least one approving review before merging.

### Automated Code Review with CodeRabbit

[CodeRabbit](https://coderabbit.ai) provides automated AI-powered code reviews on PRs targeting `develop` and `main` branches, except for draft PRs or those with titles containing `WIP`, `Draft`, or `[SKIP CI]`. It runs automatically and complements human reviews.

**What CodeRabbit checks:**

- Code style and best practices
- Security issues (especially in Electron/IPC and web code)
- TypeScript type safety and unused code
- Test quality and coverage
- Platform-specific concerns (web vs. desktop compatibility)
- Performance and accessibility

**How it works:**

- CodeRabbit automatically comments with a summary and detailed findings on each PR
- Comments include line-by-line suggestions and context-aware recommendations
- It respects the project's `.coderabbit.yaml` configuration with domain-specific instructions

**Manual review requests:**
If you want a fresh review of an existing PR, comment:

```text
@coderabbitai review
```

**Important:** CodeRabbit is a supplementary tool — human reviews are still required for approval before merging. CodeRabbit cannot approve or merge PRs.

---

## Reporting Issues

- **Bug reports:** Use the [Bug Report template](https://github.com/lichtblick-suite/lichtblick/issues/new?template=bug.md) on GitHub.
- **Feature requests (recommended):** Use the [SDD Feature Request template](https://github.com/lichtblick-suite/lichtblick/issues/new?template=sdd-feature-request.yml) on GitHub.
- **Feature ideas (early-stage):** Start a [Discussion](https://github.com/lichtblick-suite/lichtblick/discussions/new/choose) when the request is still exploratory.
- **Questions:** Search existing [Discussions](https://github.com/lichtblick-suite/lichtblick/discussions) or ask on [Robotics Stack Exchange](https://robotics.stackexchange.com/questions/ask).

### SDD Feature Request Template: Why and How

The SDD Feature Request template adds a lightweight **spec-first** workflow so contributors define the request before implementation starts.

Why this is necessary:

- It makes scope explicit early (`Problem statement`, `Proposed solution`, `Scope and non-goals`).
- It improves review quality by requiring clear `Acceptance criteria` and `Definition of done`.
- It reduces rework by documenting risks and dependencies up front.

How to use it:

1. Open the template from the feature request link above.
2. Fill all required fields (`Problem statement`, `Proposed solution`, `Acceptance criteria`, `Definition of done`, `Scope and non-goals`).
3. Add `Risks and dependencies` when relevant.
4. Submit the issue before opening an implementation PR, and link the issue in your PR description.

When reporting a bug, please include:

- Lichtblick version
- Platform (OS, browser, desktop)
- Data source type (e.g., MCAP file, ROS 1/2 native, rosbridge)
- Steps to reproduce
- Expected vs. actual behavior

---

## Version Increment

The version format: `<major>.<minor>.<patch>`. Version bumps are **determined automatically** by the CI release workflow based on the branch name used:

| Component | Branch Prefix    | Description                                                                            |
| --------- | ---------------- | -------------------------------------------------------------------------------------- |
| **MAJOR** | `release/major/` | Breaking changes — removed or reworked APIs. Users should expect a non-trivial update. |
| **MINOR** | `release/minor/` | New functionality added without breaking backward compatibility.                       |
| **PATCH** | `hotfix/`        | Bug fixes, security patches, and minor improvements.                                   |

---

## Localization

First-class support is provided in **English only**. Translations into other languages are community-driven and available on a best-effort basis.

Translation support is implemented using [`react-i18next`](https://react.i18next.com).

### Translation guidelines

- We value **high-quality** translations over complete coverage. Every PR must have up-to-date **English** translations, but updating other languages is optional.
- If you update an English translation and cannot provide accurate non-English translations, **delete the outdated non-English versions** in your PR. Optionally, open follow-up PRs with accurate translations.

### Translation files

The [`i18n` directory](packages/suite-base/src/i18n) contains translated strings organized by **namespaces** — e.g., [`i18n/en/appSettings.ts`](packages/suite-base/src/i18n/en/appSettings.ts) contains translations for the Settings tab.

### Using translations in components

1. Call the [`useTranslation(namespace)`](https://react.i18next.com/latest/usetranslation-hook) hook to get the `t` function.
2. Use `t("key")` to render translated strings.
3. Use `camelCase` for all new localization keys.

### Adding localization to a component

<table><tr><th>Before</th><th>After</th></tr><tr><td>

```ts
function MyComponent() {
  return <p>Hello!</p>;
}
```

</td><td>

```ts
function MyComponent() {
  const { t } = useTranslation("myComponent");
  return <p>{t("hello")}</p>;
}
```

```ts
// i18n/en/myComponent.ts
export const myComponent = {
  hello: "Hello!",
};
```

</td></tr></table>

### Complete example

```ts
// MyComponent.ts
import { useTranslation } from "react-i18next";

function MyComponent(props: Props): React.JSX.Element {
  const { t } = useTranslation("myComponent");
  return <p>{t("hello")}</p>;
}
```

```ts
// i18n/en/myComponent.ts
export const myComponent = {
  hello: "Hello!",
};

// i18n/en/index.ts
export * from "./myComponent";
```

```ts
// i18n/zh/myComponent.ts
export const myComponent: Partial<TypeOptions["resources"]["myComponent"]> = {
  hello: "你好！",
};

// i18n/zh/index.ts
export * from "./myComponent";
```

| English         | Chinese         |
| --------------- | --------------- |
| `<p>Hello!</p>` | `<p>你好！</p>` |

---

## License

Lichtblick is licensed under the [Mozilla Public License v2.0](LICENSE). All contributions must comply with this license.

---

## Credits

Lichtblick originally began as a fork of [Foxglove Studio](https://github.com/foxglove/studio), an open-source project developed by [Foxglove](https://foxglove.dev/).

---

_Thank you for contributing to Lichtblick! Your efforts help build better tools for the robotics community._
