// @ts-nocheck
import type { ImeIndex, ImeIndexFormat, ImeIndexLookup } from "./types"

class LazyIndexLookup implements ImeIndexLookup {
  private readonly parsed: Array<string[] | undefined>

  constructor(
    private readonly codes: string[],
    private readonly candidateTexts: string[],
  ) {
    this.parsed = new Array(codes.length)
  }

  get(code: string): readonly string[] | undefined {
    const index = lowerBound(this.codes, code)
    if (this.codes[index] !== code) return undefined
    let candidates = this.parsed[index]
    if (!candidates) {
      candidates = this.candidateTexts[index].split(" ").filter(Boolean)
      this.parsed[index] = candidates
    }
    return candidates
  }
}

export function parseImeIndex(text: string, format: ImeIndexFormat): ImeIndex {
  const codes: string[] = []
  const candidateTexts: string[] = []
  let codesAreSorted = true
  let previousCode = ""
  let lineStart = 0
  while (lineStart < text.length) {
    const newline = text.indexOf("\n", lineStart)
    const lineEnd = newline === -1 ? text.length : newline
    const contentEnd = lineEnd > lineStart && text.charCodeAt(lineEnd - 1) === 13 ? lineEnd - 1 : lineEnd
    const tab = text.indexOf("\t", lineStart)
    if (tab > lineStart && tab < contentEnd) {
      const code = text.slice(lineStart, tab)
      let validCode = code.length <= format.maxCodeLength
      for (let index = 0; validCode && index < code.length; index += 1) {
        const character = code.charCodeAt(index)
        validCode = character >= 97 && character <= format.lastCodeCharCode
      }
      if (validCode) {
        let candidateStart = tab + 1
        let candidateEnd = contentEnd
        while (candidateStart < candidateEnd && text.charCodeAt(candidateStart) === 32) candidateStart += 1
        while (candidateEnd > candidateStart && text.charCodeAt(candidateEnd - 1) === 32) candidateEnd -= 1
        if (candidateStart < candidateEnd) {
          const candidateText = text.slice(candidateStart, candidateEnd)
          if (code === previousCode) {
            candidateTexts[candidateTexts.length - 1] = candidateText
          } else {
            if (previousCode && code < previousCode) codesAreSorted = false
            codes.push(code)
            candidateTexts.push(candidateText)
            previousCode = code
          }
        }
      }
    }
    if (newline === -1) break
    lineStart = newline + 1
  }
  if (codesAreSorted) return { map: new LazyIndexLookup(codes, candidateTexts), sortedCodes: codes }

  const candidatesByCode = new Map<string, string>()
  codes.forEach((code, index) => candidatesByCode.set(code, candidateTexts[index]))
  const sortedCodes = [...candidatesByCode.keys()].sort()
  return {
    map: new LazyIndexLookup(sortedCodes, sortedCodes.map((code) => candidatesByCode.get(code) || "")),
    sortedCodes,
  }
}

export function lowerBound(values: string[], target: string) {
  let low = 0
  let high = values.length
  while (low < high) {
    const middle = (low + high) >> 1
    if (values[middle] < target) low = middle + 1
    else high = middle
  }
  return low
}
