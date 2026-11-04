# Setup: engine service + Groq + n8n

The physics engine is a standalone product. Groq and n8n are optional upstream
controllers:

    n8n (trigger, orchestration, retries, upload)
      -> Groq (chooses a configuration from the registry; nothing else)
      -> engine API (validates, simulates, renders, encodes, QA)
      -> output/<date>/<job_id>/  (video + audit trail)

Nothing in the simulation calls an LLM. Once `battle.json` exists, Groq is done.

## 1. Engine

    npm install
    npx playwright install chromium-headless-shell
    cp .env.example .env        # then set ENGINE_API_KEY (see below)
    npm run engine              # http://127.0.0.1:3810
    npm run health              # second terminal

Generate a token for `ENGINE_API_KEY`:

    node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"

With no `ENGINE_API_KEY` the engine still starts, but `POST /generate` and
`POST /validate` refuse every request (HTTP 503). It listens on 127.0.0.1 only.

`.env` is gitignored. Real environment variables override `.env`.

| Variable | Used by | Default |
|---|---|---|
| `ENGINE_API_KEY` | engine (required for jobs), test scripts | none |
| `ENGINE_PORT` | engine | 3810 |
| `OUTPUT_DIR` | engine | `./output` |
| `ENGINE_URL` | test scripts | `http://127.0.0.1:$ENGINE_PORT` |
| `GROQ_API_KEY` | `groq:test`, `pipeline:test` only | none |
| `GROQ_MODEL` | Groq planner | `openai/gpt-oss-20b` |
| `YOUTUBE_UPLOAD_ENABLED` | served to n8n by `/automation/config`; the ONLY upload switch | `false` |
| `YOUTUBE_VISIBILITY` | `/automation/config`: `private`, `unlisted` or `public` (anything else falls back to `private`) | `private` |
| `TELEGRAM_CHAT_ID` | `/automation/config` (success message); baked into the failure workflow by `npm run n8n:setup` | empty = no Telegram |
| `PBS_PENDING_RUNS_DIR` | where the failure workflow drops run records while the engine is down | `~/.n8n-files/physics_battle_shorts/pending_runs` |

The engine reads `.env` once at start: **restart the engine after changing it.**

## 2. API

All responses are JSON. Only `POST` routes need the token
(`Authorization: Bearer <ENGINE_API_KEY>`, or `X-API-Key`).

| Route | Purpose |
|---|---|
| `GET /health` | `status`, `version`, `ffmpeg`, `physics` (a real 1-s simulation), `browser`, job counts |
| `GET /scenarios` `/objects` `/arenas` | registered content; each scenario lists its parameters with ranges and its compatible abilities |
| `GET /abilities` | the ability registry (compatibility, trigger, cooldown, limits, `available`) plus engine caps |
| `GET /capabilities` | everything a planner may choose in one response: scenarios, objects, arenas, abilities |
| `GET /schema/:scenario_id` | JSON Schema of a battle plan |
| `GET /planner/groq-request` | a ready Groq request (prompt + strict schema + recent history) and an app-generated, unused seed |
| `POST /validate` | dry run: validation only |
| `POST /generate` | validate → create job → `202 {job_id, status:"queued"}` immediately |
| `GET /jobs/:job_id` | `status`, `progress`; paths when `complete`; `error` + `stage` when `failed` |
| `GET /result/:job_id` | `result.json`, `metadata.json`, `qa.json`, `battle.json` |
| `GET /jobs/:job_id/video` / `thumbnail` | files, served only for complete, QA-passed jobs |
| `GET /history` | recent completed plans |
| `GET /jobs` | recent jobs (`?source=<run_key>` = the jobs of one automation run, newest first; `?limit=`) |
| `POST /planner/plan` | `{run_key}` → Groq plan with a seed derived from the run key (max 3 attempts, each validated) |
| `GET` / `POST /jobs/:job_id/upload` | the job's upload record (see §8); POST changes it under the idempotency rules |
| `GET` / `POST /runs` | run history (`output/runs.jsonl`); POST appends a run record, with or without a job |
| `GET /automation/config` | (token) `youtube_upload_enabled`, `youtube_visibility`, Telegram target, from `.env` |

