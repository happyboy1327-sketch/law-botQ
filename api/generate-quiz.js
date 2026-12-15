export const config = { maxDuration: 60 };

const MODEL = process.env.GEMINI_MODEL || 'gemini-3.8-flash';

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const apiKey = process.env.GEMINI_API_KEY || process.env.VITE_Geminifuck;
  if (!apiKey) {
    return res.status(500).json({
      error: 'Vercel 서버 환경변수 GEMINI_API_KEY가 설정되지 않았습니다.'
    });
  }

  const { articlesContext, targetDateStr } = req.body || {};
  if (typeof articlesContext !== 'string' || !articlesContext.trim() ||
      typeof targetDateStr !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(targetDateStr)) {
    return res.status(400).json({ error: '퀴즈 생성에 필요한 법령 원문 또는 날짜가 올바르지 않습니다.' });
  }

  const systemPrompt = `당신은 대한민국 법령 전문 출제위원이자 검증관입니다.
반드시 제공된 [법제처 국가법령정보센터 실제 조문 원문]만을 근거로 객관식 4지선다 퀴즈 3문제를 생성하십시오.
중요 규칙:
1. 3문제는 반드시 제공된 서로 다른 3개의 법령에서 각각 1문제씩 출제해야 합니다.
2. 절대 외부 추측이나 조문에 없는 내용을 지어내지 마십시오.
3. 각 문제를 생성한 직후, 정답(answerIndex 0~3)과 해설이 제공된 조문 원문과 일치하는지 검토하여 verified와 verificationNote를 출력하십시오.
4. JSON 이외의 텍스트를 출력하지 마십시오.`;

  const userQuery = `기준 날짜: ${targetDateStr}
아래 제공된 서로 다른 3개 법령의 실제 조문 원문을 각각 1문제씩(총 3문제) 객관식 4지선다 퀴즈로 출제하고 검증 결과를 JSON으로 반환하세요.

${articlesContext}`;

  const responseSchema = {
    type: 'OBJECT',
    properties: {
      quizzes: {
        type: 'ARRAY',
        items: {
          type: 'OBJECT',
          properties: {
            questionNumber: { type: 'INTEGER' },
            lawName: { type: 'STRING' },
            article: { type: 'STRING' },
            question: { type: 'STRING' },
            options: { type: 'ARRAY', items: { type: 'STRING' } },
            answerIndex: { type: 'INTEGER' },
            explanation: { type: 'STRING' },
            verified: { type: 'BOOLEAN' },
            verificationNote: { type: 'STRING' }
          },
          required: ['questionNumber', 'lawName', 'article', 'question', 'options',
            'answerIndex', 'explanation', 'verified', 'verificationNote']
        }
      }
    },
    required: ['quizzes']
  };

  try {
    const upstream = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(MODEL)}:generateContent`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey
        },
        body: JSON.stringify({
          contents: [{ parts: [{ text: userQuery }] }],
          systemInstruction: { parts: [{ text: systemPrompt }] },
          generationConfig: {
            responseMimeType: 'application/json',
            responseSchema,
            temperature: 0.2,
            maxOutputTokens: 4096
          }
        })
      }
    );

    const result = await upstream.json().catch(() => ({}));
    if (!upstream.ok) {
      const message = result?.error?.message || `Gemini API HTTP ${upstream.status}`;
      return res.status(upstream.status).json({ error: message, providerCode: result?.error?.status });
    }

    const rawText = result?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!rawText) {
      return res.status(502).json({
        error: result?.promptFeedback?.blockReason
          ? `Gemini 요청이 차단되었습니다: ${result.promptFeedback.blockReason}`
          : 'Gemini API가 비어 있는 응답을 반환했습니다.'
      });
    }

    let parsed;
    try {
      parsed = JSON.parse(rawText);
    } catch (error) {
      return res.status(502).json({ error: `Gemini JSON 파싱 실패: ${error.message}` });
    }

    if (!Array.isArray(parsed.quizzes) || parsed.quizzes.length !== 3) {
      return res.status(502).json({
        error: `Gemini가 3문제를 반환하지 않았습니다. 수신: ${parsed.quizzes?.length || 0}개`
      });
    }

    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json(parsed);
  } catch (error) {
    return res.status(502).json({ error: `Gemini 서버 연결 실패: ${error.message}` });
  }
}
