# Instagram Reels cross-post

Every Short that is uploaded to YouTube is also posted as an Instagram Reel, right after the
YouTube upload succeeds, in the same 00:00 / 16:00 IST run. It is **off** until you finish the
setup below and set `INSTAGRAM_UPLOAD_ENABLED=true`.

## How it works

- n8n calls `POST /jobs/:id/instagram/publish` on the engine after the YouTube outcome is final.
  The engine posts the Reel itself (it has the video file, so nothing needs a public URL):
  1. create a Reels container (`media_type=REELS`, `upload_type=resumable`, caption, cover frame)
  2. upload `video.mp4` to `rupload.facebook.com` (rupload sometimes rejects a good file with
     `ProcessingFailedError` and accepts it on the next try, so a failed upload is retried (5 tries,
     15/30/45/60 s apart, each on a fresh container; nothing is published before step 4)
  3. wait until Instagram has processed it (`status_code=FINISHED`, checks every 5 s, max 5 min)
  4. `media_publish` -> the Reel is live; the permalink is fetched and recorded
- The Reel is the YouTube `video.mp4` unless `metadata.json` → `instagram.video_file` names an
  Instagram-only re-render in the same job folder (used for the Shorts published before the cold
  open + music format: `instagram.mp4`, same plan and seed, the YouTube file is untouched).
- It only posts when **all** of these hold: `INSTAGRAM_UPLOAD_ENABLED=true`, `INSTAGRAM_USER_ID`
  and `INSTAGRAM_ACCESS_TOKEN` set, and the job's YouTube upload is recorded as `uploaded`.
- State lives in `<job dir>/instagram.json`, with the same rules as `upload.json`: a posted job is
  never posted again, max 3 attempts per job, and an attempt that may have published but did not
  report back stays `uploading` (uncertain) and blocks retries until you check by hand.
- Instagram problems never fail the run or change the YouTube record. They show up in the
  Telegram message (`Instagram: posted · <link>`, `⚠️ Instagram FAILED: ...`,
  `⚠️ INSTAGRAM UNCERTAIN: ...`) and in the run record (`instagram_status`, `instagram_media_id`).
- Caption = the YouTube description (from `service/packaging.js`, no spoilers): title line,
  "Who wins? Comment your pick before the fight ends 👇", 5 hashtags (Instagram's per-post cap).
  Cover = the same pre-fight countdown frame as the YouTube thumbnail.
- Limits: 100 API posts per 24 h per account (we use 2). Reels must be 3 s to 15 min, 9:16; our
  720x1280 H.264/AAC MP4s qualify.

**Instagram has no "private" or "unlisted" post.** Anything posted is public at once, and a
professional (Business/Creator) account cannot be made private. Posting from the API needs a
professional account, so the first real post is public. To test safely, use the dry steps
(`check`) first, then cross-post one video that is already public on YouTube (step 6).

## One-time setup (about 15 minutes)

1. **Instagram account → Professional.** In the Instagram app: Settings → Account type and
   tools → Switch to professional account → Creator (or Business).
2. **Facebook Page, linked.** Create a Facebook Page for the channel (any name). In the
   Instagram app: Edit profile → Page → connect that Page. (Or in Meta Business Suite →
   Settings → Instagram accounts.)
3. **Meta developer app.** At https://developers.facebook.com/apps → Create app → use case
   "Other" → type **Business**. Add the product **Instagram** ("API setup with Facebook login").
   While the app is in Development mode it can post to accounts of people who have a role on the
   app, which includes you, so no App Review is needed for your own account.
   Note the **App ID** and **App secret** (App settings → Basic).
4. **User token with the right permissions.** Open https://developers.facebook.com/tools/explorer,
   pick your app, "User Token", and add the permissions `instagram_basic`,
   `instagram_content_publish`, `pages_show_list`, `pages_read_engagement`, `business_management`.
   Click Generate Access Token and approve the dialog (choose the Page and the Instagram account).
   Copy the token (it lives about 1 hour; step 5 turns it into a permanent one).
5. **Save the permanent token into `.env`.** In this folder:

       npm run instagram:connect

   It asks for the App ID, App secret and the token from step 4 (or reads `META_APP_ID`,
   `META_APP_SECRET`, `META_USER_TOKEN` from the environment), exchanges it for a Page token that
   does not expire, and writes `INSTAGRAM_USER_ID` and `INSTAGRAM_ACCESS_TOKEN` into `.env`.
   Nothing secret is printed; the app secret is not saved. `INSTAGRAM_UPLOAD_ENABLED` is not
   changed. Then:

       npm run instagram:check

   should print `Instagram OK: @yourname ...`. This makes read-only calls only.
6. **Switch it on and test once.** Set `INSTAGRAM_UPLOAD_ENABLED=true` in `.env` and restart the
   engine (§8 of SERVICE.md). To test on a Short that is already on YouTube, post that one job:

       curl -s -X POST -H "Authorization: Bearer $ENGINE_API_KEY" http://127.0.0.1:3810/jobs/<job_id>/instagram/publish

   The answer shows `status` and the `permalink`. From then on every slot posts automatically.

The token stops working only if you change your Facebook password, remove the app, lose the
Page admin role, or Meta revokes it. The run then shows `⚠️ Instagram FAILED: ... (code 190)`;
repeat steps 4 and 5.

## Turn it off

Set `INSTAGRAM_UPLOAD_ENABLED=false` in `.env` and restart the engine. YouTube is unaffected.

## Recover an uncertain post (`⚠️ INSTAGRAM UNCERTAIN`)

The publish call timed out or got a server error, so the Reel may or may not be live. Nothing
is retried until you decide. Look at the account (or at `container_id` in the job's
`instagram.json`), then record what you found:

    # it is live (media id from the post's share link / Graph API)
    curl -s -X POST -H "Authorization: Bearer $ENGINE_API_KEY" -H "Content-Type: application/json" \
      -d '{"status":"uploaded","media_id":"<id>","reconciled":true}' \
      http://127.0.0.1:3810/jobs/<job_id>/instagram

    # it is not live: mark failed; the next run of that slot (or the publish call above) retries
    curl -s -X POST -H "Authorization: Bearer $ENGINE_API_KEY" -H "Content-Type: application/json" \
      -d '{"status":"failed","error":"not on the account","reconciled":true}' \
      http://127.0.0.1:3810/jobs/<job_id>/instagram
