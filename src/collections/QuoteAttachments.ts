import {
  type CollectionBeforeOperationHook,
  type CollectionConfig,
  type FieldAccess,
  Forbidden,
  ValidationError,
} from 'payload'

import { isAdmin } from '../access/isAdmin'
import { isAdminOrEditor } from '../access/isAdminOrEditor'
import { env } from '../env'
import {
  isQuoteAttachmentStoredName,
  QUOTE_ATTACHMENT_DISPLAY_NAME_MAX_LENGTH,
  QUOTE_ATTACHMENT_MIME_TYPES,
  sanitizeQuoteAttachmentDisplayName,
} from '../lib/quote/schema'
import {
  applyQuoteAttachmentDownloadHeaders,
  checkQuoteAttachmentBuffer,
} from '../security/quoteAttachments'
import { createSafeUploadFileHandler } from '../security/uploadValidation'
import { withImmutableCreatedAt } from './_shared/immutableTimestamps'

export const QUOTE_ATTACHMENTS_SLUG = 'quote-attachments'

const staffOnlyReadFieldAccess: FieldAccess = ({ req }) => {
  const user = req.user as { role?: string } | null | undefined
  return user?.role === 'admin' || user?.role === 'editor'
}

function refuse(message: string): never {
  throw new ValidationError({
    collection: QUOTE_ATTACHMENTS_SLUG,
    errors: [{ path: 'file', message }],
  })
}

type ActiveBeforeOperationArg = Exclude<
  Parameters<CollectionBeforeOperationHook>[0],
  { operation: 'read' | 'readDistinct' }
>

/**
 * The quote handler already checked every file; this repeats the check for any create that
 * reaches the collection, so the rules hold for every Local API caller, not only the handler.
 * - a create needs a real file (no JSON `{ url, filename }` source), whose content is PDF, JPEG or
 *   PNG within the limits, stored under a server-made name of the matching type (items 2, 4);
 * - the display name is sanitised again here;
 * - an attachment never changes after it is stored: every update is refused.
 *
 * Payload runs this hook before the collection's access check. A create or update that does not
 * override access (every REST, GraphQL and admin request) is refused here with the same 403 the
 * access rules give (create and update are `() => false`), so an API caller is told "forbidden"
 * rather than which file rule failed.
 */
const guardQuoteAttachmentOperation: CollectionBeforeOperationHook = (rawArg) => {
  const { args, operation, req } = rawArg as ActiveBeforeOperationArg
  if ((operation === 'create' || operation === 'update') && args.overrideAccess !== true) {
    throw new Forbidden(req.t)
  }
  if (operation === 'update') {
    refuse('Quote attachments cannot be changed. / لا يمكن تعديل مرفقات طلبات عروض الأسعار.')
  }
  if (operation !== 'create') {
    return args
  }
  const file = req.file
  if (!file?.data || file.data.length === 0) {
    refuse('A file is required. / الملف مطلوب.')
  }
  const checked = checkQuoteAttachmentBuffer({ name: file.name, size: file.size, data: file.data })
  if (!checked.ok) {
    refuse(
      'Only PDF, JPG or PNG files up to 10 MB are accepted. / تُقبل ملفات PDF أو JPG أو PNG حتى 10 ميجابايت فقط.',
    )
  }
  if (!isQuoteAttachmentStoredName(file.name, checked.mimeType)) {
    refuse('The stored file name must be server-generated. / يجب أن يُنشئ الخادم اسم الملف.')
  }
  file.mimetype = checked.mimeType
  const data = (args as { data?: Record<string, unknown> }).data
  if (data) {
    const given = typeof data.originalName === 'string' ? data.originalName : ''
    data.originalName = sanitizeQuoteAttachmentDisplayName(given, checked.mimeType)
  }
  return args
}

/**
 * P5-T4 item 1 — files sent with the quote form (group Sales).
 *
 * - Stored in `QUOTE_ATTACHMENTS_DIR`, outside `public/`; the only way to a file is
 *   `/api/quote-attachments/file/:filename`, which checks the collection's read access.
 * - Access: create — nobody through the API (the quote handler writes with the Local API after
 *   its own checks); read — admin and editor; update — nobody; delete — admin only. Deleting a
 *   quote request deletes its attachments (`QuoteRequests` afterDelete).
 * - Downloads carry `Content-Disposition: attachment` and `X-Content-Type-Options: nosniff`
 *   (item 5).
 */
export const QuoteAttachments: CollectionConfig = withImmutableCreatedAt({
  slug: QUOTE_ATTACHMENTS_SLUG,
  labels: {
    singular: { ar: 'مرفق طلب عرض سعر', en: 'Quote Attachment' },
    plural: { ar: 'مرفقات طلبات عروض الأسعار', en: 'Quote Attachments' },
  },
  admin: {
    useAsTitle: 'originalName',
    defaultColumns: ['originalName', 'mimeType', 'filesize', 'createdAt'],
    group: { ar: 'المبيعات', en: 'Sales' },
    description: {
      ar: 'مستندات وصور أرسلها الزوار مع طلبات عروض الأسعار. للتنزيل فقط؛ تُحذف مع الطلب.',
      en: 'Files visitors sent with quote requests (PDF, JPG or PNG). Download only; deleted with their request.',
    },
  },
  timestamps: true,
  access: {
    create: () => false,
    read: isAdminOrEditor,
    update: () => false,
    delete: isAdmin,
  },
  hooks: {
    beforeOperation: [guardQuoteAttachmentOperation],
  },
  upload: {
    staticDir: env.QUOTE_ATTACHMENTS_DIR,
    mimeTypes: [...QUOTE_ATTACHMENT_MIME_TYPES],
    pasteURL: false,
    bulkUpload: false,
    crop: false,
    focalPoint: false,
    hideRemoveFile: true,
    modifyResponseHeaders: applyQuoteAttachmentDownloadHeaders,
    handlers: [createSafeUploadFileHandler(env.QUOTE_ATTACHMENTS_DIR)],
  },
  fields: [
    // Payload's base upload field `mimeType` is a list column; this entry only adds the Arabic
    // label (Payload merges it into its base field), as in `Media` and `Videos`.
    {
      name: 'mimeType',
      type: 'text',
      label: { ar: 'نوع الملف', en: 'MIME Type' },
    },
    {
      name: 'originalName',
      type: 'text',
      required: true,
      maxLength: QUOTE_ATTACHMENT_DISPLAY_NAME_MAX_LENGTH,
      label: { ar: 'اسم الملف الأصلي', en: 'Original file name' },
      access: {
        read: staffOnlyReadFieldAccess,
        create: () => false,
        update: () => false,
      },
      admin: {
        readOnly: true,
        description: {
          ar: 'الاسم كما أرسله الزائر بعد تنقيته. يُحفظ الملف باسم عشوائي ينشئه الخادم.',
          en: 'The name the visitor sent, sanitised. The file itself is stored under a random server-made name.',
        },
      },
    },
  ],
})
