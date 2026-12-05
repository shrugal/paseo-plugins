# Security model

How `paseo-gitlab` handles credentials and untrusted data. To report a vulnerability, follow the
repository's [SECURITY.md](../../../SECURITY.md).

## Scope

In scope:

- storage and handling of the GitLab personal access token (the OS keychain path and the
  server-side connection);
- how requests are handed to the `glab` CLI when glab logins are on (arguments, stdin,
  environment);
- the sanitiser for GitLab-rendered note and description HTML;
- the server-side image proxy (avatars and uploaded attachments) and its host allowlist;
- parsing of untrusted GitLab responses (diffs, job logs, uploads) before they reach the UI;
- the demo backend, if it can be reached for a host that is not the demo host.

Out of scope:

- vulnerabilities in Paseo itself, or in the `@getpaseo/plugin` SDK — report those to
  [Paseo](https://getpaseo.com);
- vulnerabilities in the `glab` CLI itself or in how it stores its login — report those to
  [GitLab](https://gitlab.com/gitlab-org/cli);
- vulnerabilities in GitLab — report those to
  [GitLab](https://about.gitlab.com/security/disclosure/);
- findings that require an attacker to already have local code execution as the user, or read
  access to the OS keychain;
- issues in a GitLab instance you connect to.

## Design notes

The token is verified against GitLab, then stored on the daemon machine and never returned to
the plugin's client side. On macOS it goes into the Keychain via `security`, one item per host,
written through stdin rather than argv. On other systems it is a plain-text file with mode `0600`
in `$XDG_STATE_HOME/paseo-gitlab/` (default `~/.local/state/paseo-gitlab/`), which the CLI and the
event router read too. Only **https** hosts are accepted, in the UI, the CLI and the event router,
because the token travels in every request.

The REST client used by the CLI, the event router and the MCP server sends the token only to the
configured host: absolute URLs on other origins are rejected, and redirects are followed by hand,
one same-origin hop at a time, because `fetch` keeps custom headers such as `PRIVATE-TOKEN` on
cross-origin redirects. The MCP tool `gitlab_api_call` still allows any method the token permits;
agents that receive routed events see text written by other GitLab users and must be treated as
exposed to prompt injection.

With **Use glab CLI logins** on, every host without a saved token uses the `glab` CLI instead. The
plugin stores no credentials for those hosts, lists them from `glab auth status`, and sends each API request as `glab api --hostname <host> -- <path>`, with the body on stdin. Only
https URLs under `/api/v4/` and `/api/graphql` on that host are handed to glab, the plugin's own
`Authorization` and `PRIVATE-TOKEN` headers are dropped, and request data never becomes a glab flag:
multipart uploads go through a private temporary folder, and form values starting with `@`, which
glab would read as a local file, are refused. `GITLAB_TOKEN`, `GITLAB_ACCESS_TOKEN`, `OAUTH_TOKEN`,
`GITLAB_HOST` and `GL_HOST` are removed from glab's environment, because glab applies them to every
host. Redirects are followed by glab itself.

Avatars and uploaded images are fetched server-side and only from the connected host, reading at
most 5 MB; images are identified by their magic bytes and SVG is never inlined. Images in notes
that point to other hosts are rendered as links and never loaded by the client. Note and description HTML is sanitised
against an allowlist. The demo backend answers only for the host `https://demo.gitlab.local` and
makes no network calls.