Request:

    POST /generate
    {
      "scenario": {
        "scenario_id": "sword_vs_bow",
        "seed": 481927,              // optional: generated if absent
        "duration": 44,              // time limit, 40–55 s
        "arena": "center_block",     // or "open"
        "parameters": {},            // any subset; the rest use defaults
        "abilities": {               // optional, registered ids only, max 2 per fighter
          "fighter_a": ["flame_slash"],     // sword
          "fighter_b": ["arcane_volley"]    // bow
        }
      },
      "render": { "size": "1080x1920", "fps": 60, "audio": true, "music": true },   // optional (music: generated chiptune bed under the SFX)
      "source": "n8n",                                                 // optional label
      "allow_duplicate": false                                         // optional
    }

Errors: 401 bad or missing token, 422 validation (with `details[].path`), 409 duplicate
(same scenario + seed already generated or in progress), 429 queue full.

Job states: `queued → running → simulating → rendering → encoding → validating → complete | failed`.
One job renders at a time, each in its own worker process. A job that was running
when the engine stopped is marked `failed` on restart.

## 3. Registry (what a planner may choose)

`registry/scenarios/<id>.json` declares, for each scenario:

- the fighters and arenas,
- the duration range,
- every parameter, with its type, range, default and `maps_to` (the real engine
  value it sets).

`registry/arenas/<id>.json` holds the arena geometry, plus optional balance
multipliers per matchup (`balance_by_scenario`, applied after the requested value
and saved with every job). Four arenas:

| Arena | Layout | Balance (from seed sweeps, 120-240 seeds each) |
|---|---|---|
| `center_block` | two small corner ramps + a tilted central ledge | none |
| `open` | only the two corner ramps | sword_vs_bow `sword_power` ×0.82, shield_vs_bow `shield_power` ×0.78, hammer_vs_bow `hammer_power` ×0.83, sword_vs_hammer `sword_power` ×0.92 |
| `twin_ledges` | corner ramps + a high ledge left and a low ledge right | shield_vs_bow `shield_power` ×0.87, sword_vs_shield `sword_power` ×0.85 / `shield_power` ×1.08 / `shield_hop_interval` ×0.85, hammer_vs_shield `hammer_power` ×0.93 |
| `steep_ramps` | two large steep corner ramps + a small high centre ledge | hammer_vs_shield `shield_power` ×0.9 |

Four fighters (`data/objects.json`, sprites in `engine/objects/`): **sword**,
**bow** (fires arrows), **hammer** (heavy steel head on a light handle: slow
hops, big knockback, swings head-heavy) and **shield** (round oak-and-iron disc:
bashes with its rim, takes 38% less damage, arrows meeting the rim at a shallow
angle glance off). Six matchups: every pair except bow vs bow. Each has its own
`scenarios/<id>.json` (tuned rhythm/heat) and registry file. With default
parameters every matchup sits between roughly 45% and 57% wins for either side in
every arena.

Sword vs Bow parameters (the defaults are the tuned showcase values):

| Parameter | Range | Default | Engine value |
|---|---|---|---|
| `sword_power` | 7.5–9.5 | 8.5 | `sword.weapon.basePower` |
| `sword_hop_interval` | 1.6–2.3 s | 1.9 | `sword.weapon.hop.interval` |
| `bow_arrow_damage` | 6.0–7.8 | 6.8 | `bow.weapon.damage` |
| `bow_aim_error` | 0.02–0.06 rad | 0.035 | `bow.weapon.aim.error` |
| `bow_burst_chance` | 0.15–0.55 | 0.35 | `bow.weapon.rhythm.pBurst` |
| `bow_max_volley` | 1–3 | 2 | `bow.weapon.maxVolley` |
| `heat_per_hit` | 0.04–0.10 | 0.07 | `heat.perHit` |

