# Mac installer repair and replacement candidate

## Finding and evidence

Read-only GitHub inspection on 2026-11-25 identified:

- Official release: <https://github.com/editingmachine/em-desktop/releases/tag/v1.0.11>
- Affected download: <https://github.com/editingmachine/em-desktop/releases/download/v1.0.11/Editing-Machine-Sync-1.0.11-arm64.dmg>
- Native build: <https://github.com/editingmachine/em-desktop/actions/runs/45442486720>
  Mac job 138617138617, source `954cf986f29da4905056a1a5264ebc9f1e3d9250`.
- Native log at 2026-11-24T16:54:56Z explicitly says:
  `skipped macOS application code signing ... CSC_IDENTITY_AUTO_DISCOVERY=false`.
  Signing/notarisation environment mappings were commented out in the tagged
  workflow. There was no notarisation step or ticket evidence.
- GitHub Actions repository-secret metadata returned HTTP 200 and zero secrets.
  This establishes missing repository-level configuration, not the absence of
  an Apple membership or certificate held elsewhere by the owner.
- The DMG is 115,728,649 bytes. Independently downloading and hashing the official
  asset matched GitHub's digest:
  `sha256:6b1d9cbebafffdaf33d2177051df5df9daf0fa0ecc263984f369358f201a9f6c`.
- Its companion ZIP is 111,699,405 bytes and independently matched:
  `sha256:891ea589d9757f0aac7d6cfdab907c9db6041c0de386793072d06ca5f5b692da`.
  ZIP metadata inspection found bundle ID `com.editingmachine.desktop`, version
  `1.0.11`, minimum macOS `12.0`, and a thin ARM64 Mach-O executable (CPU type
  `0x0100000c`). The app has no top-level `_CodeSignature/CodeResources`.
  Its 10,753,633-byte app.asar contains main, daemon, preload, shared and built
  renderer directories, and runtime icons are present outside the archive.

**Established defect:** the release pipeline deliberately shipped an app without
a trusted Developer ID signature and did not notarise it. This is a distribution
trust failure, not evidence that editors should bypass Gatekeeper.

**Not established:** the editor's own downloaded bytes, that Mac's CPU/OS, an
actual `codesign`/`spctl` result for the old DMG, or a clean-Mac launch result.
Official download hashes rule out a mismatch in our fetched copies, not damage
to another person's copy. ARM64 is appropriate only for Apple Silicon; this
repair preserves the existing architecture rather than claiming Intel support.
The screenshot warning alone cannot distinguish these possibilities.

## Required owner setup — no credentials in chat

1. Apple Developer Program membership with permission to create/use a
   **Developer ID Application** certificate, not Apple Development, Mac App
   Distribution, Developer ID Installer, or an ad-hoc identity. Export the
   certificate **with its private key** as a password-protected `.p12`.
2. In the **em-desktop GitHub repository → Settings → Secrets and variables →
   Actions**, use GitHub's secure repository-secret forms to enter:
   - `MAC_CSC_LINK`: base64 `.p12` export (kept out of source and chat).
   - `MAC_CSC_KEY_PASSWORD`: its export password.
   - `APPLE_ID`: Apple account permitted to notarise for the team.
   - `APPLE_APP_SPECIFIC_PASSWORD`: app-specific password for notarisation.
   - `APPLE_TEAM_ID`: ten-character Apple Developer team ID.
3. The workflow maps the MAC-prefixed certificate secrets to electron-builder's
   `CSC_LINK` and `CSC_KEY_PASSWORD`; this avoids giving a Mac certificate to the
   Windows job. Do not put these values in ordinary variables or workflow YAML.
   For local Mac builds, use a secure environment with the unprefixed names.
4. Signing/import, expired/revoked certificates, Apple agreements, team
   permissions and Apple's acceptance are checked by the native build. Presence
   checks cannot establish these facts. No Apple credential was requested in a
   chat field, read, copied between systems, or provisioned by this repair.

## Candidate and authorization

Source is prepared as **1.0.12**, the fresh version after the observed highest
tag, v1.0.11. No remote commit, tag, workflow dispatch, release edit, upload,
publication, or withdrawal of v1.0.11 was performed.

