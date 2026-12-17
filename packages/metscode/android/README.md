# Metscode for Android

A real Android app (`com.metscode.app`, 0.8.0, Android 8.0 or newer, any CPU). No Termux, no Ubuntu, no root.

**Download:** [metscode.apk](https://github.com/hernandeztien51-crypto/metscode/raw/main/packages/metscode/android/metscode.apk)
(about 44 KB). Open it on the phone; Android asks once to allow installs from your browser or file app.

SHA-256 and signing certificate are in `metscode.apk.sha256`.

## What it does

- **Chat** with pooled models. Auto tries the best model that answers now and moves to the next host when one
  is busy, rate-limited or out of quota, so you rarely see an error. Free models work with no account.
- **Fastest host first**: for each model, the host that has answered quickest on this phone goes first.
- **Saved answers**: the same question in a new chat is answered instantly from the phone, with no request.
  Kept one day; off in Settings.
- **Agent**: reads, writes and edits files in its own folder on the phone and runs shell commands there
  (Android's own `sh` and toybox). You tap Allow for every command unless you turn that off.
- **Accounts**: paste a free key for more hosts. Keys stay in the app's private storage and go only to that
  provider. Third-party keyless hosts are labeled.
- **Usage**: requests and rate-limit headers per host. **Models on this phone**: Ollama or LM Studio on
  127.0.0.1, for example running in Termux.
- Thinking effort (low, medium, high, off), streaming with a Thinking section, copy buttons on code.

## How it is built

No Android Studio or Gradle. `tools/build.py` compiles the Java with `javac --release 8` against an
`android-all` jar, makes `classes.dex` with `dx`, writes the binary manifest and `resources.arsc` itself,
aligns the zip and signs it (APK signature v2) with `apksig`.

```bash
bun tools/export-catalog.ts          # models and hosts from the desktop catalog -> app/assets/catalog.js
python3 tools/build.py --out metscode.apk \
  --android-all android-all-14-robolectric-10818077.jar \
  --dx dalvik-dx-16.0.1.jar --apksig apksig-2.3.0.jar \
  --keystore my-release.p12          # made on first run; keep it, updates need the same key
```

The three jars come from Maven Central (`org.robolectric:android-all`, `com.jakewharton.android.repackaged:dalvik-dx`,
`com.android.tools.build:apksig`).

## Tested (2026-12-17)

- 13 tests for routing, failover, fastest-first, saved answers, tool calls and the agent (`bun test test/`).
- 21 checks for the Java network and file code on a JVM against a local server (`test/JavaTests.java`):
  streaming, cancel, https-only, error bodies, paths outside the folder refused, command timeout.
- The screens ran in a phone-size headless Chromium against mock hosts: a busy host was skipped, the repeat
  question came back from the phone with no request, the agent wrote a file, asked before a command and ran it.
- The APK was checked with androguard: valid, manifest, icon, permissions, v2 signature, aligned resources;
  its binary layout matches one built by Google's tools.

**Not tested:** it has not been installed on a phone or emulator yet, and no real provider was called (the
build machine blocks them). The shell is Android's toybox, not Linux; for git, Python or Node keep using Termux.
