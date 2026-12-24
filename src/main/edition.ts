// Which edition this is. `bun scripts/package.ts <platform> --preview` builds Flybots Preview, a copy to try a new version with while the
// installed Flybots keeps running: another app name and id, profile, engine data, sharing ports, login entry and folder on ssh servers, so
// neither reads or writes what the other keeps. The build writes the value in (scripts/build.ts); nothing at run time can change it.
export const PREVIEW = process.env.FLYBOTS_EDITION === "preview"
export const APP_NAME = PREVIEW ? "Flybots Preview" : "Flybots"
/** Flybots' folder in the home directory of an ssh server. */
export const REMOTE_DIR = PREVIEW ? ".flybots-preview" : ".flybots"
/** Added to the two sharing ports that are tried first, so that Preview never takes the installed app's. */
export const PORT_OFFSET = PREVIEW ? 100 : 0
