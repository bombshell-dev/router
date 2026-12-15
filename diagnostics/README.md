# Diagnostics

We need a separate install to get the correct version of typescript. Then we import `@bomb.sh/router` from the root directly.

```sh
# run from a diagnostics folder
pnpm install --frozen-lockfile
# create a large CLI
pnpm run generate
# run the TS diagnostics
pnpm run diagnostics
```

For a quick type check, run `pnpm run check`.
