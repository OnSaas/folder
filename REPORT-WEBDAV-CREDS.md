# WebDAV credentials

Settings shows the system user ID as a read-only, copyable username. Each password has a note, creation time, and enabled status. Settings generates passwords, reveals each new plaintext value once with a copy button, and supports enabling, disabling, and deleting individual credentials.

Both `/dav` and `/webdav` accept any enabled credential. The first credential read or update migrates the existing password to the Default entry and removes the legacy password fields from the user KV record. Legacy usernames remain valid. Generated passwords use 256 bits of randomness and are stored as SHA-256 digests. Legacy plaintext is converted to PBKDF2, and existing hashes are carried forward for compatibility.

Credential changes write one user record. Reads after migration and repeated requests for the same enabled state skip credential writes. Successful DAV requests only delete a rate-limit record when failures need clearing. The application serializes user updates within one Worker isolate. Cloudflare KV is eventually consistent, so concurrent updates across isolates can race and revocations can take time to propagate.

## Verification

- `pnpm test` passed all 201 tests, including both DAV mount paths, multiple enabled passwords, disable and re-enable, deletion, legacy migration, and hash-only storage
- `pnpm build` passed
- Chromium verified the settings flow and clipboard readback against the built app under local Wrangler with isolated storage
- Screenshots show the settings panel with enabled and disabled test credentials at [1440px](shots-webdav/settings-desktop.png) and [390px](shots-webdav/settings-390px.png)

Delivery branch is `task/webdav-creds`. Main, deployment, and production data were left untouched

DONE
