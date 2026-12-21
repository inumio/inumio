# Inumio release

This archive is a self-contained Inumio release. The x86_64 archive supports Ubuntu 22.04
or 24.04 LTS; the arm64 archive supports Raspberry Pi OS / Debian 12 or 13 (aarch64,
64-bit). `BUILD-INFO.json` names the target and `install.sh` refuses the wrong one. It
contains the application, the bundled Node runtime, production dependencies, the
installer, database migrations, the updater bootstrap/controller, and license/notice files.
On a small host such as a 2 GB Raspberry Pi 4, pass `--max-heap 768` to `install.sh`.

Start with [INSTALL.md](INSTALL.md). The top-level `install.sh` performs the fresh install
and, by default, runs the root updater bootstrap so signed releases can be installed from
the browser; pass `--disable-updates` to install without live updates. The browser then
completes first-run setup and prints an admin setup link. Manage the workspace and optional
AI engine configuration from Admin after installation.

Release-specific AI endpoints, credentials, workspace data, build checkouts, signing keys
and internal deployment notes are intentionally not included. Configure the optional AI
engine URL and key in Admin -> AI, or through the installation's protected AI environment
file. No AI engine endpoint is prefilled.

Inumio is licensed under the Apache License, Version 2.0. See `LICENSE` and `NOTICE` in
this archive; third-party notices are in `THIRD-PARTY-NOTICES.md`.

Keep `inumio-release.json` and its signature with the archive and preserve owner-only access
to installation keys and environment files.
