Resources shows what a Paseo host is spending its CPU, memory and disk on, and lets you clean up
Docker without leaving Paseo, on desktop or phone.

The sidebar row shows the host's CPU and memory use. The screen adds:

- CPU, memory and swap with the last 10 minutes as a chart, and free space per disk.
- Memory by app: processes grouped by app, so a dozen language servers or browser helpers show
  up as one line with a count. On macOS this includes compressed memory, like Activity Monitor,
  which is usually what fills swap.
- The top processes by CPU or memory.
- Docker: disk use by images, volumes and build cache, the running containers, and each Compose
  project with its containers and a link to the workspace it was started from. Container sizes come
  on request, as working them out can keep Docker busy for minutes on some storage drivers, such as
  btrfs.

Actions:

- Stop a running container (tap its stop button twice), or all of them.
- Delete stopped containers, untagged images, unused anonymous volumes, the build cache or unused
  networks. Each asks first and says what it removes.
- Start, stop, restart or delete a container, and stop a Compose project or delete it with its
  volumes (its data) and networks. Both ask first.
- Terminate or force quit a process you own. Asks first.

On a shared host, only its owners can use these actions. Collaborators who can see the host get the
same screen without them, including the names of all processes and Compose projects on the host.

Archiving a workspace warns you when that would delete a worktree whose Compose project still has
running containers, since they keep running without it.

Memory is shown in binary units, like Activity Monitor; disk and Docker sizes in decimal units,
like Finder and Docker. A Compose project is marked stale when its containers were started from a folder that no longer
exists, such as a deleted worktree.

Works on macOS and Linux hosts. Docker features need the Docker CLI on the host. Install the plugin
on every host you want to watch and switch between them with the screen's host picker.

The screen refreshes every 5 seconds while it's in front and its window has focus, and pauses while
another page is open over it. The host asks
Docker for its containers every 10 seconds, their CPU and memory every 15 and disk use every 10
minutes, and the screen lists these queries with how long each took. A query that's slow is asked
less often, and one that fails waits longer before each retry.

The plugin reads `ps`, `top`, `df`, `mount`, `/proc`, `memory_pressure`, `sysctl`, the `docker`
CLI and Docker's API socket on the host and sends the results only to your Paseo apps. Nothing goes
to agents or third parties, and nothing is installed or downloaded.
