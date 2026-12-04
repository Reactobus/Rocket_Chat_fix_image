# Patching Rocket.Chat `app.js` (Docker)

Use this when you run Rocket.Chat from Docker and want **normalized attachment filenames** (see the [root README](../README.md) for context). The microphone in Jitsi calls is handled on the Jitsi server, not by this patch: [jitsi-calls.md](./jitsi-calls.md).

**Verified stack:** Rocket.Chat **8.9.0** (filename anchors unchanged since 8.5.0), `patch_appjs_upload_names.py` with three anchored insertions: `uploadsOnValidate`, after `Uploads.updateFileMetadata` in `parseFileIntoMessageAttachments` (was `updateFileComplete` in `sendFileMessage` up to 8.3.x), visitor livechat. The running `8.9.0-patched` image was built with a fourth insertion (`VideoConference.join`, `mic: true`); since 2026-10-11 the script no longer has it, the next build drops it. Older messages in MongoDB are unchanged; test with a **new** upload.

---

## Rules

1. **`app.js` must match your image tag** - the bundle is built for one release; don’t drop in another minor’s file.
2. **Patch a vanilla extract** from the **same** image the server runs.
3. **Don’t replace the entire `uploadsOnValidate` method** - the image pipeline (`tmpFile` / Sharp / etc.) must stay after the first `if (!file.type …)`. The script only prepends logic at the needle; if needles move in a newer Rocket.Chat, adjust `NEEDLE_*` in the script or patch by hand following the same idea.
4. **Back up MongoDB** before production changes.

---

## Repo layout

- `patch_appjs_upload_names.py` - run against vanilla `app.js`.
- `Patched_file/docker-patch/Dockerfile` - example `FROM` + `COPY`.
- Optional reference `app.js` in tree (heavy); you can omit it from git and extract per build.

---

## On the server (typical flow)

Paths vary; adapt to your host layout and Compose file location.

### 0) Privileged commands over ssh (sudo with a password)

`react` on the Rocket.Chat host (69.62.112.178) and on Jitsi (172.30.21.57) has **no NOPASSWD**: `sudo` asks for a password, and over a non-interactive `ssh host '...'` there is no terminal to type it. The sudo password is the `pass` field of the Bitwarden item **"ssh react"**. Rules:

- read it from Bitwarden into a shell variable for the duration of the run (`bw get item <id>`, session in `%USERPROFILE%\.creds\bw-session`); never print it, never write it to a file, never put it in an argument (arguments show up in `ps` and in the sudo log);
- send it as the **first line of ssh stdin** and run **all** privileged commands of the step in **one** `sudo -S -p '' -k bash -s`; the script follows the password in the same stdin. Do not chain separate `sudo -n` after `sudo -v`: the ticket is unreliable without a TTY;
- `-k` is required: with a live ticket sudo would not read stdin and the password line would be run as a command;
- one attempt: a wrong password - stop, do not retry (sudo lockout);
- inside the script you are root: redirects (`> file`) and pipes run as root, so `| sudo tee` is not needed; `~` is `/root`, use absolute paths (`/home/react/...`); data for a command inside the script comes from a file (`< /path`), not from ssh stdin; `$(date ...)` in a quoted heredoc expands on the server;
- an interactive session in a terminal (MobaXterm) can keep plain `sudo`: it asks for the password itself.

Reference helpers: `SWG_security/ops/lib-sudo.sh` (bash: `swg_ssh_sudo TARGET "sudo -S -p '' -k bash -s" <<'REMOTE' ... REMOTE`) and `payment_download/.claude/skills/deploy/sudo-ssh.ps1` (PowerShell: `Get-ReactSudoPassword`, `Invoke-SudoBash`). Minimal bash form, with `$PW` already loaded from Bitwarden:

```bash
{ printf '%s\n' "$PW"; cat <<'REMOTE'; } | ssh <host> "sudo -S -p '' -k bash -s"
docker ps --format '{{.Names}}'
REMOTE
```

Below, every step that needs root is the body of such a script (the part between `<<'REMOTE'` and `REMOTE`).

### 1) Inventory

- `docker ps -a` (as root, step 0 form) - note the **full image name:tag** for Rocket.Chat.
- Find `docker-compose.yml` and MongoDB service names.

### 2) Backup database

`mongodump` (or your usual backup) before stopping app services for long maintenance. Optionally save a copy of `docker-compose.yml` with the backup.

