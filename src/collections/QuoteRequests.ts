import {
  ValidationError,
  type CollectionAfterDeleteHook,
  type CollectionBeforeValidateHook,
  type CollectionConfig,
  type FieldAccess,
  type PayloadRequest,
  type SelectField,
} from 'payload'

import { QUOTE_EMAIL_STATUS_LABELS, QUOTE_STATUS_LABELS } from '../admin/quoteLabels'
import { isAdmin } from '../access/isAdmin'
import { isAdminOrEditor } from '../access/isAdminOrEditor'
import { DEFAULT_LOCALE } from '../i18n'
import { arDictionary } from '../i18n/ar'
import { enDictionary } from '../i18n/en'
import { isValidIpHash } from '../lib/ipHash'
import {
  E164_GENERAL_PHONE_REGEX,
  E164_KSA_PHONE_REGEX,
  formatPhoneForDisplay,
  INTERNATIONAL_PHONE_CHARS_REGEX,
  isValidKsaOrInternationalPhone,
  KSA_LOCAL_PHONE_CHARS_REGEX,
  normalizeQuotePhone,
  QUOTE_ATTACHMENT_MAX_FILES,
  QUOTE_PHONE_ERROR_MESSAGE,
  QUOTE_PREFERRED_CONTACT_VALUES,
  QUOTE_PROJECT_LOCATION_VALUES,
  QUOTE_PROJECT_STAGE_VALUES,
  QUOTE_PROJECT_TYPE_VALUES,
  QUOTE_SERVICE_NEEDED_VALUES,
  quotePhoneSchema,
} from '../lib/quote/schema'
import { withImmutableCreatedAt } from './_shared/immutableTimestamps'
import { QUOTE_ATTACHMENTS_SLUG } from './QuoteAttachments'
import { quoteRequestEndpoints } from './quoteRequestEndpoints'
import { expandPhoneSearchBeforeOperation } from './quotePhoneSearch'

export {
  E164_GENERAL_PHONE_REGEX,
  E164_KSA_PHONE_REGEX,
  formatPhoneForDisplay,
  INTERNATIONAL_PHONE_CHARS_REGEX,
  isValidKsaOrInternationalPhone,
  KSA_LOCAL_PHONE_CHARS_REGEX,
  normalizeQuotePhone,
  QUOTE_PHONE_ERROR_MESSAGE,
  quotePhoneSchema,
}

export const QUOTE_REQUEST_STATUS_VALUES = ['new', 'contacted', 'quoted', 'closed', 'spam'] as const
export type QuoteRequestStatus = (typeof QUOTE_REQUEST_STATUS_VALUES)[number]

export const QUOTE_EMAIL_STATUS_VALUES = ['pending', 'sent', 'failed'] as const
export type QuoteEmailStatus = (typeof QUOTE_EMAIL_STATUS_VALUES)[number]

export const QUOTE_LOCALE_VALUES = ['ar', 'en'] as const
export type QuoteLocale = (typeof QUOTE_LOCALE_VALUES)[number]

/**
 * Field-level access helper for staff workflow fields (`status`, `assignedTo`, `internalNotes`).
 */
export const isAdminOrEditorFieldLevel: FieldAccess = ({ req }) => {
  const user = req.user as { role?: string } | null | undefined
  return user?.role === 'admin' || user?.role === 'editor'
}

/**
 * Field-level access helper for customer and system fields (`Z1`, `Z4`, `Scope 3`):
 * readable by `admin` and `editor`, never writable via public/authenticated REST or
 * Local API with `overrideAccess: false`.
 */
export const readOnlyFieldAccess = {
  read: isAdminOrEditorFieldLevel,
  create: (): boolean => false,
  update: (): boolean => false,
}

export const workflowFieldAccess = {
  read: isAdminOrEditorFieldLevel,
  create: (): boolean => false,
  update: isAdminOrEditorFieldLevel,
}

export const validateQuotePhone = (value: unknown): true | string => {
  if (!isValidKsaOrInternationalPhone(value)) {
    return QUOTE_PHONE_ERROR_MESSAGE
  }
  return true
}

const SIMPLE_EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

