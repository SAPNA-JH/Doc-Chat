import mammoth from 'mammoth'
import { createRequire } from 'node:module'
import path from 'node:path'
import { config } from '../config.js'

export interface ParsedPage {
  page: number | null // null for formats without pages (DOCX, TXT)
  text: string
}

export class ParseError extends Error {}

export const SUPPORTED_TYPES: Record<string, string> = {
  '.pdf': 'PDF',
  '.docx': 'Word',
  '.txt': 'Text',
  '.md': 'Markdown',
}

export function extensionOf(filename: string): string {
  const m = filename.toLowerCase().match(/\.[a-z0-9]+$/)
  return m ? m[0] : ''
}

export async function parseDocument(filename: string, buffer: Buffer): Promise<ParsedPage[]> {
  const ext = extensionOf(filename)
  let pages: ParsedPage[]
  if (ext === '.pdf') pages = await parsePdf(buffer)
  else if (ext === '.docx') pages = await parseDocx(buffer)
  else if (ext === '.txt' || ext === '.md') pages = [{ page: null, text: buffer.toString('utf8') }]
  else throw new ParseError(`Unsupported file type. Upload ${Object.keys(SUPPORTED_TYPES).join(', ')}.`)

  pages = pages.map((p) => ({ ...p, text: cleanText(p.text) })).filter((p) => p.text.length > 0)
  if (pages.length === 0) {
    throw new ParseError(
      ext === '.pdf'
        ? 'No readable text found. This looks like a scanned PDF (images only). OCR is not supported yet.'
        : 'The file contains no text.',
    )
  }
  return pages
}

function cleanText(text: string): string {
  return text
    .replace(/\u0000/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

// ---------------------------------------------------------------------------
// PDF: rebuild lines from text positions so table rows stay on one line, with
// " | " between cells. Plain text extraction would scramble tables.
// ---------------------------------------------------------------------------

interface Item {
  str: string
  x: number
  y: number
  width: number
  height: number
}

async function parsePdf(buffer: Buffer): Promise<ParsedPage[]> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const fontDir = path.join(path.dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json')), 'standard_fonts').replace(/\\/g, '/') + '/'  
  const task = pdfjs.getDocument({
    data: new Uint8Array(buffer),
    useSystemFonts: false,
    standardFontDataUrl: fontDir,
    verbosity: 0,
  })
  let doc
  try {
    doc = await task.promise
  } catch (err: any) {
    if (err?.name === 'PasswordException') throw new ParseError('This PDF is password-protected. Remove the password and upload again.')
    throw new ParseError('This file could not be read as a PDF.')
  }
  if (doc.numPages > config.maxPages) {
    await task.destroy()
    throw new ParseError(`This PDF has ${doc.numPages} pages. The limit is ${config.maxPages}.`)
  }

  const pages: ParsedPage[] = []
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p)
    const content = await page.getTextContent()
    const items: Item[] = []
    for (const it of content.items as any[]) {
      if (typeof it.str !== 'string' || it.str.trim() === '') continue
      items.push({
        str: it.str,
        x: it.transform[4],
        y: it.transform[5],
        width: it.width,
        height: Math.abs(it.transform[3]) || it.height || 10,
      })
    }
    pages.push({ page: p, text: itemsToLines(items) })
    page.cleanup()
  }
  await task.destroy()
  return pages
}

export function itemsToLines(items: Item[]): string {
  // Group items into rows by their vertical position (PDF y grows upward).
  const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x)
  const rows: Item[][] = []
  for (const item of sorted) {
    const row = rows[rows.length - 1]
    const tolerance = Math.max(2, item.height * 0.4)
    if (row && Math.abs(row[0].y - item.y) <= tolerance) row.push(item)
    else rows.push([item])
  }

  return rows
    .map((row) => {
      row.sort((a, b) => a.x - b.x)
      let line = ''
      let prevEnd: number | null = null
      for (const item of row) {
        if (prevEnd !== null) {
          const gap = item.x - prevEnd
          // A wide gap on the same line usually separates table cells.
          if (gap > item.height * 0.8) line += ' | '
          else if (gap > item.height * 0.15 && !line.endsWith(' ') && !item.str.startsWith(' ')) line += ' '
        }
        line += item.str
        prevEnd = item.x + item.width
      }
      return line.trim()
    })
    .join('\n')
}

// ---------------------------------------------------------------------------
// DOCX: convert to HTML so tables keep their rows, then flatten to text.
// ---------------------------------------------------------------------------

async function parseDocx(buffer: Buffer): Promise<ParsedPage[]> {
  let html: string
  try {
    html = (await mammoth.convertToHtml({ buffer })).value
  } catch {
    throw new ParseError('This file could not be read as a Word document.')
  }
  const text = html
    .replace(/<\/(td|th)>\s*<(td|th)[^>]*>/gi, ' | ')
    .replace(/<\/(p|h[1-6]|li|tr|table)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
  return [{ page: null, text }]
}
