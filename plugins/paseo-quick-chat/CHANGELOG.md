# Changelog

## Unreleased

- A host dropdown at the top right of the Quick chats screen: it shows the host whose chats are open and opens the Quick chats of another connected host. It looks like Paseo's own host picker, with a status dot and latency per host.
- Requires Paseo 0.19.0 or later.

## 0.3.0 (2026-12-05)

- Requires Paseo 0.17.1 or later.
- The no-project note now uses Paseo's plugin instructions, added each time a chat's session opens instead of saved on the agent. Turning it off in Open Preferences also applies to existing chats, and it reaches resumed sessions and chats switched to another provider.
- Smaller screenshots (WebP): the package is about a third of its previous size.
- Built against the Paseo 0.19 plugin SDK; tested on Paseo 0.19.

## 0.2.0 (2026-11-20)

- Requires Paseo 0.15 or later: uses its renamed plugin hooks (the old ones are removed after 2027-04-30).
- Built against the Paseo 0.16 plugin SDK; tested on Paseo 0.16.2.

## 0.1.0 (2026-10-30)

First version.

- Chats without a project, from the sidebar or the command center, listed in one place.
- Connect a chat to a project later: its conversation carries over to a new agent there.
- Pick an open project or search for any folder, on every drive; spaces, "-", "_" and capitals don't matter.
- Works in Paseo's desktop, web and mobile apps.