export function isValidEmailAddress(value: unknown): boolean {
  if (typeof value !== 'string') {
    return false
  }
  const trimmed = value.trim()
  return trimmed.length > 0 && trimmed.length <= 254 && SIMPLE_EMAIL_REGEX.test(trimmed)
}

export const validateQuoteEmail = (value: unknown): true | string => {
  if (!isValidEmailAddress(value)) {
    return 'يرجى إدخال بريد إلكتروني صالح. / Please provide a valid email address.'
  }
  return true
}

export const validateQuoteConsent = (value: unknown): true | string => {
  if (value !== true) {
    return 'يجب الموافقة على سياسة الخصوصية ومعالجة البيانات. / Consent to the privacy policy is required.'
  }
  return true
}

type QuoteOptionDictionaryKey =
  'projectTypes' | 'projectStages' | 'services' | 'locations' | 'preferredChannels'

/**
 * P2-T10 §15 — the dashboard's Arabic wording for the few form answers whose public wording
 * carries an English abbreviation. Same meaning; the public form's text is not changed here.
 */
const ADMIN_ARABIC_OPTION_WORDING: Partial<
  Record<QuoteOptionDictionaryKey, Record<string, string>>
> = {
  services: {
    hvac: 'التكييف والتهوية',
    'smart-systems': 'الأنظمة الذكية وإدارة المباني',
  },
  projectStages: {
    maintenance: 'التشغيل والصيانة',
  },
}

/**
 * A read-only select for one of the quote form's choice questions. Option labels come from the
 * same i18n dictionaries the public form uses, so the admin shows what the visitor saw (in Arabic
 * without English abbreviations, see `ADMIN_ARABIC_OPTION_WORDING`).
 */
function quoteSelectField(
  name: string,
  label: { ar: string; en: string },
  dictionaryKey: QuoteOptionDictionaryKey,
  values: readonly string[],
  hasMany = false,
): SelectField {
  const arLabels = {
    ...(arDictionary.quoteForm[dictionaryKey] as Record<string, string>),
    ...ADMIN_ARABIC_OPTION_WORDING[dictionaryKey],
  }
  const enLabels = enDictionary.quoteForm[dictionaryKey] as Record<string, string>
  const field = {
    name,
    type: 'select' as const,
    label,
    options: values.map((value) => ({
      value,
      label: { ar: arLabels[value] ?? value, en: enLabels[value] ?? value },
    })),
    access: readOnlyFieldAccess,
    admin: {
      readOnly: true,
    },
  }
  return hasMany ? { ...field, hasMany: true } : { ...field, hasMany: false }
}

const isNonEmptyInput = (val: unknown): boolean => val !== null && val !== undefined && val !== ''

const extractRelationshipId = (val: unknown): number | string | null => {
  if (typeof val === 'number' && Number.isInteger(val) && val > 0) {
    return val
  }
  if (typeof val === 'string' && val.trim().length > 0) {
    const trimmed = val.trim()
    if (/^\d+$/.test(trimmed)) {
      const parsed = Number(trimmed)
      if (Number.isSafeInteger(parsed) && parsed > 0) {
        return parsed
      }
    }
    return trimmed
  }
  if (typeof val === 'object' && val !== null && 'id' in val) {
    return extractRelationshipId((val as { id?: unknown }).id)
  }
  return null
}

async function verifyRelatedDocExists(
  collection: 'services' | 'users',
  rawVal: unknown,
  fieldPath: string,
  req: PayloadRequest,
  locale?: QuoteLocale,
): Promise<Record<string, unknown>> {
  const relId = extractRelationshipId(rawVal)
  if (relId === null || typeof relId !== 'number') {
    throw new ValidationError({
      collection: 'quote-requests',
      errors: [
        {
          path: fieldPath,
          message: 'معرّف السجل المرتبط غير صالح. / Invalid related record ID.',
        },
      ],
      req,
    })
  }

  const found = await req.payload.find({
    collection,
    where: { id: { equals: relId } },
    limit: 1,
    depth: 0,
    locale: locale ?? DEFAULT_LOCALE,
    fallbackLocale: DEFAULT_LOCALE,
    overrideAccess: true,
    req,
  })
  if (found.totalDocs === 0 || !found.docs[0]) {
    throw new ValidationError({
      collection: 'quote-requests',
      errors: [
        {
          path: fieldPath,
          message: 'السجل المرتبط غير موجود. / Referenced record does not exist.',
        },
      ],
      req,
    })
  }

  return found.docs[0] as unknown as Record<string, unknown>
}

