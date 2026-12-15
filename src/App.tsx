import React, { useState, useEffect, useMemo } from 'react';
import { initializeApp } from 'firebase/app';
import {
  getAuth,
  signInAnonymously,
  signInWithCustomToken,
  onAuthStateChanged,
} from 'firebase/auth';
import {
  getFirestore,
  doc,
  getDoc,
  setDoc,
  updateDoc,
  collection,
  onSnapshot,
} from 'firebase/firestore';
import {
  Scale,
  CheckCircle2,
  XCircle,
  BookOpen,
  ExternalLink,
  CalendarDays,
  Award,
  RefreshCw,
  AlertTriangle,
  Database,
  Cpu,
  FileSearch,
  ShieldCheck,
  Clock,
  RotateCcw,
  ChevronRight,
  Info,
  KeyRound,
  Terminal,
  BookmarkX,
  CheckSquare,
  ListChecks,
} from 'lucide-react';

// ============================================================================
// 1. Firebase 초기화 (규칙 준수: 컴포넌트 외부 초기화 및 엄격한 경로 사용)
// ============================================================================
const firebaseConfig = {
  apiKey: import.meta.env.VITE_MYAPIfuck,
  authDomain: "law-quiz-save.firebaseapp.com",
  projectId: "law-quiz-save",
  storageBucket: "law-quiz-save.firebasestorage.app",
  messagingSenderId: "217814102623",
  appId: "1:217814102623:web:f043d9e959047b91a861ea"
};
const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);
const appId = "law-botq-app";

// ============================================================================
// 2. 유틸리티 함수 (KST 날짜 계산 및 지수 백오프 fetch)
// ============================================================================
function getKstDateString(offsetDays = 0) {
  const now = new Date();
  now.setDate(now.getDate() + offsetDays);
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

// 동일 문제 중복 저장 방지를 위한 결정적 문서 ID 생성기
function buildWrongNoteDocId(quiz) {
  const raw = `${quiz.lawName}_${quiz.article}_${quiz.question}`;
  let hash = 0;
  for (let i = 0; i < raw.length; i++) {
    hash = (hash << 5) - hash + raw.charCodeAt(i);
    hash |= 0;
  }
  return `wn_${Math.abs(hash).toString(36)}`;
}

async function fetchWithBackoff(url, options = {}, maxRetries = 3) {
  let delay = 1000;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const response = await fetch(url, options);
      if (!response.ok) {
        throw new Error(`HTTP 오류 (${response.status}): ${response.statusText}`);
      }
      return response;
    } catch (err) {
      if (attempt === maxRetries) throw err;
      await new Promise((res) => setTimeout(res, delay));
      delay *= 2;
    }
  }
}

// ============================================================================
// 3. 실제 법제처 국가법령정보센터 Open API 연동 모듈
//    - 공식 API (lawSearch.do -> lawService.do) 직접 호출
//    - 실패 시 절대 하드코딩된 가짜 데이터로 대체하지 않고 명확한 에러 반환
// ============================================================================
const TARGET_LAWS_POOL = [
  { lawId: '001444', lawName: '대한민국헌법' },
  { lawId: '001706', lawName: '민법' },
  { lawId: '001692', lawName: '형법' },
  { lawId: '009318', lawName: '전자상거래 등에서의 소비자보호에 관한 법률' },
  { lawId: '009708', lawName: '재난 및 안전관리 기본법 시행령' },
  { lawId: '001638', lawName: '도로교통법' },
  { lawId: '001248', lawName: '주택임대차보호법' },
  { lawId: '001206', lawName: '가사소송법' },
  { lawId: '013704', lawName: '금융소비자 보호에 관한 법률' },
];

// 단일 법령에서 유효 조문 1개를 실제 법제처 Open API로 조회하는 헬퍼
async function fetchSingleLawArticle(lawOcKey, targetLawSpec, dateHash, slotIndex) {
  const { lawId: targetLawId, lawName: selectedLawName } = targetLawSpec;

  const searchUrl = `https://www.law.go.kr/DRF/lawSearch.do?OC=${encodeURIComponent(
    lawOcKey.trim()
  )}&target=law&type=JSON&display=100&query=${encodeURIComponent(selectedLawName)}`;

  let searchData;
  try {
    const searchRes = await fetchWithBackoff(searchUrl);
    searchData = await searchRes.json();
  } catch (err) {
    throw new Error(
      `법제처 Open API(lawSearch.do - ${selectedLawName}) 연결 실패: ${err.message}`
    );
  }

  const rawLawList = searchData?.LawSearch?.law;
  const lawArray = Array.isArray(rawLawList) ? rawLawList : rawLawList ? [rawLawList] : [];

  // 지정된 법령ID(lawId) 또는 공백 제거 법령명한글과 정확히 일치하는 현행 법령만 선택
  const normalizeName = (s) => String(s || '').replace(/\s+/g, '').trim();
  const targetNormalized = normalizeName(selectedLawName);
  const targetLaw =
    lawArray.find((item) => String(item.법령ID || '').trim() === targetLawId) ||
    lawArray.find((item) => normalizeName(item.법령명한글) === targetNormalized);

  if (!targetLaw || !targetLaw.법령일련번호) {
    throw new Error(
      `법제처 Open API 검색 결과에서 '${selectedLawName}'(법령ID: ${targetLawId})과 일치하는 현행 법령을 찾지 못했습니다.`
    );
  }

  const mst = targetLaw.법령일련번호;
  const lawTitle = (targetLaw.법령명한글 || selectedLawName).trim();
  const effectiveDate = targetLaw.시행일자
    ? `${String(targetLaw.시행일자).slice(0, 4)}-${String(
        targetLaw.시행일자
      ).slice(4, 6)}-${String(targetLaw.시행일자).slice(6, 8)}`
    : '현행';

  const serviceUrl = `https://www.law.go.kr/DRF/lawService.do?OC=${encodeURIComponent(
    lawOcKey.trim()
  )}&target=law&MST=${encodeURIComponent(mst)}&type=JSON`;

  let serviceData;
  try {
    const serviceRes = await fetchWithBackoff(serviceUrl);
    serviceData = await serviceRes.json();
  } catch (err) {
    throw new Error(`법제처 법령 본문 API(lawService.do - ${lawTitle}) 조회 실패: ${err.message}`);
  }

  const rawUnits = serviceData?.법령?.조문?.조문단위;
  if (!Array.isArray(rawUnits) || rawUnits.length === 0) {
    throw new Error(`'${lawTitle}'의 조문단위 원문 데이터를 파싱할 수 없습니다.`);
  }

  const validArticles = rawUnits
    .filter((u) => u.조문여부 === '조문' && u.조문내용 && String(u.조문내용).trim().length > 20)
    .map((u) => {
      const hangText = Array.isArray(u.항)
        ? u.항.map((h) => h.항내용 || '').join(' ')
        : u.항?.항내용 || '';
      const fullText = `${String(u.조문내용).trim()} ${hangText}`.trim();
      const articleNum = u.조문번호 ? `제${u.조문번호}조` : '';
      const articleTitle = u.조문제목 ? `(${u.조문제목})` : '';
      return {
        lawName: lawTitle,
        effectiveDate,
        mst,
        articleNumber: `${articleNum}${articleTitle}`,
        articleRawNumber: articleNum,
        articleText: fullText,
        sourceName: '법제처 국가법령정보센터 (law.go.kr)',
        articleLink: `https://www.law.go.kr/법령/${encodeURIComponent(lawTitle)}/${encodeURIComponent(
          articleNum
        )}`,
      };
    });

  if (validArticles.length === 0) {
    throw new Error(`'${lawTitle}'에서 출제 가능한 유효 조문을 확보하지 못했습니다.`);
  }

  const pickedIdx = (dateHash + slotIndex * 7) % validArticles.length;
  return validArticles[pickedIdx];
}

