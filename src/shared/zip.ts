// A small ZIP writer for "Save all": stored entries only (documents and pictures are compressed already), UTF-8 names, no ZIP64. Pure: no Node and no DOM API, so
// the main process (which writes the archive to disk piece by piece) and the mobile gateway (which builds a small one in memory) share the one format.

/** The classic format's own bounds; the callers set much lower ones. */
export const ZIP_MAX_BYTES = 0xffff_ffff
export const ZIP_MAX_ENTRIES = 0xffff

const TABLE = Uint32Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
/** CRC-32 of `bytes`; pass the last result as `seed` to go on with the next piece. */
export function crc32(bytes: Uint8Array, seed = 0): number {
  let c = ~seed
  for (let i = 0; i < bytes.length; i += 1) c = TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8)
  return ~c >>> 0
}

export interface ZipEntry { name: string; crc: number; size: number; /** Where its local header starts. */ offset: number; at: Date }

const FLAG_UTF8 = 0x0800
function common(entry: ZipEntry, nameLength: number): number[] {
  // The DOS clock starts in 1980 and counts two-second steps, in local time.
  const year = Math.min(2107, Math.max(1980, entry.at.getFullYear()))
  const time = (entry.at.getHours() << 11) | (entry.at.getMinutes() << 5) | (entry.at.getSeconds() >> 1)
  const date = ((year - 1980) << 9) | ((entry.at.getMonth() + 1) << 5) | entry.at.getDate()
  return [...u16(20), ...u16(FLAG_UTF8), ...u16(0), ...u16(time), ...u16(date), ...u32(entry.crc), ...u32(entry.size), ...u32(entry.size), ...u16(nameLength), ...u16(0)]
}
const u16 = (n: number): number[] => [n & 0xff, (n >>> 8) & 0xff]
const u32 = (n: number): number[] => [...u16(n & 0xffff), ...u16(n >>> 16)]
const nameBytes = (entry: Pick<ZipEntry, "name">): Uint8Array => new TextEncoder().encode(entry.name)

/** The header that goes right before an entry's bytes. Its length depends on the name alone, so it can be written after them. */
export function zipLocalHeader(entry: ZipEntry): Uint8Array {
  const name = nameBytes(entry)
  return Uint8Array.from([...u32(0x04034b50), ...common(entry, name.length), ...name])
}

/** The directory that ends the archive; `offset` is where it starts. */
export function zipDirectory(entries: readonly ZipEntry[], offset: number): Uint8Array {
  const records = entries.flatMap((entry) => {
    const name = nameBytes(entry)
    return [...u32(0x02014b50), ...u16(20), ...common(entry, name.length), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(entry.offset), ...name]
  })
  if (entries.length > ZIP_MAX_ENTRIES || offset + records.length > ZIP_MAX_BYTES) throw new Error("Too much for one ZIP archive.")
  return Uint8Array.from([...records, ...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(entries.length), ...u16(entries.length), ...u32(records.length), ...u32(offset), ...u16(0)])
}

/** Names that do not collide in one folder, also where case does not count: "a.txt", "a (2).txt". */
export function uniqueNames(names: readonly string[]): string[] {
  const used = new Set<string>()
  return names.map((name) => {
    const dot = name.lastIndexOf(".")
    const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""]
    let unique = name
    for (let n = 2; used.has(unique.toLowerCase()); n += 1) unique = `${stem} (${n})${ext}`
    used.add(unique.toLowerCase())
    return unique
  })
}

/** A whole archive in memory, for a few small files. */
export function zipOf(files: ReadonlyArray<{ name: string; bytes: Uint8Array }>, at: Date): Uint8Array {
  // A name is never a path inside the archive.
  // eslint-disable-next-line no-control-regex
  const names = uniqueNames(files.map((file) => file.name.replace(/[/\\\x00-\x1f]/gu, "_").replace(/^\.+/u, "") || "file"))
  const parts: Uint8Array[] = []
  const entries: ZipEntry[] = []
  let offset = 0
  files.forEach(({ bytes }, index) => {
    const entry: ZipEntry = { name: names[index]!, crc: crc32(bytes), size: bytes.length, offset, at }
    const header = zipLocalHeader(entry)
    entries.push(entry)
    parts.push(header, bytes)
    offset += header.length + bytes.length
  })
  parts.push(zipDirectory(entries, offset))
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0))
  let position = 0
  for (const part of parts) { out.set(part, position); position += part.length }
  return out
}