const validateQuoteRequestBeforeValidate: CollectionBeforeValidateHook = async ({
  data,
  operation,
  req,
}) => {
  if (!data || typeof data !== 'object') {
    return data
  }
  const mutable = data as Record<string, unknown>

  // Truncate userAgent to 300 characters per docs/02-content-model.md line 104
  if (typeof mutable.userAgent === 'string') {
    mutable.userAgent = mutable.userAgent.trim().slice(0, 300)
  }

  if (typeof mutable.name === 'string') {
    mutable.name = mutable.name.trim()
  }
  if (typeof mutable.company === 'string') {
    mutable.company = mutable.company.trim()
  }
  if (typeof mutable.email === 'string') {
    mutable.email = mutable.email.trim().toLowerCase()
  }
  if (typeof mutable.serviceTitle === 'string') {
    mutable.serviceTitle = mutable.serviceTitle.trim().slice(0, 200)
  }
  if (typeof mutable.sourcePage === 'string') {
    mutable.sourcePage = mutable.sourcePage.trim()
  }
  if (typeof mutable.emailLastError === 'string') {
    mutable.emailLastError = mutable.emailLastError.trim().slice(0, 500)
  }

  const errors: Array<{ path: string; message: string }> = []

  if (operation === 'create') {
    if (
      typeof mutable.name !== 'string' ||
      mutable.name.length === 0 ||
      mutable.name.length > 120
    ) {
      errors.push({
        path: 'name',
        message: 'الاسم الكامل مطلوب وبحد أقصى 120 حرفاً. / Name is required (max 120 chars).',
      })
    }
    if (!isValidEmailAddress(mutable.email)) {
      errors.push({
        path: 'email',
        message: 'يرجى إدخال بريد إلكتروني صالح. / Please provide a valid email address.',
      })
    }
    if (!isValidKsaOrInternationalPhone(mutable.phone)) {
      errors.push({
        path: 'phone',
        message:
          'يرجى إدخال رقم هاتف سعودي أو دولي صالح. / Please provide a valid KSA or international phone number.',
      })
    } else if (typeof mutable.phone === 'string') {
      mutable.phone = normalizeQuotePhone(mutable.phone)
    }
    if (mutable.consent !== true) {
      errors.push({
        path: 'consent',
        message:
          'يجب الموافقة على سياسة الخصوصية ومعالجة البيانات. / Consent to the privacy policy is required.',
      })
    }
  } else if (typeof mutable.phone === 'string' && isValidKsaOrInternationalPhone(mutable.phone)) {
    mutable.phone = normalizeQuotePhone(mutable.phone)
  }

  if ('status' in mutable && isNonEmptyInput(mutable.status)) {
    if (
      typeof mutable.status !== 'string' ||
      !(QUOTE_REQUEST_STATUS_VALUES as readonly string[]).includes(mutable.status)
    ) {
      errors.push({
        path: 'status',
        message: 'قيمة حالة الطلب غير صالحة. / Invalid quote request status value.',
      })
    }
  }

  if ('emailStatus' in mutable && isNonEmptyInput(mutable.emailStatus)) {
    if (
      typeof mutable.emailStatus !== 'string' ||
      !(QUOTE_EMAIL_STATUS_VALUES as readonly string[]).includes(mutable.emailStatus)
    ) {
      errors.push({
        path: 'emailStatus',
        message: 'قيمة حالة الإشعار البريدي غير صالحة. / Invalid email status value.',
      })
    }
  }

  if ('locale' in mutable && isNonEmptyInput(mutable.locale)) {
    if (
      typeof mutable.locale !== 'string' ||
      !(QUOTE_LOCALE_VALUES as readonly string[]).includes(mutable.locale)
    ) {
      errors.push({
        path: 'locale',
        message: 'قيمة اللغة غير صالحة (ar أو en). / Invalid locale value (ar or en).',
      })
    }
  }

  if ('ipHash' in mutable && isNonEmptyInput(mutable.ipHash)) {
    if (!isValidIpHash(mutable.ipHash)) {
      errors.push({
        path: 'ipHash',
        message:
          'يجب أن يكون ipHash تجزئة SHA-256 سداسية عشرية بطول 64 حرفاً (يُمنع تخزين عنوان IP الخام — D2). / ipHash must be a 64-character SHA-256 hex digest (raw IP storage is prohibited — D2).',
      })
    }
  }

  if (errors.length > 0) {
    throw new ValidationError({
      collection: 'quote-requests',
      errors,
      req,
    })
  }

  if ('service' in mutable && isNonEmptyInput(mutable.service)) {
    const requestLocale: QuoteLocale = mutable.locale === 'ar' ? 'ar' : DEFAULT_LOCALE
    const serviceDoc = await verifyRelatedDocExists(
      'services',
      mutable.service,
      'service',
      req,
      requestLocale,
    )
    if (operation === 'create' && !isNonEmptyInput(mutable.serviceTitle)) {
      const resolvedTitle = serviceDoc.title
      if (typeof resolvedTitle === 'string' && resolvedTitle.trim().length > 0) {
        mutable.serviceTitle = resolvedTitle.trim().slice(0, 200)
      }
    }
  }

  if ('assignedTo' in mutable && isNonEmptyInput(mutable.assignedTo)) {
    await verifyRelatedDocExists('users', mutable.assignedTo, 'assignedTo', req)
  }

  return mutable
}