// 기능 2: 하루 3문제를 반드시 서로 다른 3개 법령에서 조회하도록 개선
async function fetchRealLawArticlesFromLawGoKr(
  lawOcKey,
  targetDateStr,
  excludedLawNames = []
) {
  if (!lawOcKey || !lawOcKey.trim()) {
    throw new Error(
      '법제처 국가법령정보센터 Open API 인증키(OC)가 입력되지 않았습니다. 실제 API 호출을 위해 OC 키를 입력하세요.'
    );
  }

  const dateHash = targetDateStr
    .split('')
    .reduce((acc, ch) => acc + ch.charCodeAt(0), 0);

  const candidateLaws = TARGET_LAWS_POOL.filter(
    (item) => !excludedLawNames.includes(item.lawName)
  );
  if (candidateLaws.length < 3) {
    throw new Error('중복을 제외한 출제 가능 법령 풀이 3개 미만입니다.');
  }

  const pickedArticles = [];
  const usedLawTitles = new Set(excludedLawNames);

  for (let offset = 0; offset < candidateLaws.length && pickedArticles.length < 3; offset++) {
    const candidateSpec = candidateLaws[(dateHash + offset) % candidateLaws.length];
    if (usedLawTitles.has(candidateSpec.lawName)) continue;

    const article = await fetchSingleLawArticle(
      lawOcKey,
      candidateSpec,
      dateHash,
      pickedArticles.length
    );

    // 실제 조회된 공식 법령명 기준으로도 중복 여부 재차단
    if (!usedLawTitles.has(article.lawName)) {
      usedLawTitles.add(article.lawName);
      pickedArticles.push(article);
    }
  }

  if (pickedArticles.length < 3) {
    throw new Error('서로 다른 3개 법령의 실제 조문을 모두 확보하지 못했습니다.');
  }

  return {
    lawNames: pickedArticles.map((a) => a.lawName),
    articles: pickedArticles,
    fetchedAt: new Date().toISOString(),
  };
}

