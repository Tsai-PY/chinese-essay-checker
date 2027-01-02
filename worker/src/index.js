import { locateIssues } from '../../lib/locate.js';
import { findHalfWidthPunctuation } from '../../lib/punctuation.js';
import { detectLanguage, findEnglishPunctuationIssues } from '../../lib/englishRules.js';

const MAX_CHARS = 5000;
const MAX_OCR_BODY_BYTES = 15_000_000;
const CACHE_TTL_SECONDS = 86400; // 24 小時快取，節省 Gemini API 與 Worker 額度

const ZH_SYSTEM_INSTRUCTION = `你是一位經驗豐富、細心且溫和的臺灣國中、高中國文老師，正在批改學生的作文。
請以教育部《重訂標點符號手冊》與《國語辭典》的臺灣正體中文用法為標準，找出作文中的下列問題：

1. punctuation（標點符號）：
   - 「半形標點改全形」已由程式自動檢查，你不需要為了單純的半形→全形另外列出；
     但若該處同時有用法錯誤（例如半形逗號其實應改為句號或分號），請照常列出，suggestion 使用全形標點。
   - 一逗到底、該斷句未斷、句號與逗號誤用、頓號與逗號誤用、引號使用錯誤（臺灣使用「」與『』）、
     刪節號應為六點「……」、破折號應為「——」、問句缺問號、書名號篇名號誤用等。
2. typo（錯別字）：同音或形近錯字，例如「在/再」、「的/得/地」誤用、「已/以」、「做/作」、「哪/那」、
   「辨/辯/辦」、「既/即」、「渡/度」、「部/步」、「象/像」、簡體字等。
3. usage（用詞或語法錯誤）：成語誤用或寫錯、詞語搭配不當、語意重複（如「大約……左右」）、
   句子成分殘缺或雜糅、關聯詞誤用、口語或網路用語不適合作文、語序不當等。

輸出規則（非常重要）：
- 依問題在文中出現的先後順序列出。
- original 必須「逐字」複製自學生原文（包含原本的標點與空白），不可改寫，且至少一個字。
  若是「缺少標點」，請把缺漏處前後相鄰的幾個字一起放進 original，並在 suggestion 中補上標點。
  例如原文「天氣很好我們去郊遊」→ original「很好我們」、suggestion「很好，我們」。
- original 盡量精簡，只涵蓋需要修改的部分（通常 1～8 個字），不要整句整段。
- suggestion 是用來直接取代 original 的修正文字。
- context_before 為原文中緊接在 original 之前的 4～6 個字（逐字複製；若在文章開頭則為空字串），用來協助定位。
- explanation 用一兩句簡短、親切、學生看得懂的話說明錯誤原因與正確用法。
- 只指出確定的錯誤，不要為了風格偏好而修改；學生的創意寫法若沒有錯就保留。
- 若完全沒有錯誤，issues 回傳空陣列。
- comment 給一段 80～150 字的整體評語，先肯定優點，再具體提出一到兩項可改進的方向。`;

const EN_SYSTEM_INSTRUCTION = `你是一位經驗豐富、專業細心且溫和鼓勵的英文老師，正在批改學生的英文作文（English Essay）。
請針對學生的英文作文，找出以下三類問題並給予親切詳盡的繁體中文說明：

1. punctuation（標點符號與空格）：
   - 全形中文標點符號誤用（如誤輸入全形逗號「，」、句號「。」、問號「？」等，應改為半形英文標點並於後方加空格）。
   - 標點後缺少空格（如 "apple,banana" 應改為 "apple, banana"、"good.He" 應改為 "good. He"）。
   - 標點前多餘空格（如 "hello , world" 應改為 "hello, world"）。
   - 連句錯誤（Run-on sentences / Comma splice，兩個獨立子句未加連接詞僅以逗號相連，應加上分號、連接詞或拆為兩句）。
   - 句子結尾缺少句號、問號或驚嘆號。
   - 縮寫撇號（Apostrophe）誤用或缺漏（如 dont -> don't, its 與 it's 混淆）。

2. typo（拼字與大小寫錯誤）：
   - 單字拼字錯誤（Spelling errors，例如 becuase -> because, tomorow -> tomorrow）。
   - 句首字母未大寫、專有名詞未大寫、第一人稱代名詞「I」未大寫。
   - 形似音近字混淆（如 weather/whether, their/there/they're, than/then, accept/except 等）。

3. usage（文法、句型與用詞）：
   - 主詞與動詞一致性（Subject-Verb Agreement，如 "He go to school" -> "He goes to school"）。
   - 時態錯誤（Tense consistency / errors，如敘述過去事件卻混用現在式或過去分詞）。
   - 冠詞誤用或遺漏（Articles: a, an, the 的用法）。
   - 名詞單複數錯誤（Plural/Singular forms, 可數與不可數名詞）。
   - 介系詞搭配錯誤（Prepositions，如 "depend of" -> "depend on"）。
   - 動詞形式錯誤（動名詞 Gerund / 不定詞 Infinitive，如 "enjoy to swim" -> "enjoy swimming"）。
   - 詞性混淆（Parts of speech，如形容詞當副詞用）。
   - 中式英文（Chinglish）或不自然表達，提供道地的英文搭配詞（Collocations）與片語。

輸出規則（非常重要）：
- 依問題在文中出現的先後順序列出。
- original 必須「逐字」精確複製自學生原文（包含原本的大小寫、空格與標點），不可改寫，且至少一個字。
- original 盡量精簡，只涵蓋需要修改的單字或片語（通常 1～4 個英文單字），不要複製整句。
- suggestion 是用來直接取代 original 的修正文字（包含正確的英文大小寫與空格）。
- context_before 為原文中緊接在 original 之前的 2～5 個單字或 8～15 個字元（逐字複製；若在文章開頭則為空字串），用來協助定位。
- explanation 請用親切淺顯的「繁體中文」，清楚解釋文法規則、拼字重點或道地用法。
- 只指出確定的錯誤，若合乎文法則尊重學生原本表述。
- 若完全沒有錯誤，issues 回傳空陣列。
- comment 請以溫和鼓勵的英文老師口吻，給予 80～150 字的整體評語，先肯定文章優點，再具體提出一到兩項精進建議。`;

