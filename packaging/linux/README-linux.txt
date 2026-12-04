Flybots for Linux (x64)

First install or upgrade from an older package without an updater

    ./install.sh

Run this from the newly extracted package directory. It requires Python 3 and installs for the current user without sudo.
Quit any old Flybots process and open Flybots from the application menu or ~/.local/bin/flybots.
You can also start this particular extracted copy with ./flybots.

Future upgrades

- In Local agents → Settings → General, choose “Check for updates…”. The same button appears in the tray’s
  “About Flybots” dialog. Finish active tasks before confirming “Install and restart”.
- From a terminal, run ~/.local/bin/flybots update --check to see whether a newer package exists.
  Run ~/.local/bin/flybots update to install it, then quit Flybots and reopen it from the menu or ~/.local/bin/flybots.
- Updates read /ppusw/share/flymj_share/flyclaw-family/flybots/manifest.json and check the archive size and SHA-256.
  If the family share is mounted elsewhere, pass --family-root PATH to the update command or set FLYCLAW_FAMILY_ROOT
  in the environment used to start Flybots. PATH is the directory containing flybots/. No updates run in the background.

Program files and user data

- install.sh adds each release under ~/.local/share/flybots/<version> and switches the link ~/.local/bin/flybots and
  the menu entry under ~/.local/share/applications. XDG_DATA_HOME overrides ~/.local/share. Earlier versions are kept.
- The installer and updater leave your settings, bot keys, logs and VoxLoom data in place. The default Linux profile
  is ~/.config/flybots, with an existing ~/.config/Flybots profile also recognized. The bundled engine normally uses
  voxloom/ inside the selected profile. Keep custom data directories outside installed or extracted version directories.
  There is no need to set FLYBOTS_USER_DATA or copy registry.sqlite to upgrade. Running ./uninstall.sh for a version
  removes its installed program and associated entries and keeps the profile and ~/.voxloom.
- The launcher turns the Chromium sandbox on wherever the system allows it, and adds --no-sandbox only where it cannot be
  enabled (running as root, or unprivileged user namespaces disabled or restricted by AppArmor). It tells you when that
  happens and writes the reason to ~/.config/Flybots/desktop.log. FLYBOTS_NO_SANDBOX=1 forces it (containers).
- If a VoxLoom is bundled (resources/voxloom), Flybots checks its checksum against the manifest before it starts it and
  refuses to run one that does not match. Without one, Flybots uses the `voxloom` on your PATH.
- Launch at login is a switch in the Settings view. This release archive is unsigned. Use a trusted release share.
