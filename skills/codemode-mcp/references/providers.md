# Cloudflare and Hostinger behind infra-cm

Read this when the project's `provider` is `cf` or `hostinger`. IDs in the path must be in the project's `scope`.

## Cloudflare (`/cf/...`)

Only a slice of the Cloudflare API is in the spec: accounts, zones (read), DNS records, Tunnels, Access applications, notifications, Workers (read, deployments, versions), certificates.

| Task | Operation | Class |
|---|---|---|
| Check the token works | `GET /cf/user/tokens/verify` | read |
| List zones | `GET /cf/zones` | read |
| DNS records of a zone | `GET /cf/zones/{zone_id}/dns_records` | read |
| Create, edit or delete a DNS record | `POST/PATCH/DELETE /cf/zones/{zone_id}/dns_records…` | destructive: needs approval |
| Tunnels and their status | `GET /cf/accounts/{account_id}/cfd_tunnel` | read |
| Connections of one tunnel | `GET /cf/accounts/{account_id}/cfd_tunnel/{tunnel_id}/connections` | read |
| Access applications | `GET /cf/accounts/{account_id}/access/apps` | read |
| Notification policies | `GET/POST/PUT /cf/accounts/{account_id}/alerting/v3/policies…` | read / write |
| Notification webhooks (destinations) | `GET/POST/PUT /cf/accounts/{account_id}/alerting/v3/destinations/webhooks…` | read / write |
| Worker scripts and deployments | `GET /cf/accounts/{account_id}/workers/scripts…` | read |

- Responses use the Cloudflare envelope: `{ success, errors, result, result_info }`. Read `result`.
- Lists are paginated (`page`, `per_page`); follow `result_info` when you need everything.
- Tunnel tokens, Worker secrets, API tokens, zone creation or deletion and GraphQL are always refused.

## Hostinger (`/hostinger/api/...`)

Only VPS and DNS. The Hostinger token has the power of the whole account, so the server limits writes hard.

| Task | Operation | Class |
|---|---|---|
| List VPS | `GET /hostinger/api/vps/v1/virtual-machines` | read |
| One VPS (state, IPs, plan) | `GET /hostinger/api/vps/v1/virtual-machines/{virtualMachineId}` | read |
| Metrics (CPU incl. throttling, memory, disk, bandwidth, uptime) | `GET /hostinger/api/vps/v2/virtual-machines/{virtualMachineId}/metrics` with `query: { period: "daily" }` | read |
| What caused a CPU limit | `GET /hostinger/api/vps/v1/virtual-machines/{virtualMachineId}/cpu-usage-processes` | read |
| Action history and progress | `GET /hostinger/api/vps/v1/virtual-machines/{virtualMachineId}/actions` | read |
| Start a stopped VPS | `POST …/virtual-machines/{virtualMachineId}/start` | write |
| Restart or stop a VPS | `POST …/restart`, `…/stop` | destructive: needs approval |
| Snapshot and backup restore | `POST …/snapshot/restore`, `…/backups/{backupId}/restore` | destructive: needs approval |
| DNS zone records | `GET /hostinger/api/dns/v1/zones/{domain}` | read |
| Add a DNS record | `POST /hostinger/api/dns/v1/zones/{domain}/records` | write |
| Change or delete DNS records | `PATCH …/records`, `DELETE /hostinger/api/dns/v1/zones/{domain}` | destructive: needs approval |

- `metrics` with `period=daily` has 5-minute points. Return a summary (max, last value, trend), not the series.
- VPS actions are queued: poll `actions` until the action finishes. Never resend a restart.
- Rate limit: about 80 calls per minute per key. Batch reads in one run instead of many runs.
- Purchases, VPS setup or reinstall, passwords, SSH keys, PTR, nameservers and hostname are always refused.