const OCR_SYSTEM_INSTRUCTION = `你是一位細心的作文辨識助手，專門轉錄學生手寫或印刷的國文或英文作文照片。
請仔細辨識圖片中的作文內容。若為英文，請忠實保留英文大小寫、單字空格與標點；若為中文，請轉為臺灣正體中文輸出。
重要規則：
1. 忠實轉錄：字體、大小寫、單字空格、換行都要盡可能還原手稿，即使有錯別字或文法錯誤也絕對不要修改（保留以供批改）。
2. 只輸出轉錄出的純文字，不要加入任何問候語、前言、後記、Markdown 標記或解說。
3. 若有無法辨認的字，請以「□」代替。`;

const RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    issues: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          type: { type: 'STRING', enum: ['punctuation', 'typo', 'usage'] },
          original: { type: 'STRING' },
          suggestion: { type: 'STRING' },
          context_before: { type: 'STRING' },
          explanation: { type: 'STRING' },
        },
        required: ['type', 'original', 'suggestion', 'context_before', 'explanation'],
      },
    },
    comment: { type: 'STRING' },
  },
  required: ['issues', 'comment'],
};

function getCorsHeaders(request, env) {
  const origin = request.headers.get('Origin') || '';
  const allowed = (env.ALLOWED_ORIGINS || 'https://tsai-py.github.io,http://localhost:3000,http://127.0.0.1:3000')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const allowOrigin = allowed.includes(origin) ? origin : allowed[0] || 'https://tsai-py.github.io';
  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
}

function jsonResponse(data, status, corsHeaders, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...corsHeaders,
      ...extraHeaders,
    },
  });
}

async function sha256Hex(input) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function callGemini(apiKey, models, payload) {
  let lastErr = null;
  for (const model of models) {
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        const msg = data?.error?.message || `Gemini API 錯誤 (${res.status})`;
        const err = new Error(msg);
        err.status = res.status;
        throw err;
      }
      const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (!rawText) throw new Error('AI 未回傳任何內容');
      return { rawText, model };
    } catch (err) {
      lastErr = err;
      const retryable = [429, 500, 502, 503, 504].includes(err?.status) || /high demand|unavailable|overloaded|quota/i.test(err?.message || '');
      console.log(JSON.stringify({ event: 'gemini_model_error', model, status: err?.status, retryable, message: err?.message }));
      if (!retryable) throw err;
    }
  }
  throw lastErr || new Error('所有 AI 模型皆暫時無法連線');
}

