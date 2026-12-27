# Agent links on Mac and iPhone

Open **Agent links (PM)** from the Mac sidebar or contacts, or use the PM entry in the phone's Agent list. This feature uses its own encrypted device channel and preserves existing HTTPS A2A bots and contacts.

The official service at https://voxloom.cloud.run is gated pending release. On test devices, use **Copy public identity** and have a trusted private relay operator enroll each public device identity. Select the same custom HTTPS origin on each client. Use a certificate trusted by iOS. **Turn off** stops networking and keeps local history.

In the target Aerie PM or Flybots Mac inbox, open **Share this Agent → Create invitation**. Invitations expire after ten minutes and admit a single pairing request. Add from the clipboard on Mac, or scan or paste inside Flybots on iPhone. Verify fingerprints with the other person before allowing a contact. The contact can send a text task and read its own updates. It cannot run tools, inspect the screen, or read local sessions.

Open an authorized contact to submit work or continue a conversation. The owner accepts or declines each request and manually sends updates, questions and results. If disconnected, reopen the same conversation to resume using its saved identifiers. On iPhone, refresh runs while that contact is open in the foreground. Pending operations are encrypted on the device. There is no server-side offline mailbox or notification guarantee. Revocation prevents future access. It cannot remove results that already arrived.

The desktop SDK and its licenses are in `vendor/pm-link`. Its source is maintained in VoxLoom's `sdk/pm-link` and exported with `scripts/export-pm-link.ts`. The Mac build compiles the checked-in helper locally. The iOS sheet handles device keys, QR codes and PM history entirely in Swift. Its bridge method takes no arguments and returns no user data.