Abilities come from `data/abilities.json` (see README, "Abilities"). The
validator accepts only registered ids that are compatible with the fighter's
weapon AND can trigger in that matchup (e.g. `reflect` waits for incoming
projectiles, so it is offered to the shield only against the bow). In the Groq
schema, each fighter's ability list is an `enum` of exactly those ids, so strict
structured output cannot name an unknown or useless ability.

| Ability | Fighters | Trigger | What it does |
|---|---|---|---|
| `flame_slash` | sword | close range | shockwave + short fire updraft zone with burn |
| `lunge` | sword | mid range | fast dash at the enemy |
| `arcane_volley` | bow | range | 3 magic bolts |
| `piercing_arrow` | bow | an arrow is blocked | next arrows pierce |
| `earthquake` | hammer | hard landing | ground shockwave, shakes arrows loose |
| `reflect` | shield | arrow incoming | elastic reflect window |
| `thunderclap` | sword, hammer, shield | heavy hit | shockwave + 0.45 s stagger, 3 damage |
| `whirlwind` | sword, hammer | close range | spring up spinning + radial gust, 3 damage |
| `iron_charge` | shield, hammer | mid range | dash with a springy (high-restitution) body |
| `second_wind` | all | low health (once) | push the enemy back, spring away, float |
| `anchor_shot` | bow | arrow hit | target gets 2× gravity + high grip for 1.8 s |

Adding a scenario later (e.g. `axe_vs_shield`) means adding its objects and
`scenarios/<id>.json`, and then a registry file. The API, validator, Groq schema
and the daily rotation pick it up after an engine restart, without code changes.

