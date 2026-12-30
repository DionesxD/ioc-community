# IOC Community

[Leia em português](README.pt-BR.md)

A demo infrastructure and network dashboard for companies with several sites. It shows which sites are up, which link each one is using, what failed and for how long. The interface is in Brazilian Portuguese.

> **All data is fictional.** Sites, devices, carriers, addresses and outages come from a simulator. Addresses belong to the ranges reserved for documentation (RFC 5737). The project was written from scratch and contains no code, screens, topology or configuration from any company.

![Dashboard on desktop: six sites, a 30-minute timeline and alerts](docs/desktop.jpg)

## Problem

When a remote site drops, whoever runs the network needs quick answers. Is everything down, or only the primary link? Did the backup take over? Is it the site or one device? Since when? Separate alerts for each device get in the way, because a single power cut turns into a flood of warnings.

## What the demo shows

- **Sites and links:** status, link in use, latency, loss and traffic for the primary and backup links.
- **Devices:** routers, switches and access points, with CPU, memory and uptime.
- **Alerts:** open and resolved, with severity and duration.
- **History:** 30 minutes of latency, traffic and availability.
- **Outages on demand:** buttons that drop or degrade a link, or power off a site, for 45 s.

<img src="docs/mobile.jpg" alt="Dashboard on a phone" width="280">

## Running it

With Docker:

```bash
docker compose up --build
```

Without Docker, using Node.js 22 or newer (there are no dependencies to install):

```bash
npm start
```

Open <http://localhost:8090>. The dashboard only accepts connections from your own computer.

| Variable | Use |
| --- | --- |
| `PANEL_PORT` | Dashboard port under Docker (default 8090) |
| `PORT` | Dashboard port with `npm start` (default 8090) |
| `SIM_SEED` | Number that replays the same sequence of outages |

## Architecture

```mermaid
flowchart LR
  B[Browser] -->|every 5 s| P[Dashboard]
  P -->|REST, every 5 s| S[Simulated API]
  subgraph internal [Internal Docker network]
    S
  end
```

| Part | Role |
| --- | --- |
| [`src/sim`](src/sim) | Simulated world and RouterOS-style API, with one base path per device |
| [`src/panel`](src/panel) | Polling, status and alert rules, dashboard API |
| [`public`](public) | Interface in HTML, CSS and JavaScript, with no build step |
| [`docs/openapi.json`](docs/openapi.json) | Contract for both APIs, checked by the tests |

The dashboard is never told about outages. It works everything out from the readings, as it would on a real network.

### Decisions

- **One alert per cause.** If the router disappears, only the site alert opens. Link and device alerts stay frozen until contact returns.
- **Two readings to confirm.** A single bad reading changes the status on screen but does not open an alert.
- **A polling failure is not an outage.** If the simulated API stops or rejects the credentials, the screen says the data is stale and keeps the last known state.
- **Traffic comes from counters.** RouterOS reports accumulated bytes. The rate is the difference between readings, and a counter that goes back to zero means a restart.

### Limits

- The API imitates only five queries from the RouterOS v7 REST API: `system/identity`, `system/resource`, `interface`, `tool/netwatch` and `ip/route`. It has not been tested against a real device.
- Outages are far more frequent than on a normal network, so there is something to see.
- History is kept in memory. On startup the simulator generates the previous 30 minutes.
- There is no login. The `demo` credentials only exist between the two services; do not expose the dashboard to the internet as it is.

## Tests

```bash
npm test
```

They cover the simulator, the alert rules, the contract and the full path of an outage, from the API to the dashboard.

---

MikroTik and RouterOS are trademarks of Mikrotīkls SIA. This project is not affiliated with the company.

[MIT](LICENSE) license.