/** The attachment IDs of a request, whether the relation came back as IDs or as documents. */
export function quoteAttachmentIdsOf(value: unknown): number[] {
  if (!Array.isArray(value)) {
    return []
  }
  const ids: number[] = []
  for (const item of value) {
    const id = extractRelationshipId(item)
    if (typeof id === 'number' && !ids.includes(id)) {
      ids.push(id)
    }
  }
  return ids
}

/**
 * P5-T4 item 6. A deleted request takes its attachments with it, rows and files on disk. An
 * admin's delete and the retention job's bulk delete both run this hook, inside the delete's own
 * transaction, so if the attachments cannot be deleted the request is not deleted either.
 */
export const deleteQuoteRequestAttachmentsAfterDelete: CollectionAfterDeleteHook = async ({
  doc,
  req,
}) => {
  const ids = quoteAttachmentIdsOf((doc as { attachments?: unknown } | null)?.attachments)
  if (ids.length === 0) {
    return
  }
  const removed = await req.payload.delete({
    collection: QUOTE_ATTACHMENTS_SLUG,
    where: { id: { in: ids } },
    depth: 0,
    // The request's deletion was already authorised (admin, or the retention job); its files
    // follow it whoever started it.
    overrideAccess: true,
    req,
  })
  if (removed.errors.length > 0) {
    throw new Error('quote request attachments could not be deleted')
  }
}

