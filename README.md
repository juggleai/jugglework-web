# JuggleWork Web

The web client for JuggleWork. Its layout and behavior follow
`jugglework-desktop`: a left icon rail, a sidebar, an inset conversation page,
and an optional right-hand detail panel, in light and dark themes.

It has two modes:

- **Workspace (remote Desktop)** controls a registered Desktop. Pick a device,
  browse its workspaces and sessions, read the live transcript, send prompts,
  stop a run, answer permission and question prompts inline, and create empty
  sessions.
- **AI chat (Cloud)** talks to a model directly through the Cloud quick-chat
  API (`/v1/chat/*`). No Desktop needs to be online. It supports a conversation
  list grouped by recency, model selection, streaming answers rendered as
  Markdown, stop, regenerate the last answer, rename and delete.

The Devices and Settings pages keep the connectivity checks, organization and
policy gates, remote-control readiness, notification opt-in and the diagnostic
log from the original diagnostics console.

## Getting started

```bash
npm start
```

Then open the following URL in a browser:

```text
http://127.0.0.1:4177
```

To use a different port, set `WEBCONTROLLER_PORT` before starting the server:

```bash
WEBCONTROLLER_PORT=4180 npm start
```

## Security considerations

- Passwords are used only for the sign-in request and are never stored.
- The Cloud session token is saved in this browser's `localStorage` so a page
  refresh keeps you signed in. It is stored with the server origin it was issued
  by, the active organization and a few display fields, and is never sent to any
  other origin. It is dropped after 7 days, when the server answers 401, or when
  you sign out (which clears it for every tab). Do not sign in on a shared
  computer without signing out afterwards.
- Control-session renewal reuses the current authenticated bearer as proof. It
  does not store the password or ask for it again.
- Passwords and SMS codes are never stored.
- **Copy report** omits session tokens and passwords.
- Browser notifications are sent only after the user clicks **Enable secure
  notifications** and grants explicit permission. Titles and bodies use fixed,
  semantic text and do not include prompts, transcripts, paths, payloads,
  errors, or identifiers.

## Current capabilities and limitations

The current Server and Desktop implementations provide:

- Device registration, proof-of-possession (PoP) authentication, outbound WSS,
  presence, heartbeats, and capability publication;
- Read-only control sessions across the discovery, workspace, and session
  layers;
- Durable commands, generation-fenced WSS delivery, resumable SSE, and bounded
  polling fallback;
- Desktop handlers for `workspace.list`, `session.list`, and
  `session.snapshot`;
- Bounded session snapshots with minimized content.

The webcontroller can read the local workspace, sessions, and snapshots, and
apply normalized incremental `transcript`, `todo`, `interaction`, and `status`
events. When the device advertises the capability and policy allows it, the
console also supports `session.prompt` and guarded `session.abort` operations.
When the selected live Desktop advertises `session.create` and all mutation
gates allow it, the console can create a title-only, empty root session in the
selected workspace. Creation does not accept or send a prompt. After the
authoritative session ID is returned, the console refreshes `session.list`,
selects only that exact ID, and starts the existing snapshot and SSE flow; use
`session.prompt` as a separate explicit step.
It can surface secure notifications for interaction waits, terminal run states,
closed or disconnected control connections, and revoked or unavailable
devices.

Control sessions can be explicitly renewed before they expire. If a write
operation returns `control_session_reauthentication_required`, the console
renews the retained scoped session and asks the user to retry with the same
attempt key; it never replays the operation automatically. Expired or closed
selected sessions are rebuilt from a fresh snapshot.
Session creation keeps one idempotency key in page memory for each logical
attempt and blocks duplicate submission. If the outcome is ambiguous, or the
returned ID is absent from the refreshed canonical list, it retains and blocks
the attempt instead of retrying with a new key or guessing by title/order. Use
`session.list` to reconcile the exact ID on the original device and workspace;
creation is complete only after snapshot/SSE baseline establishment succeeds.

Roll out Cloud allowlist and validation support first, then Desktop execution
and capability advertisement, and finally this Web affordance. Older Desktop
versions remain safe because the create action stays disabled until the live
device explicitly advertises `session.create`; rollout can be halted by
disabling `sessionMutation` or withholding that advertisement.
Historical transcript pagination is not implemented yet.

## Quick chat

Quick chat uses the signed-in Cloud account and the active organization.
Conversations are private to their owner. The client:

- creates a conversation on the first send and names it from the first message;
- submits each message with one `clientRequestId` that is reused on retry, so a
  lost response never creates a second message;
- follows `GET /api/v1/chat/runs/:id/events` and resumes from the last
  committed sequence after a dropped connection. On `snapshot.required` or an
  early close it reads the run state and continues;
- shows only the current branch, so a regenerated answer replaces the old one.

If the server reports quick chat as disabled, the page says so and Desktop
control keeps working.

## Development

```bash
npm test                      # unit tests
node test/stub-cloud.mjs      # local Cloud stub with a fake Desktop and chat API
```

`test/stub-cloud.mjs` listens on port 4188. Start the web server, set the Server
address in Settings to `http://127.0.0.1:4188`, and sign in with any account.
It is for manual and visual checks only.
