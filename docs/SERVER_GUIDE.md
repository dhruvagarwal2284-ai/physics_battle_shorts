# Moving the channel to an Oracle Cloud server

Goal: the daily battles (00:00 + 16:00 IST) and the Sunday leaderboard (18:00 IST)
run on an always-on Linux server instead of this laptop.
(Marble GP stays on this PC until it is finished; it moves later.)

You do Part A (your account, card and clicks; about 30 min). I do Part B.
Never paste passwords, tokens, API keys or the private key into chat. Secrets are
copied from this PC straight to the server over SSH and end up in the server's `.env`
file and n8n's database, readable only by the server user.

What gets copied: whatever is LIVE on this PC at the moment of the move, so Season 2
(Stage 1, and Stage 2 if it is installed by then) moves exactly as it runs here.
The code copy leaves out three things that travel in their own steps: `output/`
(the history: rotation, seasons and leaderboards need it), `.env` + the n8n data
(the "secrets" step), and `node_modules` (reinstalled on the server for Linux/ARM).


## Part A - your steps

### A1. SSH key (lets me log in to the server)
Tell me "make the key". I create `C:\Users\agarw\.ssh\oracle_pbs` (it stays on this PC)
and give you ONE line starting with `ssh-ed25519`; that public line is safe to paste.
(Or yourself, in Git Bash: `ssh-keygen -t ed25519 -f ~/.ssh/oracle_pbs -N ""`,
then open `~/.ssh/oracle_pbs.pub` in Notepad and copy its one line.)

### A2. Create the Oracle account
1. Open https://www.oracle.com/cloud/free/ and click **Start for free**.
2. Country **India**, your name and email; open the verification email link.
3. **Home Region**: choose **India South (Hyderabad)** or **India West (Mumbai)**.
   It can NOT be changed later, and the free ARM server exists only in the home region.
4. Address, phone, then the card. The card is only verified (a small hold that is
   released). Finish, then wait for the "your account is ready" email (minutes to hours).

### A3. Recommended: upgrade to Pay As You Go (still free for us)
Why: Oracle deletes Always Free servers that look idle for 7 days (CPU under 20 %).
Ours renders only a few minutes a day, so it looks idle. Pay As You Go accounts are
not reclaimed, and "Out of capacity" errors for the ARM server become rare. We only use
Always Free sizes, so the bill stays 0.
1. Sign in at https://cloud.oracle.com -> top-left menu (three lines) ->
   **Billing & Cost Management** -> **Upgrade and Manage Payment**.
2. **Upgrade your account** -> **Pay As You Go** -> confirm the card.
   Oracle may place a temporary authorisation hold on the card; it is released.
3. Safety net: menu -> **Billing & Cost Management** -> **Budgets** -> **Create Budget**:
   - Name: `pbs-budget`; Target: your root compartment (the default); Schedule: Monthly
   - Budget amount: `1` if the account currency is USD, `100` if it is INR
   - Alert rule: Threshold metric **Actual spend**, type **Percentage of budget**,
     value `1`, your email -> **Create**.
   An email from this budget means something non-free was created: tell me.

### A4. Create the server
Menu -> **Compute** -> **Instances** -> **Create instance**, then:

| Field | Value |
|---|---|
| Name | `pbs-server` |
| Create in compartment | the root compartment (default) |
| Placement / Availability domain | leave the default |
| Image | **Change image** -> **Ubuntu** -> **Canonical Ubuntu 24.04** (NOT "Minimal") -> **Select image** |
| Shape | **Change shape** -> **Virtual machine** -> **Ampere** -> tick **VM.Standard.A1.Flex** -> Number of OCPUs **4**, Amount of memory **24** GB -> **Select shape** |
| Primary network | **Create new virtual cloud network** (default name is fine) |
| Subnet | **Create new public subnet** (default name is fine) |
| Public IPv4 address | **Automatically assign public IPv4 address** = ON |
| Add SSH keys | **Paste public keys** -> paste the `ssh-ed25519 ...` line from A1 |
| Boot volume | tick **Specify a custom boot volume size** -> **100** GB; leave the performance setting at its default |

