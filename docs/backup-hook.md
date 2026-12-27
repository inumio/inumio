# Online backup snapshot hook

Inumio exposes a local Unix-socket hook that produces a consistent snapshot of
its SQLite database, upload files, and AI environment file while the server
continues serving requests. It is the product-side contract for the phase-two
hosted backup service. A separate backup agent owns encryption, release
selection, upload, and retention; this hook does not encrypt or transmit
anything.

The hook is enabled by default when `NODE_ENV=production`. It listens at
`<data-directory>/backup-hook.sock`, which is `/var/lib/inumio/backup-hook.sock`
for the standard installer. Set `INUMIO_BACKUP_HOOK_SOCKET=off` to disable it or
`INUMIO_BACKUP_HOOK_SOCKET=/absolute/path.sock` to move it. By default the
socket is created with mode `0600` inside the installer's `0700` data directory;
the Inumio service account and root can connect, but other local users cannot.
Setting `INUMIO_BACKUP_HOOK_GROUP` to a supplementary group of the product
service (for example `inumio-backup`) creates the socket as mode `0660` owned by
that group, makes the data directory traversable but not listable by that group
(`0710`), and makes staged snapshot directories `0750` and staged files `0640`
group-owned by it. In that mode the hook copies upload files rather than
hard-linking them so live upload modes are not changed. The dedicated backup
agent can then read only the hook socket and staged snapshots, not live product
data. The product service must already have the group as a supplementary group,
normally through a systemd drop-in.

## Operations

- `GET /v1/status` — hook readiness, whether a snapshot is being staged, and
  whether the update gate is active.
- `POST /v1/snapshot` with `{"snapshotId": "..."}` — take a fenced snapshot.
  A successful response is `201` with `snapshotId`, the staging `directory`, and
  the manifest. The ID must be 8–200 characters of letters, digits, `.`, `_`,
  `:`, or `-`; a second snapshot with the same ID is refused.
- `DELETE /v1/snapshot/<snapshotId>` — release the staging directory. The caller
  must do this after it has copied or uploaded the staged files.

The staging directory contains `database.sqlite`, `uploads/`, `config/ai.env`
when that file exists, and `manifest.json`. The manifest records the snapshot
ID, release version, capture time, fence duration, and file-staging counts. The
staging directory is mode `0700` and is created under `<data-directory>/backup-staging`.

## Consistency

Upload files are write-once: the application writes a new random file name and
records it in SQLite, and it deletes an old file only after the row that named
it is gone. The hook exploits that invariant:

1. It holds a short file-mutation fence that queues upload-file deletions and
   waits for in-progress upload writes to finish; new upload writes wait.
2. It takes a consistent SQLite copy with the online backup API, verifies the
   copy with `PRAGMA integrity_check`, and switches the copy to a single
   `database.sqlite` file.
3. It hard-links the upload tree into the staging directory (falling back to a
   copy when the filesystem cannot link), so later live-file deletions cannot
   remove the staged bytes.
4. It records `fenceMs` and releases the fence.

The database copy and the frozen upload tree therefore describe the same
logical point. Compression, encryption, and upload happen after the fence is
released. The hook refuses to start a snapshot while the root updater's update
gate marker is present. The backup agent must keep backup and update jobs from
overlapping; the hook does not create a backup-side update gate.

This contract depends on the existing write-once upload behavior. A future
feature that overwrites an existing upload in place must add that write to the
same fence before relying on this hook.

## Security boundary

The hook is a privileged local interface, not a network API. Its socket
permissions are the authentication. It can cause the server to copy the
database and uploads into a staging directory; it cannot turn off the server or
read files outside the configured snapshot material. A dedicated backup agent
can run as a member of the configured hook group, with read access to only the
socket, staged snapshots, and explicitly group-readable configuration/unit
files; its signing and TLS keys remain owned by the backup identity and
inaccessible to the Inumio service account.

The hook does not capture the systemd unit, the environment file, or the
installer manifest. The backup agent adds those to `config/` before the format
writer records the snapshot.
