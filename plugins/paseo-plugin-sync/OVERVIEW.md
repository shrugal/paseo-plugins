# Plugin sync

Plugin sync keeps your plugins and their settings the same on every host you link in Paseo. Install,
update or turn off a plugin on one host, or change its settings, and the other hosts follow
within a second or two. An uninstall follows after a minute, so you can still take it back.

## What it syncs

- **Plugins from the store, a Git source or npm.** The exact revision is kept: a Git plugin is updated
  to the same commit and an npm plugin to the same version. Store plugins update to the store's
  reviewed version. Whether a plugin is on or off is synced too.
- **Their settings.** Each plugin's saved settings, one group at a time. They are saved through the
  plugin itself, so open settings screens update.

Plugins installed from a local folder are not synced, since the folder only exists on one host.
Plugin sync's own settings always stay on each host. If it syncs itself too, it takes on new versions but never
uninstalls itself: when another host uninstalls it or installs it from a different source, it stays as it is here.

## How it works

- **No central server.** Hosts talk over Paseo's own host links, with Paseo's pairing and encryption. A
  link in one direction is enough, and a change reaches hosts that are only linked through another host,
  too.
- **The newest change wins.** Every plugin and every settings group carries a timestamp. When two hosts
  changed the same thing, the later change replaces the other. Nothing is merged.
- **Existing setups.** What a host already has when you turn Plugin sync on counts as older than any
  change made after that. Among such setups, the host that turned sync on first wins, so a new host
  takes on your current plugins and only adds plugins the others do not have yet. **Publish this host's
  setup** makes one host's setup the newest on purpose.
- **Offline hosts catch up.** When a link comes back, both hosts compare what they have and send each
  other what is missing.

## Setup

Requires Paseo 0.23.0 or later.

1. Install Plugin sync on each host.
2. On one host, open **Settings → Plugin sync** and choose **Copy** next to **This host's pairing link**.
3. On another host, paste it under **Connect**. A `host:port` or `ssh://` address works too, and so do
   links added in Paseo's host settings or with `paseo host add`. For a host that needs a password or an
   invite, see **Protected hosts**.
4. Choose which plugins and settings to sync, and follow what was sent and applied.

## App approval

Paseo asks on each device before it runs a plugin's app code, once per host, and asks again when that code
changes. So after a synced install or update, expect a prompt in the app for every host that got it. Until you
allow it, the plugin's screens stay off on that device. Its server code is already running and syncing goes on.
Closing the prompt counts as declining; you can allow the plugin later on Paseo's **Plugins** screen.

## Protected hosts

Plugin sync runs on hosts with a host password or access control without further setup. To link **to** such a
host, add it by address with its password, for example `tcp://buildbox:6767?password=…`. Its pairing link holds
no invite, so it is not enough on its own there. The link needs owner rights: a collaborator cannot sync,
because syncing installs plugins.

## Managing hosts

**Hosts** lists every host this one syncs with, each once, marked **Outbound** when it was added here
and **Inbound** when it added this host, as in Paseo's own host list. For outbound hosts you see whether
Paseo is connected and whether Plugin sync runs there, and you can rename a host, turn its connection off
without removing it, or remove it. Removing a host only ends the link: plugins and settings on both hosts
stay as they are. Inbound hosts show their sync state and are renamed or removed on their side. New hosts are added under **Connect**, below the list.

## Switching a plugin's source

**Plugins** lists each plugin with its sync switch and where it is installed from. The gear button opens its
details, and the arrow button in its place closes them. To work on a plugin, or try a version that is not published, open its details:

- Enter a folder and choose **Use folder**. This runs the plugin from a folder on this host. Nothing is uninstalled: its settings stay,
  the downloaded version stays on disk, and the other hosts keep theirs. The folder must hold the same plugin.
  If its version does not start, the old one comes back. The folder is remembered for the next time, and you
  can move on to another one the same way, for example another worktree.
- **Use synced version** leaves the folder and takes the version and settings the other hosts sync. Changes made
  to synced settings while the plugin ran from the folder are replaced. For a plugin that was first installed
  from a folder, this uninstalls it and installs the synced version. For a plugin that does not sync here, the
  button is **Use previous version** and brings back what ran before the folder.

After you change code in the folder, reload the plugin on Paseo's **Plugins** screen or with
`paseo plugin reload`. While a plugin runs from a folder, Paseo cannot update it.

You can also uninstall a plugin and install it from elsewhere yourself. The other hosts only follow an uninstall
after a minute, and not at all if the plugin is installed again before that. Paseo does delete its settings on
this host then. Until the minute is over, the plugin's entry offers:

- **Remove now** tells the other hosts at once.
- **Keep elsewhere** removes the plugin only here and turns its syncing off on this host.
- **Reinstall** takes the uninstall back.

## Choosing what syncs

- Turn a plugin off in the list to keep it out of sync on this host. Its changes are neither sent nor
  applied here, but the host still passes them on between other hosts. The switch itself installs or
  removes nothing. To remove a plugin from one host only, turn it off there first, then uninstall it, or
  uninstall it and choose **Keep elsewhere**.
  Turned back on, the plugin takes the version the other hosts sync. If no other host syncs it, because
  it is off everywhere, this host's version is sent instead. A plugin that was uninstalled here while
  off is installed again either way.
- Turn off **All settings** in a plugin's details to sync only the plugin itself: whether it is installed, its
  version and whether it is on. Its settings stay as they are on this host, including settings it saves
  later.
- With **All settings** on, turn off a single settings group to keep only that one different on this
  host. A plugin with one group shows its switch only while that group is off.
- Pick single settings fields under **Add a field** to keep only those on this host, for example a local
  path. Choose the settings, then the field. They are listed under **Fields kept on this host**, as
  `plugin/settings.field`, where you can remove them again.
- **Sync with** limits syncing to chosen hosts.

## Data and limits

- Plugin sync connects to its own host over the daemon's private local socket, as the `paseo` CLI does, to
  install plugins and save other plugins' settings. That gives it owner rights. It uses client calls Paseo does not publish for plugins yet,
  so a Paseo update can break it.
- Installing a plugin runs its code on every linked host. Only link hosts you trust the same way.
- A pairing link lets anyone who has it connect to the host. Share it only with your own machines.
- When the plugin store or a download does not answer, Plugin sync tries again after 10 seconds, then
  waits twice as long each time, up to 5 minutes. While the store is down it tries one store plugin per
  round, and the others wait. **Sync now** retries at once.
- Settings from a different plugin version wait until both hosts run the same version.
- A removal is remembered for 90 days. A host that was offline for longer can bring the plugin back.
- When Plugin sync loses the connection to Paseo on its own host, its settings screen says so until it is back.
- To run a plugin from a folder, Plugin sync changes the plugin's path in Paseo's config, which Paseo does not
  offer to plugins yet either.
- State lives in `plugin-data/plugin-sync/state.json` in Paseo's home folder, and the remembered
  folders with a copy of the settings from before the switch in `sources.json` next to it.
