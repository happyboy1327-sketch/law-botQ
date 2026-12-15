export default async function handler(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const { action, OC, target, type, display, query, MST } = req.query || {};
  if (!OC || !target || target !== 'law' || type !== 'JSON') {
    return res.status(400).json({ error: '필수 법제처 API 매개변수가 누락되었습니다.' });
  }

  const params = new URLSearchParams({ OC, target, type });
  let endpoint;

  if (action === 'search') {
    if (!query) return res.status(400).json({ error: '법령 검색어가 없습니다.' });
    endpoint = 'lawSearch.do';
    params.set('display', String(display || '100'));
    params.set('query', String(query));
  } else if (action === 'service') {
    if (!MST) return res.status(400).json({ error: '법령 일련번호(MST)가 없습니다.' });
    endpoint = 'lawService.do';
    params.set('MST', String(MST));
  } else {
    return res.status(400).json({ error: '지원하지 않는 법제처 API 작업입니다.' });
  }

  try {
    const upstream = await fetch(`https://www.law.go.kr/DRF/${endpoint}?${params.toString()}`, {
      headers: { Accept: 'application/json' }
    });
    const body = await upstream.text();
    if (!upstream.ok) {
      return res.status(upstream.status).json({
        error: `법제처 API 오류 (HTTP ${upstream.status})`,
        detail: body.slice(0, 1000)
      });
    }
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    return res.status(200).send(body);
  } catch (error) {
    return res.status(502).json({
      error: '법제처 API 서버 연결 실패',
      detail: error.message
    });
  }
}
