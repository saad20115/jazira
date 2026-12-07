/**
 * P2-T10 §13 — the words around the quote-retention switch in site settings: how many requests
 * the next daily run would delete, and the question asked before the switch is turned on. A pure
 * module: the switch (a client component) imports it.
 */
export type RetentionLanguage = 'ar' | 'en'

const formatCount = (count: number): string => count.toLocaleString('en')

/** The line under the switch. `null`: the count could not be read. */
export function retentionSummary(count: number | null, language: RetentionLanguage): string {
  if (count === null) {
    return language === 'ar'
      ? 'تعذّر حساب عدد الطلبات الأقدم من 24 شهراً الآن.'
      : 'The number of requests older than 24 months could not be counted right now.'
  }
  if (count === 0) {
    return language === 'ar'
      ? 'لا توجد الآن طلبات أقدم من 24 شهراً، فلن يُحذف شيء في التشغيل اليومي القادم.'
      : 'No request is older than 24 months right now, so the next daily run deletes nothing.'
  }
  return language === 'ar'
    ? `عدد الطلبات الأقدم من 24 شهراً الآن: ${formatCount(count)}. إذا شُغّل هذا الخيار تُحذف نهائياً في التشغيل اليومي القادم.`
    : `${formatCount(count)} requests are older than 24 months right now. With this switch on, the next daily run deletes them for good.`
}

/** The question asked before the switch is turned on. */
export function retentionConfirmMessage(count: number | null, language: RetentionLanguage): string {
  const what =
    count === null
      ? language === 'ar'
        ? 'كل طلبات عروض الأسعار الأقدم من 24 شهراً (تعذّر حساب عددها الآن)'
        : 'every quote request older than 24 months (the number could not be counted right now)'
      : language === 'ar'
        ? `${formatCount(count)} من طلبات عروض الأسعار الأقدم من 24 شهراً`
        : `${formatCount(count)} quote requests older than 24 months`
  return language === 'ar'
    ? `سيحذف التشغيل اليومي القادم ${what}، ثم كل طلب يتجاوز 24 شهراً بعد ذلك. لا يمكن التراجع عن الحذف. هل تريد تشغيل الحذف التلقائي؟ (يبدأ بعد حفظ الإعدادات)`
    : `The next daily run will delete ${what}, and every request that passes 24 months after that. Deleted requests cannot be brought back. Turn on automatic deletion? (It starts once you save the settings.)`
}