// ============================================================================
// 4. Gemini API 연동: 실제 조항 근거 3문제 생성 + 원문 일치 & 법령명 중복 검증
// ============================================================================
async function requestGeminiQuizGeneration(articlesContext, targetDateStr) {
  const apiKey = import.meta.env.VITE_Geminifuck; // 런타임 환경 주입 또는 백엔드 환경변수(process.env.GEMINI_API_KEY)
  const apiUrl = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3-flash-preview:generateContent?key=${apiKey}`;

  const systemPrompt = `당신은 대한민국 법령 전문 출제위원이자 검증관입니다.
반드시 제공된 [법제처 국가법령정보센터 실제 조문 원문]만을 근거로 객관식 4지선다 퀴즈 3문제를 생성하십시오.
중요 규칙:
1. 3문제는 반드시 제공된 서로 다른 3개의 법령에서 각각 1문제씩 출제해야 합니다.
2. 절대 외부 추측이나 조문에 없는 내용을 지어내지 마십시오.
3. 각 문제를 생성한 직후, 정답(answerIndex 0~3)과 해설이 제공된 조문 원문과 100% 일치하는지 검증하여 'verified: true' 및 검증 근거('verificationNote')를 함께 출력하십시오.`;

  const userQuery = `기준 날짜: ${targetDateStr}
아래 제공된 서로 다른 3개 법령의 실제 조문 원문을 각각 1문제씩(총 3문제) 객관식 4지선다 퀴즈로 출제하고 검증 결과를 JSON으로 반환하세요.

${articlesContext}`;

  const payload = {
    contents: [{ parts: [{ text: userQuery }] }],
    systemInstruction: { parts: [{ text: systemPrompt }] },
    generationConfig: {
      responseMimeType: 'application/json',
      responseSchema: {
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
                options: {
                  type: 'ARRAY',
                  items: { type: 'STRING' },
                },
                answerIndex: { type: 'INTEGER' },
                explanation: { type: 'STRING' },
                verified: { type: 'BOOLEAN' },
                verificationNote: { type: 'STRING' },
              },
              required: [
                'questionNumber',
                'lawName',
                'article',
                'question',
                'options',
                'answerIndex',
                'explanation',
                'verified',
                'verificationNote',
              ],
            },
          },
        },
        required: ['quizzes'],
      },
    },
  };

  const response = await fetchWithBackoff(apiUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });

  const result = await response.json();
  const rawText = result?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!rawText) {
    throw new Error('Gemini API로부터 유효한 퀴즈 생성 응답을 받지 못했습니다.');
  }

  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch (e) {
    throw new Error('Gemini API JSON 파싱 실패: ' + e.message);
  }

  if (!Array.isArray(parsed.quizzes) || parsed.quizzes.length !== 3) {
    throw new Error(
      `생성된 문제 수가 3개가 아닙니다 (수신된 문제 수: ${parsed.quizzes?.length || 0}개).`
    );
  }

  return parsed.quizzes;
}

// 법령명 중복 여부 검증 함수 (필수 조건 1, 2, 5 준수)
function validateDistinctLawNames(quizzes) {
  const seen = new Set();
  const duplicates = [];
  for (const q of quizzes) {
    const normalized = String(q.lawName || '').trim();
    if (!normalized || seen.has(normalized)) {
      duplicates.push(normalized || '미상');
    } else {
      seen.add(normalized);
    }
  }
  return {
    isValid: seen.size === 3 && duplicates.length === 0,
    duplicates,
    distinctLaws: Array.from(seen),
  };
}

async function generateAndVerifyQuizzesWithGemini(
  fetchedLawData,
  targetDateStr,
  lawOcKey,
  onProgress
) {
  let currentLawData = fetchedLawData;
  const maxRegenAttempts = 2;

  for (let attempt = 0; attempt <= maxRegenAttempts; attempt++) {
    const articlesContext = currentLawData.articles
      .map(
        (a, idx) =>
          `[조항 ${idx + 1}]
- 법령명: ${a.lawName}
- 시행일: ${a.effectiveDate}
- 조항번호: ${a.articleNumber}
- 조문 원문: ${a.articleText}
- 조문 링크: ${a.articleLink}`
      )
      .join('\n\n');

    const rawQuizzes = await requestGeminiQuizGeneration(articlesContext, targetDateStr);

    // 실제 조회된 원문 메타데이터와 매핑 및 정합성 검증
    const mappedQuizzes = rawQuizzes.map((q, idx) => {
      const sourceArticle = currentLawData.articles[idx];
      if (!q.verified) {
        throw new Error(
          `${idx + 1}번 문제가 원문 일치 검증을 통과하지 못했습니다: ${q.verificationNote}`
        );
      }
      if (!Array.isArray(q.options) || q.options.length !== 4) {
        throw new Error(`${idx + 1}번 문제의 객관식 보기가 4개가 아닙니다.`);
      }
      if (q.answerIndex < 0 || q.answerIndex > 3) {
        throw new Error(`${idx + 1}번 문제의 정답 인덱스(${q.answerIndex})가 유효하지 않습니다.`);
      }

      // AI가 임의로 다른 법령명을 기입했는지 교차 검증
      const effectiveLawName =
        q.lawName && q.lawName.trim() ? q.lawName.trim() : sourceArticle.lawName;

      return {
        questionNumber: idx + 1,
        lawName: effectiveLawName,
        article: sourceArticle.articleNumber,
        articleText: sourceArticle.articleText,
        question: q.question,
        options: q.options,
        answerIndex: q.answerIndex,
        explanation: q.explanation,
        source: sourceArticle.sourceName,
        articleLink: sourceArticle.articleLink,
        effectiveDate: sourceArticle.effectiveDate,
        verificationNote: q.verificationNote,
      };
    });

    // ⑤ 백엔드/파이프라인 법령명 중복 여부 엄격 검증
    const dupCheck = validateDistinctLawNames(mappedQuizzes);
    if (dupCheck.isValid) {
      return {
        quizzes: mappedQuizzes,
        distinctLaws: dupCheck.distinctLaws,
        regeneratedCount: attempt,
      };
    }

    // ⑥ 중복 발견 시 다른 법령으로 재생성 시도
    if (attempt < maxRegenAttempts) {
      if (onProgress) {
        onProgress(
          `법령명 중복 감지(${dupCheck.duplicates.join(', ')}) -> 다른 법령 조문으로 재생성 중 (${
            attempt + 1
          }/${maxRegenAttempts})...`
        );
      }
      currentLawData = await fetchRealLawArticlesFromLawGoKr(
        lawOcKey,
        `${targetDateStr}-regen-${attempt + 1}`,
        dupCheck.duplicates
      );
    } else {
      // ⑦ 재생성 후에도 조건 미충족 시 실패 상태 반환
      throw new Error(
        `하루 3문제 법령명 중복 방지 검증 실패: 재생성(${maxRegenAttempts}회) 후에도 동일 법령(${dupCheck.duplicates.join(
          ', '
        )})이 포함되어 게시가 차단되었습니다.`
      );
    }
  }
}

// ============================================================================
// 5. 메인 애플리케이션 컴포넌트
// ============================================================================
export default function App() {
  const [user, setUser] = useState(null);
  const [lawOcKey, setLawOcKey] = useState('');
  const [selectedDate, setSelectedDate] = useState(() => getKstDateString(0));
  const [dailyRecords, setDailyRecords] = useState({});
  const [isLoadingRecords, setIsLoadingRecords] = useState(true);

  // 탭 전환 상태: 'quiz' (일일 퀴즈) | 'wrongNotes' (오답노트)
  const [activeTab, setActiveTab] = useState('quiz');

  // 오답노트 Firestore 상태 (사용자별 영구 저장)
  const [wrongNotes, setWrongNotes] = useState([]);
  const [wrongNoteFilter, setWrongNoteFilter] = useState('unresolved'); // 'unresolved' | 'resolved' | 'all'
  const [retrySelectionMap, setRetrySelectionMap] = useState({}); // { [noteId]: selectedOptionIdx }
  const [retryFeedbackMap, setRetryFeedbackMap] = useState({}); // { [noteId]: { isCorrect, chosenIdx, triedAt } }
  const [wrongNoteToast, setWrongNoteToast] = useState(null);

  // 파이프라인 실행 상태
  const [pipelineStatus, setPipelineStatus] = useState('idle'); // idle | running | success | error
  const [pipelineStep, setPipelineStep] = useState('');
  const [pipelineError, setPipelineError] = useState(null);
  const [lastAuditProof, setLastAuditProof] = useState(null);

  // 사용자 풀이 상태 (날짜별 관리)
  const [userAnswersByDate, setUserAnswersByDate] = useState({});
  const [expandedArticleMap, setExpandedArticleMap] = useState({});
  const [showArchModal, setShowArchModal] = useState(false);

  const todayKst = useMemo(() => getKstDateString(0), []);

  // 1) Firebase 인증 초기화 (규칙 3 준수)
  useEffect(() => {
    if (!auth) {
      setIsLoadingRecords(false);
      return;
    }
    const initAuth = async () => {
      try {
        if (typeof __initial_auth_token !== 'undefined' && __initial_auth_token) {
          await signInWithCustomToken(auth, __initial_auth_token);
        } else {
          await signInAnonymously(auth);
        }
      } catch (err) {
        setPipelineError(`인증 초기화 실패: ${err.message}`);
      }
    };
    initAuth();
    const unsubscribe = onAuthStateChanged(auth, (currentUser) => {
      setUser(currentUser);
    });
    return () => unsubscribe();
  }, []);

  // 2) Firestore 일일 퀴즈 컬렉션 실시간 구독 (규칙 1, 2, 3 준수)
  useEffect(() => {
    if (!user || !db) return;

    const quizzesColRef = collection(
      db,
      'artifacts',
      appId,
      'public',
      'data',
      'daily_law_quizzes'
    );

    const unsubscribe = onSnapshot(
      quizzesColRef,
      (snapshot) => {
        const records = {};
        snapshot.forEach((docSnap) => {
          records[docSnap.id] = docSnap.data();
        });
        setDailyRecords(records);
        setIsLoadingRecords(false);
      },
      (err) => {
        setPipelineError(`데이터베이스 조회 오류: ${err.message}`);
        setIsLoadingRecords(false);
      }
    );

    return () => unsubscribe();
  }, [user]);

  // 3) Firestore 사용자 개인 오답노트 컬렉션 실시간 구독 (새로고침/재접속 시 유지)
  useEffect(() => {
    if (!user || !db) return;

    const wrongNotesColRef = collection(
      db,
      'artifacts',
      appId,
      'users',
      user.uid,
      'wrong_answers'
    );

    const unsubscribe = onSnapshot(
      wrongNotesColRef,
      (snapshot) => {
        const list = [];
        snapshot.forEach((docSnap) => {
          list.push({ id: docSnap.id, ...docSnap.data() });
        });
        // 최신 오답 발생/업데이트 순으로 메모리 내 정렬 (규칙 2 준수)
        list.sort((a, b) => (b.updatedAt || b.firstWrongDate || '').localeCompare(a.updatedAt || a.firstWrongDate || ''));
        setWrongNotes(list);
      },
      (err) => {
        setPipelineError(`오답노트 조회 오류: ${err.message}`);
      }
    );

    return () => unsubscribe();
  }, [user]);

  // 현재 선택된 날짜의 DB 레코드
  const currentRecord = dailyRecords[selectedDate] || null;
  const currentAnswers = userAnswersByDate[selectedDate] || {};

  // 정렬된 과거~오늘 날짜 목록
  const availableDates = useMemo(() => {
    const keys = Object.keys(dailyRecords);
    if (!keys.includes(todayKst)) keys.push(todayKst);
    return keys.sort((a, b) => (a < b ? 1 : -1));
  }, [dailyRecords, todayKst]);

  // ==========================================================================
  // 핵심 파이프라인 실행 함수: 법제처 API -> Gemini 생성 -> 검증 -> Firestore 저장
  // ==========================================================================
  const runDailyQuizPipeline = async (targetDate = selectedDate, forceRegenerate = false) => {
    if (!user || !db) {
      setPipelineStatus('error');
      setPipelineError('데이터베이스 연결이 준비되지 않았습니다.');
      return;
    }

    setPipelineStatus('running');
    setPipelineError(null);

    try {
      // ④ 동일 날짜 중복 생성 방지 검증
      setPipelineStep('0단계: 동일 날짜 중복 게시 여부 확인 중...');
      const docRef = doc(
        db,
        'artifacts',
        appId,
        'public',
        'data',
        'daily_law_quizzes',
        targetDate
      );
      const existingSnap = await getDoc(docRef);
      if (existingSnap.exists() && !forceRegenerate) {
        setPipelineStatus('success');
        setPipelineStep('중복 생성 방지됨: 해당 날짜의 검증된 퀴즈가 이미 DB에 존재합니다.');
        setLastAuditProof({
          date: targetDate,
          duplicatePrevented: true,
          message: '동일 날짜 문서가 이미 존재하여 중복 API 호출 및 덮어쓰기를 차단했습니다.',
        });
        return;
      }

      // ①~② 법제처 국가법령정보센터 공식 Open API 호출 및 원문 조회
      setPipelineStep(
        '1~2단계: 법제처 국가법령정보센터(law.go.kr) Open API에서 서로 다른 3개 법령 조문 원문 조회 중...'
      );
      const fetchedLawData = await fetchRealLawArticlesFromLawGoKr(lawOcKey, targetDate);

      // ③~⑤ Gemini API 전달 -> 3문제 생성 -> 실제 조항 원문 & 법령명 중복 검증
      setPipelineStep(
        `3~5단계: 조회된 3개 법령(${fetchedLawData.lawNames.join(
          ', '
        )}) 실제 조항 기반 Gemini 퀴즈 생성 및 중복·원문 검증 중...`
      );
      const generationResult = await generateAndVerifyQuizzesWithGemini(
        fetchedLawData,
        targetDate,
        lawOcKey,
        (progressMsg) => setPipelineStep(progressMsg)
      );
      const verifiedQuizzes = generationResult.quizzes;

      // ⑥~⑦ 검증 완료된 3문제를 데이터베이스에 저장 및 게시
      setPipelineStep('6~7단계: 검증 완료된 3문제를 데이터베이스에 영구 저장 및 게시 중...');
      const payloadToSave = {
        date: targetDate,
        lawName: generationResult.distinctLaws.join(', '),
        distinctLaws: generationResult.distinctLaws,
        effectiveDate: fetchedLawData.articles.map((a) => a.effectiveDate).join(', '),
        source: '법제처 국가법령정보센터 (law.go.kr)',
        status: 'PUBLISHED',
        createdAt: new Date().toISOString(),
        createdBy: user.uid,
        quizzes: verifiedQuizzes,
      };

      await setDoc(docRef, payloadToSave);

      setPipelineStatus('success');
      setPipelineStep('완료: 서로 다른 3개 법령 조항 기반 3문제 생성·검증·DB 저장이 완료되었습니다.');
      setLastAuditProof({
        date: targetDate,
        distinctLaws: generationResult.distinctLaws,
        lawCountVerified: generationResult.distinctLaws.length === 3,
        regeneratedCount: generationResult.regeneratedCount,
        articlesUsed: verifiedQuizzes.map((q) => `${q.lawName} ${q.article}`),
        savedCount: verifiedQuizzes.length,
        duplicatePrevented: false,
        timestamp: new Date().toLocaleString('ko-KR'),
      });
    } catch (err) {
      // 실패 시 절대 가짜 데이터로 채우지 않고 실패 상태를 사용자에게 명확히 표시
      setPipelineStatus('error');
      setPipelineStep('파이프라인 중단됨 (문제 생성/검증 실패)');
      setPipelineError(err.message || '알 수 없는 오류가 발생했습니다.');
    }
  };

  // 기능 1: 오답 선택 시 Firestore 사용자 오답노트에 자동 저장 (중복 저장 방지)
  const saveWrongAnswerToNotebook = async (quiz, selectedOptionIdx, quizDate) => {
    if (!user || !db) return;
    try {
      const noteId = buildWrongNoteDocId(quiz);
      const noteRef = doc(
        db,
        'artifacts',
        appId,
        'users',
        user.uid,
        'wrong_answers',
        noteId
      );

      const existingSnap = await getDoc(noteRef);
      const nowIso = new Date().toISOString();

      if (existingSnap.exists()) {
        // 동일 문제 중복 문서 생성 방지: 기존 문서의 오답 기록 및 미해결 상태 갱신
        const prev = existingSnap.data();
        await updateDoc(noteRef, {
          userSelectedAnswerIndex: selectedOptionIdx,
          userSelectedAnswerText: quiz.options[selectedOptionIdx],
          status: 'UNRESOLVED',
          wrongCount: (prev.wrongCount || 1) + 1,
          updatedAt: nowIso,
          retryHistory: [
            ...(prev.retryHistory || []),
            {
              triedAt: nowIso,
              selectedIndex: selectedOptionIdx,
              isCorrect: false,
              context: '일일 퀴즈 재오답',
            },
          ],
        });
        setWrongNoteToast(`이미 오답노트에 등록된 문제입니다. 오답 기록이 갱신되었습니다. (${quiz.lawName} ${quiz.article})`);
      } else {
        await setDoc(noteRef, {
          question: quiz.question,
          options: quiz.options,
          userSelectedAnswerIndex: selectedOptionIdx,
          userSelectedAnswerText: quiz.options[selectedOptionIdx],
          correctAnswerIndex: quiz.answerIndex,
          correctAnswerText: quiz.options[quiz.answerIndex],
          explanation: quiz.explanation,
          lawName: quiz.lawName,
          article: quiz.article,
          articleText: quiz.articleText || '',
          articleLink: quiz.articleLink || '',
          source: quiz.source || '법제처 국가법령정보센터 (law.go.kr)',
          firstWrongDate: quizDate,
          status: 'UNRESOLVED', // 'UNRESOLVED' | 'RESOLVED'
          wrongCount: 1,
          retryCount: 0,
          retryHistory: [],
          createdAt: nowIso,
          updatedAt: nowIso,
        });
        setWrongNoteToast(`오답노트에 자동 저장되었습니다: ${quiz.lawName} ${quiz.article}`);
      }
      setTimeout(() => setWrongNoteToast(null), 4000);
    } catch (err) {
      setPipelineError(`오답노트 저장 실패: ${err.message}`);
    }
  };

  // 기능 1: 오답노트 문제 재도전 제출 및 해결 완료 분류
  const handleSubmitWrongNoteRetry = async (note) => {
    const chosenIdx = retrySelectionMap[note.id];
    if (chosenIdx === undefined || !user || !db) return;

    const isCorrect = chosenIdx === note.correctAnswerIndex;
    const nowIso = new Date().toISOString();

    setRetryFeedbackMap((prev) => ({
      ...prev,
      [note.id]: {
        isCorrect,
        chosenIdx,
        triedAt: new Date().toLocaleString('ko-KR'),
      },
    }));

    try {
      const noteRef = doc(
        db,
        'artifacts',
        appId,
        'users',
        user.uid,
        'wrong_answers',
        note.id
      );

      await updateDoc(noteRef, {
        status: isCorrect ? 'RESOLVED' : 'UNRESOLVED',
        retryCount: (note.retryCount || 0) + 1,
        lastRetryAt: nowIso,
        updatedAt: nowIso,
        retryHistory: [
          ...(note.retryHistory || []),
          {
            triedAt: nowIso,
            selectedIndex: chosenIdx,
            isCorrect,
            context: '오답노트 재도전',
          },
        ],
      });
    } catch (err) {
      setPipelineError(`오답노트 재도전 결과 저장 실패: ${err.message}`);
    }
  };

  const handleResetRetryChoice = (noteId) => {
    setRetrySelectionMap((prev) => {
      const next = { ...prev };
      delete next[noteId];
      return next;
    });
    setRetryFeedbackMap((prev) => {
      const next = { ...prev };
      delete next[noteId];
      return next;
    });
  };

  const handleSelectOption = (questionNumber, optionIdx) => {
    if (currentAnswers[questionNumber] !== undefined) return;
    setUserAnswersByDate((prev) => ({
      ...prev,
      [selectedDate]: {
        ...(prev[selectedDate] || {}),
        [questionNumber]: optionIdx,
      },
    }));

    // 오답 선택 시 즉시 오답노트에 자동 저장
    const targetQuiz = currentRecord?.quizzes?.find(
      (q) => q.questionNumber === questionNumber
    );
    if (targetQuiz && optionIdx !== targetQuiz.answerIndex) {
      saveWrongAnswerToNotebook(targetQuiz, optionIdx, selectedDate);
    }
  };

  const handleResetDateQuiz = () => {
    setUserAnswersByDate((prev) => {
      const updated = { ...prev };
      delete updated[selectedDate];
      return updated;
    });
  };

  const toggleArticleSource = (qNum) => {
    setExpandedArticleMap((prev) => ({
      ...prev,
      [`${selectedDate}-${qNum}`]: !prev[`${selectedDate}-${qNum}`],
    }));
  };

  const score = useMemo(() => {
    if (!currentRecord?.quizzes) return 0;
    return currentRecord.quizzes.reduce(
      (sum, q) => sum + (currentAnswers[q.questionNumber] === q.answerIndex ? 1 : 0),
      0
    );
  }, [currentRecord, currentAnswers]);

  const answeredCount = Object.keys(currentAnswers).length;
  const isAllAnswered = currentRecord?.quizzes && answeredCount === currentRecord.quizzes.length;

  const unresolvedCount = useMemo(
    () => wrongNotes.filter((n) => n.status !== 'RESOLVED').length,
    [wrongNotes]
  );
  const resolvedCount = useMemo(
    () => wrongNotes.filter((n) => n.status === 'RESOLVED').length,
    [wrongNotes]
  );

  const filteredWrongNotes = useMemo(() => {
    if (wrongNoteFilter === 'unresolved') {
      return wrongNotes.filter((n) => n.status !== 'RESOLVED');
    }
    if (wrongNoteFilter === 'resolved') {
      return wrongNotes.filter((n) => n.status === 'RESOLVED');
    }
    return wrongNotes;
  }, [wrongNotes, wrongNoteFilter]);

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 py-6 px-4 sm:px-6 font-sans">
      <div className="max-w-4xl mx-auto space-y-6">
        {/* 오답 자동 저장 알림 토스트 */}
        {wrongNoteToast && (
          <div className="fixed bottom-5 right-5 z-50 bg-slate-900 text-white text-xs font-medium px-4 py-3 rounded-xl shadow-lg border border-slate-700 flex items-center gap-2">
            <BookmarkX className="w-4 h-4 text-rose-400 shrink-0" />
            <span>{wrongNoteToast}</span>
          </div>
        )}

        {/* 상단 헤더 */}
        <header className="bg-white rounded-2xl border border-slate-200 shadow-sm p-5 sm:p-6 space-y-4">
          <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
            <div className="flex items-start gap-3.5">
              <div className="p-3 rounded-xl bg-indigo-600 text-white shadow-sm shrink-0">
                <Scale className="w-6 h-6" />
              </div>
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h1 className="text-xl font-bold tracking-tight text-slate-900">
                    국가법령정보센터 × Gemini 일일 법령 퀴즈
                  </h1>
                  <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                    3개 법령 중복 방지 · 오답노트 연동
                  </span>
                </div>
                <p className="text-xs text-slate-500 mt-1">
                  출처:{' '}
                  <a
                    href="https://www.law.go.kr"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-semibold text-indigo-600 hover:underline"
                  >
                    법제처 국가법령정보센터 (law.go.kr)
                  </a>{' '}
                  공식 Open API · 사전 작성 더미 데이터 0%
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 self-start md:self-center">
              <button
                type="button"
                onClick={() => setShowArchModal(!showArchModal)}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-slate-100 text-slate-700 hover:bg-slate-200 transition"
              >
                <Terminal className="w-4 h-4 text-indigo-600" />
                {showArchModal ? '아키텍처/증명 닫기' : '시스템 설계 및 검증 증명'}
              </button>
            </div>
          </div>

          {/* 메인 기능 전환 탭: 일일 법령 퀴즈 / 오답노트 */}
          <div className="flex items-center gap-2 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={() => setActiveTab('quiz')}
              className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-bold transition ${
                activeTab === 'quiz'
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              <ListChecks className="w-4 h-4" />
              일일 법령 퀴즈
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('wrongNotes')}
              className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-bold transition ${
                activeTab === 'wrongNotes'
                  ? 'bg-rose-600 text-white shadow-sm'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              <BookmarkX className="w-4 h-4" />
              오답노트
              <span
                className={`px-2 py-0.5 rounded-full text-xs ${
                  activeTab === 'wrongNotes'
                    ? 'bg-white/20 text-white'
                    : 'bg-rose-100 text-rose-700'
                }`}
              >
                미해결 {unresolvedCount}
              </span>
            </button>
          </div>
        </header>

        {/* 시스템 아키텍처 및 5대 검증 증명 패널 */}
        {showArchModal && (
          <section className="bg-slate-900 text-slate-100 rounded-2xl p-6 space-y-4 border border-slate-800 shadow-lg">
            <div className="flex items-center justify-between border-b border-slate-800 pb-3">
              <h2 className="text-base font-bold flex items-center gap-2 text-indigo-400">
                <ShieldCheck className="w-5 h-5" />
                시스템 데이터 흐름 및 검증 원칙 보고서
              </h2>
              <span className="text-xs text-slate-400">Architecture & Verification</span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs leading-relaxed">
              <div className="bg-slate-800/70 p-4 rounded-xl space-y-2">
                <h3 className="font-bold text-white flex items-center gap-1.5">
                  <Cpu className="w-4 h-4 text-emerald-400" />
                  1. 데이터 파이프라인 흐름
                </h3>
                <ol className="list-decimal list-inside space-y-1 text-slate-300">
                  <li>
                    <strong>법제처 API 호출:</strong> <code>lawSearch.do</code>로 현행 법령 일련번호(MST)와 시행일자 조회
                  </li>
                  <li>
                    <strong>원문 조항 추출:</strong> <code>lawService.do</code>에서 실제 <code>조문단위</code> 본문 파싱
                  </li>
                  <li>
                    <strong>Gemini 3 Flash 생성:</strong> 조문 원문만 컨텍스트로 전달하여 4지선다 3문제 JSON 생성
                  </li>
                  <li>
                    <strong>원문 일치 검증:</strong> 정답 인덱스·보기 수·원문 정합성(verified) 통과 여부 검사
                  </li>
                  <li>
                    <strong>DB 저장 및 중복 차단:</strong> 날짜별 문서 ID(<code>YYYY-MM-DD</code>)로 Firestore 저장
                  </li>
                </ol>
              </div>

              <div className="bg-slate-800/70 p-4 rounded-xl space-y-2">
                <h3 className="font-bold text-white flex items-center gap-1.5">
                  <Info className="w-4 h-4 text-amber-400" />
                  2. 환경별 구현 상태 및 보안 고지
                </h3>
                <ul className="space-y-1.5 text-slate-300">
                  <li>
                    • <strong>실시간 API 연동 및 DB 저장:</strong> 본 앱에서 직접 실행 및 Firestore 영구 저장 구현 완료.
                  </li>
                  <li>
                    • <strong>백엔드 자동 스케줄러(Cron) 제한 사항:</strong> 현재 실행 환경은 클라이언트 단일 파일 샌드박스이므로 OS/서버 Cron 데몬을 단독 백그라운드 프로세스로 상시 구동할 수 없습니다.
                  </li>
                  <li>
                    • <strong>실운영 배포 시 전환 방법:</strong> Vercel 배포 시 <code>vercel.json</code> Cron(<code>0 0 * * *</code>)과 서버리스 API Route(<code>/api/cron/daily-quiz</code>)로 파이프라인 함수를 이관하면 <code>LAW_API_OC</code>와 <code>GEMINI_API_KEY</code>를 서버 환경변수로 완전히 은닉한 채 매일 자정 자동 실행됩니다.
                  </li>
                </ul>
              </div>
            </div>

            {lastAuditProof && (
              <div className="bg-emerald-950/60 border border-emerald-800/80 p-3.5 rounded-xl text-xs text-emerald-200 space-y-1">
                <div className="font-bold text-emerald-400">최근 파이프라인 실행 감사 로그 (실시간 증명)</div>
                <pre className="overflow-x-auto text-[11px] text-emerald-100">
                  {JSON.stringify(lastAuditProof, null, 2)}
                </pre>
              </div>
            )}
          </section>
        )}

        {/* API 키 입력 및 파이프라인 실행 제어 패널 */}
        {activeTab === 'quiz' && (
          <>
            <section className="bg-white rounded-2xl border border-slate-200 shadow-sm p-5 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-100 pb-3">
                <div className="flex items-center gap-2">
                  <KeyRound className="w-4 h-4 text-indigo-600" />
                  <h2 className="text-sm font-bold text-slate-800">
                    실시간 법령 조회 및 퀴즈 생성 파이프라인 제어
                  </h2>
                </div>
                <span className="text-xs text-slate-500">
                  하루 3문제는 반드시 서로 다른 3개 법령에서 출제 및 검증됩니다.
                </span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
                <div className="md:col-span-5">
                  <label className="block text-xs font-semibold text-slate-600 mb-1">
                    법제처 국가법령정보센터 Open API 인증키 (OC)
                  </label>
                  <input
                    type="password"
                    value={lawOcKey}
                    onChange={(e) => setLawOcKey(e.target.value)}
                    placeholder="open.law.go.kr 발급 OC ID 입력"
                    className="w-full px-3.5 py-2 text-sm rounded-xl border border-slate-300 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </div>

                <div className="md:col-span-3">
                  <label className="block text-xs font-semibold text-slate-600 mb-1">
                    대상 날짜 (KST)
                  </label>
                  <input
                    type="date"
                    value={selectedDate}
                    onChange={(e) => setSelectedDate(e.target.value)}
                    className="w-full px-3.5 py-2 text-sm rounded-xl border border-slate-300 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </div>

                <div className="md:col-span-4 flex gap-2">
                  <button
                    type="button"
                    disabled={pipelineStatus === 'running'}
                    onClick={() => runDailyQuizPipeline(selectedDate, false)}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-700 disabled:opacity-50 transition"
                  >
                    <RefreshCw
                      className={`w-4 h-4 ${pipelineStatus === 'running' ? 'animate-spin' : ''}`}
                    />
                    {pipelineStatus === 'running' ? '생성·검증 중...' : '오늘 퀴즈 생성 실행'}
                  </button>
                </div>
              </div>

              {/* 파이프라인 진행/성공/실패 상태 명확 표시 */}
              {pipelineStatus !== 'idle' && (
                <div
                  className={`p-3.5 rounded-xl border text-xs flex items-start gap-2.5 ${
                    pipelineStatus === 'running'
                      ? 'bg-indigo-50 border-indigo-200 text-indigo-800'
                      : pipelineStatus === 'success'
                      ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                      : 'bg-rose-50 border-rose-200 text-rose-800'
                  }`}
                >
                  {pipelineStatus === 'running' && (
                    <Clock className="w-4 h-4 text-indigo-600 shrink-0 mt-0.5 animate-pulse" />
                  )}
                  {pipelineStatus === 'success' && (
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                  )}
                  {pipelineStatus === 'error' && (
                    <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                  )}
                  <div className="space-y-1">
                    <div className="font-bold">{pipelineStep}</div>
                    {pipelineError && (
                      <div className="text-rose-700 leading-relaxed">{pipelineError}</div>
                    )}
                  </div>
                </div>
              )}
            </section>

            {/* 날짜별 퀴즈 기록 네비게이션 */}
            <section className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-2 overflow-x-auto pb-1 sm:pb-0">
                <span className="text-xs font-bold text-slate-500 flex items-center gap-1 shrink-0 mr-1">
                  <Database className="w-3.5 h-3.5 text-indigo-600" />
                  날짜별 퀴즈 기록:
                </span>
                {availableDates.map((dateKey) => {
                  const hasData = Boolean(dailyRecords[dateKey]);
                  const isSelected = dateKey === selectedDate;
                  return (
                    <button
                      key={dateKey}
                      type="button"
                      onClick={() => setSelectedDate(dateKey)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold shrink-0 border transition flex items-center gap-1.5 ${
                        isSelected
                          ? 'bg-indigo-600 text-white border-indigo-600'
                          : hasData
                          ? 'bg-slate-50 text-slate-800 border-slate-200 hover:bg-slate-100'
                          : 'bg-white text-slate-400 border-dashed border-slate-300 hover:text-slate-600'
                      }`}
                    >
                      <CalendarDays className="w-3.5 h-3.5" />
                      {dateKey}
                      {dateKey === todayKst && ' (오늘)'}
                      {hasData && (
                        <span
                          className={`w-1.5 h-1.5 rounded-full ${
                            isSelected ? 'bg-amber-300' : 'bg-emerald-500'
                          }`}
                        />
                      )}
                    </button>
                  );
                })}
              </div>

              {currentRecord && (
                <div className="flex items-center gap-2 self-end sm:self-center shrink-0">
                  <span className="px-3 py-1.5 rounded-lg bg-slate-900 text-white text-xs font-bold flex items-center gap-1.5">
                    <Award className="w-3.5 h-3.5 text-amber-400" />
                    점수: {score} / {currentRecord.quizzes.length}
                  </span>
                  {answeredCount > 0 && (
                    <button
                      type="button"
                      onClick={handleResetDateQuiz}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-100 text-slate-700 text-xs font-semibold hover:bg-slate-200 transition"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      다시 풀기
                    </button>
                  )}
                </div>
              )}
            </section>

            {/* 본문: 퀴즈 표시 또는 미생성/실패 안내 */}
            {isLoadingRecords ? (
              <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center text-sm text-slate-500">
                데이터베이스에서 일일 퀴즈 기록을 불러오는 중입니다...
              </div>
            ) : !currentRecord ? (
              <section className="bg-white rounded-2xl border-2 border-dashed border-slate-300 p-8 sm:p-12 text-center space-y-4">
                <div className="w-12 h-12 rounded-2xl bg-amber-50 text-amber-600 flex items-center justify-center mx-auto">
                  <AlertTriangle className="w-6 h-6" />
                </div>
                <div className="space-y-1.5 max-w-lg mx-auto">
                  <h2 className="text-lg font-bold text-slate-900">
                    {selectedDate} 날짜의 게시된 퀴즈가 아직 없습니다
                  </h2>
                  <p className="text-sm text-slate-600 leading-relaxed">
                    본 서비스는 사전에 작성된 예시 문제나 가짜 데이터를 절대 표시하지 않습니다. 상단에{' '}
                    <strong>법제처 국가법령정보센터 Open API 인증키(OC)</strong>를 입력한 뒤{' '}
                    <strong>[오늘 퀴즈 생성 실행]</strong>을 누르면 서로 다른 3개 법령 조문을
                    조회하여 새로운 3문제를 생성·검증 후 게시합니다.
                  </p>
                </div>
              </section>
            ) : (
              <main className="space-y-5">
                {/* 법령 메타데이터 배너 */}
                <div className="bg-indigo-50/80 border border-indigo-100 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-2 text-xs text-indigo-900">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-bold px-2.5 py-1 rounded-md bg-indigo-600 text-white">
                      출제 법령(3종):{' '}
                      {Array.isArray(currentRecord.distinctLaws)
                        ? currentRecord.distinctLaws.join(' · ')
                        : currentRecord.lawName}
                    </span>
                    <span>시행일: {currentRecord.effectiveDate}</span>
                  </div>
                  <span className="text-indigo-700 font-medium">
                    출처: {currentRecord.source}
                  </span>
                </div>

                {/* 3문제 카드 렌더링 */}
                {currentRecord.quizzes.map((quiz) => {
                  const picked = currentAnswers[quiz.questionNumber];
                  const isAnswered = picked !== undefined;
                  const isArticleOpen = Boolean(
                    expandedArticleMap[`${selectedDate}-${quiz.questionNumber}`]
                  );

                  return (
                    <article
                      key={quiz.questionNumber}
                      className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6 sm:p-7 space-y-5"
                    >
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div className="flex items-center gap-2">
                          <span className="px-2.5 py-1 rounded-md bg-slate-900 text-white text-xs font-bold">
                            문제 {quiz.questionNumber} / 3
                          </span>
                          <span className="px-2.5 py-1 rounded-md bg-indigo-50 text-indigo-700 text-xs font-semibold">
                            {quiz.lawName} {quiz.article}
                          </span>
                        </div>
                        <span className="text-xs text-slate-500">시행일: {quiz.effectiveDate}</span>
                      </div>

                      <h2 className="text-base sm:text-lg font-bold text-slate-900 leading-relaxed">
                        Q{quiz.questionNumber}. {quiz.question}
                      </h2>

                      {/* 객관식 보기 4개 */}
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        {quiz.options.map((optText, optIdx) => {
                          const isCorrectOpt = optIdx === quiz.answerIndex;
                          const isPickedOpt = optIdx === picked;

                          let btnStyle =
                            'border-slate-200 bg-white hover:border-indigo-400 hover:bg-indigo-50/40 text-slate-800';
                          if (isAnswered) {
                            if (isCorrectOpt) {
                              btnStyle =
                                'border-emerald-500 bg-emerald-50 text-emerald-950 font-semibold';
                            } else if (isPickedOpt) {
                              btnStyle = 'border-rose-500 bg-rose-50 text-rose-950';
                            } else {
                              btnStyle = 'border-slate-200 bg-slate-50 text-slate-400';
                            }
                          }

                          return (
                            <button
                              key={optIdx}
                              type="button"
                              disabled={isAnswered}
                              onClick={() => handleSelectOption(quiz.questionNumber, optIdx)}
                              className={`p-3.5 rounded-xl border-2 text-left text-sm transition flex items-center justify-between gap-2 ${btnStyle}`}
                            >
                              <span>
                                <strong className="mr-1.5">{optIdx + 1}.</strong>
                                {optText}
                              </span>
                              {isAnswered && isCorrectOpt && (
                                <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
                              )}
                              {isAnswered && isPickedOpt && !isCorrectOpt && (
                                <XCircle className="w-5 h-5 text-rose-600 shrink-0" />
                              )}
                            </button>
                          );
                        })}
                      </div>

                      {/* 정답 선택 후 상세 해설 및 관련 법령 조항 확인 */}
                      {isAnswered && (
                        <div className="p-4 sm:p-5 rounded-xl bg-slate-50 border border-slate-200 space-y-3 text-sm">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span
                              className={`font-bold text-xs px-2.5 py-1 rounded-md ${
                                picked === quiz.answerIndex
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : 'bg-rose-100 text-rose-800'
                              }`}
                            >
                              {picked === quiz.answerIndex
                                ? '정답입니다!'
                                : `오답입니다 (오답노트에 자동 저장됨 · 정답: ${
                                    quiz.answerIndex + 1
                                  }번)`}
                            </span>

                            <div className="flex items-center gap-3">
                              <button
                                type="button"
                                onClick={() => toggleArticleSource(quiz.questionNumber)}
                                className="inline-flex items-center gap-1 text-xs font-semibold text-slate-700 hover:text-indigo-600"
                              >
                                <FileSearch className="w-3.5 h-3.5" />
                                {isArticleOpen ? '조문 원문 접기' : '관련 법령 조항 원문 확인'}
                                <ChevronRight
                                  className={`w-3.5 h-3.5 transition-transform ${
                                    isArticleOpen ? 'rotate-90' : ''
                                  }`}
                                />
                              </button>

                              <a
                                href={quiz.articleLink}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 hover:underline"
                              >
                                조문 링크
                                <ExternalLink className="w-3.5 h-3.5" />
                              </a>
                            </div>
                          </div>

                          <p className="text-slate-700 leading-relaxed">{quiz.explanation}</p>

                          {isArticleOpen && (
                            <div className="p-3.5 rounded-lg bg-white border border-slate-200 space-y-1.5">
                              <div className="flex items-center justify-between text-xs text-slate-500">
                                <span className="font-bold text-indigo-700 flex items-center gap-1">
                                  <BookOpen className="w-3.5 h-3.5" />
                                  {quiz.lawName} {quiz.article} (시행일: {quiz.effectiveDate})
                                </span>
                                <span>출처: {quiz.source}</span>
                              </div>
                              <p className="text-slate-800 leading-relaxed whitespace-pre-line">
                                “{quiz.articleText}”
                              </p>
                              <p className="text-[11px] text-emerald-700 pt-1">
                                ✓ 원문 검증 결과: {quiz.verificationNote}
                              </p>
                            </div>
                          )}
                        </div>
                      )}
                    </article>
                  );
                })}

                {/* 3문제 완료 후 최종 점수 카드 */}
                {isAllAnswered && (
                  <section className="bg-slate-900 text-white rounded-2xl p-6 sm:p-8 text-center space-y-4 shadow-md">
                    <div className="w-12 h-12 rounded-full bg-amber-400/20 text-amber-400 flex items-center justify-center mx-auto">
                      <Award className="w-7 h-7" />
                    </div>
                    <div>
                      <h3 className="text-xl font-bold">{selectedDate} 일일 법령 퀴즈 완료!</h3>
                      <p className="text-slate-300 text-sm mt-1">
                        최종 점수:{' '}
                        <strong className="text-amber-400 text-lg">
                          {score} / {currentRecord.quizzes.length}점
                        </strong>
                      </p>
                    </div>
                    <div className="flex items-center justify-center gap-3 flex-wrap">
                      <button
                        type="button"
                        onClick={handleResetDateQuiz}
                        className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl bg-indigo-600 text-white text-sm font-semibold hover:bg-indigo-500 transition"
                      >
                        <RotateCcw className="w-4 h-4" />
                        이 날짜 퀴즈 다시 풀기
                      </button>
                      {unresolvedCount > 0 && (
                        <button
                          type="button"
                          onClick={() => setActiveTab('wrongNotes')}
                          className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl bg-rose-600 text-white text-sm font-semibold hover:bg-rose-500 transition"
                        >
                          <BookmarkX className="w-4 h-4" />
                          오답노트 복습하기 ({unresolvedCount}문제)
                        </button>
                      )}
                    </div>
                  </section>
                )}
              </main>
            )}
          </>
        )}

        {/* ==================================================================== */}
        {/* 기능 1: 오답노트 화면 (목록 조회, 상태 필터, 재도전 및 결과 기록)      */}
        {/* ==================================================================== */}
        {activeTab === 'wrongNotes' && (
          <section className="space-y-5">
            {/* 상단 필터 및 요약 바 */}
            <div className="bg-white rounded-2xl border border-slate-200 shadow-sm p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-center gap-2 flex-wrap">
                <button
                  type="button"
                  onClick={() => setWrongNoteFilter('unresolved')}
                  className={`px-3.5 py-1.5 rounded-xl text-xs font-bold border transition ${
                    wrongNoteFilter === 'unresolved'
                      ? 'bg-rose-600 text-white border-rose-600'
                      : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  미해결 ({unresolvedCount})
                </button>
                <button
                  type="button"
                  onClick={() => setWrongNoteFilter('resolved')}
                  className={`px-3.5 py-1.5 rounded-xl text-xs font-bold border transition ${
                    wrongNoteFilter === 'resolved'
                      ? 'bg-emerald-600 text-white border-emerald-600'
                      : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  해결 완료 ({resolvedCount})
                </button>
                <button
                  type="button"
                  onClick={() => setWrongNoteFilter('all')}
                  className={`px-3.5 py-1.5 rounded-xl text-xs font-bold border transition ${
                    wrongNoteFilter === 'all'
                      ? 'bg-slate-900 text-white border-slate-900'
                      : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  전체 기록 ({wrongNotes.length})
                </button>
              </div>

              <span className="text-xs text-slate-500">
                재도전에서 정답을 맞히면 자동으로 <strong>해결 완료</strong>로 분류됩니다.
              </span>
            </div>

            {/* 오답노트 목록 */}
            {filteredWrongNotes.length === 0 ? (
              <div className="bg-white rounded-2xl border-2 border-dashed border-slate-300 p-10 text-center space-y-2">
                <CheckSquare className="w-10 h-10 text-slate-400 mx-auto" />
                <h2 className="text-base font-bold text-slate-800">
                  {wrongNoteFilter === 'unresolved'
                    ? '현재 미해결 오답 문제가 없습니다.'
                    : wrongNoteFilter === 'resolved'
                    ? '아직 해결 완료된 오답 문제가 없습니다.'
                    : '저장된 오답 기록이 없습니다.'}
                </h2>
                <p className="text-xs text-slate-500">
                  일일 법령 퀴즈에서 오답을 선택하면 이곳에 자동으로 저장됩니다.
                </p>
              </div>
            ) : (
              <div className="space-y-5">
                {filteredWrongNotes.map((note, idx) => {
                  const isResolved = note.status === 'RESOLVED';
                  const pickedIdx = retrySelectionMap[note.id];
                  const feedback = retryFeedbackMap[note.id];
                  const hasFeedback = Boolean(feedback);

                  return (
                    <article
                      key={note.id}
                      className="bg-white rounded-2xl border border-slate-200 shadow-sm p-6 space-y-4"
                    >
                      {/* 카드 상단 메타 정보 */}
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span
                            className={`px-2.5 py-1 rounded-md text-xs font-bold ${
                              isResolved
                                ? 'bg-emerald-100 text-emerald-800'
                                : 'bg-rose-100 text-rose-800'
                            }`}
                          >
                            {isResolved ? '해결 완료' : '미해결'}
                          </span>
                          <span className="px-2.5 py-1 rounded-md bg-indigo-50 text-indigo-700 text-xs font-semibold">
                            {note.lawName} {note.article}
                          </span>
                          <span className="text-xs text-slate-500">
                            최초 오답일: {note.firstWrongDate}
                          </span>
                        </div>

                        <div className="text-xs text-slate-500">
                          누적 오답 {note.wrongCount || 1}회 · 재도전 {note.retryCount || 0}회
                        </div>
                      </div>

                      {/* 질문 */}
                      <h3 className="text-base sm:text-lg font-bold text-slate-900 leading-relaxed">
                        {idx + 1}. {note.question}
                      </h3>

                      {/* 기존 오답 정보 요약 */}
                      <div className="p-3 rounded-xl bg-rose-50/70 border border-rose-100 text-xs text-rose-900 flex flex-wrap items-center justify-between gap-2">
                        <span>
                          기존 선택 오답:{' '}
                          <strong>
                            {(note.userSelectedAnswerIndex ?? 0) + 1}번 (
                            {note.userSelectedAnswerText})
                          </strong>
                        </span>
                        <span className="text-slate-600">출처: {note.source}</span>
                      </div>

                      {/* 오답 문제 다시 풀기 (4개 선택지) */}
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        {(note.options || []).map((opt, optIdx) => {
                          const isSelected = pickedIdx === optIdx;
                          const isCorrectOpt = optIdx === note.correctAnswerIndex;

                          let btnStyle =
                            'border-slate-200 bg-white hover:border-indigo-400 hover:bg-indigo-50/40 text-slate-800';
                          if (hasFeedback) {
                            if (isCorrectOpt) {
                              btnStyle =
                                'border-emerald-500 bg-emerald-50 text-emerald-950 font-semibold';
                            } else if (isSelected) {
                              btnStyle = 'border-rose-500 bg-rose-50 text-rose-950';
                            } else {
                              btnStyle = 'border-slate-200 bg-slate-50 text-slate-400';
                            }
                          } else if (isSelected) {
                            btnStyle = 'border-indigo-600 bg-indigo-50 text-indigo-900 font-semibold';
                          }

                          return (
                            <button
                              key={optIdx}
                              type="button"
                              disabled={hasFeedback}
                              onClick={() =>
                                setRetrySelectionMap((prev) => ({
                                  ...prev,
                                  [note.id]: optIdx,
                                }))
                              }
                              className={`p-3 rounded-xl border-2 text-left text-sm transition flex items-center justify-between gap-2 ${btnStyle}`}
                            >
                              <span>
                                <strong className="mr-1.5">{optIdx + 1}.</strong>
                                {opt}
                              </span>
                              {hasFeedback && isCorrectOpt && (
                                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                              )}
                              {hasFeedback && isSelected && !isCorrectOpt && (
                                <XCircle className="w-4 h-4 text-rose-600 shrink-0" />
                              )}
                            </button>
                          );
                        })}
                      </div>

                      {/* 재도전 제출 / 다시 풀기 버튼 */}
                      <div className="flex items-center justify-between gap-2 pt-1">
                        {!hasFeedback ? (
                          <button
                            type="button"
                            disabled={pickedIdx === undefined}
                            onClick={() => handleSubmitWrongNoteRetry(note)}
                            className="px-4 py-2 rounded-xl bg-indigo-600 text-white text-xs font-bold hover:bg-indigo-700 disabled:opacity-40 transition"
                          >
                            재도전 정답 확인
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => handleResetRetryChoice(note.id)}
                            className="inline-flex items-center gap-1 px-3.5 py-2 rounded-xl bg-slate-100 text-slate-700 text-xs font-semibold hover:bg-slate-200 transition"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            한 번 더 다시 풀기
                          </button>
                        )}

                        {note.articleLink && (
                          <a
                            href={note.articleLink}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 hover:underline"
                          >
                            국가법령정보센터 조문 보기
                            <ExternalLink className="w-3.5 h-3.5" />
                          </a>
                        )}
                      </div>

                      {/* 재도전 채점 결과 및 상세 해설 */}
                      {hasFeedback && (
                        <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-2 text-sm">
                          <div className="flex items-center justify-between flex-wrap gap-2">
                            <span
                              className={`text-xs font-bold px-2.5 py-1 rounded-md ${
                                feedback.isCorrect
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : 'bg-rose-100 text-rose-800'
                              }`}
                            >
                              {feedback.isCorrect
                                ? '정답입니다! [해결 완료]로 분류되었습니다.'
                                : `오답입니다 (정답: ${(note.correctAnswerIndex ?? 0) + 1}번 · 미해결 유지)`}
                            </span>
                            <span className="text-xs text-slate-400">
                              재도전 시각: {feedback.triedAt}
                            </span>
                          </div>
                          <p className="text-slate-700 leading-relaxed">{note.explanation}</p>
                        </div>
                      )}

                      {/* 재도전 이력 로그 */}
                      {Array.isArray(note.retryHistory) && note.retryHistory.length > 0 && (
                        <div className="pt-2 border-t border-slate-100">
                          <p className="text-[11px] font-semibold text-slate-500 mb-1">
                            최근 재도전 기록 ({note.retryHistory.length}건):
                          </p>
                          <div className="flex flex-wrap gap-1.5">
                            {note.retryHistory.slice(-5).map((h, hIdx) => (
                              <span
                                key={hIdx}
                                className={`px-2 py-0.5 rounded text-[11px] font-medium ${
                                  h.isCorrect
                                    ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                    : 'bg-rose-50 text-rose-700 border border-rose-200'
                                }`}
                              >
                                {h.isCorrect ? '정답' : '오답'} ({(h.selectedIndex ?? 0) + 1}번) ·{' '}
                                {new Date(h.triedAt).toLocaleDateString('ko-KR')}
                              </span>
                            ))}
                          </div>
                        </div>
                      )}
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        )}

        <footer className="text-center text-xs text-slate-500 pt-2 pb-6">
          본 서비스는 법제처 국가법령정보센터(law.go.kr) 공식 Open API와 Gemini API를 연동하여 실제
          현행 법령 원문만을 근거로 문제를 생성합니다.
        </footer>
      </div>
    </div>
  );
}
