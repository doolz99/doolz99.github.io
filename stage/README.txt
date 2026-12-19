LIVECHALLENGE STAGE - LAPTOP SETUP (Windows)
============================================

The stage is the always-on part: it receives whoever is live, sends video to viewers,
records runs, and keeps a recording only if the run reached 24 hours.
Everything else runs on the website.

  Watch:     https://doolz99.github.io/live.html
  Go live:   https://doolz99.github.io/golive.html
  Past runs: https://doolz99.github.io/past.html
  Admin:     https://doolz99.github.io/admin.html


ONE-TIME SETUP
--------------
1. Install Python 3 from https://www.python.org/downloads/
   (tick "Add python.exe to PATH" during install)

2. Open Command Prompt and run:
     python -m pip install fastapi "uvicorn[standard]"

3. Put this "stage" folder somewhere on the laptop (e.g. C:\LiveChallenge\stage).
   Easiest: on github.com/doolz99/doolz99.github.io click Code -> Download ZIP,
   unzip, and take the "stage" folder out.

4. Download into this folder:
   - ffmpeg.exe:  https://www.gyan.dev/ffmpeg/builds/  -> "ffmpeg-release-essentials.zip"
                  open the zip, go into bin\, copy ffmpeg.exe here
   - cloudflared.exe: https://github.com/cloudflare/cloudflared/releases
                  download cloudflared-windows-amd64.exe, rename to cloudflared.exe, put it here

5. Recordings on the WD drive: run start-stage.bat once (it creates stage-config.json),
   close it, open stage-config.json in Notepad and change "data_dir", e.g.
     "data_dir": "E:\\LiveChallenge",
   (use the WD drive's letter; double backslashes)

6. GitHub token, so the site always finds the stage and gets finished transcripts:
   - github.com -> your picture -> Settings -> Developer settings -> Personal access tokens
     -> Fine-grained tokens -> Generate new token
   - Name: livechallenge-stage   Expiration: the longest it offers
   - Repository access: Only select repositories -> doolz99/doolz99.github.io
   - Permissions -> Repository permissions -> Contents: Read and write
   - Generate, copy it, and save it as  github-token.txt  in this folder (just the token).
   (Without it everything still works, but you have to share the long link the window prints.)

7. Laptop power settings: Settings -> System -> Power -> Screen and sleep:
   "When plugged in, put my device to sleep after" = Never.
   (Lid closed: Control Panel -> Power Options -> "Choose what closing the lid does" -> Do nothing.)


EVERY TIME (or leave it running)
--------------------------------
Double-click start-stage.bat. When it prints STAGE ONLINE, the site is live-ready.
Close the window to take the stage offline.

Optional - start automatically when the laptop turns on:
  press Win+R, type  shell:startup , Enter, and put a shortcut to start-stage.bat in that folder.


YOUR ADMIN KEY
--------------
admin-key.txt (created on first run) is your password for admin.html:
end any stream (and delete it), see reports, delete past runs.
Never share it. Don't upload it (it's excluded from git).


THE RULES IT ENFORCES
---------------------
- One streamer at a time.
- Drop out for more than 2 minutes -> the run ends.
- A run is kept (public, forever) only if it lasted 24 hours. Shorter runs are deleted.
- Storage: about 360 MB per hour, ~9 GB per completed run. New runs are refused below 15 GB free.