Quoting matters (see Troubleshooting) - from Windows PowerShell use **double-quoted outer / single-quoted inner** and substitute the date **server-side**:

Script body for `sudo -S -p '' -k bash -s` (root writes straight into `bck`, the dump never goes through ssh stdin, the date is substituted on the server):

```bash
docker exec <mongo_container> sh -c 'mongodump --archive --gzip' < /dev/null > /home/docker/rocketchat/bck/rocketchat-before-<TO>-$(date +%Y%m%d).dump.gz
ls -l /home/docker/rocketchat/bck/ | tail -n 5
```

Confirm the file is non-empty and the log says `... to archive on stdout` (not `... to dump/...bson`).

**Retention: keep only the 3 newest backups.** After a successful backup, prune older ones:

```bash
cd /home/docker/rocketchat/bck && ls -1t rocketchat-before-*.dump.gz | tail -n +4 | xargs -r rm -f
```

### 3) Stop the app container

Usually only the `rocketchat` service, not MongoDB:

```bash
docker compose stop rocketchat
```

### 4) Extract vanilla `app.js`

Inside the official image:

`/app/bundle/programs/server/app/app.js`

Example (script body, as root):

```bash
docker create --name rc-src <FULL_IMAGE_NAME:TAG>
docker cp rc-src:/app/bundle/programs/server/app/app.js /tmp/rc_app.js
docker rm rc-src
```

Copy the result to your build dir (e.g. `docker-patch-build/app.js`).

### 5) Apply the patch

```bash
python3 patch_appjs_upload_names.py /tmp/rc_app.js
```

Expect `patched ok (3 блок(ов))`. Re-run against a fresh copy if edits go wrong - don’t accumulate half-patches.

The script skips work if markers / `CYR_MAP` already present: a second run on the same file must print `no changes ...` (exit 1). Up to the 8.9.0 cycle the livechat block re-applied on a second run (its marker check looked only 320 chars back, the inserted block is ~2.3 KB); now every block checks its marker across the whole file.

### 6) Dockerfile

Minimal:

```dockerfile
FROM <same registry/image:tag as production>
COPY app.js /app/bundle/programs/server/app/app.js
```

Build:

```bash
docker build -t <your-registry>/rocketchat/rocket.chat:8.9.0-patched .
```

If `COPY app.js` was cached but you changed `app.js`, rebuild with **`docker build --no-cache`**.

### 7) Compose and start

Point the `rocketchat` service `image:` at your `-patched` tag, backup the old compose if you like, then:

```bash
docker compose up -d rocketchat --force-recreate
```

### 8) Verify

- Logs: expect `SERVER RUNNING`, migrations finishing without fatal errors.
- Markers in the running container: `rc-patch:` = 2, `CYR_MAP` = 6 (`grep -c`); `rc-patch: videoconf join force mic on` = 0 (the old hook 4 is gone).
- Smoke: homepage, optionally `/api/info` from inside the container.
- Functional (files): upload a file with Cyrillic/spaces/weird punctuation; attachment title should be normalized.
- Functional (calls): call a phone, accept with the **button in the push notification** - the callee must join with the microphone **on** (the mobile app asks for it muted; `jitsi/custom-config.js` on the Jitsi server turns it on).
- Apps survive the upgrade (they live in MongoDB): Jitsi app enabled, `VideoConf_Default_Provider = jitsi`.

---

## Troubleshooting

