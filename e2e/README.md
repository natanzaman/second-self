# Browser checks

Two Playwright scripts that drive the real app in Chromium with a fake microphone
and camera. They call the configured AI providers, so they need real API keys and
cost a few cents per run. They expect an empty journal (no owner yet).

```sh
e2e/make-media.sh /tmp/second-self-media

# 1. Development servers (bin/dev), the everyday journey:
#    first run, write, talk, photograph a page, timeline, corrections, adding to a
#    session, search, offline capture, export, sign out and back in.
MEDIA=/tmp/second-self-media SHOTS=/tmp/second-self-shots node e2e/journey.cjs

# 2. The production build on :3100 (bin/build, then start the API with
#    RAILS_ENV=production SETUP_TOKEN=let-me-in FORCE_SSL=false ASSUME_SSL=false PORT=3100):
#    service worker, hold-to-talk, film, a recording interrupted by a killed tab,
#    a file shared into the app, and opening with no connection.
MEDIA=/tmp/second-self-media SHOTS=/tmp/second-self-shots node e2e/installed.cjs
```

Both need `playwright` resolvable by Node and write screenshots to `SHOTS`.
