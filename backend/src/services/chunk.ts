import type { ParsedPage } from './parse.js'

export interface Chunk {
  idx: number
  pageStart: number | null
  pageEnd: number | null
  content: string
}

const TARGET_CHARS = 1200
const OVERLAP_CHARS = 200
const MAX_LINE_CHARS = 1000

const isTableRow = (line: string) => line.includes(' | ')

/**
 * Splits pages into chunks of about TARGET_CHARS.
 * - Chunks never cross a page, so every citation points to one exact page.
 * - Splits happen only between lines, so a table row is never cut in half.
 * - When a table continues into a new chunk, its header row is repeated, so
 *   the chunk still says what each column means.
 * - Consecutive chunks overlap a little, so a sentence on the boundary is not lost.
 */
export function chunkPages(pages: ParsedPage[]): Chunk[] {
  const chunks: Chunk[] = []

  for (const { page, text } of pages) {
    const lines = text.split('\n').flatMap(splitLongLine)
    let current: string[] = []
    let size = 0
    let tableHeader: string | null = null

    const flush = () => {
      const content = current.join('\n').trim()
      if (content) chunks.push({ idx: chunks.length, pageStart: page, pageEnd: page, content })
    }

    for (const line of lines) {
      // Remember the first row of each table as its header.
      if (isTableRow(line)) {
        if (tableHeader === null) tableHeader = line
      } else if (line.trim() !== '') {
        tableHeader = null
      }

      if (size + line.length > TARGET_CHARS && current.length > 0) {
        flush()
        // Overlap: carry the last few lines into the next chunk.
        const carry: string[] = []
        let carried = 0
        for (let i = current.length - 1; i >= 0; i--) {
          if (carried + current[i].length > OVERLAP_CHARS) break
          carry.unshift(current[i])
          carried += current[i].length
        }
        if (tableHeader && isTableRow(line) && !carry.includes(tableHeader)) carry.unshift(tableHeader)
        current = carry
        size = carried
      }
      current.push(line)
      size += line.length + 1
    }
    flush()
  }
  return chunks
}

function splitLongLine(line: string): string[] {
  if (line.length <= MAX_LINE_CHARS) return [line]
  // Very long lines (e.g. TXT files with no line breaks): split at sentence ends.
  const parts: string[] = []
  let rest = line
  while (rest.length > MAX_LINE_CHARS) {
    let cut = rest.lastIndexOf('. ', MAX_LINE_CHARS)
    if (cut < MAX_LINE_CHARS / 2) cut = rest.lastIndexOf(' ', MAX_LINE_CHARS)
    if (cut <= 0) cut = MAX_LINE_CHARS
    parts.push(rest.slice(0, cut + 1).trim())
    rest = rest.slice(cut + 1)
  }
  if (rest.trim()) parts.push(rest.trim())
  return parts
}