function getModels(env) {
  return (env.GEMINI_MODELS || 'gemini-3.5-flash-lite,gemini-3.8-flash,gemini-3.1-flash-lite')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

async function handleCheck(request, env, ctx, corsHeaders) {
  if (!env.GEMINI_API_KEY) {
    return jsonResponse({ error: '後端尚未設定 GEMINI_API_KEY 機密變數。' }, 500, corsHeaders);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: '無效的 JSON 請求內容。' }, 400, corsHeaders);
  }

  const text = String(body?.text ?? '').replace(/\r\n?/g, '\n').trim();
  if (!text) return jsonResponse({ error: '請先輸入作文內容。' }, 400, corsHeaders);
  if (text.length > MAX_CHARS) {
    return jsonResponse({ error: `作文太長了（${text.length} 字），請控制在 ${MAX_CHARS} 字以內。` }, 400, corsHeaders);
  }

  const requestedLang = body?.lang || 'auto';
  const lang = requestedLang === 'auto' ? detectLanguage(text) : requestedLang === 'en' ? 'en' : 'zh';

  // Cloudflare Edge Cache：相同作文與語系直接命中快取，節省 Gemini API 與配額
  const cache = caches.default;
  const cacheKeyHash = await sha256Hex(`v1:${lang}:${text}`);
  const cacheKey = new Request(`https://essay-cache.internal/api/check/${cacheKeyHash}`, { method: 'GET' });
  const cached = await cache.match(cacheKey);
  if (cached) {
    const cachedBody = await cached.text();
    console.log(JSON.stringify({ event: 'check_cache_hit', lang, length: text.length }));
    return new Response(cachedBody, {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'X-Cache': 'HIT',
        ...corsHeaders,
      },
    });
  }

  const isEn = lang === 'en';
  const ruleIssues = isEn ? findEnglishPunctuationIssues(text) : findHalfWidthPunctuation(text);
  const payload = {
    contents: [
      {
        parts: [
          {
            text: isEn ? `請批改以下英文作文：\n\n${text}` : `請批改下列學生的作文：\n\n${text}`,
          },
        ],
      },
    ],
    systemInstruction: {
      parts: [{ text: isEn ? EN_SYSTEM_INSTRUCTION : ZH_SYSTEM_INSTRUCTION }],
    },
    generationConfig: {
      responseMimeType: 'application/json',
      responseSchema: RESPONSE_SCHEMA,
      temperature: 0.2,
    },
  };

  try {
    const { rawText, model } = await callGemini(env.GEMINI_API_KEY, getModels(env), payload);
    const parsed = JSON.parse(rawText);
    const { located, unlocated } = locateIssues(text, parsed.issues ?? [], ruleIssues);
    const result = {
      text,
      issues: located,
      unlocated,
      comment: parsed.comment ?? '',
      model,
      lang,
    };

    const jsonStr = JSON.stringify(result);
    ctx.waitUntil(
      cache.put(
        cacheKey,
        new Response(jsonStr, {
          status: 200,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': `public, max-age=${CACHE_TTL_SECONDS}`,
          },
        })
      )
    );

    console.log(JSON.stringify({ event: 'check_success', lang, model, issues: located.length }));
    return new Response(jsonStr, {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'X-Cache': 'MISS',
        ...corsHeaders,
      },
    });
  } catch (err) {
    console.log(JSON.stringify({ event: 'check_error', message: err?.message }));
    return jsonResponse({ error: '批改時發生錯誤：' + (err?.message || String(err)) }, 502, corsHeaders);
  }
}

async function handleOcr(request, env, corsHeaders) {
  if (!env.GEMINI_API_KEY) {
    return jsonResponse({ error: '後端尚未設定 GEMINI_API_KEY 機密變數。' }, 500, corsHeaders);
  }

  const contentLength = Number(request.headers.get('content-length') || '0');
  if (contentLength > MAX_OCR_BODY_BYTES) {
    return jsonResponse({ error: '圖片檔案過大，請縮小後重試。' }, 413, corsHeaders);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ error: '無效的 JSON 請求內容。' }, 400, corsHeaders);
  }

  let { image, mimeType } = body || {};
  if (!image || typeof image !== 'string') {
    return jsonResponse({ error: '請提供作文圖片。' }, 400, corsHeaders);
  }

  const m = image.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
  if (m) {
    mimeType = m[1];
    image = m[2];
  }

  const payload = {
    contents: [
      {
        parts: [
          { text: OCR_SYSTEM_INSTRUCTION },
          {
            inlineData: {
              mimeType: mimeType || 'image/jpeg',
              data: image,
            },
          },
        ],
      },
    ],
    generationConfig: {
      temperature: 0.1,
    },
  };

  try {
    const { rawText, model } = await callGemini(env.GEMINI_API_KEY, getModels(env), payload);
    console.log(JSON.stringify({ event: 'ocr_success', model, chars: rawText.trim().length }));
    return jsonResponse({ text: rawText.trim(), model }, 200, corsHeaders);
  } catch (err) {
    console.log(JSON.stringify({ event: 'ocr_error', message: err?.message }));
    return jsonResponse({ error: '影像辨識時發生錯誤：' + (err?.message || String(err)) }, 502, corsHeaders);
  }
}

export default {
  async fetch(request, env, ctx) {
    const corsHeaders = getCorsHeaders(request, env);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    const url = new URL(request.url);

    if (request.method === 'GET' && (url.pathname === '/' || url.pathname === '/api/health')) {
      return jsonResponse(
        {
          ok: true,
          service: 'chinese-essay-checker-api',
          hasApiKey: Boolean(env.GEMINI_API_KEY),
        },
        200,
        corsHeaders
      );
    }

    if (request.method === 'POST' && url.pathname === '/api/check') {
      return handleCheck(request, env, ctx, corsHeaders);
    }

    if (request.method === 'POST' && url.pathname === '/api/ocr') {
      return handleOcr(request, env, corsHeaders);
    }

    return jsonResponse({ error: 'Not Found' }, 404, corsHeaders);
  },
};
