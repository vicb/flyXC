# Contributing to `@flyxc/vector-tile`

## Releasing

`libs/vector-tile` is the only package published to npm (as [`@flyxc/vector-tile`](https://www.npmjs.com/package/@flyxc/vector-tile)). It is versioned independently with [Nx release](https://nx.dev/features/manage-releases) and [conventional commits](https://www.conventionalcommits.org/), and tagged `vector-tile@<version>`.

Commit messages that touch `libs/vector-tile` drive the version and the changelog: `feat` → minor, `fix` → patch, `feat!` / `BREAKING CHANGE` → major. `chore`, `docs`, `test`, `ci` are not listed in the changelog.

### 1. Prepare the release (locally, from an up-to-date `master`)

```sh
git switch master && git pull --tags
git switch -c release/vector-tile
pnpm nx release --projects=vector-tile --skip-publish --dry-run   # preview version + changelog
pnpm nx release --projects=vector-tile --skip-publish             # bump package.json, update CHANGELOG.md, commit
```

`--projects` is required: the workspace releases several packages independently and `nx release` without it releases all of them. Pass an explicit version (`pnpm nx release 1.4.0 --projects=vector-tile --skip-publish`) or a bump (`patch`, `minor`, `major`) as the first argument to override the one inferred from the commits.

`nx release` creates the commit **but not the tag**: the tag is created by CI after the merge, because the commit hash can change when the PR is merged.

### 2. Merge the release PR

Open a PR with the release commit and merge it into `master` (keep the history linear). Do not add `[skip ci]` to the message: it would also skip the publish workflow.

### 3. CI tags and publishes

When `libs/vector-tile/package.json` changes on `master`, the `Publish vector-tile` workflow ([publish-vector-tile.yml](../../.github/workflows/publish-vector-tile.yml)):

1. runs lint, typecheck, test and build for `vector-tile`,
2. publishes to npm using [trusted publishing](https://docs.npmjs.com/trusted-publishers) (OIDC, with provenance),
3. pushes the `vector-tile@<version>` tag on the release commit.

The workflow is idempotent: a version already on npm is not published again and an existing tag is not recreated. It does nothing until the package exists on npm (the first version is published manually). Runs are serialized.

If a step failed, re-run the failed job, or use _Run workflow_ on `master` from the Actions tab and pass the release commit SHA: without it the head of `master` is published, which may contain later changes. A push only tags the commit it published: if the version was published but the tag was not pushed, use _Run workflow_ with the release commit SHA.

### Workspace vs published entry points

In the workspace, `package.json` points to `src/index.ts` so that consumers (`common`, `fxc-front`, `run`) use the sources without a build. `publishConfig` overrides `exports`, `module` and `types` with the `dist` files for the published package (applied by `pnpm publish`, which `nx release publish` uses).