export const QuoteRequests: CollectionConfig = withImmutableCreatedAt({
  slug: 'quote-requests',
  labels: {
    singular: {
      ar: 'طلب عرض سعر',
      en: 'Quote Request',
    },
    plural: {
      ar: 'طلبات عروض الأسعار',
      en: 'Quote Requests',
    },
  },
  admin: {
    useAsTitle: 'name',
    defaultColumns: [
      'name',
      'company',
      'service',
      'status',
      'assignedTo',
      'emailStatus',
      'createdAt',
    ],
    listSearchableFields: ['name', 'company', 'email', 'phone'],
    group: {
      ar: 'المبيعات',
      en: 'Sales',
    },
    description: {
      ar: 'طلبات عروض الأسعار المرسلة من نموذج الموقع. يمكن للموظفين تغيير حالة المتابعة والمسؤول والملاحظات الداخلية؛ بيانات العميل لا تُعدّل.',
      en: "Quote requests sent from the website's form. Staff can change the follow-up status, the person assigned and the internal notes; the customer's details cannot be edited.",
    },
    components: {
      beforeListTable: ['/components/admin/QuoteRequestsFilterBar#QuoteRequestsFilterBar'],
    },
  },
  defaultSort: '-createdAt',
  timestamps: true,
  access: {
    // Z4: Never creatable through REST or Local API with overrideAccess: false.
    // Only the server-side quote handler creates records via Local API after validation.
    create: () => false,
    // Z1: Staff (admin + editor) can read and update workflow fields; only admin can delete.
    read: isAdminOrEditor,
    update: isAdminOrEditor,
    delete: isAdmin,
  },
  hooks: {
    // P2-T10 §11: a phone typed the local way (05…) also finds the stored E.164 number.
    beforeOperation: [expandPhoneSearchBeforeOperation],
    beforeValidate: [validateQuoteRequestBeforeValidate],
    afterDelete: [deleteQuoteRequestAttachmentsAfterDelete],
  },
  // P5-T2: admin-only resend of a failed notification and the CSV export (see the file).
  endpoints: quoteRequestEndpoints,
  fields: [
    // =========================================================================
    // 1. Customer Submission Fields (read-only in admin and via API — Scope 1 & 3)
    // =========================================================================
    {
      name: 'name',
      type: 'text',
      label: {
        ar: 'اسم العميل',
        en: 'Customer Name',
      },
      required: true,
      maxLength: 120,
      access: readOnlyFieldAccess,
      admin: {
        readOnly: true,
      },
    },
    {
      name: 'company',
      type: 'text',
      label: {
        ar: 'اسم الشركة / الجهة',
        en: 'Company',
      },
      maxLength: 160,
      access: readOnlyFieldAccess,
      admin: {
        readOnly: true,
      },
    },
    {
      name: 'email',
      type: 'email',
      label: {
        ar: 'البريد الإلكتروني',
        en: 'Email Address',
      },
      required: true,
      access: readOnlyFieldAccess,
      validate: validateQuoteEmail,
      admin: {
        readOnly: true,
      },
    },
    {
      name: 'phone',
      type: 'text',
      label: {
        ar: 'رقم الهاتف / الجوال',
        en: 'Phone Number',
      },
      required: true,
      maxLength: 30,
      access: readOnlyFieldAccess,
      validate: validateQuotePhone,
      admin: {
        readOnly: true,
        // P2-T7 §5b: grouped for reading in the list and the edit view; stored as E.164.
        components: {
          Cell: '/components/admin/QuotePhone#QuotePhoneCell',
          Field: '/components/admin/QuotePhone#QuotePhoneField',
        },
        description: {
          ar: 'رقم جوال سعودي أو دولي (مثال: +966 57 353 4185).',
          en: 'KSA or international phone number (e.g. +966 57 353 4185).',
        },
      },
    },
    {
      name: 'service',
      type: 'relationship',
      relationTo: 'services',
      label: {
        ar: 'الخدمة المطلوبة',
        en: 'Requested Service',
      },
      index: true,
      access: readOnlyFieldAccess,
      admin: {
        readOnly: true,
        // P2-T10 §5: the list shows the service the visitor chose, also when none is linked.
        components: {
          Cell: '/components/admin/QuoteServiceCell#QuoteServiceCell',
        },
      },
    },
    {
      name: 'serviceTitle',
      type: 'text',
      label: {
        ar: 'الخدمة كما اختارها العميل',
        en: 'Service as chosen by the customer',
      },
      maxLength: 200,
      access: readOnlyFieldAccess,
      admin: {
        readOnly: true,
        description: {
          ar: 'اسم الخدمة كما ظهر للعميل عند الإرسال، ويبقى ظاهراً حتى لو حُذفت الخدمة لاحقاً.',
          en: 'The service name as the customer saw it when sending; it stays readable even if the service is deleted later.',
        },
      },
    },
    // P5-T1 (CTO decision 2026-11-10, docs/02-content-model.md): the Figma quote form (P3-T9)
    // asks for these; they are stored as submitted, read-only for everyone like the other
    // customer fields.
    quoteSelectField(
      'projectType',
      { ar: 'نوع المشروع', en: 'Project Type' },
      'projectTypes',
      QUOTE_PROJECT_TYPE_VALUES,
    ),
    quoteSelectField(
      'projectStage',
      { ar: 'مرحلة المشروع', en: 'Project Stage' },
      'projectStages',
      QUOTE_PROJECT_STAGE_VALUES,
    ),
    quoteSelectField(
      'servicesNeeded',
      { ar: 'الخدمات المطلوبة', en: 'Services Needed' },
      'services',
      QUOTE_SERVICE_NEEDED_VALUES,
      true,
    ),
    quoteSelectField(
      'projectLocation',
      { ar: 'موقع المشروع', en: 'Project Location' },
      'locations',
      QUOTE_PROJECT_LOCATION_VALUES,
    ),
    quoteSelectField(
      'preferredContact',
      { ar: 'طريقة التواصل المفضلة', en: 'Preferred Contact' },
      'preferredChannels',
      QUOTE_PREFERRED_CONTACT_VALUES,
    ),
    {
      name: 'message',
      type: 'textarea',
      label: {
        ar: 'تفاصيل المشروع والرسالة',
        en: 'Project Details & Message',
      },
      maxLength: 3000,
      access: readOnlyFieldAccess,
      admin: {
        readOnly: true,
      },
    },
    // P5-T4 item 1: files sent with the form, stored privately in `quote-attachments`. Written
    // only by the quote handler (Local API, after its own checks); read-only for everyone.
    {
      name: 'attachments',
      type: 'upload',
      relationTo: QUOTE_ATTACHMENTS_SLUG,
      hasMany: true,
      maxRows: QUOTE_ATTACHMENT_MAX_FILES,
      label: {
        ar: 'المرفقات',
        en: 'Attachments',
      },
      access: readOnlyFieldAccess,
      admin: {
        readOnly: true,
        description: {
          ar: 'ملفات PDF أو JPG أو PNG أرسلها الزائر (حتى 3). للتنزيل فقط؛ تُحذف مع الطلب.',
          en: 'PDF, JPG or PNG files the visitor sent (up to 3). Download only; deleted with the request.',
        },
      },
    },
    // V-P5T4-3: the upload field above shows the random stored names; this read-only list shows
    // the same files, in the same order, by their sanitised original names. A UI field stores
    // nothing.
    {
      name: 'attachmentNames',
      type: 'ui',
      label: {
        ar: 'أسماء الملفات المرفقة',
        en: 'Attached file names',
      },
      admin: {
        disableListColumn: true,
        components: {
          Field: '/collections/admin/QuoteAttachmentNamesField#QuoteAttachmentNamesField',
        },
      },
    },
    {
      name: 'locale',
      type: 'select',
      label: {
        ar: 'لغة النموذج',
        en: 'Form language',
      },
      required: true,
      defaultValue: DEFAULT_LOCALE,
      options: [
        {
          value: 'ar',
          label: {
            ar: 'العربية',
            en: 'Arabic',
          },
        },
        {
          value: 'en',
          label: {
            ar: 'الإنجليزية',
            en: 'English',
          },
        },
      ],
      access: readOnlyFieldAccess,
      admin: {
        readOnly: true,
        position: 'sidebar',
      },
    },
    {
      name: 'sourcePage',
      type: 'text',
      label: {
        ar: 'أُرسل من صفحة',
        en: 'Sent from page',
      },
      maxLength: 300,
      access: readOnlyFieldAccess,
      admin: {
        readOnly: true,
        position: 'sidebar',
      },
    },
    {
      name: 'consent',
      type: 'checkbox',
      label: {
        ar: 'وافق على سياسة الخصوصية',
        en: 'Agreed to the privacy policy',
      },
      required: true,
      defaultValue: false,
      access: readOnlyFieldAccess,
      validate: validateQuoteConsent,
      admin: {
        readOnly: true,
        position: 'sidebar',
      },
    },

    // =========================================================================
    // 2. Staff Workflow Fields (updatable by admin + editor — Scope 2 & 3)
    // =========================================================================
    {
      name: 'status',
      type: 'select',
      label: {
        ar: 'حالة المتابعة',
        en: 'Follow-up status',
      },
      required: true,
      defaultValue: 'new',
      index: true,
      access: workflowFieldAccess,
      // P2-T10 §15: the same wording on every screen (see src/admin/quoteLabels.ts).
      options: QUOTE_REQUEST_STATUS_VALUES.map((value) => ({
        value,
        label: { ...QUOTE_STATUS_LABELS[value] },
      })),
      admin: {
        position: 'sidebar',
        components: {
          Cell: '/components/admin/QuoteStatusPillCell#QuoteStatusPillCell',
        },
      },
    },
    {
      name: 'assignedTo',
      type: 'relationship',
      relationTo: 'users',
      label: {
        ar: 'المسؤول عن المتابعة',
        en: 'Assigned to',
      },
      index: true,
      access: workflowFieldAccess,
      admin: {
        position: 'sidebar',
      },
    },
    {
      name: 'internalNotes',
      type: 'textarea',
      label: {
        ar: 'ملاحظات داخلية (للموظفين فقط)',
        en: 'Internal notes (staff only)',
      },
      maxLength: 3000,
      access: workflowFieldAccess,
      admin: {
        description: {
          ar: 'ملاحظات لفريق المبيعات والمهندسين، لا تظهر للعميل أبداً.',
          en: 'Notes for the sales and engineering team; the customer never sees them.',
        },
      },
    },

    // =========================================================================
    // 3. System / Pipeline Fields (read-only in admin & via API — Scope 2 & 3)
    // =========================================================================
    {
      name: 'emailStatus',
      type: 'select',
      label: {
        ar: 'إشعار بريد المبيعات',
        en: 'Sales e-mail notification',
      },
      required: true,
      defaultValue: 'pending',
      index: true,
      access: readOnlyFieldAccess,
      options: QUOTE_EMAIL_STATUS_VALUES.map((value) => ({
        value,
        label: { ...QUOTE_EMAIL_STATUS_LABELS[value] },
      })),
      admin: {
        readOnly: true,
        position: 'sidebar',
        components: {
          Cell: '/components/admin/EmailStatusPillCell#EmailStatusPillCell',
        },
      },
    },
    {
      name: 'emailAttempts',
      type: 'number',
      label: {
        ar: 'عدد محاولات الإرسال',
        en: 'Sending attempts',
      },
      defaultValue: 0,
      min: 0,
      access: readOnlyFieldAccess,
      admin: {
        readOnly: true,
        position: 'sidebar',
      },
    },
    {
      name: 'emailLastError',
      type: 'textarea',
      label: {
        ar: 'سبب فشل آخر محاولة إرسال',
        en: 'Why the last sending attempt failed',
      },
      maxLength: 500,
      access: readOnlyFieldAccess,
      admin: {
        readOnly: true,
      },
    },
    // P5-T2 §2: the admin-only Resend notification button (shown when emailStatus is failed).
    // A UI field stores nothing; the endpoint checks the admin role on the server.
    {
      name: 'resendNotification',
      type: 'ui',
      label: {
        ar: 'إعادة إرسال الإشعار',
        en: 'Resend notification',
      },
      admin: {
        position: 'sidebar',
        components: {
          Field: '/components/admin/ResendNotificationButton#ResendNotificationButton',
        },
      },
    },
    {
      name: 'ipHash',
      type: 'text',
      label: {
        ar: 'رمز المرسل (لا يكشف هويته)',
        en: 'Sender code (anonymised)',
      },
      maxLength: 64,
      index: true,
      access: readOnlyFieldAccess,
      admin: {
        readOnly: true,
        description: {
          ar: 'رمز يُحسب من عنوان شبكة المرسل لمنع الرسائل المتكررة. العنوان نفسه لا يُحفظ أبداً.',
          en: "A code worked out from the sender's network address, used only to stop repeated sending. The address itself is never stored.",
        },
      },
    },
    {
      name: 'userAgent',
      type: 'text',
      label: {
        ar: 'المتصفح المستخدم',
        en: 'Browser used',
      },
      maxLength: 300,
      access: readOnlyFieldAccess,
      admin: {
        readOnly: true,
      },
    },
    // P2-T10 §4: the list shows the date in Makkah time. `withImmutableCreatedAt` keeps this
    // field read-only, hidden in the form and its access closed, as for every collection.
    {
      name: 'createdAt',
      type: 'date',
      index: true,
      label: {
        ar: 'تاريخ الطلب',
        en: 'Requested on',
      },
      admin: {
        components: {
          Cell: '/components/admin/MakkahDateCell#MakkahDateCell',
        },
      },
    },
  ],
})