**Daily matchup rotation.** The production workflow sends only `run_key` to
`POST /planner/plan`. The engine then picks the matchup (`service/rotation.js`):
the registered scenario with the oldest last *completed* battle (never-used
first), ties broken by `sha256(run_key|scenario)`. Retries of a run key pick the
same matchup (failed jobs don't advance it), so the seed derived from
`<scenario>|<run_key>` stays stable. Groq then chooses the arena, parameters and
abilities for that matchup. Passing `scenario_id` explicitly still works.

## 4. Groq

`integrations/groq/` uses the official REST endpoint
(`https://api.groq.com/openai/v1/chat/completions`) and needs no SDK.

- **Structured output.** Responses use `response_format: json_schema`, generated from
  the registry. `strict: true` is used on models that support it (`openai/gpt-oss-20b`,
  `openai/gpt-oss-120b`). If a model rejects strict mode, the client retries once in
  best-effort mode.
- **Validation and retries.** Every answer is re-validated by the engine validator. If
  it is rejected, the errors are sent back to the model, up to 3 attempts in total.
  Rate limits and 5xx responses are retried.
- **What the model chooses:** `arena`, `duration`, `parameters` and an optional
  neutral `title`. The seed is supplied by the application, and the winner comes only
  from the simulation.
- **Credentials.** `GROQ_API_KEY` is read from the environment or `.env` and is never
  logged.

Commands:

    npm run groq:test       # Groq -> JSON -> validation -> print; the engine is NOT run
    npm run pipeline:test   # Groq -> validation -> POST /generate -> poll -> QA -> result (engine must be running)

## 5. n8n

The workflows in `n8n/` are generated by `npm run n8n:build`
(`node scripts/build-n8n-workflows.js`, options `--engine-url`, `--groq-url`).
`tests/workflows.test.js` fails if a file in `n8n/` is stale.

| File | Trigger | Use |
|---|---|---|
| `production_daily.json` | Manual + **daily 00:00 and 16:00, workflow timezone `Asia/Kolkata`** | **production** |
| `production_error_alert.json` | Error Trigger (set as the production workflow's error workflow) | **production** failure alerts |
| `ops_youtube_check.json` | manual only | read-only YouTube credential / video status check (§8) |
| `phase1/2/3_*.json` | manual / daily 10:00 | legacy test workflows, superseded; do not import |

### Production flow (`PBS production — Shorts 00:00 + 16:00 IST`, id `pbsProdDaily0001`)

**Self-healing retry passes** (trigger `Retry passes`: 00:20, 00:45, 16:20, 16:45 IST). Each pass
uses the slot's own run key, so it can never make a second Short. After `Find run jobs`, the
`Retry gate` reads `/runs` and continues only when the slot's newest run record is `failed`
(e.g. no DNS at slot time; not an uncertain upload) or its Instagram post `failed`/`error`, or when
there is no record and no job 40+ min after the slot (the slot never ran). Otherwise
(done, still running, uncertain) the pass ends quietly at `Run this pass?`. Don't restart services
until 00:50 / 16:50. The engine also waits out a network outage at planning time (~3.5 min, not
counted as a Groq attempt) and retries Instagram container/status network blips and 5xx.

    Manual | Daily 00:00 + 16:00 IST
      -> Run context: run_key = "pbs-YYYY-MM-DD-HHMM" (India date + upload slot, e.g. pbs-2026-10-28-2100;
         stable for the whole slot; a manual run between slots is a retry of the latest started slot)
      -> Engine health  (wait 15 s and retry, at most 8 checks, then fail)
      -> GET /automation/config   (upload switch, visibility, Telegram target - nothing is copied into the workflow)
      -> GET /jobs?source=<run_key>
           a queued/running/complete job exists -> REUSE it (no Groq call, no new battle)
           only failed jobs (< 3)               -> plan a new one
           3 failed jobs                        -> stop and alert
      -> POST /planner/plan {run_key}   (engine picks the matchup by rotation, calls Groq, validates, max 3 attempts; seed derived from matchup + run key)
      -> POST /validate -> POST /generate (source = run_key)
      -> poll GET /jobs/:id every 15 s, at most 120 polls (30 min), then fail
      -> GET /result/:id -> QA gate: status complete, qa.passed, and video.mp4, thumbnail.png,
         metadata.json, result.json, qa.json, battle.json, events.json all present
      -> GET /jobs/:id/upload -> Upload decision
           uploaded          -> never upload again (report the existing video id)
           uploading         -> STOP: uncertain outcome, needs reconciliation (§8)
           switch off        -> record "skipped"
           switch on         -> download video -> record "uploading" (BEFORE YouTube)
                                -> YouTube upload (visibility from YOUTUBE_VISIBILITY, notifySubscribers off)
                                -> record "uploaded" + video id immediately
                                -> thumbnail (best effort; result recorded as uploaded/failed)
             YouTube error: a clear refusal (auth, quota, 4xx) -> record "failed" (max 3 attempts per job) and stop;
                            anything else (timeout, 5xx, network) -> leave "uploading" (uncertain) and stop
      -> POST /runs (the run record) -> Telegram success message (best effort)

    After the final upload record (YouTube outcome settled):
      -> POST /jobs/:id/instagram/publish  (engine posts the Reel; see docs/INSTAGRAM_SETUP.md)
           only if INSTAGRAM_UPLOAD_ENABLED, the account is configured, AND the YouTube upload is
           recorded as uploaded. Always answers 200 with the outcome (uploaded / already_uploaded /
           not_attempted / failed / uncertain); the outcome goes into the run record and the
           Telegram message. Instagram can never fail the run or touch the YouTube record.

Every failure throws a message that starts with `[<run_key>]`, which makes n8n run the
**failure workflow** (`pbsProdFailAlert1`): it records the failure with `POST /runs`
(or, if the engine is down, writes a pending file the engine ingests at its next start)
and sends a Telegram alert. Telegram and thumbnail steps use "continue on error": they can
never fail a run or change an upload record.

### Install / update (scripted)

With n8n **stopped**:

    npm run n8n:build      # only after changing the generator
    npm run n8n:setup      # import + wire credentials; never activates the schedule
    npm run n8n:status     # what is imported / published, which credentials exist

`n8n:setup` uses the n8n CLI against `~/.n8n`:

1. It looks up the existing `Telegram account` and `YouTube account` credentials by name.
2. It creates or updates the `Physics Engine API` Header Auth credential from
   `ENGINE_API_KEY`. The key goes through a temp file that is deleted right away.
3. It imports both workflows with the real credential ids, `TELEGRAM_CHAT_ID` and the
   pending folder filled in. n8n imports every workflow inactive.
4. It publishes **only the failure workflow**. An Error Trigger workflow has no schedule
   of its own; n8n runs error workflows from their published version.

Groq needs no n8n credential: the engine calls Groq with `GROQ_API_KEY` from `.env`.

Note: the error workflow (and so the failure alert) only runs for executions inside the
n8n server that are not manual: the 00:00 and 16:00 schedule. A manual "Execute workflow" in the
editor still stops safely on any failure but sends no failure alert, and `n8n execute
--id=…` (CLI) exits before n8n's error workflow finishes.

### Legacy workflows (phase 1-3, reference only)

They call Groq from n8n directly, have no run key, no upload records and no alerts.

    trigger -> Config -> Engine health -> Get planner request (prompt + schema + seed)
      -> Groq: choose battle plan -> Parse Groq plan -> Engine: validate plan
      -> Engine: create job -> Wait/poll /jobs/:id until complete|failed
      -> Get result -> QA gate -> (phase 2 archive | phase 3 upload)

Every step checks its response and stops the run with a specific error on:

- engine unavailable
- Groq failure
- an invalid plan
- a duplicate
- a render, FFmpeg or QA failure
- a polling timeout

Nothing after a failure runs, so a failed or unvalidated video can never reach an upload.

Import:

1. Create two **Header Auth** credentials in n8n (Credentials → New → Header Auth):
   - `Physics Engine API`: name `Authorization`, value `Bearer <ENGINE_API_KEY>`
   - `Groq API`: name `Authorization`, value `Bearer <GROQ_API_KEY>`
2. Import the workflow, either with Workflows → Import from File, or:

       n8n import:workflow --input=n8n/phase1_manual_test.json

3. Open the workflow and select the two credentials on the Groq and Engine nodes if n8n
   did not match them by name. Adjust the **Config** node if needed:
   `engine_url`, `render_size`, `groq_model`, `poll_seconds`.
4. Start the engine (`npm run engine`), then run the workflow (Execute workflow),
   or run it from the CLI:

       n8n execute --id=pbsPhase1Manual01

Phase 3 (legacy) had a disabled YouTube node fixed to `private`; the production workflow
replaces it.

## 6. Output (audit trail)

    output/
      engine.log                       service log
      jobs.json                        job index (survives restarts)
      history.jsonl                    every accepted / completed / failed plan (append-only)
      YYYY-MM-DD/<job_id>/
        battle.json                    the validated plan + render settings (exact reproduction)
        video.mp4                      only if QA passed (else rejected_video.mp4)
        thumbnail.png                  pre-fight frame (frame 0 on a cold open; no spoiler)
        metadata.json                  title, description, tags, privacy "private"; packaging {angle, alternatives,
                                       facts, problems} = why this title (service/packaging.js, see below)
        result.json                    winner, HP, hits, damage, largest hit, crits, projectiles, seed (from the simulation);
                                       with abilities: ability_loadout, abilities {fighter: {assigned, used, hits, misses}}, ability_stats
        qa.json                        every QA check with details
        events.json                    frame-stamped combat events
        logs/job.log                   timestamped job log
        upload.json                    upload record (automation only, see §8)
        run.json                       the latest automation run that touched this job (incl. the Groq plan)
      runs.jsonl                       every automation run, success or failure, incl. runs that failed
                                       before a job existed (append-only)
      service-logs/                    supervisor + stdout/stderr logs of the Windows startup tasks

Reproduce any video: `node main.js generate --plan output/<date>/<job_id>/battle.json`
(or POST the same plan).

### Per-Short packaging (title, description, hashtags, thumbnail, category)

Two rules (`service/packaging.js`, gate `packagingProblems`, tests `tests/packaging.test.js`):

1. **No spoilers.** Nothing about how a battle goes or ends: no winner, final HP, "close",
   "comeback", hit or arrow counts. Only what is visible before FIGHT! (matchup, loadout,
   starting `DMG ~X`, arena) and the channel's series number. A test proves a different
   result gives byte-identical packaging. The thumbnail is a pre-fight frame (frame 0 with the WHO WINS? hook; both at 100 HP).
2. **No overclaiming.** The fighters are launched by simple game AI (hops, aiming, evasion,
   abilities, seeded randomness), and a 2D physics engine (Matter.js) handles gravity,
   bounces and collisions. So the text never says "real physics", "physics battle" or
   "unscripted"; the description explains how it is made instead.

Title = the genre-native format `Sword ⚔️ VS 🏹 Bow`. In the latest 120 Shorts of the two
biggest channels in this exact format (Earclacks, Medieval Spheres) ~100% of titles are
plain "Name emoji VS emoji Name" (median 47K / 36K views), while the hype/question-title
channel in the niche has a 12K median. It is the search phrase, it reads instantly as this
kind of video, and it claims nothing. Variety stays honest: one ability per side becomes
part of the name (`Whirlwind Hammer 🔨 VS 🏹 Arcane Volley Bow`); a title already used on
the channel gets ` | <Arena>`, then ` #<series number>`.

Description: exactly what both top channels use, the title line plus hashtags, and one comment
prompt (comments weigh more than likes):

    Hammer 🔨 VS 🏹 Bow
    Who wins? Comment your pick before the fight ends 👇

    #hammervsbow #satisfying #animation #physics #battle

No "how it's made", loadout or seed: Shorts are watched in the feed, not picked from the
description, and the top channels say nothing more. Category: 24 Entertainment (from
`metadata.json`; the n8n YouTube node reads it from the QA gate).

## 7. QA gate

A job is `complete` only if all of these pass; otherwise it is `failed`:

- the file exists and fully decodes; codec, dimensions and fps are correct
- the frame count and duration are exact
- sampled frames are non-blank, and there is an AAC audio track
- a battle actually occurred (≥ 5 s of fighting, ending by KO or time)
- both registered fighters are present
- there are ≥ 3 damaging hits and ≥ 5 interactions
- both fighters engaged
- the browser render matches the Node simulation
- the thumbnail was extracted

## 8. Operations (daily automation runbook)

The production workflows only run when the engine and n8n are running. On Windows, two
logon tasks start them.

### Start

Automatic: the Task Scheduler folder `\PhysicsBattleShorts\` holds two tasks.

| Task | Starts | Runs |
|---|---|---|
| `PhysicsBattleShorts-Engine` | at logon | `scripts/windows/start-engine.ps1` |
| `PhysicsBattleShorts-n8n` | 30 s after logon | `scripts/windows/start-n8n.ps1` |

How they avoid duplicates and recover from crashes:

- Each supervisor runs in a **headless console** (`conhost.exe --headless`): no window appears at
  logon, so there is nothing to close by accident. (Started as plain `powershell.exe`, Windows 11
  hands the console to Windows Terminal, which shows a window; closing it killed the supervisor and
  its service with task result `3221225786` = `0xC000013A`, STATUS_CONTROL_C_EXIT.)
- A supervisor never starts a second instance: while its port (3810 / 5678) is held by another
  engine or n8n (for example one started by hand in a terminal), it only watches, and takes over
  within ~30 s once that one stops. So closing a terminal that runs `npm run engine` or `n8n start`
  is safe while the tasks are running.
- After a crash, a supervisor restarts its process after 30 s, at most 5 times in a row.
- The tasks use `MultipleInstances IgnoreNew`, so starting a task that is already running
  does nothing.
- Logs go to `output/service-logs/` (`*-supervisor.log`, plus the service's stdout/stderr; the
  previous run's are kept as `*.prev.log`).
- The tasks run only while you are logged on, so no password is stored. Signing out (or a
  shutdown) stops both services; they start again at the next logon. While the PC sleeps nothing
  runs, and a missed 00:00 or 16:00 run is not made up later.
- Starting n8n also runs every other ACTIVE workflow in your n8n instance.

Install, start now, or remove the tasks:

    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\windows\install-startup-tasks.ps1 [-StartNow]
    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\windows\remove-startup-tasks.ps1

By hand, instead: `npm run engine`, and `n8n start` in a second terminal. A second
engine on the same port exits with `ERROR: port 3810 ... already in use` (exit code 2).

### Stop

To stop everything now:

    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\windows\stop-services.ps1

To stop only the engine, add `-EngineOnly`. The script stops the task, the supervisor process
and then the service (with its child processes), so nothing restarts it 30 s later. Stopping n8n
stops all of its workflows. Both start again at the next logon unless you remove the tasks or
disable them in Task Scheduler. To start them again now:

    powershell -NoProfile -Command "Start-ScheduledTask -TaskPath '\PhysicsBattleShorts\' -TaskName 'PhysicsBattleShorts-Engine'; Start-ScheduledTask -TaskPath '\PhysicsBattleShorts\' -TaskName 'PhysicsBattleShorts-n8n'"

### Disable uploads immediately

1. Set `YOUTUBE_UPLOAD_ENABLED=false` in `.env`.
2. Restart the engine:

       powershell -NoProfile -ExecutionPolicy Bypass -File scripts\windows\stop-services.ps1 -EngineOnly
       powershell -NoProfile -Command "Start-ScheduledTask -TaskPath '\PhysicsBattleShorts\' -TaskName 'PhysicsBattleShorts-Engine'"

3. Check that `npm run health` shows `"youtube_upload_enabled": false`.

From then on, every run still generates, runs QA and archives the video, but records the
upload as `skipped`. Stopping the engine also stops every upload: the workflow fails
cleanly at its health check and alerts.

### Activate / deactivate the 00:00 + 16:00 IST schedule

The schedule runs only while `PBS production — Shorts 00:00 + 16:00 IST`
(`pbsProdDaily0001`) is **published (active)**. Its timezone is set inside the workflow
(`Asia/Kolkata`), so it does not depend on n8n's `GENERIC_TIMEZONE`.

- **In the n8n editor** (http://localhost:5678): open the workflow and click Publish to
  activate it, or Unpublish to deactivate it.
- **From the CLI**, with n8n stopped, then start n8n again:

      n8n publish:workflow --id=pbsProdDaily0001
      n8n unpublish:workflow --id=pbsProdDaily0001

- **Check:** `npm run n8n:status` lists the published workflows.

Do not unpublish `pbsProdFailAlert1`: it sends the failure alerts.

### Inspect the last run

    curl -s "http://127.0.0.1:3810/runs?limit=1"          # newest run record (no token needed)

Each record has:

- `run_key`, `status` (`success` / `failed`) and `stage` (the n8n node that failed)
- `error`, `job_id`, `seed`
- `upload_status`, `youtube_video_id`, `visibility`, `thumbnail`
- `execution_id`

The n8n execution for a run is at
`http://localhost:5678/workflow/pbsProdDaily0001/executions/<execution_id>`.
The engine side is in `output/engine.log` and `output/<date>/<job_id>/logs/job.log`.

Other files:

- Full history: `output/runs.jsonl`.
- Per job: `output/<date>/<job_id>/run.json` and `upload.json`.
- Jobs of one slot: `GET /jobs?source=pbs-YYYY-MM-DD-HHMM` (older runs before the two-slot schedule used `pbs-YYYY-MM-DD`).

### Recover a failed job

A job that failed (render, FFmpeg or QA) stays archived as `failed`. You don't need to
clean anything up:

- **Same slot:** run the workflow again (Execute workflow in the editor) before the next
  slot starts. The run key is the same, the failed job is skipped, and a new battle is planned and generated.
- **Limit:** after 3 failed jobs for one run key, the workflow stops and alerts instead of
  trying again. Look at `logs/job.log` and `qa.json` first.
- **Next slot:** the next 00:00 / 16:00 run uses a new run key and starts fresh.

If a run failed after its job completed (upload, thumbnail or run record), running it
again in the same slot reuses that job. It never generates a new battle.

### Recover an uncertain upload ("UPLOAD OUTCOME UNCERTAIN")

`upload.json` stays `uploading` when an upload attempt did not report back cleanly:
n8n crashed, timed out, or YouTube returned a 5xx. The video may or may not exist on
YouTube. Every later run stops with this alert and never uploads blindly. To reconcile:

1. In YouTube Studio → Content, look for the job's title around `attempt_started_at`
   (in `upload.json`).
2. Record what you found. Use `ENGINE_API_KEY` from `.env`; don't paste it into chats or logs.
   - **Found it:**

         curl -s -X POST http://127.0.0.1:3810/jobs/<job_id>/upload \
           -H "Authorization: Bearer $ENGINE_API_KEY" -H "Content-Type: application/json" \
           -d '{"status":"uploaded","video_id":"<VIDEO_ID>","visibility":"private","reconciled":true}'

   - **Not on the channel:** send the same request with
     `-d '{"status":"failed","reconciled":true}'`. The next run may upload again; each
     job allows at most 3 attempts.

3. Run the workflow again if you want the run recorded and the notification sent. For an
   `uploaded` record it only reports the existing video.

A clear refusal from YouTube is recorded as `failed` and is NOT uncertain:

- an expired credential
- an exceeded quota
- any other 4xx

Fix the cause; the next run retries (at most 3 attempts per job).

### Renew the YouTube OAuth credential

Symptom: an upload fails with `The credential "YouTube account" needs to be reconnected.`
Google answered `invalid_grant`: the refresh token expired or was revoked.

1. Open n8n → Credentials → **YouTube account** → Reconnect / Sign in with Google.
2. Pick the channel the Shorts should go to. The `youtube.upload` and
   `youtube.force-ssl` scopes are requested by the n8n credential type.
3. If the Google Cloud OAuth consent screen of your client is in **Testing** status, refresh
   tokens expire after 7 days. Set it to **In production** for unattended use, or expect to
   reconnect weekly.
4. Custom thumbnails need a channel with verified features (phone verification). Until
   then the thumbnail step is recorded as `failed`, and the run still succeeds.

The credential is shared with every other n8n workflow that uses `YouTube account`.

### Check YouTube without uploading (`PBS ops — YouTube check (read-only)`)

`npm run n8n:setup` also imports `pbsOpsYtCheck001`, a manual-only workflow that sends GET
requests only (it has no YouTube node and can never upload, change or delete anything). It reports:

- whether the `YouTube account` credential works, and which channel it belongs to;
- for every video id in the engine's run records, plus the channel's 10 latest uploads: title,
  `privacyStatus`, `uploadStatus` and duration, and any recorded id that YouTube does not know.

Run it from the editor (Execute workflow) or from the CLI:

    n8n execute --id=pbsOpsYtCheck001 --rawOutput

Use it to check the credential before enabling uploads, to confirm a new upload is public, and to
reconcile an uncertain upload (the channel's latest uploads are listed).

### Before activating the schedule

Check each of these:

1. `npm test` passes.
2. `npm run n8n:status` shows both production workflows and all three credentials.
3. One controlled run with `YOUTUBE_UPLOAD_ENABLED=true` and `YOUTUBE_VISIBILITY=private`:
   - the video is private in YouTube Studio
   - `upload.json` has the same `video_id`
   - `thumbnail` is recorded
4. Repeat that run in the same slot: it reports "already uploaded earlier" and uploads nothing.
5. Both startup tasks have started their processes. Exactly one engine is on 3810 and one
   n8n is on 5678.
6. After activation, the n8n editor shows the workflow as active, and the first scheduled
   execution starts at the next 00:00 or 16:00 IST.
