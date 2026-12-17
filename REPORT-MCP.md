# Folder MCP

The stateless Streamable HTTP endpoint is `POST /mcp`. It negotiates MCP versions `2025-06-18`, `2025-03-26`, and `2024-11-05`. Unsupported proposals fall back to `2025-06-18`. Clients can send the negotiated version in `MCP-Protocol-Version` on later requests. Tools always return JSON in MCP text content. Responses for `2025-06-18` also include `structuredContent`. Notifications return an empty 202, and GET returns 405 with `Allow: POST`.

## Authentication and key management

Use `Authorization: Bearer <MCP_KEY>`. If Authorization is absent, `X-Api-Key` also works. The endpoint accepts requests with no Origin header or with a same-origin header. Missing, invalid, disabled, and throttled credentials produce the same 401 error. A supplied incorrect key counts against the existing per-IP failure window. After five failures in 15 minutes, subsequent requests from that source also receive `Retry-After` until the window expires.

Settings → MCP shows the current origin's endpoint and lists the owner's keys. It supports generating a random 256-bit key, saving a custom key, showing or copying a key, enabling or disabling it, and confirmed deletion. Custom keys use 32–128 letters, digits, or `._~-`. The list holds at most 20 keys. To rotate a key, create a replacement, update clients, and disable the old key.

The session-authenticated management endpoints are `GET` and `POST /api/user/mcp-keys` and `PATCH` and `DELETE /api/user/mcp-keys/:id`. Key values use the existing AES-GCM storage-secret helper. Authentication compares a fixed-length HMAC verifier in constant time without decrypting the keys. Management responses use `Cache-Control: no-store`. Successful MCP authentication performs no usage writes. Cloudflare KV propagation can delay changes, and writes from different Worker isolates can race.

## Client configuration

```json
{
  "mcpServers": {
    "folder": {
      "type": "http",
      "url": "https://box.oonn.me/mcp",
      "headers": {
        "Authorization": "Bearer <MCP_KEY>"
      }
    }
  }
}
```

## Tools

| Tool | Purpose | Effect |
| --- | --- | --- |
| `file_list` | List a system folder by ID or path, or a mounted path by mount name or storage ID | Read |
| `file_search` | Search system file and folder names | Read |
| `file_stat` | Read live system file or folder metadata | Read |
| `file_mkdir` | Create folders in system storage or a writable mount | Write |
| `file_rename` | Rename a system file or folder | Write |
| `file_move` | Move a system file or folder to another system folder | Write |
| `file_copy` | Copy a system file or tree under a new name beside the original | Write |
| `file_delete` | Move a system item to the recycle bin | Reversible deletion |
| `file_restore` | Restore a system item from the recycle bin | Write |
| `file_trash_list` | List system recycle-bin entries | Read |
| `file_download` | Return a browser-session download URL and UTF-8 text up to 64 KiB when available | Read |
| `file_upload` | Create a system file from up to 1 MiB of standard padded base64 | Write |
| `storage_list` | List storage metadata and available usage or quota | Read |
| `storage_get` | Get storage metadata and available usage or quota | Read |
| `storage_test` | Test access to configured storage and record its status | Write |
| `storage_enable` | Enable an external storage | Write |
| `storage_disable` | Disable an external storage | Write |
| `sync_list` | List configured sync and transfer jobs | Read |
| `sync_get` | Read one job's configuration | Read |
| `sync_create` | Create a job using the existing sync validation | Write, with configurable deletion behavior |
| `sync_update` | Change a job, including its enabled state | Write, with configurable deletion behavior |
| `sync_run` | Start a manual run or retry failed paths | May delete files under the job's existing policy |
| `sync_history` | List recent run summaries including error counts | Read |
| `sync_record_delete` | Remove a finished run record | Irreversible, requires `confirm: true` |
| `webdav_status` | Show the DAV endpoint, username and enabled state | Read |
| `webdav_password_list` | List labels, state, creation and last-used times | Read |
| `webdav_password_add` | Add a generated or custom password and return its value in the creation result | Returns a new credential |
| `webdav_password_enable` | Enable one password | Write |
| `webdav_password_disable` | Disable one password | Write |
| `webdav_password_delete` | Remove one password | Irreversible, requires `confirm: true` |
| `settings_get` | Read locale, sync defaults, automatic cleanup, retention and index status | Read |
| `settings_update` | Apply an allowlisted patch to locale, sync defaults or automatic cleanup | Cleanup can purge eligible data |
| `index_status` | Read the system file index count, size and update time | Read |
| `index_update` | Reconcile the index against R2 | Index write |
| `index_rebuild` | Rebuild the index and repair stale records | Index write, requires `confirm: true` |

## Verification

