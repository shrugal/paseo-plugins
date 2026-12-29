# paseo-plugin-sync

A Paseo plugin that keeps plugins and their settings in sync across linked hosts, peer to peer, with
the newest change winning. See [OVERVIEW.md](OVERVIEW.md) for what it does and its limits.

## Layout

| Path                  | Holds                                                                                           |
| --------------------- | ----------------------------------------------------------------------------------------------- |
| `index.server.ts`     | Registers the settings, the peer RPCs and the status subscription                               |
| `index.client.tsx`    | Registers the settings screen                                                                   |
| `server/clock.ts`     | Hybrid logical clock and timestamp order                                                        |
| `server/entries.ts`   | Entry keys, hashing and the exclusion scope                                                     |
| `server/replica.ts`   | Newest-wins state: local scans, received entries, digests, what is waiting                      |
| `server/plan.ts`      | Turns a plugin entry into install, update, remove, enable or disable                            |
| `server/snapshot.ts`  | Reads the plugin list and the saved settings files                                              |
| `server/engine.ts`    | Work queue, peer links, broadcasting and status                                                 |
| `server/failures.ts`  | Tells network failures, waits and errors apart, and the retry delay for each                    |
| `server/local.ts`     | Applies entries through the local daemon                                                        |
| `server/sources.ts`   | Runs an installed plugin from a local folder and back, without uninstalling it                  |
| `server/daemon.ts`    | Loads the daemon's own client library, connects to it privately and to hosts                    |
| `server/runtime.ts`   | Starts the engine once the daemon is connected, reports a lost connection                       |
| `shared/contract.ts`  | Peer RPCs, the `sync.feed` and `sync.status` subscriptions, host management RPCs                |
| `shared/errors.ts`    | Strips request details from error messages                                                      |
| `shared/settings.ts`  | The plugin's own host settings                                                                  |
| `client/settings.tsx` | Settings screen: sync switches, plugins, exclusions and activity                                |
| `client/sources.tsx`  | A plugin's source and the switch to a folder, and an uninstall that is not sent yet             |
| `client/hosts.tsx`    | Hosts: one card per host in either direction, rename, connect or not, remove, add, pairing link |
| `client/styles.ts`    | Shared styles and small formatting helpers                                                      |

## Protocol

The host that has a link to another host drives it: it subscribes to `sync.feed` there, calls
`sync.exchange` with its digest (the timestamp of every entry it has), and pushes what the other host
is missing with `sync.push`. Afterwards each host sends every change it accepts, its own or received,
to all of its links and feed subscribers except the one it came from. A host only forwards an entry
that is newer than its own, so forwarding ends.

An uninstall is sent a minute after it was noticed (`Replica.delayRemoval`), so a plugin can be installed from
another source meanwhile. A newer entry for the plugin from another host cancels it.

Each host also publishes a `host/<serverId>` entry with the plugins and settings groups it keeps out of
sync (`<plugin>/*` for all of a plugin's settings), and publishes it again once a day. When a plugin is turned back on, the host sends its own version
only if no other host that announced itself in the last 30 days syncs the plugin. Announcements older
than that are dropped.

## Development

Run from the repository root:

```bash
npm run typecheck -w paseo-plugin-sync
npm test -w paseo-plugin-sync
```

Install the folder by path, then reload after each change:

```bash
paseo plugin install /absolute/path/to/plugins/paseo-plugin-sync --id plugin-sync
paseo plugin reload plugin-sync
```

The plugin loads `@getpaseo/client` from the daemon at runtime, not from its own dependencies, so it
always speaks the daemon's protocol version and needs no install step.
