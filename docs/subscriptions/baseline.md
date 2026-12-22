# Stage A build and test baseline

**Reproduced on 2026-12-21.** Two independent exports of
[`cbd66b16d55972198f2c8c5dff7b5f87b45920ab`](https://github.com/tabsprite/tabsprite/commit/cbd66b16d55972198f2c8c5dff7b5f87b45920ab)
gave the same test counts and the same bytes across all 34 extension output files.
This is the pre-subscription reference for [ADR 0001](adr-0001-local-host.md).
The working branch started at `b22f599`. Its intervening changes to documentation
and a Worker maintenance script are outside this measurement.

## Reproduce

Use macOS arm64, Node 24.22.1 and pnpm 10.34.7. The recorded machine ran macOS
27.0.1 (26A434). Both installs used a populated local pnpm store in offline mode.
The commands below also work with an empty store and registry access. Run from
the repository root with the specified commit available locally.

The subshell exports tracked files into a fresh directory. It leaves that directory
for inspection and keeps the current checkout, local configuration and unpacked
extension untouched. `CI=true` omits WXT's local Git version and build timestamp.
The steps follow [CI at the pinned commit](https://github.com/tabsprite/tabsprite/blob/cbd66b16d55972198f2c8c5dff7b5f87b45920ab/.github/workflows/ci.yml)
on macOS. Wrangler only bundles the Worker.

```sh
(
  set -eu
  revision=cbd66b16d55972198f2c8c5dff7b5f87b45920ab
  work=$(mktemp -d "${TMPDIR:-/tmp}/tabsprite-baseline.XXXXXXXX")
  echo "Baseline directory: $work"
  git archive "$revision" -o "$work/source.tar"
  tar -xf "$work/source.tar" -C "$work"
  cd "$work"
  export CI=true WRANGLER_SEND_METRICS=false
  export SWC_NATIVE_BINDING_CACHE="$work/swc" WRANGLER_LOG_PATH="$work/wrangler-logs"
  unset NB_LIVE WXT_AUTORUN_URL WXT_PRODUCT_PERMISSIONS VITE_PAIRING_URL
  unset VITE_POSTHOG_API_KEY VITE_POSTHOG_HOST
  node --version
  shasum -a 256 extension/pnpm-lock.yaml worker/pnpm-lock.yaml

  cd extension
  pnpm --version
  pnpm install --frozen-lockfile
  pnpm exec prettier --check .
  pnpm lint
  pnpm type-check
  pnpm test
  pnpm build
  shasum -a 256 dist/manifest.json
  find dist -type f | LC_ALL=C sort | xargs shasum -a 256 | shasum -a 256

  cd ../worker
  pnpm --version
  pnpm install --frozen-lockfile
  pnpm test
  pnpm exec wrangler deploy --dry-run
)
```

## Expected results

| Check | Result on both runs |
| --- | --- |
| Frozen installs | Both lockfiles accepted |
| Extension formatting, ESLint and TypeScript | All pass |
| Vitest 5.0.5 | 83 files passed, 1 skipped. 1,070 tests passed, 6 skipped, 0 failed |
| WXT 0.21.4, Vite 8.3.5 | Production Chrome MV3, version `0.3.0`, 4.33 MB, no `nativeMessaging` |
| Worker tests | 7 passed, 0 skipped, 0 failed |
| Wrangler 4.173.1 dry run | 5.03 KiB, 2.01 KiB gzipped, `PAIRINGS` bound to `Pairing` |

Compare the four SHA-256 values in command order. The last covers the sorted list of
file checksums and relative paths under `dist/`. This measures the unpacked output
on the recorded toolchain. ZIP metadata and builds on other platforms are outside the comparison.

```text
b2d2a1c2f972229ea338b6b1b1d31f82ae3b4189a4d4d4e9eeada2828066451a  extension/pnpm-lock.yaml
97d4cd7df08baa027af8ff365909ecb344e18d3c6aa738536211bef95639be85  worker/pnpm-lock.yaml
7d7461c6f392438198b221745042e39add9243ed9b3438bc95b639a95af3b4ff  dist/manifest.json
ba1cb0d7a8aa9ed5ccd541a1a0dfecb8bf2c3bcba35adf212a3c7aaec1f1158a  dist file list
```

The six skipped cases are the opt-in [live provider checks](../../extension/src/llm/__tests__/live.test.ts).
No real provider credentials, browser scenarios, OAuth sessions, deployment or store review
are part of this baseline. Existing warnings include pnpm's skipped dependency scripts,
AI SDK reasoning and image warnings, Vite's SWC plugin recommendation, Puppeteer's
`node:path` externalization and bundle size warnings. No dependency approvals were changed.
