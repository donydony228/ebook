export default {
  fetch(request) {
    const { pathname } = new URL(request.url);
    if (pathname === '/api/health') {
      if (request.method !== 'GET') {
        return Response.json(
          { error: 'method_not_allowed' },
          { status: 405, headers: { Allow: 'GET' } },
        );
      }
      return Response.json({ ok: true });
    }
    return Response.json({ error: 'not_found' }, { status: 404 });
  },
} satisfies { fetch(request: Request): Response };