- `pnpm test` passed **527 tests** across 95 suites, including the seven MCP tests registered in `package.json`
- `pnpm build` succeeded for the Cloudflare module preset using the existing dependency installation. A separate raw `tsc --noEmit` still reports repository diagnostics, including Vue module resolution errors
- Chromium at 1280 × 900 and 390 × 1100 verified the settings layout, masked keys, placeholder client configuration, and absence of horizontal overflow. The browser also generated, disabled, revealed, copied, and deleted a disposable key. Screenshots are outside the worktree at `/data/workspace/mcp-local/settings-1280.png` and `/data/workspace/mcp-local/settings-390.png`
- Local Wrangler used a new persistence directory with synthetic KV and R2 bindings, loopback only, and no cron or queue binding. Curl signed in with the local session to generate and disable test keys, uploaded a 14-byte text fixture, and read a disabled sync fixture seeded directly in local R2. The sync fixture was never run

Representative local curl commands, with the key redacted:

```sh
URL=http://127.0.0.1:3627/mcp
curl -i "$URL"
curl -i "$URL" -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"ping"}'
curl -i "$URL" -H 'Authorization: Bearer <INVALID_KEY>' -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"ping"}'
curl -i "$URL" -H 'Authorization: Bearer <MCP_KEY>' -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"curl","version":"1"}}}'
curl -i "$URL" -H 'Authorization: Bearer <MCP_KEY>' -H 'Content-Type: application/json' \
  -H 'MCP-Protocol-Version: 2025-06-18' \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/list"}'
for tool in file_list storage_list sync_list; do
  curl -sS "$URL" -H 'Authorization: Bearer <MCP_KEY>' -H 'Content-Type: application/json' \
    -H 'MCP-Protocol-Version: 2025-06-18' \
    -d "{\"jsonrpc\":\"2.0\",\"id\":3,\"method\":\"tools/call\",\"params\":{\"name\":\"$tool\"}}"
done
```

| Local check | Result |
| --- | --- |
| GET and unauthenticated settings API | 405 and 401 respectively |
| POST with missing, incorrect, or disabled key | 401 in each case |
| Initialize, initialized notification, tool discovery | 200 with negotiated version, 202 with empty body, 200 with 35 schemas |
| Upload, file listing, inline download, session URL | 200 with the expected fixture and identical text on download |
| Storage listing and sync listing | 200 with system storage using 14 bytes and the disabled fixture job |
| File mutations | Search, mkdir, rename, move, stat, copy, trash and restore all passed |
| Sync job and history | 200 with the disabled fixture job and empty run history |
| Settings and DAV status | 200 with expected index count and DAV disabled |
| DAV password lifecycle | Creation returned the disposable password once. Listing omitted it. Disable, enable and confirmed deletion passed |
| Rebuild without confirmation | JSON-RPC `-32602`, with no rebuild |

## POST routing fix

The deployed server could return the SPA HTML with status 200 for an unauthenticated `POST /mcp` with `Accept: */*`. The MCP handler now runs in Nitro middleware for `/mcp` and `/mcp/`, before the SPA renderer can handle those requests.

- `pnpm test` passed all 530 tests across 95 suites, and `pnpm build` succeeded for the Cloudflare module preset.
- An isolated Wrangler run with synthetic bindings returned JSON-RPC 401 for missing credentials with both wildcard and JSON Accept headers, and for wrong and disabled keys. Throttled requests returned 401 with `Retry-After`.
- A valid key initialized protocol `2025-06-18` and listed all 35 tools with status 200. The initialized notification returned an empty 202, cross-origin requests returned 403, and GET returned 405 with `Allow: POST`.
- The SPA returned 200 for `/` and `/settings`. Unauthenticated POSTs to `/dav` and `/webdav` and an unauthenticated GET to the MCP key management API returned 401.

## Limits and scope choices

- The endpoint handles one JSON-RPC message per POST with a 1.5 MiB request cap. It has no SSE stream, session identifier, or batch support
- System file tools use the existing R2 index and its cached lookups. External mounts support listing and folder creation through MCP. For the other mount operations, use the existing mount UI. System download URLs use the web session. Use the web app or WebDAV for large uploads
- Lists return bounded pages. The existing sync job and storage repositories can still scan their stored lists to produce a page. Index reconciliation and large recursive file operations are subject to Worker resource limits. The actual production CPU ceiling was outside the local verification
- Storage configuration secrets and raw provider errors are excluded from tool output. WebDAV password values are included only in the creation result. Return values from credential tools should be handled as secrets by the client
- Retention rules are readable through MCP and editable in the existing settings UI. MCP does not expose permanent file purge, empty trash, storage deletion or sync job deletion
- Delivery targets `task/mcp-server` from baseline `6c30909`. Main, deployment, production bindings, and production sync tasks were outside the delivery scope
