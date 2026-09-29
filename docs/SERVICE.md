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
| `YOUTUBE_UPLOAD_ENABLED` | reported by `/health`; the n8n workflow has its own switch | `false` |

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
| `GET /jobs` | recent jobs |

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
      "render": { "size": "1080x1920", "fps": 60, "audio": true },   // optional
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

`registry/arenas/<id>.json` holds the arena geometry, plus an optional
`balance` multiplier. `open` scales `sword_power` by 0.82: with no central
ledge the sword reaches the bow far more easily, and seed sweeps showed this
keeps fights even.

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
weapon. In the Groq schema, each fighter's ability list is an `enum` of exactly
those ids, so strict structured output cannot name an unknown ability. Abilities
whose weapon has no registered fighter yet (hammer, shield) are listed with
`available: false`.

Adding a scenario later (e.g. `axe_vs_shield`) means adding its objects and
`scenarios/<id>.json`, and then a registry file. The API, validator, Groq schema
and n8n workflow pick it up without code changes.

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

The workflows in `n8n/` are generated by `node scripts/build-n8n-workflows.js`
(options: `--engine-url`, `--groq-url`).

| File | Trigger | Ends with |
|---|---|---|
| `phase1_manual_test.json` | Manual | the QA-passed result (job id, seed, paths, result, title) |
| `phase2_scheduled.json` | daily 10:00 | an archive summary; no upload |
| `phase3_youtube_private.json` | daily 10:00 | YouTube upload, PRIVATE. The node is **disabled**, and `youtube_upload_enabled: false` sends runs to "Skipped upload" |

Flow (all three):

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

Phase 3, later: create a `YouTube account` OAuth2 credential, enable the
"YouTube upload (PRIVATE)" node, and set `youtube_upload_enabled: true` in Config.
The privacy status is fixed to `private`. Publishing stays a manual decision in YouTube Studio.

## 6. Output (audit trail)

    output/
      engine.log                       service log
      jobs.json                        job index (survives restarts)
      history.jsonl                    every accepted / completed / failed plan (append-only)
      YYYY-MM-DD/<job_id>/
        battle.json                    the validated plan + render settings (exact reproduction)
        video.mp4                      only if QA passed (else rejected_video.mp4)
        thumbnail.png                  frame just after the biggest hit
        metadata.json                  title, description, tags, privacy "private"
        result.json                    winner, HP, hits, damage, largest hit, crits, projectiles, seed (from the simulation);
                                       with abilities: ability_loadout, abilities {fighter: {assigned, used, hits, misses}}, ability_stats
        qa.json                        every QA check with details
        events.json                    frame-stamped combat events
        logs/job.log                   timestamped job log

Reproduce any video: `node main.js generate --plan output/<date>/<job_id>/battle.json`
(or POST the same plan).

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
