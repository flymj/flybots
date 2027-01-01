import { surfaceOfUrl } from "./ipc.ts"

export interface PagePermissionPages {
  main: string
  quick: string
  secure: string
  qca?: string
}

export interface PagePermissionDetails {
  mediaType?: string | undefined
  mediaTypes?: readonly string[] | undefined
}

export function pagePermissionGranted(input: {
  permission: string
  frameUrl: string | undefined
  pages: PagePermissionPages
  isMainWindow: boolean
  voiceActive: boolean
  details?: PagePermissionDetails | undefined
}): boolean {
  const surface = surfaceOfUrl(input.frameUrl, input.pages)
  if (surface === null) return false
  if (input.permission === "clipboard-sanitized-write") return true
  const media = input.details?.mediaTypes
  if (input.permission === "media" && media !== undefined) {
    return input.voiceActive && input.isMainWindow && surface === "main" && media.length > 0 && media.every(type => type === "audio")
  }
  return input.permission === "media" && input.details?.mediaType === "audio" && input.voiceActive && input.isMainWindow && surface === "main"
}