// Local, decorative glyphs. The owning control supplies its accessible name.
const paths = {
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6",
  plus: "M5 12h14M12 5v14",
  close: "M6 6l12 12M18 6 6 18",
  "arrow-up": "M12 20V4m-7 7 7-7 7 7",
  "arrow-down": "M12 4v16m-7-7 7 7 7-7",
  "arrow-left": "M20 12H4m7-7-7 7 7 7",
  "arrow-right": "M4 12h16m-7-7 7 7-7 7",
  "chevron-left": "m15 5-7 7 7 7",
  "chevron-right": "m9 5 7 7-7 7",
  "chevron-down": "m5 9 7 7 7-7",
  paperclip: "m20 11-8.7 8.7a5.7 5.7 0 0 1-8-8l9-9a4 4 0 0 1 5.6 5.6l-9 9a2 2 0 1 1-2.8-2.8l8.4-8.4",
  mic: "M9 5a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0ZM5 11a7 7 0 0 0 14 0M12 18v4m-3 0h6",
  "mic-off": "M9 5a3 3 0 0 1 6 0v5M15 14a3 3 0 0 1-6-3V9M5 11a7 7 0 0 0 11 5.7M19 11a7 7 0 0 1-.8 3.2M12 18v4m-3 0h6M3 3l18 18",
  phone: "M5 3h3.5l2 5-2.5 2a13 13 0 0 0 6 6l2-2.5 5 2V19q0 2-2 2A17 17 0 0 1 3 5q0-2 2-2Z",
  stop: "M6 4h12q2 0 2 2v12q0 2-2 2H6q-2 0-2-2V6q0-2 2-2Z",
  send: "M21 3 3 10l8 3 3 8 7-18ZM11 13 21 3",
  file: "M5 4q0-2 2-2h7l5 5v13q0 2-2 2H7q-2 0-2-2Zm9-2v6h5M9 13h6m-6 4h4",
  image: "M6 3h12q3 0 3 3v12q0 3-3 3H6q-3 0-3-3V6q0-3 3-3ZM3 17l5-5 4 4 5-6 4 4M10 8a1.4 1.4 0 1 1-2.8 0A1.4 1.4 0 1 1 10 8Z",
  "zoom-in": "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6M7 10h6m-3-3v6",
  "zoom-out": "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6M7 10h6",
  edit: "M12 4H6a3 3 0 0 0-3 3v11a3 3 0 0 0 3 3h11a3 3 0 0 0 3-3v-6M18 3l3 3-10 10H8v-3Z",
  panel: "M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2Zm10 0v16",
  refresh: "M21 4v6h-6M3 20v-6h6M4 9a8.5 8.5 0 0 1 15-2l2 3M3 14l2 3a8.5 8.5 0 0 0 15-2",
  copy: "M10 8h9q2 0 2 2v9q0 2-2 2h-9q-2 0-2-2v-9q0-2 2-2ZM4 16q-1 0-1-2V5q0-2 2-2h9q2 0 2 1",
  reply: "M9 6 3 12l6 6M3 12h10a8 8 0 0 1 8 7",
  check: "m4 12 5 5L20 6",
  settings: "M4 6h4m4 0h8M4 12h10m4 0h2M4 18h4m4 0h8M12 6a2 2 0 1 1-4 0 2 2 0 0 1 4 0Zm6 6a2 2 0 1 1-4 0 2 2 0 0 1 4 0Zm-6 6a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z",
  more: "M5 12h.4m6.4 0h.4m6.4 0h.4",
  cloud: "M7 19a5 5 0 0 1-1-9.9 6.5 6.5 0 0 1 12.7 1.5A4.2 4.2 0 0 1 18 19Z",
  monitor: "M5 4h14q3 0 3 3v8q0 2-3 2H5q-3 0-3-2V7q0-3 3-3ZM12 17v4m-4 0h8",
  users: "M12 8a3.5 3.5 0 1 1-7 0 3.5 3.5 0 1 1 7 0ZM2 20v-1a6.5 5 0 0 1 13 0v1m1-15a3.4 3.4 0 0 1 0 6.5m1.5 3Q22 15 22 20",
  message: "M8 4h8a6 6 0 0 1 6 6v2a6 6 0 0 1-6 6h-6l-6 3 1-4.2A6 6 0 0 1 2 12v-2a6 6 0 0 1 6-6Z",
  inbox: "m3 14 3-9h12l3 9v5H3Zm0 0h5l2 3h4l2-3h5",
  compass: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM16 8l-2 6-6 2 2-6Z",
  layers: "m12 3 10 5-10 5L2 8Zm-10 9 10 5 10-5M2 16l10 5 10-5",
  puzzle: "M4 5h5a2.5 2.5 0 1 1 5 0h5v5a2.5 2.5 0 1 1 0 5v5h-5a2.5 2.5 0 1 0-5 0H4v-5a2.5 2.5 0 1 0 0-5Z",
  network: "M9 3h6v5H9ZM3 16h6v5H3Zm12 0h6v5h-6ZM6 16v-4h12v4M12 8v4",
  scan: "M3 9V5q0-2 2-2h4m6 0h4q2 0 2 2v4m0 6v4q0 2-2 2h-4m-6 0H5q-2 0-2-2v-4m3-3h12",
  download: "M12 3v12m-5-5 5 5 5-5M4 15v3q0 2 2 2h12q2 0 2-2v-3",
  keyboard: "M5 6h14q3 0 3 3v6q0 3-3 3H5q-3 0-3-3V9q0-3 3-3Zm1 4h.2m3.7 0h.2m3.8 0h.2m3.7 0h.2M8 14h8",
  shield: "m12 3 8 3v6q0 6-8 9-8-3-8-9V6Zm-3.5 9 2.5 2.5 4.5-5",
  engine: "M5 4h14q2 0 2 2v3q0 2-2 2H5q-2 0-2-2V6q0-2 2-2Zm0 9h14q2 0 2 2v3q0 2-2 2H5q-2 0-2-2v-3q0-2 2-2ZM7 7.5h.2M7 16.5h.2",
  clock: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM12 7v5l3 2",
} as const

export type IconName = keyof typeof paths

export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false"
    fill={name === "stop" ? "currentColor" : "none"} stroke="currentColor" strokeWidth={name === "more" ? 3.5 : 1.8}
    strokeLinecap="round" strokeLinejoin="round">
    <path d={paths[name]} />
  </svg>
}
