# vless-ws-service

Minimal VLESS over WebSocket service (TCP only, no UDP). Deploy only on a
host whose terms permit running a proxy.

## Run

```bash
npm install
UUID=<uuid> NODE_US_HOST=<us-domain> NODE_SG_HOST=<sg-domain> npm start
```

Environment variables:

| Name | Meaning |
|---|---|
| `PORT` | Listen port (default `8080`) |
| `UUID` | Shared VLESS UUID. Set the same value on both services. Never commit a real UUID to a public repo. |
| `NODE_US_HOST` | Public domain of the US West service |
| `NODE_SG_HOST` | Public domain of the Singapore service |
| `WS_PATH` | WebSocket path (default `/ws`) |
| `SUB_TOKEN` | Optional; if set, `/sub?token=<value>` is required |

Endpoints:

- `GET /` → `ok`
- `GET /sub` → Base64 subscription with both `vless://` links
  (TLS, port 443, `type=ws`, `path=/ws`, Host/SNI set to each domain)
- WebSocket upgrade on `/ws` → VLESS

The platform in front of the service must terminate TLS on 443 and forward
WebSocket upgrades to `PORT`. If the platform assigns `PORT`, point its
public domain at that same port (or set `PORT=8080` explicitly).

## Test

```bash
npm test
```

Starts a local target server plus this service and verifies `/`, `/sub`
decoding, and a real VLESS-over-WebSocket request through to the target.
