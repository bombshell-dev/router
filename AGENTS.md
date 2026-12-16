# @bomb.sh/router

Configuration for programs.

## Design references

- Read [`docs/insights.md`](docs/insights.md) before changing the architecture;
  it records the current design invariants and open questions.
- Read [`docs/binding.md`](docs/binding.md) before changing tokenization, route
  segmentation, phase binding, source precedence, Values, or Env handling.

## Conventions

### File layout

In all TypeScript modules, exported types and values appear at the top of the
file. Module-private types and values appear after all exported ones.

### Naming

Strongly prefer one-word variable and function names (e.g. `dir` not `tmpDir`,
`result` not `parseResult`).

### Testing

- Framework: Vitest (`describe`, `it`, and `expect`)
- Tests live in `test/` and mirror the source layout.
- Runtime parser tests assert only observable parse outcomes, such as
  increments, intents, models, routes, and issues. Do not inspect definition
  internals such as phases, parameters, or children, even when publicly
  accessible.
- Do not test implementation mechanics such as resolver call counts, timing, or
  traversal order.
- When replacing an internal assertion, preserve its behavioral contract with an
  outcome-based test rather than dropping the coverage.

### Runtime and tooling

- **Development runtime**: Node.js 24 and pnpm
- **Registry**: npm (`@bomb.sh/router`)
- **Formatting**: `pnpm format` or `pnpm format:check`
- **Linting**: `pnpm lint`
- **Testing**: `pnpm test`
- **Build**: `pnpm build`

### Git

- Use gitmoji for commit messages
- Do not include `Co-Authored-By` trailers