First merge the repair, supply the secrets above, and obtain owner authorization
before exporting/pushing this source or running external CI. Recheck all tags
and releases immediately before selecting a version. Do not reuse v1.0.11.
The admin Release Manager deliberately bumps above both the local baseline and
all remote tags: with local 1.0.12 it will choose **1.0.13 or later**, not reuse
the prepared 1.0.12 version. Either route must use a previously unused version.

For a non-public candidate, the owner may approve pushing the standalone export
to an untagged branch and manually running **Build desktop installers** on that
branch. The Mac job builds with `--publish never`, requires signing and Apple
notarisation, then validates before uploading its private workflow artifact.
Manual runs cannot publish Mac release assets. Existing Windows/Linux paths
remain unchanged. On an approved fresh tag, Mac publication occurs only after
all native validation passes; uploads never overwrite existing filenames.

## Native validation and remaining blocker

The Mac job:

1. Requires certificate and Apple credential presence before installation, and
   checks a tag's version equals the manifest version. The afterPack hook also
   protects manual electron-builder builds. `mac.forceCodeSigning`,
   hardened runtime and `mac.notarize` are mandatory. DMG signing is enabled.
2. Lets electron-builder sign/notarise/staple the app before building the ZIP
   and DMG. Validates the ZIP's extracted app with deep/strict `codesign`,
   the configured Developer ID team, hardened runtime, `stapler validate`,
   `spctl`, bundle version, ARM64 architecture, required runtime source and icons.
3. Verifies the DMG, submits it separately to Apple and requires **Accepted**,
   staples/validates its ticket, then assesses it with Gatekeeper. Read-only
   mounting checks its app too and compares its runtime with the ZIP.
4. Refreshes the DMG's size/SHA-512 in updater metadata **after stapling**,
   removes the stale optional DMG blockmap, and leaves ZIP bytes/blockmap intact.
   Produces SHA-256 sums and `mac-release-validation.json` before upload.

**Remaining blocker:** this workspace is Linux and the required Apple secrets
are absent from the release repository. No repaired native Mac installer has
been produced or assessed here. Linux tests and ZIP inspection are not evidence
of Apple signing, notarisation, stapling, Gatekeeper acceptance or installation.
The Mac workflow is the arranged native validation path, not an executed pass.

Local verification passed: the desktop release, HTTP preflight, isolated
development/production/manual-export install-and-renderer-build tests, plus
17 focused Mac safety regressions (58 tests in total across four files).
The builder configuration also passed the actual electron-builder 26.15.3 JSON
schema, both new scripts passed Node syntax checks, and `git diff --check` passed.
These checks neither package a native Mac installer nor contact Apple.

Before authorizing public distribution, retain its validation report and Apple
submission ID, then test the exact candidate on a clean Apple Silicon Mac
(macOS 12 or newer, subject to Electron's supported versions):

- Download normally through a browser, keeping quarantine protections enabled.
- Compare `shasum -a 256 <candidate.dmg>` with the retained sums.
- Run `hdiutil verify <candidate.dmg>` and `xcrun stapler validate <candidate.dmg>`.
- Run `spctl --assess --type open --context context:primary-signature --verbose=4 <candidate.dmg>`.
- Mount it and run `codesign --verify --deep --strict --verbose=2` and
  `spctl --assess --type execute --verbose=4` on its app.
- Install into Applications, launch normally, sign in and verify existing sync
  and update behaviour. Record OS/CPU, exact hashes and results. Also check
  offline first-launch ticket behaviour. The automated report explicitly leaves
  `cleanMacInstallVerified` false.

No `xattr` quarantine removal, Gatekeeper disabling or ad-hoc signing is part of
this process. A failed assessment blocks distribution.

## Editor replacement instructions (send only after approval)

Quit Editing Machine Sync. Eject the old v1.0.11 disk image and discard that
installer. Download the **owner-approved new Apple Silicon version** from the
official release page, open the disk image and drag Editing Machine Sync to
Applications, replacing the old app. Eject the disk image and open the app from
Applications. Do not delete its settings or sync folders. If macOS still rejects
the approved replacement, stop and report the version, macOS version and whether
the Mac has Apple Silicon; do not change any security settings.
