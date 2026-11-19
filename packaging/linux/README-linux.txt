Flybots for Linux (x64)

Install for your user (no sudo):   ./install.sh
Remove it again:                   ./uninstall.sh   (your settings and bots in ~/.config/Flybots stay; ~/.voxloom is never touched)
Or run it from here:               ./flybots        (not flybots-bin)

- install.sh puts the app in ~/.local/share/flybots/<version>, a link in ~/.local/bin/flybots and a menu entry in
  ~/.local/share/applications. It never touches anything outside your home directory.
- The launcher turns the Chromium sandbox on wherever the system allows it, and adds --no-sandbox only where it cannot be
  enabled (running as root, or unprivileged user namespaces disabled or restricted by AppArmor). It tells you when that
  happens and writes the reason to ~/.config/Flybots/desktop.log. FLYBOTS_NO_SANDBOX=1 forces it (containers).
- If a VoxLoom is bundled (resources/voxloom), Flybots checks its checksum against the manifest before it starts it and
  refuses to run one that does not match. Without one, Flybots uses the `voxloom` on your PATH.
- Settings, bot keys and logs: ~/.config/Flybots. Launch at login is a switch in Flybots' Settings view.
- This package is not signed and has no automatic updates: install a newer package over it with install.sh.
