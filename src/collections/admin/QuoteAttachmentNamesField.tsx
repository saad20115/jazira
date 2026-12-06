import type { UIFieldServerProps } from 'payload'
import React from 'react'

/**
 * V-P5T4-3 — the quote request's attachments by the names staff recognise.
 *
 * Payload's upload field lists each file by its stored name (`quote-<random>.pdf`). This read-only
 * server component, shown right under it, lists the same files in the same order by their
 * sanitised original names. Each name links to the attachment in the dashboard, and each file has a
 * download link.
 *
 * The names are read with the signed-in user's own access (`overrideAccess: false`). Admins and
 * editors can read them; anyone else gets an empty list (`disableErrors`), not an error. Nothing is stored and nothing is
 * editable.
 */
const COPY = {
  ar: {
    heading: 'أسماء الملفات المرفقة',
    none: 'لا توجد ملفات مرفقة.',
    download: 'تنزيل',
    separator: ' · ',
  },
  en: {
    heading: 'Attached file names',
    none: 'No files attached.',
    download: 'Download',
    separator: ' · ',
  },
} as const

/** The attachment IDs of a request, in order, whether the value is IDs or populated documents. */
export function attachmentIdsOf(value: unknown): number[] {
  if (!Array.isArray(value)) return []
  const ids: number[] = []
  for (const item of value) {
    if (typeof item === 'number') ids.push(item)
    else if (typeof item === 'object' && item !== null && 'id' in item) {
      const { id } = item as { id: unknown }
      if (typeof id === 'number') ids.push(id)
    }
  }
  return ids
}

export interface QuoteAttachmentName {
  id: number
  originalName: string
  url: string | null
}

/** The props this field reads; Payload passes the full server field props. */
export type QuoteAttachmentNamesFieldProps = Pick<UIFieldServerProps, 'data' | 'i18n' | 'req'>

export async function QuoteAttachmentNamesField({
  data,
  i18n,
  req,
}: QuoteAttachmentNamesFieldProps): Promise<React.ReactElement> {
  const copy = i18n.language === 'ar' ? COPY.ar : COPY.en
  const ids = attachmentIdsOf((data as { attachments?: unknown } | undefined)?.attachments)
  let files: QuoteAttachmentName[] = []
  if (ids.length > 0) {
    const found = await req.payload.find({
      collection: 'quote-attachments',
      where: { id: { in: ids } },
      depth: 0,
      limit: ids.length,
      pagination: false,
      // `url` is computed from `filename` after read, so both must be selected.
      select: { originalName: true, filename: true, url: true },
      overrideAccess: false,
      // No read access gives an empty list instead of an error on the page.
      disableErrors: true,
      req,
    })
    const byId = new Map(found.docs.map((doc) => [doc.id, doc]))
    files = ids.flatMap((id) => {
      const doc = byId.get(id)
      return doc ? [{ id, originalName: doc.originalName, url: doc.url ?? null }] : []
    })
  }
  const adminRoute = req.payload.config.routes.admin
  return (
    <div className="field-type" data-quote-attachment-names="">
      <span className="field-label">{copy.heading}</span>
      {files.length === 0 ? (
        <p>{copy.none}</p>
      ) : (
        <ol>
          {files.map((file) => (
            <li key={file.id} data-quote-attachment-name="">
              <a href={`${adminRoute}/collections/quote-attachments/${String(file.id)}`} dir="auto">
                {file.originalName}
              </a>
              {file.url ? (
                <>
                  {copy.separator}
                  <a href={file.url} download>
                    {copy.download}
                  </a>
                </>
              ) : null}
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}
