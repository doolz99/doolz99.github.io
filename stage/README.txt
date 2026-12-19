LIVECHALLENGE STAGE - LAPTOP SETUP (Windows)
============================================

ONE STEP:
On the laptop press  Win + R , paste this line, press Enter:

  powershell -NoExit -ExecutionPolicy Bypass -c "irm https://doolz99.github.io/stage/install.txt | iex"

It installs everything into C:\LiveChallenge, asks which drive to keep recordings on,
opens a pre-filled GitHub page for the token (pick the repo, click Generate, paste),
stops the laptop sleeping, adds a desktop shortcut, and starts the stage.
Run it again any time - it skips what's already done.

After that: the stage updates itself every time it starts, and restarts itself if it crashes.
To run it: the "LiveChallenge stage" desktop shortcut (or it starts with Windows if you said yes).

  Watch:     https://doolz99.github.io/live.html
  Go live:   https://doolz99.github.io/golive.html
  Past runs: https://doolz99.github.io/past.html
  Admin:     https://doolz99.github.io/admin.html   (password: C:\LiveChallenge\admin-key.txt)

Rules it enforces: one streamer at a time; drop out for more than 2 minutes and the run ends;
runs are kept (public, forever) only if they reach 24 hours, shorter ones are deleted.
Storage: ~9 GB per finished run; new runs are refused below 15 GB free.
