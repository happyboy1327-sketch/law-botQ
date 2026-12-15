export default async function handler(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const oc = process.env.LAW_API_OC;
  if (!oc) {
    return res.status(500).json({
      error: 'Vercel 환경변수 LAW_API_OC가 설정되지 않았습니다.'
    });
  }

  const { operation, query, mst } = req.query || {};
  const params = new URLSearchParams({
    OC: oc,
    target: 'law',
    type: 'JSON'
  });

  if (operation === 'search') {
    if (!query) return res.status(400).json({ error: 'query 값이 필요합니다.' });
    params.set('display', '100');
    params.set('query', query);
  } else if (operation === 'service') {
    if (!mst) return res.status(400).json({ error: 'mst 값이 필요합니다.' });
    params.set('MST', mst);
  } else {
    return res.status(400).json({ error: 'operation은 search 또는 service여야 합니다.' });
  }

  const endpoint = operation === 'search' ? 'lawSearch.do' : 'lawService.do';
  try {
    const upstream = await fetch(`https://www.law.go.kr/DRF/${endpoint}?${params.toString()}`);
    const body = await upstream.text();
    if (!upstream.ok) {
      return res.status(upstream.status).json({
        error: '법제처 API 요청이 실패했습니다.',
        detail: body.slice(0, 1500)
      });
    }
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    return res.status(200).send(body);
  } catch (error) {
    return res.status(502).json({
      error: '법제처 API 서버에 연결하지 못했습니다.',
      detail: error.message
    });
  }
}