Click **Create**. (Newer consoles show the same fields as steps: Basic information ->
Security -> Networking -> Storage -> Review -> Create. Leave every field not listed
above at its default.)
- "Out of capacity": wait an hour and click Create again, or choose another
  **Fault domain** under Placement -> advanced options. Doing A3 first mostly avoids it.
- 4 OCPU + 24 GB memory + 100 GB disk is inside the Always Free allowance
  (4 OCPU, 24 GB, 200 GB block storage in total).

### A5. Send me the IP
When the instance shows **Running**, copy **Public IP address** from the Instance
details page and send it to me (the IP is not a secret).
Do NOT open any firewall ports: only SSH (22) stays open. The n8n editor is reached
through an SSH tunnel, never from the internet.

That is all until the cut-over (`docs/OPS_S2.md`, section "Server move").


## Part B - my steps (I ask before anything public or destructive)

All scripts are in `scripts/server/` and were tested offline on this PC.

1. An ssh entry `pbs-server` on this PC (IP from A5, user `ubuntu`, key `oracle_pbs`).
2. On the server, `setup.sh`: updates, 4 GB swap, India time zone, Node 24, ffmpeg,
   n8n 2.38.6 (same as this PC, so its database needs no migration), folders, and the
   systemd services installed but NOT enabled or started.
3. From this PC: `sync-to-server.sh pbs-server code`, then `output`, then `secrets`
   (`.env` plus n8n's database and encryption key: YouTube, Telegram and Groq keep
   working without reconnecting). On the server: `setup.sh --project` (npm ci +
   Chromium) and `node scripts/server/rewrite-job-dirs.js --apply` (old Windows job
   folder paths -> Linux).
4. `quiet-mode.sh` BEFORE n8n ever starts on the server: the copied schedules are
   switched off and uploads + leaderboard set to false there, so the server cannot post
   while the PC still does.
5. `verify-on-server.sh --yt-check --ig-check`: test suite; an already-published battle
   re-simulated on the server must give the same winner, KO time and HP; /health;
   read-only YouTube and Instagram checks. Nothing is uploaded.
6. Cut-over between slots, never inside the protected windows (23:55-00:30,
   15:55-16:30, Sunday 17:55-18:30 IST), in this order:
   a. on this PC: disable and stop the PhysicsBattleShorts engine + n8n tasks FIRST
      (if both machines are on, the same slot gets posted twice)
   b. `sync-to-server.sh pbs-server output-since "<time of the first output copy>"`
      (the last changes), then `rewrite-job-dirs.js --apply` again on the server
   c. on the server `go-live.sh` (it asks you/me to type `PC-IS-OFF`): schedules on,
      uploads on, services enabled for reboots, 5-minute health monitor installed
   d. watch the next real slot end to end (YouTube + Reel)
7. A slot missed during the move is caught up FROM THE SERVER afterwards, at least
   2 h apart and at least 2 h clear of the regular slots.

Rollback (if the server misbehaves): `rollback.sh` on the server (stops posting there),
copy its new output back to this PC (`sync-to-server.sh pbs-server pull-output-since ...`,
then `rewrite-job-dirs.js --apply` here with the PC engine stopped), then re-enable the
PC tasks. Never both at once.

What you'll use afterwards:
- n8n editor: in Git Bash run `ssh -N -L 5678:127.0.0.1:5678 pbs-server`, leave it open,
  then open http://localhost:5678 as before (the PC's own n8n is off by then, so the
  port is free). The local address also keeps the Google sign-in redirect working if
  YouTube ever needs reconnecting.
- Optional Telegram alerts from the server monitor: I tell you two lines to type into
  `/etc/pbs/monitor.env` on the server yourself; the bot token never goes through chat.
- Later Season 2 installs: done on this PC as now, then `sync-to-server.sh pbs-server code`
  and an engine restart on the server outside the protected windows.
- This PC is then only for development; the server is the live copy.