| Symptom | Likely cause |
|--------|----------------|
| No visible change | Old messages unchanged; test **new** upload. Client cache: hard-reload or retry on mobile. |
| Patch “does nothing” on upgrade | Bundle layout changed; update `NEEDLE_*` in the script or re-locate hooks in the new `app.js`. |
| Broken image previews / Sharp / EXIF | Full `uploadsOnValidate` was replaced or bundle isn’t vanilla - re-extract from the official image and patch only at the needles. |
| Image still old after editing `app.js` | Rebuild with `--no-cache`. |
| `grep` on `app.js` hangs / floods terminal | Bundle has megabyte-long minified lines; printing a matched line stalls the session. Locate anchors with a small Python helper (`data.find(needle)` + slice context) instead of `grep` with line output. `grep -c` is safe. |
| Backup filename ends up without a date (empty `$(date)`) | Running `ssh host "... $(date +%Y%m%d) ..."` from Windows PowerShell expands `$(...)` **locally**, not on the server. Substitute the date **server-side**: put the commands in the quoted heredoc of the step 0 form, where `$(date ...)` expands on the server. |
| Verify command fails inside container (busybox) | `docker exec` runs against busybox; nested double quotes get mangled over `ssh "..."`. Use single-quoted remote commands and read the version from the `docker logs` `SERVER RUNNING` banner rather than `/api/info` (behind traefik it can return the cloud-sync shape without `version`). |
| Backup is 0 bytes + stray `/dump` dir inside mongo container | Quoting collapsed: `ssh host '... sh -c "mongodump --archive --gzip" > f'` from PowerShell strips the inner double quotes, so `--archive --gzip` become args to `sh`, not `mongodump` -> it writes uncompressed BSON to `./dump/` in the container and the redirect captures nothing. Use **double-quoted outer / single-quoted inner**: `ssh host "... sh -c 'mongodump --archive --gzip' > f"`. Always check the resulting file size and that the log says `... to archive on stdout` (not `... to dump/...bson`); clean any stray `/dump` with `docker exec <mongo> sh -c 'rm -rf /dump'`. |

After patching, cheap sanity check with the bundled Node:

```bash
docker run --rm --entrypoint node \
  -v /path/to/docker-patch-build/app.js:/check/app.js:ro \
  registry.rocket.chat/rocketchat/rocket.chat:<TAG> --check /check/app.js
```

---

## After a successful deploy

- Align `Patched_file/docker-patch/Dockerfile` `FROM` with production.
- **Give the owner a short change list for colleagues** (Russian, plain words, in a copyable code block): what users
  will notice — user-facing items from the release notes that apply to our Starter plan (skip Commercial-only features)
  plus our own changes (patches, calls, client updates needed). No infrastructure details.
- Commit script + doc changes; optional: stop tracking huge `app.js` via `.gitignore`.
- **Offer to publish the cycle to ClickUp** as a completed task (one upgrade cycle = one task, mirroring `history/`). Only after the user agrees. Recipe (list/status/assignee/fields/checklist) is in `../CLAUDE.md` section 8.

---

## Upgrade loop

> **Next upgrade after 8.9.0:** read [plan-private-app.md](./plan-private-app.md) first — the owner decided (2026-10-07) to move our fixes out of the `app.js` patch into a private Rocket.Chat app. Upgrade with the patch as usual; prototype the app on a test workspace; switch production only with the owner's approval.

For each Rocket.Chat bump: `docker pull` new tag - extract fresh `app.js` - adjust script needles if needed - rebuild `-patched` image - update Compose - recreate container - verify.

The patch script is **not** stored on the server - copy `patch_appjs_upload_names.py` from this repo into `docker-patch-build/` on each upgrade (`scp`), so the repo copy stays the single source of truth.

### Bundle format history (needle reference)

| Rocket.Chat | Bundle format | Hook 2 location |
|-------------|---------------|-----------------|
| 8.3.x | 6-space indent, `"".concat(...)` string building, `uploadsOnValidate(file, options)` | `sendFileMessage`, after `Uploads.updateFileComplete(file._id, user._id, ...)` |
| 8.5.0-8.9.0 | 4/8-space indent, template literals `` `${file._id}/...` ``, `uploadsOnValidate (file, options)` (space before paren) | `parseFileIntoMessageAttachments`, after `Uploads.updateFileMetadata(file._id, user._id, safeMetadata)` |

Hook 4 existed only in the 8.9.0 cycle (2026-10-07 - 2026-10-11): `server/services/video-conference/service.ts`, `join(uid, callId, options)`, `options = { ...(options || {}), mic: true };` before `return this.joinCall(call, user || undefined, options);`. Replaced by `jitsi/custom-config.js` on the Jitsi server, which sets the mic in the call link for every client.

The 8.5.0 needles applied cleanly through 8.6.0, 8.6.1, 8.7.0, 8.7.1, the 8.8.0 and 8.9.0 **minor** bumps and the 8.8.1 patch — the bundle grew (~20.4 MB in 8.9.0), the anchors stayed unique. On the next bump, still expect possible drift: check all **three** anchors are **unique** (`count == 1`) in the fresh bundle before replacing, keep the image pipeline after the first `if (!file.type ...)` intact, and verify `this.getCollection()` is still used inside `uploadsOnValidate`.
