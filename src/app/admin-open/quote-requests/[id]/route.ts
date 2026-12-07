import { adminOpenHeaders, adminOpenHtml, parseAdminOpenId } from '@/admin/adminOpenLink'

/**
 * P2-T10 §10 — `GET /admin-open/quote-requests/<id>`: the same-site page the sales e-mail links to.
 * It sends the browser on to the request's edit view, so the `SameSite=Strict` session cookie is
 * sent (see `src/admin/adminOpenLink.ts`). Public, no database read, no request data; an ID that is
 * not a positive integer of up to ten digits gets 404.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<Response> {
  const { id: rawId } = await params
  const id = parseAdminOpenId(rawId)
  if (id === null) {
    return new Response('Not found', {
      status: 404,
      headers: adminOpenHeaders('text/plain; charset=utf-8'),
    })
  }
  return new Response(adminOpenHtml(id), {
    status: 200,
    headers: adminOpenHeaders('text/html; charset=utf-8'),
  })
}
