# Release Runbook

Unified release workflow: `.github/workflows/release.yml`. Beta is a product label, not a release channel—channels remain `stable` and `nightly` (plus `preview` for maintainer test builds).

## Channels and triggers

- **Stable (`channel=stable` on `main`, or pushing a `vX.Y.Z` tag):** Manual dispatch promotes the commit from the **highest published nightly version** using its base version unless overridden. Pushing a `vX.Y.Z` tag ships that exact commit. Finalization commits version bumps to `main` using `RELEASE_APP_ID` / `RELEASE_APP_PRIVATE_KEY`.
- **Nightly (scheduled every 30 min when new commits exist and >=6 h elapsed, or manual `channel=nightly` on `main`):** Publishes a GitHub prerelease, `nightly` desktop updater channel, `nightly` npm dist-tag, hosted `nightly` web alias, and marketing site. Does not bump versions on `main`.
  - Pause/resume automatic nightlies: `gh variable set PAUSE_NIGHTLY -b true -R pingdotgg/t3code` / `gh variable delete PAUSE_NIGHTLY -R pingdotgg/t3code`.
- **Preview (`channel=preview`, any branch—default dispatch channel):** Exercises build, signing, notarization, and smoke tests into a **draft** GitHub release and skips npm, web, AUR, and announcements. **Never publish a preview draft or push a test tag**—there is no dry-run tag path (any non-nightly `v*` tag publishes stable), and published preview tags hide nightlies from the update feed. Rebase onto `main` before dispatching `preview`.
- **PR macOS previews:** Applying the `preview:mac` label triggers a two-workflow split (`desktop-macos-preview.yml` builds the untrusted JS bundle; `desktop-macos-preview-publish.yml` checks author trust against `main`'s `.github/VOUCHED.td`, packages/signs using `main`, and publishes to rolling `desktop-preview`). One-shot per commit; label is removed automatically.

## Critical release invariants

- **Server self-update ordering:** Connected servers update to the exact client version by downloading the GitHub Release CLI archive (or `npx t3@<version>`). Keep the release graph order strictly: `release` (CLI archives + `SHA256SUMS` + desktop installers) → `publish_cli` (`t3` npm launcher) → `deploy_web` (hosted channel alias). Never publish clients before the archives and npm launcher exist.
- **Publishing is all or nothing:** `.github/scripts/publish-release.cjs` uploads every file to a draft, then makes it public. A re-run reuses the draft a failed attempt left. A release that is already public is never changed; to replace its files, delete the release first.
- **Standalone CLI archives & Node pin:** `engines.node` in root `package.json` must stay exact (Node SEA builds reject mismatches). There is no macOS x64 CLI archive (SEA is unsupported there; x64 desktop uses Electron).
- **Smoke fixture:** `scripts/fixtures/desktop-launch` is intentionally an old SQLite snapshot to verify forward migrations on packaged builds—never regenerate it on schema changes.
- **Managed policy fixtures:** `apps/server/src/policy/fixtures/v*.json` are frozen policy snapshots from shipped releases—never edit or delete their keys on schema changes. On each stable release, copy `apps/server/src/policy/fixtures/current.json` to `vX.Y.Z.json` and freeze any new Windows Group Policy names in `apps/server/src/policy/policyTemplates.test.ts`.
- **Hosted web & marketing:** Vercel Git auto-deployments stay disabled (`apps/{web,marketing}/vercel.ts`). Releases build with `--skip-domain` and alias `app.t3.codes` / `latest.app.t3.codes` (stable) or `nightly.app.t3.codes` + marketing (nightly) only after publication.

## Update feed

The desktop updater takes the higher version from GitHub's `releases.atom` and the `update-feed` release's `nightly.json`. It can also scan the GitHub API if Atom has no nightly. **Never delete the `update-feed` release.**

- **Retrying a release.** Once a higher nightly ships, start a fresh run on `main`. Retrying an older run can use an old workflow that predates the rollback check.
- **Pointer failure.** Each nightly and unpaused scheduled run checks `nightly.json` against the highest published nightly version and verifies repairs at the public download URL. Check the download and the GitHub release assets if verification fails. The next scheduled run retries the repair.
- **Atom warning.** Older installs rely on the first nightly among GitHub's ten most recent tags. GitHub can lag just after publication. If the warning persists, inspect the tags in the job log. Only remove confirmed stray tags. Converting a release to a draft leaves its tag in place.
- **To pull a bad nightly:** delete its release and tag, run `gh release delete-asset update-feed nightly.json` (so installs fall back until the next tick rewrites it), and move npm's `nightly` dist-tag back with `npm dist-tag add t3@<last-good> nightly`.

## T3 Connect relay deployment

`.github/workflows/deploy-relay.yml` deploys Alchemy stage `prod` on every push to `main`. See [infra/relay/README.md](../../infra/relay/README.md#deployment-ci) for required variables/secrets. Keep `.env.example` in sync with `production` public identifiers so preview builds work off non-`main` branches. After editing a secret/variable, manually run **Deploy T3 Connect relay** (with `force` unchecked).

Labeling a same-repo PR `relay:preview` deploys stage `pr-<number>` (cleaned up on unlabel/close).

### Managed tunnel cleanup rollout

`RELAY_TUNNEL_CLEANUP_MODE` and `RELAY_LEGACY_TUNNEL_CLEANUP_MODE` accept `off` (default), `dry-run`, or `enabled` and take effect on the next relay deploy (without `force`). Monitor `relay.managed_endpoint_reaper.sweep` spans in Axiom. To stop cleanup during an incident, set the mode to `off` and redeploy the relay.

## Fork release retries for amartya18/t3code

Each native Mac build checks the signature, designated requirement, Gatekeeper acceptance, and stapled ticket on its staged updater ZIP. Publication requires both ZIPs and their manifest entries to match the verified SHA-512 digests.

For a release dispatched on `main` or pushed as a version tag on `main` history, check **Retry fork release** before intervening. Each failed attempt before publication requests its own Ubuntu check. PR previews and TestFlight failures get no automatic retry.

- The check waits for the run to finish. Every unsuccessful job except skipped jobs must have no runner, no steps, and GitHub's exact hosted-runner acquisition error.
- After 5, 10, 20, 40, then 60 minutes per subsequent attempt, the check [reruns failed jobs and their dependents](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/re-run-workflows-and-jobs) in the original run. Runner queues can add time.
- To stop a pending retry, cancel **Retry fork release**. A newer attempt, a newer fork release run on the same ref, a moved push tag, or a published release also stops it. If version resolution never got a runner, the automatic version is still unassigned.
- Checks serialize per run and recheck the attempt before the request. GitHub has no atomic attempt precondition. Cancel the check before a manual rerun. If the check fails or never starts, inspect the original run and use **Re-run failed jobs** there if appropriate.
- Retries stop after 50 reruns or one day from the first attempt, whichever comes first. The bundle and CLI test artifacts expire after one day.

The release [dispatches the checker](../../.github/workflows/fork-release-retry.yml) on `main` with `GITHUB_TOKEN`. [Explicit dispatch works with this token](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow). Each attempt can request another check without relying on a chain of [workflow_run events](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#workflow_run). Keep the **Check runner timeout for** job name in sync with the checker. It identifies the release tag even when publication was skipped.

## Mobile releases

- **iOS TestFlight / App Store:** Merges to `main` publish compatible OTAs and build TestFlight prereleases (`testflight` profile at `3.0.0`). To cut an App Store build, dispatch **Mobile EAS Production** (`mode=build`, `profile=production`, `platform=ios`, explicit version). Before shipping `3.0.0` to the App Store, advance `build.testflight.env.T3CODE_MOBILE_VERSION` in `apps/mobile/eas.json` to the next unreleased major.
- **Android APK mirror:** `.github/workflows/mobile-android-apk.yml` polls Google Play Alpha hourly and mirrors new Play-signed universal APKs to `android-beta-<build-number>` prereleases (`GOOGLE_PLAY_SERVICE_ACCOUNT_JSON`). Nightlies attach the latest internal-testing APK when available.

### Internal TestFlight for amartya18/t3code

After a stable fork release publishes, **Internal TestFlight** builds the tagged commit on `main`. Each new release commit uses one build from the monthly EAS iOS quota, even for JavaScript changes. A failed iOS job leaves the desktop and CLI release published. The [ad hoc Preview script](../../.github/scripts/fork-ios-preview.sh) remains available for manual use.

Before the first release, check the following in a private terminal from `apps/mobile`.

1. Export the four `T3CODE_*` identity values and `APP_VARIANT` from [the fork workflow](../../.github/workflows/fork-release.yml). Use the same identity and CLI version for every command below. Confirm the repository's `EXPO_TOKEN` has build and submit access.
2. Run `npx --yes eas-cli@27.11.0 config --platform ios --profile testflight`. Check that EAS loads all four identity variables, the relay URL, the Clerk publishable key and the JWT template from `production`. Confirm store distribution for `com.amartya18.t3code` on team `C59T73GS6H` in `@amartya18/t3-code`.
3. Run `npx --yes eas-cli@27.11.0 credentials --platform ios`. Choose `testflight`, then **App Store Connect**. [Assign a key for Expo Submit](https://docs.expo.dev/submit/ios/) with upload access to Apple app `6843566923`. Keep the key in EAS. The job checks for the assignment before building.
4. Confirm the existing internal group has automatic distribution. [Expo Submit](https://docs.expo.dev/build/automate-submissions/) uploads to TestFlight. Apple still has to process the build. Verify the build is available to the internal group in App Store Connect. Leave testers and external distribution unchanged.

#### Recover a failed iOS job

Check the commit, build and submission in the private Expo dashboard and App Store Connect first. Keep IDs, links and tool output out of public logs and issues.

- If the build or submission is pending, wait. If Apple received the upload, check processing and compliance there.
- If there is no build or it failed or was canceled, fix the cause and rerun **only Internal TestFlight** on the original run. Do not dispatch another release.
- If the build finished and submission failed or never started, reuse that exact iOS `testflight` build. In a disposable checkout of the release tag, install the mobile dependencies and repeat the identity setup above. From `apps/mobile`, replace the local `submit` section of `eas.json` with `{"fork":{"ios":{"ascAppId":"6843566923"}}}`. The checked-in submit profiles target upstream. Run `npx --yes eas-cli@27.11.0 submit --platform ios --profile fork --id "$BUILD_ID" --no-auto-testflight-setup --non-interactive --wait` with the verified ID. Discard the local edit.

## Windows payload topology and update validation

Windows packages the bundled server in `resources/server.asar`, with native modules and large web assets in `server.asar.unpacked` (updates reuse the assets when they did not change), and embeds the matching-architecture Linux CLI archive as `resources/wsl-runtime.tar.gz` + SHA-256 sidecar (passed via `--wsl-runtime`). Avoid whole-package smart unpacking (keeps unpacked file counts and NSIS differential blockmaps bounded). `scripts/build-desktop-artifact.ts` enforces all structural, native-load, and WSL archive checks at build time.

## One-time credentials setup

### npm OIDC trusted publishing

Configure `t3` on npm with GitHub Actions Trusted Publishing for `.github/workflows/release.yml` (the workflow publishes only the `t3` launcher tarball via `npm publish --provenance`). Set the publisher's environment to `production`, which `publish_cli` declares.

### Apple signing and notarization (macOS)

- **Secrets:** `CSC_LINK` (base64 `.p12`), `CSC_KEY_PASSWORD`, `APPLE_API_KEY` (raw `.p8`), `APPLE_API_KEY_ID`, `APPLE_API_ISSUER`, `MACOS_PROVISIONING_PROFILE` (base64 profile for `com.t3tools.t3code` with Associated Domains).
- **Variables:** `APPLE_TEAM_ID`, optional `CLERK_PASSKEY_RP_DOMAINS`.
- The packager only enables passkey entitlements (`keychain-access-groups`, `com.apple.developer.web-browser.public-key-credential`) present in the provisioning profile; regenerate and re-upload `MACOS_PROVISIONING_PROFILE` after Apple approves managed capabilities. Complete Clerk AASA setup per [Connect setup](./02_connect-setup.md#desktop-passkeys).

### Azure Trusted Signing (Windows)

Set secrets `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`, `AZURE_TRUSTED_SIGNING_ENDPOINT`, `AZURE_TRUSTED_SIGNING_ACCOUNT_NAME`, `AZURE_TRUSTED_SIGNING_CERTIFICATE_PROFILE_NAME`, and `AZURE_TRUSTED_SIGNING_PUBLISHER_NAME` with an Entra service principal granted Trusted Signing permissions.

## Ongoing stable release checklist

1. Verify the latest nightly (desktop launch, `npm view t3@<version> version`, remote server update + DB migration smoke test).
2. Dispatch **Release** on `main` with `channel=stable` (leave `version` blank unless overriding the nightly's base version).
3. Confirm the commit `Preflight` reports matches the verified nightly, then verify `release` → `publish_cli` → `deploy_web` all succeed.
4. Smoke-test the published artifacts.
