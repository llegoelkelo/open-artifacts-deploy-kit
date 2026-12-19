# Configuration

Everything about a deployment is in `deployment.yaml` at the root of your deployment repository (the kit keeps an
example in [examples/deployment.yaml](../examples/deployment.yaml)), checked against `schemas/deployment.schema.json`
and then by `src/config.ts`. Unknown fields, wrong types and placeholders (`"<…>"`) are refused before a deploy. Your
repository's Validate workflow checks it on every pull request; locally, from a kit checkout:
`node scripts/validate-config.ts --deploy --file <path to your deployment.yaml>`.

Each setting has one source: this file for configuration, GitHub Variables for where to deploy, GitHub Secrets for
secrets. Nothing is overridden from another layer, and the kit keeps no Pulumi stack configuration.

## Fields

| Field | Required | Meaning |
| --- | --- | --- |
| `apiVersion` | yes | `deploy.open-artifacts.ai/v1alpha1`. |
| `application.repository` | yes | GitHub `owner/name` the application is built from. `openartifactsai/open-artifacts`, or your fork. |
| `application.version` | yes | A release tag, `vX.Y.Z`. `latest`, branch names and short forms are refused. |
| `application.commit` | no (recommended) | The full 40-character SHA the tag points at. When set, the build refuses a tag that points elsewhere, so a moved tag cannot change what you deploy. When left out, the build uses the commit the tag points at when it runs, warns in the run, and records that commit in the release, the stack outputs and the deploy summary. |
| `provider` | yes | `cloudflare`. |
| `domains.content` | yes | Your dedicated zone, such as `example-content.net`. Artifacts are at `https://{id}.<zone>`; the kit takes every name under it. |
| `domains.app` | no | The app's host name, such as `artifacts.example.com`, or a zone apex such as `example.com`. It becomes a Worker Custom Domain on that zone, which must be on the same Cloudflare account; other names of the zone are untouched, but the name itself must have no A, AAAA or CNAME record. The workers.dev address is turned off. It must be on another registrable domain than `domains.content`. Left out, the app is at `https://<workerName>.<subdomain>.workers.dev`. |

`domains.app` can be added to a running deployment: the next deploy adds the Custom Domain and turns workers.dev off,
so links and Desktop connections made with the workers.dev address stop working. Removing it again deletes the Custom
Domain, which the plan check refuses: that needs a manual operation ([recovery.md](recovery.md)).

Until kit v0.3.0, `domains` was `app: {mode: workers-dev}` and `content: {zone: <zone>}`. Write
`content: <zone>` and drop `app` (or set it to your host name).
| `settings.publicAccess` | yes | `OA_PUBLIC_ACCESS`. See below. |
| `settings.ownerName` | no | `OA_OWNER_NAME`, the name the owner-key user starts with (upstream default `Owner`). |
| `settings.owners` | no | `OA_OWNERS`, site administrators by email. |
| `settings.signup` | no | `OA_SIGNUP`: `owners-only`, `invite` (upstream default), `domain:<name>` or `open`. |
| `settings.linkMaxRole` | no | `OA_LINK_MAX_ROLE`: `editor` (upstream default), `commenter` or `viewer`. |
| `settings.trashDays` | no | `OA_TRASH_DAYS`: days in the trash before deletion for good (upstream default 30; `0` never). |
| `settings.siteName` | no | `OA_SITE_NAME`: the name clients show for the site (one line, at most 80 characters; upstream default: the app origin's host). |
| `settings.siteIcon` | no | `OA_SITE_ICON`: an `https` URL of an icon for the site, without credentials (upstream default: none). |
| `cloudflare.workerName` | yes | The Worker's name; also the first label of the app's host name. |
| `cloudflare.databaseName` | yes | The D1 database's name. |

The two `cloudflare` names are the resources' identity. Changing either after the first deploy would replace the
Worker (and lose every artifact) or the database (and lose the catalog): Pulumi's protection and the plan gate both
refuse it.

## `publicAccess: false`

Upstream defaults to `true`. This template sets `false` and makes the field required, so the choice is visible. With
`false` (checked in upstream `packages/host/src/core`): nobody can set an artifact's general access to public (the API
answers 403), and an artifact that was already public no longer gives anyone view access through that setting. Share
links, invitations and roles are unaffected. Set `true` if you want artifacts that anyone with the address can view.

## Settings not exposed

Other upstream settings (`OA_PAGE_NETWORK`, `OA_PAGE_CDN_ORIGINS`, `OA_TYPES_PUBLISH`, `OA_SAMPLE`,
`OA_SAMPLE_ENDPOINTS`, `OA_ROOM_IDLE_CLOSE_MS`, `OA_SSE_HEARTBEAT_MS`, `OA_PLUGINS`) keep their upstream defaults.
Adding one means a schema field and a line in `src/settings.ts`. `OA_CONTENT_SAME_SITE` and `OA_ALLOW_HTTP` are never
set: both weaken the security model. `OA_AUTH` is a secret because it holds OAuth client secrets.

## GitHub Variables and Secrets

Listed in the [README](../README.md#github-variables-and-secrets). One optional variable is not there:
`PULUMI_BACKEND_URL` selects another Pulumi backend ([state-management.md](state-management.md)).
