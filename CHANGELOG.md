# @bomb.sh/router

## 0.8.3

### Patch Changes

- c457ee4: Remove source maps which were accidentally added in the previous release.
- 2e1685f: Export inferred route, element, phase, and transform types from the package
  root so generated declarations are portable.

## 0.8.2

### Patch Changes

- 8e980ba: Adjust exports to a `default` condition which allow CJS projects to `require()` this package. More recent versions of Node support `require(esm)`.
