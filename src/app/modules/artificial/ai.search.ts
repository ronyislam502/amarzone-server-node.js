/**
 * Image-Based Product Search & Reliable Source Verification Service (SerpAPI)
 *
 * Uses SerpAPI official search engines (Google Lens, Google Shopping, Google Immersive Product,
 * Google Search, Amazon, eBay, Walmart) and deterministic cross-source verification without
 * scraping protected websites in ways that violate their terms of service.
 */

import net from "net";
import config from "../../config";
import { redisConnection } from "../../config/redis";
import { AI_CACHE_KEYS, IMAGE_SEARCH_CONFIG } from "./ai.constant";
import {
  TExternalSearchEngine,
  TExternalSearchResult,
  TExternalSourceType,
  TExtractedProductSource,
  TProductContentInput,
  TProductVerifiedDetails,
  TSearchStatus,
  TSpecificationConflict,
  TVerifiedMatchStatus,
  TVisualProductAnalysis,
} from "./ai.interface";
import { AiUtils } from "./ai.utils";

const HTTP_IMAGE_HEADERS = {
  "User-Agent": "Amarzone-Catalog-Service/1.0",
  Accept: "image/*,*/*;q=0.8",
};

const STOP_WORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "from",
  "that",
  "this",
  "into",
  "your",
  "our",
  "new",
  "best",
  "top",
  "buy",
  "shop",
  "online",
  "store",
  "official",
  "price",
  "sale",
  "review",
  "reviews",
  "specs",
  "specifications",
  "product",
  "item",
  "generic",
  "unbranded",
  "unknown",
  "com",
  "www",
  "http",
  "https",
]);

const NON_PRODUCT_EXT_PATTERN = /\.(pdf|jpg|jpeg|png|webp|gif|svg|mp4|zip)(\?|$)/i;

// Bounded in-memory cache fallback when Redis is unavailable
const memorySearchCache = new Map<string, { expiresAt: number; value: unknown }>();
const MAX_MEMORY_CACHE_ITEMS = 100;

export type TSerpApiPipelineState = {
  callsMade: number;
  maxCalls: number;
  quotaExceeded: boolean;
  lensFailed: boolean;
  enginesUsed: Set<TExternalSearchEngine>;
  warnings: string[];
};

const createPipelineState = (): TSerpApiPipelineState => ({
  callsMade: 0,
  maxCalls: IMAGE_SEARCH_CONFIG.MAX_SERPAPI_CALLS_PER_REQUEST,
  quotaExceeded: false,
  lensFailed: false,
  enginesUsed: new Set<TExternalSearchEngine>(),
  warnings: [],
});

const getSerpApiKey = (): string =>
  (config.serpapi_api_key || process.env.SERPAPI_API_KEY || "").trim();

const pushWarning = (state: TSerpApiPipelineState, message: string): void => {
  if (!state.warnings.includes(message)) {
    state.warnings.push(message);
  }
};

// =========================================================================
// URL, SECURITY, AND TEXT NORMALIZATION HELPERS
// =========================================================================

/**
 * SSRF protection: allow only public HTTP(S) URLs and reject loopback/private IP targets.
 */
const isSafeExternalHttpUrl = (rawUrl: string): boolean => {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return false;
    }

    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (
      !host ||
      host === "localhost" ||
      host.endsWith(".localhost") ||
      host.endsWith(".local") ||
      host.endsWith(".internal")
    ) {
      return false;
    }

    const ipVersion = net.isIP(host);
    if (ipVersion === 4) {
      const [a, b] = host.split(".").map(Number);
      if (
        a === 10 ||
        a === 127 ||
        a === 0 ||
        (a === 169 && b === 254) ||
        (a === 172 && b >= 16 && b <= 31) ||
        (a === 192 && b === 168)
      ) {
        return false;
      }
    } else if (ipVersion === 6) {
      if (
        host === "::1" ||
        host.startsWith("fe80:") ||
        host.startsWith("fc") ||
        host.startsWith("fd")
      ) {
        return false;
      }
    }

    return true;
  } catch {
    return false;
  }
};

const extractDomain = (rawUrl: string): string => {
  try {
    return new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
};

const normalizeUrlKey = (rawUrl: string): string => {
  try {
    const parsed = new URL(rawUrl);
    const cleanPath = parsed.pathname.replace(/\/+$/, "");
    return `${parsed.hostname.toLowerCase().replace(/^www\./, "")}${cleanPath}`.toLowerCase();
  } catch {
    return rawUrl.toLowerCase();
  }
};

const tokenize = (text: string): string[] => {
  if (!text) return [];
  return text
    .toLowerCase()
    .replace(/[^a-z0-9.-]+/g, " ")
    .split(/\s+/)
    .map((t) => t.replace(/^[.-]+|[.-]+$/g, ""))
    .filter((t) => t.length >= 2 && !STOP_WORDS.has(t));
};

const PRODUCT_CATEGORY_SYNONYM_GROUPS: readonly (readonly string[])[] = [
  [
    "bag",
    "bags",
    "briefcase",
    "briefcases",
    "satchel",
    "satchels",
    "messenger",
    "crossbody",
    "tote",
    "handbag",
    "handbags",
    "purse",
    "purses",
    "backpack",
    "backpacks",
    "portfolio",
    "carryall",
    "duffel",
    "duffle",
    "luggage",
  ],
  [
    "shoe",
    "shoes",
    "sneaker",
    "sneakers",
    "footwear",
    "trainer",
    "trainers",
    "runner",
    "runners",
    "boot",
    "boots",
    "sandal",
    "sandals",
    "loafer",
    "loafers",
    "cleat",
    "cleats",
  ],
  [
    "headphone",
    "headphones",
    "earbud",
    "earbuds",
    "earphone",
    "earphones",
    "headset",
    "headsets",
    "audio",
  ],
  ["watch", "watches", "smartwatch", "smartwatches", "timepiece", "chronograph"],
  ["bottle", "bottles", "flask", "tumbler", "canteen", "thermos", "drinkware"],
  ["jacket", "jackets", "coat", "coats", "hoodie", "hoodies", "parka", "windbreaker", "outerwear"],
  ["shirt", "shirts", "t-shirt", "tee", "blouse", "polo"],
  ["laptop", "laptops", "notebook", "notebooks", "ultrabook", "chromebook", "macbook"],
  ["phone", "phones", "smartphone", "smartphones", "mobile", "cellphone"],
  ["camera", "cameras", "dslr", "mirrorless", "camcorder", "webcam"],
  ["keyboard", "keyboards", "keypad"],
  ["chair", "chairs", "seat", "seating", "recliner", "stool"],
  ["speaker", "speakers", "soundbar", "subwoofer"],
];

const SYNONYM_LOOKUP = (() => {
  const map = new Map<string, readonly string[]>();
  for (const group of PRODUCT_CATEGORY_SYNONYM_GROUPS) {
    for (const term of group) {
      map.set(term, group);
    }
  }
  return map;
})();

const expandTypeSynonyms = (tokens: string[]): Set<string> => {
  const expanded = new Set<string>();
  for (const token of tokens) {
    expanded.add(token);
    const group = SYNONYM_LOOKUP.get(token);
    if (group) {
      for (const synonym of group) {
        expanded.add(synonym);
      }
    }
  }
  return expanded;
};

const extractComparableTokens = (rawText: string): Set<string> => {
  const tokens = new Set(tokenize(rawText));
  const camelSplit = rawText.replace(/([a-z])([A-Z])/g, "$1 $2");
  if (camelSplit !== rawText) {
    for (const t of tokenize(camelSplit)) {
      tokens.add(t);
    }
  }
  return tokens;
};

const textMatchesTypeToken = (rawText: string, hayTokens: Set<string>, token: string): boolean => {
  if (hayTokens.has(token)) return true;
  return token.length >= 4 && rawText.includes(token);
};

const domainMatchesList = (
  domain: string,
  list: readonly string[]
): boolean => {
  if (!domain) return false;
  return list.some(
    (entry) => domain === entry || domain.endsWith(`.${entry}`)
  );
};

const classifySourceType = (
  domain: string,
  rawUrl: string,
  brandHint?: string | null,
  isOfficialFromImmersive = false
): TExternalSourceType => {
  const cleanDomain = domain.replace(/[^a-z0-9]/g, "");
  if (brandHint) {
    const cleanBrand = brandHint.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (cleanBrand.length >= 3 && cleanDomain.includes(cleanBrand)) {
      return isOfficialFromImmersive ? "official_manufacturer" : "official_brand";
    }
  }

  if (domainMatchesList(domain, IMAGE_SEARCH_CONFIG.KNOWN_MANUFACTURER_DOMAINS)) {
    return "official_manufacturer";
  }

  if (domainMatchesList(domain, IMAGE_SEARCH_CONFIG.ECOMMERCE_PRIORITY_DOMAINS)) {
    return "ecommerce";
  }

  if (domainMatchesList(domain, IMAGE_SEARCH_CONFIG.SPEC_REFERENCE_DOMAINS)) {
    return "specification";
  }

  if (/\/(dp|gp\/product|product|products|item|itm|ip|pd|p)\//i.test(rawUrl)) {
    return "ecommerce";
  }

  return "web";
};

// =========================================================================
// CACHE & IMAGE HELPER FUNCTIONS
// =========================================================================

const getCachedValue = async <T>(cacheKey: string): Promise<T | null> => {
  try {
    if (redisConnection.status === "ready") {
      const raw = await redisConnection.get(cacheKey);
      if (raw) {
        return JSON.parse(raw) as T;
      }
    }
  } catch {
    // Fall back to in-memory cache cleanly
  }

  const mem = memorySearchCache.get(cacheKey);
  if (mem && mem.expiresAt > Date.now()) {
    return mem.value as T;
  }
  if (mem) {
    memorySearchCache.delete(cacheKey);
  }
  return null;
};

const setCachedValue = async <T>(
  cacheKey: string,
  value: T,
  ttlSeconds = IMAGE_SEARCH_CONFIG.CACHE_TTL_SECONDS
): Promise<void> => {
  if (memorySearchCache.size >= MAX_MEMORY_CACHE_ITEMS) {
    const oldestKey = memorySearchCache.keys().next().value;
    if (oldestKey) memorySearchCache.delete(oldestKey);
  }
  memorySearchCache.set(cacheKey, {
    expiresAt: Date.now() + ttlSeconds * 1000,
    value,
  });

  try {
    if (redisConnection.status === "ready") {
      await redisConnection.setex(cacheKey, ttlSeconds, JSON.stringify(value));
    }
  } catch {
    // Non-blocking cache write
  }
};

/**
 * Safely download a remote image URL (such as Cloudinary) into a base64 data URI
 * when an upstream vision provider cannot download the URL directly.
 */
const resolveImageToDataUri = async (imageUrl: string): Promise<string | null> => {
  if (imageUrl.startsWith("data:image/")) {
    return imageUrl;
  }
  if (!isSafeExternalHttpUrl(imageUrl)) {
    return null;
  }

  try {
    const response = await fetch(imageUrl, {
      headers: HTTP_IMAGE_HEADERS,
      signal: AbortSignal.timeout(IMAGE_SEARCH_CONFIG.REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) return null;

    const contentType = (response.headers.get("content-type") || "").toLowerCase();
    const mime = contentType.split(";")[0].trim();
    if (!mime.startsWith("image/")) {
      return null;
    }

    const buffer = Buffer.from(await response.arrayBuffer());
    if (buffer.length === 0 || buffer.length > IMAGE_SEARCH_CONFIG.MAX_IMAGE_BYTES) {
      return null;
    }

    return `data:${mime};base64,${buffer.toString("base64")}`;
  } catch {
    return null;
  }
};

// =========================================================================
// SERPAPI REQUEST EXECUTOR & IMAGE UPLOADER
// =========================================================================

const executeSerpApiQuery = async <T extends Record<string, unknown> = Record<string, unknown>>(
  params: Record<string, string | number | boolean | undefined>,
  engineTag: TExternalSearchEngine,
  state: TSerpApiPipelineState,
  timeoutMs: number = IMAGE_SEARCH_CONFIG.REQUEST_TIMEOUT_MS
): Promise<T | null> => {
  const apiKey = getSerpApiKey();
  if (!apiKey) {
    return null;
  }

  if (state.quotaExceeded || state.callsMade >= state.maxCalls) {
    return null;
  }

  state.callsMade++;
  state.enginesUsed.add(engineTag);

  const searchParams = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && String(v).trim() !== "") {
      searchParams.set(k, String(v));
    }
  }
  searchParams.set("api_key", apiKey);

  const requestUrl = `${IMAGE_SEARCH_CONFIG.SERPAPI_BASE_URL}/search.json?${searchParams.toString()}`;

  try {
    const res = await fetch(requestUrl, {
      signal: AbortSignal.timeout(timeoutMs),
    });

    const json = (await res.json().catch(() => null)) as (T & { error?: string }) | null;

    if (res.status === 429 || (json?.error && /out of searches|quota|throughput|rate limit/i.test(json.error))) {
      state.quotaExceeded = true;
      pushWarning(
        state,
        "SerpAPI search quota or rate limit exceeded; falling back to visual and user-provided details."
      );
      return null;
    }

    if (res.status === 401 || (json?.error && /invalid api key|unauthorized/i.test(json.error))) {
      state.quotaExceeded = true;
      pushWarning(state, "SerpAPI authentication failed; external research skipped.");
      return null;
    }

    if (!res.ok || json?.error) {
      pushWarning(
        state,
        `SerpAPI (${String(params.engine || engineTag)}) request returned no usable data.`
      );
      return null;
    }

    return json;
  } catch (err: unknown) {
    const isTimeout = err instanceof Error && err.name === "TimeoutError";
    pushWarning(
      state,
      `SerpAPI (${String(params.engine || engineTag)}) ${
        isTimeout ? "timed out" : "failed due to network unavailability"
      }.`
    );
    return null;
  }
};

/**
 * Upload a small base64 data URI (< 500KB) to SerpAPI's Image API to obtain a temporary image_id
 * for Google Lens reverse image search when no Cloudinary/public URL was provided.
 */
const uploadBase64ToSerpApiImage = async (
  dataUri: string,
  state: TSerpApiPipelineState
): Promise<string | null> => {
  const apiKey = getSerpApiKey();
  if (!apiKey || state.quotaExceeded || state.callsMade >= state.maxCalls) {
    return null;
  }

  const match = dataUri.match(/^data:(image\/(?:jpeg|jpg|png|webp));base64,([\s\S]+)$/i);
  if (!match) {
    return null;
  }

  const mime = match[1].toLowerCase() === "image/jpg" ? "image/jpeg" : match[1].toLowerCase();
  const ext = mime.split("/")[1] || "jpg";
  const buffer = Buffer.from(match[2], "base64");

  if (buffer.length === 0 || buffer.length > IMAGE_SEARCH_CONFIG.SERPAPI_UPLOAD_MAX_BYTES) {
    return null;
  }

  try {
    const form = new FormData();
    const blob = new Blob([buffer], { type: mime });
    form.append("image", blob, `product-query.${ext}`);
    form.append("api_key", apiKey);

    const res = await fetch(`${IMAGE_SEARCH_CONFIG.SERPAPI_BASE_URL}/image`, {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(IMAGE_SEARCH_CONFIG.UPLOAD_TIMEOUT_MS),
    });

    if (!res.ok) return null;
    const json = (await res.json()) as { image_id?: string };
    return json?.image_id ? String(json.image_id) : null;
  } catch {
    return null;
  }
};

// =========================================================================
// STAGE 2A: REVERSE IMAGE SEARCH VIA SERPAPI GOOGLE LENS
// =========================================================================

const parseGoogleLensPayload = (
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  json: Record<string, any> | null,
  isExactPass: boolean,
  brandHint?: string | null
): {
  detectedQuery: string | null;
  results: TExternalSearchResult[];
} => {
  if (!json || typeof json !== "object") {
    return { detectedQuery: null, results: [] };
  }

  let detectedQuery: string | null = null;
  const kgRaw = json.knowledge_graph as Record<string, unknown> | Record<string, unknown>[] | undefined;
  const kgList = Array.isArray(kgRaw) ? kgRaw : kgRaw && typeof kgRaw === "object" ? [kgRaw] : [];
  if (kgList[0]?.title) {
    detectedQuery = String(kgList[0].title).trim();
  } else if (Array.isArray(json.related_content) && json.related_content[0]?.query) {
    detectedQuery = String(json.related_content[0].query).trim();
  }

  const out: TExternalSearchResult[] = [];
  const rawList: Array<Record<string, any>> = isExactPass
    ? Array.isArray(json.exact_matches)
      ? json.exact_matches
      : []
    : [
        ...(Array.isArray(json.exact_matches)
          ? json.exact_matches.map((m: Record<string, unknown>) => ({ ...m, __exact: true }))
          : []),
        ...(Array.isArray(json.visual_matches) ? json.visual_matches : []),
      ];

  for (const item of rawList.slice(0, 12)) {
    const link = String(item?.link || "").trim();
    const title = String(item?.title || "").trim();
    if (!link || !title || !isSafeExternalHttpUrl(link)) continue;
    const domain = extractDomain(link);
    if (domainMatchesList(domain, IMAGE_SEARCH_CONFIG.EXCLUDED_NOISE_DOMAINS)) {
      continue;
    }

    const priceVal =
      typeof item?.price === "object" && item?.price !== null
        ? item.price.value
        : typeof item?.price === "string"
        ? item.price
        : undefined;
    const isExact = Boolean(isExactPass || item?.__exact);

    out.push({
      title,
      url: link,
      domain,
      snippet: [item?.source, priceVal].filter(Boolean).join(" - "),
      sourceEngine: "serpapi_google_lens",
      sourceType: classifySourceType(domain, link, brandHint),
      relevanceScore: isExact ? 38 : 28,
      matchType: isExact ? "exact" : "similar",
      isExactLensMatch: isExact,
      priceHint: priceVal ? String(priceVal) : undefined,
      sourceLabel: item?.source ? String(item.source) : undefined,
    });
  }

  return { detectedQuery, results: out };
};

/**
 * Execute reverse image search through SerpAPI Google Lens (exact_matches first, then visual_matches/all)
 * with fallback to google_reverse_image when needed.
 */
const searchByImageReverse = async (
  imageInput: string,
  state: TSerpApiPipelineState,
  brandHint?: string | null
): Promise<{
  detectedQuery: string | null;
  results: TExternalSearchResult[];
}> => {
  if (!getSerpApiKey()) {
    return { detectedQuery: null, results: [] };
  }

  let lensAuthParams: { url?: string; image_id?: string } | null = null;
  if (imageInput.startsWith("data:image/")) {
    const imageId = await uploadBase64ToSerpApiImage(imageInput, state);
    if (imageId) {
      lensAuthParams = { image_id: imageId };
    } else {
      pushWarning(
        state,
        "Base64 image exceeds SerpAPI direct upload size or lacks a public URL; using visual text queries for product research."
      );
      return { detectedQuery: null, results: [] };
    }
  } else if (isSafeExternalHttpUrl(imageInput)) {
    // Reuses Cloudinary HTTPS secure_url directly when image was uploaded
    lensAuthParams = { url: imageInput };
  } else {
    return { detectedQuery: null, results: [] };
  }

  const results: TExternalSearchResult[] = [];
  let detectedQuery: string | null = null;

  // Step 1: Search identical matches first via Google Lens exact_matches
  const exactJson = await executeSerpApiQuery(
    {
      engine: "google_lens",
      type: "exact_matches",
      hl: "en",
      country: "us",
      ...lensAuthParams,
    },
    "serpapi_google_lens",
    state,
    IMAGE_SEARCH_CONFIG.REVERSE_IMAGE_TIMEOUT_MS
  );

  if (exactJson) {
    const parsedExact = parseGoogleLensPayload(exactJson, true, brandHint);
    detectedQuery = parsedExact.detectedQuery;
    results.push(...parsedExact.results);
  } else if (!state.quotaExceeded) {
    state.lensFailed = true;
  }

  // Step 2: If fewer than 3 exact matches or missing knowledge graph entity, run Lens visual_matches/all
  const hasStrongExactSet = results.length >= 3 && Boolean(detectedQuery);
  if (!hasStrongExactSet && !state.quotaExceeded && state.callsMade < state.maxCalls) {
    const allJson = await executeSerpApiQuery(
      {
        engine: "google_lens",
        type: "all",
        hl: "en",
        country: "us",
        ...lensAuthParams,
      },
      "serpapi_google_lens",
      state,
      IMAGE_SEARCH_CONFIG.REVERSE_IMAGE_TIMEOUT_MS
    );

    if (allJson) {
      const parsedAll = parseGoogleLensPayload(allJson, false, brandHint);
      detectedQuery = detectedQuery || parsedAll.detectedQuery;
      results.push(...parsedAll.results);
    } else if (!state.quotaExceeded) {
      state.lensFailed = true;
    }
  }

  // Step 3: Secondary fallback to classic Google Reverse Image if Lens produced nothing
  if (
    results.length === 0 &&
    lensAuthParams.url &&
    !state.quotaExceeded &&
    state.callsMade < state.maxCalls
  ) {
    const reverseJson = await executeSerpApiQuery<any>(
      {
        engine: "google_reverse_image",
        image_url: lensAuthParams.url,
        gl: "us",
        hl: "en",
      },
      "serpapi_google_reverse_image",
      state,
      IMAGE_SEARCH_CONFIG.REVERSE_IMAGE_TIMEOUT_MS
    );

    if (reverseJson) {
      if (reverseJson?.knowledge_graph?.title) {
        detectedQuery = detectedQuery || String(reverseJson.knowledge_graph.title).trim();
      }
      const inlineImages = Array.isArray(reverseJson?.image_results)
        ? reverseJson.image_results
        : [];
      for (const item of inlineImages.slice(0, 8)) {
        const link = String(item?.link || "").trim();
        const title = String(item?.title || "").trim();
        if (!link || !title || !isSafeExternalHttpUrl(link)) continue;
        const domain = extractDomain(link);
        if (domainMatchesList(domain, IMAGE_SEARCH_CONFIG.EXCLUDED_NOISE_DOMAINS)) {
          continue;
        }
        results.push({
          title,
          url: link,
          domain,
          snippet: String(item?.snippet || "").trim(),
          sourceEngine: "serpapi_google_reverse_image",
          sourceType: classifySourceType(domain, link, brandHint),
          relevanceScore: 22,
          matchType: "similar",
        });
      }
    }
  }

  return { detectedQuery, results };
};

// =========================================================================
// STAGE 2B: SERPAPI SHOPPING, IMMERSIVE PRODUCT, GOOGLE & MARKETPLACES
// =========================================================================

const MERCHANT_DOMAIN_MAP: Array<{ pattern: RegExp; domain: string; type: TExternalSourceType }> = [
  { pattern: /\bamazon\b/i, domain: "amazon.com", type: "ecommerce" },
  { pattern: /\bwalmart\b/i, domain: "walmart.com", type: "ecommerce" },
  { pattern: /\bebay\b/i, domain: "ebay.com", type: "ecommerce" },
  { pattern: /\baliexpress\b/i, domain: "aliexpress.com", type: "ecommerce" },
  { pattern: /\balibaba\b/i, domain: "alibaba.com", type: "ecommerce" },
  { pattern: /\bbest\s*buy\b/i, domain: "bestbuy.com", type: "ecommerce" },
  { pattern: /\btarget\b/i, domain: "target.com", type: "ecommerce" },
  { pattern: /\bb\s*&\s*h\b/i, domain: "bhphotovideo.com", type: "ecommerce" },
  { pattern: /\bnewegg\b/i, domain: "newegg.com", type: "ecommerce" },
  { pattern: /\badorama\b/i, domain: "adorama.com", type: "ecommerce" },
];

const resolveShoppingMerchantDomain = (
  rawUrl: string,
  sourceLabel?: string
): { domain: string; isGoogleRedirect: boolean; inferredType?: TExternalSourceType } => {
  const urlDomain = extractDomain(rawUrl);
  const isGoogleRedirect = !urlDomain || urlDomain === "google.com" || urlDomain.endsWith(".google.com");

  if (!isGoogleRedirect) {
    return { domain: urlDomain, isGoogleRedirect: false };
  }

  const label = (sourceLabel || "").trim();
  for (const entry of MERCHANT_DOMAIN_MAP) {
    if (entry.pattern.test(label)) {
      return { domain: entry.domain, isGoogleRedirect: true, inferredType: entry.type };
    }
  }

  const slug = label.toLowerCase().replace(/[^a-z0-9.-]+/g, "");
  return {
    domain: slug || urlDomain || "google.com",
    isGoogleRedirect: true,
    inferredType: label ? "ecommerce" : undefined,
  };
};

const searchGoogleShopping = async (
  query: string,
  state: TSerpApiPipelineState,
  brandHint?: string | null
): Promise<TExternalSearchResult[]> => {
  if (!query.trim()) return [];
  const json = await executeSerpApiQuery<any>(
    {
      engine: "google_shopping",
      q: query,
      gl: "us",
      hl: "en",
    },
    "serpapi_google_shopping",
    state
  );

  if (!json) return [];
  const items = Array.isArray(json.shopping_results) ? json.shopping_results : [];
  const out: TExternalSearchResult[] = [];

  for (const item of items.slice(0, 10)) {
    const link = String(item?.product_link || item?.link || "").trim();
    const title = String(item?.title || "").trim();
    if (!title || !link || !isSafeExternalHttpUrl(link)) continue;

    const sourceLabel = item?.source ? String(item.source).trim() : undefined;
    const merchant = resolveShoppingMerchantDomain(link, sourceLabel);
    const extensions = Array.isArray(item?.extensions)
      ? item.extensions.map((e: unknown) => String(e).trim()).filter(Boolean)
      : [];
    const snippetParts = [sourceLabel, item?.price, ...extensions, item?.snippet].filter(
      Boolean
    );

    out.push({
      title,
      url: link,
      domain: merchant.domain,
      snippet: snippetParts.join(" | "),
      sourceEngine: "serpapi_google_shopping",
      sourceType:
        merchant.inferredType ||
        classifySourceType(merchant.domain, link, brandHint),
      relevanceScore: 26,
      matchType: "similar",
      immersiveToken: item?.immersive_product_page_token
        ? String(item.immersive_product_page_token)
        : undefined,
      priceHint: item?.price ? String(item.price) : undefined,
      rating: typeof item?.rating === "number" ? item.rating : undefined,
      reviewsCount: typeof item?.reviews === "number" ? item.reviews : undefined,
      sourceLabel,
      extensions,
    });
  }

  return out;
};

const searchGoogleWeb = async (
  query: string,
  state: TSerpApiPipelineState,
  brandHint?: string | null
): Promise<{
  results: TExternalSearchResult[];
  knowledgeSource: TExtractedProductSource | null;
}> => {
  if (!query.trim()) return { results: [], knowledgeSource: null };
  const json = await executeSerpApiQuery<any>(
    {
      engine: "google",
      q: query,
      gl: "us",
      hl: "en",
      num: 10,
    },
    "serpapi_google_search",
    state
  );

  if (!json) return { results: [], knowledgeSource: null };
  const out: TExternalSearchResult[] = [];
  let knowledgeSource: TExtractedProductSource | null = null;

  // Capture Google Knowledge Graph product facts if present
  const kg = json.knowledge_graph;
  if (kg && typeof kg === "object" && kg.title && kg.website && isSafeExternalHttpUrl(kg.website)) {
    const kgSpecs: Record<string, string> = {};
    for (const [k, v] of Object.entries(kg)) {
      if (
        typeof v === "string" &&
        v.trim() &&
        !["title", "type", "description", "website", "image", "kgmid"].includes(k)
      ) {
        kgSpecs[k.replace(/_/g, " ")] = v.trim();
      }
    }
    const kgDomain = extractDomain(kg.website);
    knowledgeSource = {
      url: String(kg.website),
      domain: kgDomain,
      sourceEngine: "serpapi_google_search",
      sourceType: classifySourceType(kgDomain, String(kg.website), brandHint, true),
      title: String(kg.title).trim(),
      brand: brandHint || null,
      model: null,
      description: typeof kg.description === "string" ? kg.description.trim() : null,
      features: [],
      specifications: kgSpecs,
      materials: kgSpecs["material"] ? [kgSpecs["material"]] : [],
      dimensions: kgSpecs["dimensions"] || null,
      weight: kgSpecs["weight"] || null,
      colorOptions: [],
      compatibility: [],
      packageContents: [],
      snippet: String(kg.description || kg.title),
      extractionMethod: "serpapi_knowledge_graph",
      matchScore: 65,
      matchType: "similar",
      matchConfidence: "medium",
    };
  }

  const organic = Array.isArray(json.organic_results) ? json.organic_results : [];
  for (const item of organic.slice(0, 10)) {
    const link = String(item?.link || "").trim();
    const title = String(item?.title || "").trim();
    if (!link || !title || !isSafeExternalHttpUrl(link)) continue;
    if (NON_PRODUCT_EXT_PATTERN.test(link)) continue;
    const domain = extractDomain(link);
    if (domainMatchesList(domain, IMAGE_SEARCH_CONFIG.EXCLUDED_NOISE_DOMAINS)) {
      continue;
    }

    const richExt = Array.isArray(item?.rich_snippet?.top?.extensions)
      ? item.rich_snippet.top.extensions
      : [];
    const bottomExt = Array.isArray(item?.rich_snippet?.bottom?.extensions)
      ? item.rich_snippet.bottom.extensions
      : [];
    const extensions = [...richExt, ...bottomExt]
      .map((x: unknown) => String(x).trim())
      .filter(Boolean);

    out.push({
      title,
      url: link,
      domain,
      snippet: [item?.snippet, ...extensions].filter(Boolean).join(" | "),
      sourceEngine: "serpapi_google_search",
      sourceType: classifySourceType(domain, link, brandHint),
      relevanceScore: 22,
      matchType: "unknown",
      extensions,
    });
  }

  return { results: out, knowledgeSource };
};

const searchMarketplaceEngines = async (
  query: string,
  state: TSerpApiPipelineState,
  brandHint?: string | null
): Promise<TExternalSearchResult[]> => {
  if (!query.trim() || state.quotaExceeded || state.callsMade >= state.maxCalls) {
    return [];
  }

  const out: TExternalSearchResult[] = [];

  // Query Amazon via SerpAPI when budget allows
  const amazonJson = await executeSerpApiQuery<any>(
    { engine: "amazon", amazon_domain: "amazon.com", k: query },
    "serpapi_amazon",
    state
  );

  if (amazonJson?.organic_results && Array.isArray(amazonJson.organic_results)) {
    for (const item of amazonJson.organic_results.slice(0, 4)) {
      const link = String(item?.link || item?.link_clean || "").trim();
      const title = String(item?.title || "").trim();
      if (!link || !title || !isSafeExternalHttpUrl(link)) continue;
      out.push({
        title,
        url: link,
        domain: "amazon.com",
        snippet: [
          item?.price?.raw,
          item?.rating ? `Rating: ${item.rating}` : "",
          item?.ratings_total ? `(${item.ratings_total} reviews)` : "",
        ]
          .filter(Boolean)
          .join(" "),
        sourceEngine: "serpapi_amazon",
        sourceType: "ecommerce",
        relevanceScore: 25,
        matchType: "similar",
        priceHint: item?.price?.raw ? String(item.price.raw) : undefined,
        rating: typeof item?.rating === "number" ? item.rating : undefined,
        reviewsCount: typeof item?.ratings_total === "number" ? item.ratings_total : undefined,
        asin: item?.asin ? String(item.asin) : undefined,
      });
    }
  }

  // Optionally check Walmart or eBay via SerpAPI when budget allows
  if (!state.quotaExceeded && state.callsMade + 1 < state.maxCalls) {
    const walmartJson = await executeSerpApiQuery<any>(
      { engine: "walmart", query },
      "serpapi_walmart",
      state
    );
    if (walmartJson?.organic_results && Array.isArray(walmartJson.organic_results)) {
      for (const item of walmartJson.organic_results.slice(0, 3)) {
        const link = String(item?.product_page_url || "").trim();
        const title = String(item?.title || "").trim();
        if (!link || !title || !isSafeExternalHttpUrl(link)) continue;
        out.push({
          title,
          url: link,
          domain: "walmart.com",
          snippet: [
            item?.primary_offer?.offer_price
              ? `$${item.primary_offer.offer_price}`
              : "",
            item?.description || "",
          ]
            .filter(Boolean)
            .join(" - "),
          sourceEngine: "serpapi_walmart",
          sourceType: "ecommerce",
          relevanceScore: 24,
          matchType: "similar",
          rating: typeof item?.rating === "number" ? item.rating : undefined,
          reviewsCount: typeof item?.reviews === "number" ? item.reviews : undefined,
        });
      }
    }
  }

  if (
    out.length < 3 &&
    !state.quotaExceeded &&
    state.callsMade + 1 < state.maxCalls
  ) {
    const ebayJson = await executeSerpApiQuery<any>(
      { engine: "ebay", _nkw: query },
      "serpapi_ebay",
      state
    );
    if (ebayJson?.organic_results && Array.isArray(ebayJson.organic_results)) {
      for (const item of ebayJson.organic_results.slice(0, 3)) {
        const link = String(item?.link || "").trim();
        const title = String(item?.title || "").trim();
        if (!link || !title || !isSafeExternalHttpUrl(link)) continue;
        out.push({
          title,
          url: link,
          domain: "ebay.com",
          snippet: [item?.subtitle, item?.price?.raw, item?.condition]
            .filter(Boolean)
            .join(" - "),
          sourceEngine: "serpapi_ebay",
          sourceType: "ecommerce",
          relevanceScore: 22,
          matchType: "similar",
          priceHint: item?.price?.raw ? String(item.price.raw) : undefined,
        });
      }
    }
  }

  // Suppress unused warning on brandHint if only used inside amazon/walmart context
  void brandHint;

  return out;
};

// =========================================================================
// IMMERSIVE PRODUCT EXTRACTION & STRUCTURED FACT PARSING
// =========================================================================

const parseAttributePairsIntoFields = (
  specs: Record<string, string>,
  out: {
    materials: string[];
    dimensions: string | null;
    weight: string | null;
    colorOptions: string[];
    compatibility: string[];
    packageContents: string[];
    model: string | null;
  }
): void => {
  for (const [rawKey, rawVal] of Object.entries(specs)) {
    const key = rawKey.toLowerCase();
    const val = rawVal.trim();
    if (!val) continue;

    if (/\b(material|materials|fabric|shell|frame|body|lining|upper)\b/.test(key)) {
      if (!out.materials.includes(val)) out.materials.push(val);
    }
    if (!out.dimensions && /\b(dimensions?|size|measurements?|length|width|height)\b/.test(key)) {
      out.dimensions = val;
    }
    if (!out.weight && /\b(weight|mass)\b/.test(key)) {
      out.weight = val;
    }
    if (/\b(color|colour|finish)\b/.test(key)) {
      for (const c of val.split(/[,/]/).map((s) => s.trim()).filter(Boolean)) {
        if (!out.colorOptions.includes(c)) out.colorOptions.push(c);
      }
    }
    if (/\b(compatib|works with|supported|fitment)\b/.test(key)) {
      if (!out.compatibility.includes(val)) out.compatibility.push(val);
    }
    if (/\b(in the box|package contents?|included|box contents?)\b/.test(key)) {
      for (const p of val.split(/[,;]/).map((s) => s.trim()).filter(Boolean)) {
        if (!out.packageContents.includes(p)) out.packageContents.push(p);
      }
    }
    if (!out.model && /\b(model|model number|part number|mpn|sku)\b/.test(key)) {
      out.model = val;
    }
  }
};

const fetchImmersiveProductSource = async (
  candidate: TExternalSearchResult,
  visualAnalysis: TVisualProductAnalysis,
  state: TSerpApiPipelineState,
  brandHint?: string | null
): Promise<TExtractedProductSource | null> => {
  if (!candidate.immersiveToken) return null;

  const json = await executeSerpApiQuery<any>(
    {
      engine: "google_immersive_product",
      page_token: candidate.immersiveToken,
      more_stores: "true",
    },
    "serpapi_google_immersive",
    state
  );

  const pr = json?.product_results;
  if (!pr || typeof pr !== "object") return null;

  const about = pr.about_the_product && typeof pr.about_the_product === "object"
    ? pr.about_the_product
    : {};
  const stores = Array.isArray(pr.stores) ? pr.stores : [];
  const primaryLink = String(
    about.link || stores[0]?.link || candidate.url || ""
  ).trim();
  if (!primaryLink || !isSafeExternalHttpUrl(primaryLink)) return null;

  const domain = extractDomain(primaryLink);
  const effectiveBrand =
    (typeof pr.brand === "string" && pr.brand.trim()) || brandHint || null;
  const sourceType = classifySourceType(
    domain,
    primaryLink,
    effectiveBrand,
    Boolean(about.link)
  );

  const features: string[] = [];
  if (Array.isArray(pr.features)) {
    for (const f of pr.features) {
      if (typeof f === "string" && f.trim()) features.push(f.trim());
      else if (f && typeof f === "object" && (f.title || f.value)) {
        features.push(
          [f.title, f.value].filter(Boolean).join(": ").trim()
        );
      }
    }
  }
  if (Array.isArray(about.features)) {
    for (const f of about.features) {
      const text = typeof f === "string" ? f.trim() : String(f?.value || f?.title || "").trim();
      if (text && !features.includes(text)) features.push(text);
    }
  }

  const specifications: Record<string, string> = {};
  const ingestSpecMap = (specInput: any) => {
    if (!specInput) return;
    if (Array.isArray(specInput)) {
      for (const entry of specInput) {
        if (!entry || typeof entry !== "object") continue;
        if (Array.isArray(entry.items)) {
          ingestSpecMap(entry.items);
          continue;
        }
        const k = String(entry.name || entry.title || entry.key || "").trim();
        const v = String(entry.value || "").trim();
        if (k && v && !specifications[k]) specifications[k] = v;
      }
    } else if (typeof specInput === "object") {
      for (const [k, v] of Object.entries(specInput)) {
        if (v && typeof v === "object" && !Array.isArray(v)) {
          ingestSpecMap(v);
        } else if (typeof v === "string" || typeof v === "number") {
          const valStr = String(v).trim();
          if (k.trim() && valStr && !specifications[k.trim()]) {
            specifications[k.trim()] = valStr;
          }
        }
      }
    }
  };
  ingestSpecMap(pr.specifications);
  ingestSpecMap(about.specifications);

  const parsedFields = {
    materials: [] as string[],
    dimensions: null as string | null,
    weight: null as string | null,
    colorOptions: [] as string[],
    compatibility: [] as string[],
    packageContents: [] as string[],
    model: null as string | null,
  };
  parseAttributePairsIntoFields(specifications, parsedFields);

  const description =
    typeof about.description === "string" && about.description.trim()
      ? about.description.trim()
      : typeof pr.description === "string" && pr.description.trim()
      ? pr.description.trim()
      : candidate.snippet || null;

  const storeNames = stores
    .slice(0, 5)
    .map((s: any) => [s?.name, s?.price].filter(Boolean).join(" "))
    .filter(Boolean)
    .join(", ");

  return validateExtractedSource(
    {
      url: primaryLink,
      domain,
      sourceEngine: "serpapi_google_immersive",
      sourceType,
      title: String(pr.title || about.title || candidate.title).trim(),
      brand: effectiveBrand,
      model: parsedFields.model,
      description,
      features: features.slice(0, 10),
      specifications,
      materials: parsedFields.materials,
      dimensions: parsedFields.dimensions,
      weight: parsedFields.weight,
      colorOptions: parsedFields.colorOptions,
      compatibility: parsedFields.compatibility,
      packageContents: parsedFields.packageContents,
      priceHint: pr.price_range ? String(pr.price_range) : candidate.priceHint,
      rating: typeof pr.rating === "number" ? pr.rating : candidate.rating,
      reviewsCount: typeof pr.reviews === "number" ? pr.reviews : candidate.reviewsCount,
      snippet: [description, storeNames ? `Available at: ${storeNames}` : ""]
        .filter(Boolean)
        .join(" | ")
        .slice(0, IMAGE_SEARCH_CONFIG.MAX_SOURCE_TEXT_CHARS),
      extractionMethod: "serpapi_immersive",
      matchScore: candidate.relevanceScore + 18,
      matchType: candidate.matchType,
    },
    visualAnalysis
  );
};

// =========================================================================
// RANKING, RELEVANCE FILTERING, AND MULTI-SOURCE CONFLICT VERIFICATION
// =========================================================================

const rankAndFilterSearchResults = (
  rawResults: TExternalSearchResult[],
  visualAnalysis: TVisualProductAnalysis,
  hints: TProductContentInput,
  reverseDetectedQuery: string | null
): TExternalSearchResult[] => {
  const brandTokens = tokenize(visualAnalysis.visibleBrand || hints.brand || "");
  const modelTokens = tokenize(visualAnalysis.visibleModel || "");
  const directTypeTokens = tokenize(
    [
      visualAnalysis.productType,
      ...(visualAnalysis.productNameClues || []),
      visualAnalysis.estimatedCategory || "",
      hints.title || "",
      hints.category || "",
      reverseDetectedQuery || "",
    ].join(" ")
  );
  const directTypeSet = new Set(directTypeTokens);
  const expandedTypeTokens = expandTypeSynonyms(directTypeTokens);

  const deduped = new Map<string, TExternalSearchResult>();

  for (const item of rawResults) {
    if (!isSafeExternalHttpUrl(item.url) || NON_PRODUCT_EXT_PATTERN.test(item.url)) {
      continue;
    }

    const rawHaystack = `${item.title} ${item.snippet} ${item.url}`;
    const haystack = rawHaystack.toLowerCase();
    const hayTokens = extractComparableTokens(rawHaystack);
    let tokenOverlapScore = 0;
    let matchedCoreTokens = 0;

    for (const token of brandTokens) {
      if (haystack.includes(token)) {
        tokenOverlapScore += 25;
        matchedCoreTokens++;
      }
    }
    for (const token of modelTokens) {
      if (haystack.includes(token)) {
        tokenOverlapScore += 35;
        matchedCoreTokens++;
      }
    }
    for (const token of expandedTypeTokens) {
      if (textMatchesTypeToken(haystack, hayTokens, token)) {
        tokenOverlapScore += directTypeSet.has(token) ? 10 : 6;
        matchedCoreTokens++;
      }
    }

    const isReverseVisualEngine =
      item.sourceEngine === "serpapi_google_lens" ||
      item.sourceEngine === "serpapi_google_reverse_image";

    if (matchedCoreTokens === 0 && directTypeTokens.length > 0 && !isReverseVisualEngine) {
      continue;
    }

    if (
      visualAnalysis.visibleBrand &&
      brandTokens.length > 0 &&
      !brandTokens.some((b) => haystack.includes(b))
    ) {
      tokenOverlapScore -= 15;
    }

    let tierScore = 0;
    if (item.sourceType === "official_manufacturer") tierScore = 30;
    else if (item.sourceType === "official_brand") tierScore = 26;
    else if (item.sourceType === "ecommerce") tierScore = 20;
    else if (item.sourceType === "specification") tierScore = 15;

    const engineBoost =
      item.isExactLensMatch
        ? 20
        : item.sourceEngine === "serpapi_google_lens" ||
          item.sourceEngine === "serpapi_google_shopping"
        ? 12
        : 6;

    const totalScore = Math.max(0, tokenOverlapScore + tierScore + engineBoost);
    if (totalScore < IMAGE_SEARCH_CONFIG.MIN_RELEVANCE_SCORE) {
      continue;
    }

    const hasExactModel =
      modelTokens.length > 0 && modelTokens.every((m) => haystack.includes(m));
    const isCommercialOrSpecSource = item.sourceType !== "web";
    const matchType: "exact" | "similar" | "unknown" =
      (item.isExactLensMatch && (isCommercialOrSpecSource || hasExactModel)) ||
      hasExactModel
        ? "exact"
        : item.isExactLensMatch ||
          (matchedCoreTokens >= 1 &&
            (matchedCoreTokens >= 2 ||
              isReverseVisualEngine ||
              item.sourceEngine === "serpapi_google_shopping"))
        ? "similar"
        : "unknown";

    const key = normalizeUrlKey(item.url);
    const existing = deduped.get(key);
    if (!existing || totalScore > existing.relevanceScore) {
      deduped.set(key, {
        ...item,
        relevanceScore: totalScore,
        matchType,
        immersiveToken: item.immersiveToken || existing?.immersiveToken,
      });
    }
  }

  const sorted = Array.from(deduped.values()).sort(
    (a, b) => b.relevanceScore - a.relevanceScore
  );

  // Limit max 2 candidates per domain to preserve independent source corroboration
  const domainCounts = new Map<string, number>();
  const diverse: TExternalSearchResult[] = [];
  for (const item of sorted) {
    const count = domainCounts.get(item.domain) || 0;
    if (count >= 2) continue;
    domainCounts.set(item.domain, count + 1);
    diverse.push(item);
  }

  return diverse.slice(0, IMAGE_SEARCH_CONFIG.MAX_CANDIDATES_TO_KEEP);
};

const validateExtractedSource = (
  source: Omit<TExtractedProductSource, "matchConfidence">,
  visualAnalysis: TVisualProductAnalysis
): TExtractedProductSource | null => {
  const visibleBrand = visualAnalysis.visibleBrand?.toLowerCase() || "";

  if (
    visibleBrand &&
    source.brand &&
    source.brand.toLowerCase() !== visibleBrand &&
    !source.brand.toLowerCase().includes(visibleBrand) &&
    !visibleBrand.includes(source.brand.toLowerCase()) &&
    !`${source.title || ""} ${source.description || ""}`
      .toLowerCase()
      .includes(visibleBrand)
  ) {
    return null;
  }

  const rawCombinedText = `${source.title || ""} ${source.description || ""} ${
    source.snippet || ""
  }`;
  const combinedText = rawCombinedText.toLowerCase();
  const combinedTokens = extractComparableTokens(rawCombinedText);

  const directTypeTokens = tokenize(
    [
      visualAnalysis.productType,
      ...(visualAnalysis.productNameClues || []),
      visualAnalysis.estimatedCategory || "",
    ].join(" ")
  );
  const expandedTypeTokens = expandTypeSynonyms(directTypeTokens);
  let overlap = 0;
  for (const token of expandedTypeTokens) {
    if (textMatchesTypeToken(combinedText, combinedTokens, token)) {
      overlap++;
    }
  }

  const hasVisibleBrandMatch = visibleBrand
    ? combinedText.includes(visibleBrand)
    : false;
  const hasVisibleModelMatch = visualAnalysis.visibleModel
    ? combinedText.includes(visualAnalysis.visibleModel.toLowerCase())
    : false;

  if (
    expandedTypeTokens.size > 0 &&
    overlap === 0 &&
    !hasVisibleBrandMatch &&
    !hasVisibleModelMatch
  ) {
    return null;
  }

  const resolvedMatchType: "exact" | "similar" | "unknown" =
    source.matchType === "exact" || hasVisibleModelMatch
      ? "exact"
      : overlap >= 1 || hasVisibleBrandMatch
      ? "similar"
      : "unknown";

  const matchConfidence: "high" | "medium" | "low" =
    hasVisibleModelMatch || (resolvedMatchType === "exact" && (hasVisibleBrandMatch || overlap >= 1))
      ? "high"
      : overlap >= 1 || source.extractionMethod === "serpapi_immersive"
      ? "medium"
      : "low";

  return {
    ...source,
    matchType: resolvedMatchType,
    matchConfidence,
  };
};

const canonicalizeSpecAttribute = (key: string): string => {
  const normalized = key.toLowerCase().trim();
  if (/^(product dimensions?|dimensions?|size)$/.test(normalized)) return "Dimensions";
  if (/^(item weight|weight)$/.test(normalized)) return "Weight";
  if (/^(material|materials|fabric|composition)$/.test(normalized)) return "Material";
  if (/^(model|model number|part number|mpn|item model number)$/.test(normalized)) {
    return "Model";
  }
  if (/^(color|colour)$/.test(normalized)) return "Color";
  return key.trim();
};

const normalizeComparableValue = (val: string): string =>
  val.toLowerCase().replace(/[^a-z0-9.]+/g, " ").trim();

const SOURCE_TIER_PRIORITY: Record<TExternalSourceType, number> = {
  official_manufacturer: 5,
  official_brand: 4,
  specification: 3,
  ecommerce: 2,
  web: 1,
};

/**
 * Deterministically cross-check extracted sources, resolve official manufacturer priority,
 * flag specification conflicts, and strictly separate exact matches from visually similar references.
 */
const verifyExternalSources = (
  sources: TExtractedProductSource[],
  visualAnalysis: TVisualProductAnalysis,
  userInput: TProductContentInput
): TProductVerifiedDetails => {
  const highOrExactSources = sources.filter(
    (s) => s.matchType === "exact" && s.matchConfidence !== "low"
  );

  const matchStatus: TVerifiedMatchStatus =
    sources.length === 0
      ? "unverified"
      : highOrExactSources.length > 0
      ? "exact_match"
      : "similar_product_only";

  const sourceSummaries = sources.map((src) => ({
    title: src.title || src.domain,
    url: src.url,
    domain: src.domain,
    sourceEngine: src.sourceEngine,
    sourceType: src.sourceType,
    matchType: src.matchType,
    matchConfidence: src.matchConfidence,
    snippet: src.description || src.snippet.slice(0, 220),
  }));

  // Guardrail: never promote specifications/dimensions/brand from visually similar items into confirmed facts
  if (matchStatus !== "exact_match") {
    return {
      matchStatus,
      title: null,
      brand: visualAnalysis.visibleBrand || userInput.brand || null,
      model: visualAnalysis.visibleModel || null,
      description: null,
      features: [],
      specifications: {},
      materials: [],
      dimensions: null,
      weight: null,
      colorOptions: [],
      compatibility: [],
      packageContents: [],
      conflictingSpecifications: [],
      similarProducts: sources.slice(0, 5).map((src) => ({
        title: src.title || src.domain,
        url: src.url,
        domain: src.domain,
        sourceType: src.sourceType,
        priceHint: src.priceHint || null,
        note: "Visually similar reference listing only; exact match not established.",
      })),
      sources: sourceSummaries,
    };
  }

  // Sort exact-match sources by manufacturer priority -> confidence -> matchScore
  const orderedExact = [...sources].sort(
    (a, b) =>
      SOURCE_TIER_PRIORITY[b.sourceType] - SOURCE_TIER_PRIORITY[a.sourceType] ||
      (b.matchConfidence === "high" ? 1 : 0) - (a.matchConfidence === "high" ? 1 : 0) ||
      b.matchScore - a.matchScore
  );

  const bestOfficialOrTop = orderedExact[0];
  const specBucket = new Map<
    string,
    Array<{ value: string; normalized: string; source: TExtractedProductSource }>
  >();

  for (const src of orderedExact) {
    const combinedSpecs: Record<string, string> = { ...src.specifications };
    if (src.dimensions && !combinedSpecs["Dimensions"]) {
      combinedSpecs["Dimensions"] = src.dimensions;
    }
    if (src.weight && !combinedSpecs["Weight"]) {
      combinedSpecs["Weight"] = src.weight;
    }
    if (src.materials.length > 0 && !combinedSpecs["Material"]) {
      combinedSpecs["Material"] = src.materials.join(", ");
    }

    for (const [rawKey, rawVal] of Object.entries(combinedSpecs)) {
      const attr = canonicalizeSpecAttribute(rawKey);
      const norm = normalizeComparableValue(rawVal);
      if (!attr || !norm) continue;
      const list = specBucket.get(attr) || [];
      list.push({ value: rawVal, normalized: norm, source: src });
      specBucket.set(attr, list);
    }
  }

  const confirmedSpecs: Record<string, string> = {};
  const conflictingSpecifications: TSpecificationConflict[] = [];

  for (const [attr, entries] of specBucket.entries()) {
    const distinctMap = new Map<string, (typeof entries)[number][]>();
    for (const entry of entries) {
      const group = distinctMap.get(entry.normalized) || [];
      group.push(entry);
      distinctMap.set(entry.normalized, group);
    }

    if (distinctMap.size === 1) {
      confirmedSpecs[attr] = entries[0].value;
      continue;
    }

    // Multiple conflicting values across sources
    const officialEntry = entries.find(
      (e) =>
        e.source.sourceType === "official_manufacturer" ||
        e.source.sourceType === "official_brand"
    );

    const groups = Array.from(distinctMap.values()).sort(
      (a, b) => b.length - a.length
    );

    let resolvedValue: string | null = null;
    let resolutionReason =
      "Unresolved conflict across external sources; excluded from confirmed specifications.";

    if (officialEntry) {
      resolvedValue = officialEntry.value;
      resolutionReason = `Prioritized official source (${officialEntry.source.domain}) over conflicting marketplace listing(s).`;
      confirmedSpecs[attr] = resolvedValue;
    } else if (groups[0].length >= 2 && groups[0].length > groups[1].length) {
      resolvedValue = groups[0][0].value;
      resolutionReason = `Resolved by majority agreement across ${groups[0].length} independent sources.`;
      confirmedSpecs[attr] = resolvedValue;
    }

    conflictingSpecifications.push({
      attribute: attr,
      resolvedValue,
      resolutionReason,
      candidates: Array.from(distinctMap.values()).map((grp) => ({
        value: grp[0].value,
        sourceDomain: grp[0].source.domain,
        sourceType: grp[0].source.sourceType,
        url: grp[0].source.url,
      })),
    });
  }

  const materials = Array.from(
    new Set(orderedExact.flatMap((s) => s.materials))
  ).slice(0, 8);
  const colorOptions = Array.from(
    new Set(orderedExact.flatMap((s) => s.colorOptions))
  ).slice(0, 8);
  const compatibility = Array.from(
    new Set(orderedExact.flatMap((s) => s.compatibility))
  ).slice(0, 8);
  const packageContents = Array.from(
    new Set(orderedExact.flatMap((s) => s.packageContents))
  ).slice(0, 10);

  return {
    matchStatus,
    title: bestOfficialOrTop?.title || null,
    brand:
      orderedExact.find((s) => s.brand)?.brand ||
      visualAnalysis.visibleBrand ||
      userInput.brand ||
      null,
    model:
      orderedExact.find((s) => s.model)?.model ||
      visualAnalysis.visibleModel ||
      null,
    description: orderedExact.find((s) => s.description)?.description || null,
    features: Array.from(new Set(orderedExact.flatMap((s) => s.features))).slice(
      0,
      10
    ),
    specifications: confirmedSpecs,
    materials,
    dimensions: confirmedSpecs["Dimensions"] || null,
    weight: confirmedSpecs["Weight"] || null,
    colorOptions,
    compatibility,
    packageContents,
    ...(conflictingSpecifications.length > 0 ? { conflictingSpecifications } : {}),
    sources: sourceSummaries,
  };
};

// =========================================================================
// UNIFIED PRODUCT RESEARCH ENTRY POINT
// =========================================================================

const researchProductExternally = async (params: {
  primaryImageInput: string;
  visualAnalysis: TVisualProductAnalysis;
  userInput: TProductContentInput;
}): Promise<{
  reverseDetectedQuery: string | null;
  searchStatus: TSearchStatus;
  searchQueriesUsed: string[];
  enginesUsed: TExternalSearchEngine[];
  sourcesConsulted: number;
  extractedSources: TExtractedProductSource[];
  verifiedDetails: TProductVerifiedDetails;
  warnings: string[];
}> => {
  const { primaryImageInput, visualAnalysis, userInput } = params;
  const apiKey = getSerpApiKey();

  if (!apiKey) {
    const emptyVerified = verifyExternalSources([], visualAnalysis, userInput);
    return {
      reverseDetectedQuery: null,
      searchStatus: "not_configured",
      searchQueriesUsed: [],
      enginesUsed: [],
      sourcesConsulted: 0,
      extractedSources: [],
      verifiedDetails: emptyVerified,
      warnings: [
        "SERPAPI_API_KEY is not configured; skipped external Google Lens and Google Shopping verification.",
      ],
    };
  }

  const searchCacheKey = AiUtils.generateCacheKey(
    AI_CACHE_KEYS.PRODUCT_SEARCH_PREFIX,
    {
      image: primaryImageInput.slice(0, 120),
      brand: visualAnalysis.visibleBrand || userInput.brand || "",
      model: visualAnalysis.visibleModel || "",
      type: visualAnalysis.productType,
    }
  );

  if (!userInput.bypassCache) {
    const cached = await getCachedValue<
      Awaited<ReturnType<typeof researchProductExternally>>
    >(searchCacheKey);
    if (cached) {
      return cached;
    }
  }

  const state = createPipelineState();
  const brandHint = visualAnalysis.visibleBrand || userInput.brand || null;

  // Stage 2A: Reverse Image Search (Google Lens exact -> visual -> reverse image fallback)
  const reverseResult = await searchByImageReverse(
    primaryImageInput,
    state,
    brandHint
  );

  // Build prioritized queries for Shopping & Google Web Research
  const querySet = new Set<string>();
  const addQuery = (q?: string | null) => {
    const clean = (q || "").trim();
    if (clean.length >= 2) querySet.add(clean);
  };

  if (userInput.brand || userInput.title) {
    addQuery([userInput.brand, userInput.title].filter(Boolean).join(" "));
  }
  if (visualAnalysis.visibleBrand || visualAnalysis.visibleModel) {
    addQuery(
      [
        visualAnalysis.visibleBrand,
        visualAnalysis.visibleModel,
        visualAnalysis.productType,
      ]
        .filter(Boolean)
        .join(" ")
    );
  }
  if (
    reverseResult.detectedQuery &&
    (!visualAnalysis.visibleBrand ||
      reverseResult.detectedQuery
        .toLowerCase()
        .includes(visualAnalysis.visibleBrand.toLowerCase()))
  ) {
    addQuery(reverseResult.detectedQuery);
  }
  for (const sq of visualAnalysis.searchQueries) {
    addQuery(sq);
  }

  const queriesToRun = Array.from(querySet).slice(
    0,
    IMAGE_SEARCH_CONFIG.MAX_SEARCH_QUERIES
  );
  const primaryQuery = queriesToRun[0] || "";

  // Stage 2B: Google Shopping & Google Search (respecting SerpAPI quota)
  const [shoppingResults, googleWebResult] = await Promise.all([
    searchGoogleShopping(primaryQuery, state, brandHint),
    searchGoogleWeb(primaryQuery, state, brandHint),
  ]);

  let marketplaceResults: TExternalSearchResult[] = [];
  const hasRichCommercialHits =
    shoppingResults.length >= 3 ||
    reverseResult.results.some((r) => r.sourceType === "ecommerce");

  if (
    !hasRichCommercialHits &&
    primaryQuery &&
    !state.quotaExceeded &&
    state.callsMade < state.maxCalls
  ) {
    marketplaceResults = await searchMarketplaceEngines(
      primaryQuery,
      state,
      brandHint
    );
  }

  const rawMergedCandidates = [
    ...reverseResult.results,
    ...shoppingResults,
    ...googleWebResult.results,
    ...marketplaceResults,
  ];

  const rankedCandidates = rankAndFilterSearchResults(
    rawMergedCandidates,
    visualAnalysis,
    userInput,
    reverseResult.detectedQuery
  );

  // Stage 3: Extract detailed specs from top Google Immersive Shopping items & corroborate sources
  const extractedSources: TExtractedProductSource[] = [];
  if (googleWebResult.knowledgeSource) {
    const validatedKg = validateExtractedSource(
      googleWebResult.knowledgeSource,
      visualAnalysis
    );
    if (validatedKg) extractedSources.push(validatedKg);
  }

  const immersiveCandidates = rankedCandidates
    .filter((c) => Boolean(c.immersiveToken))
    .slice(0, IMAGE_SEARCH_CONFIG.MAX_IMMERSIVE_LOOKUPS);

  const immersiveResults = await Promise.all(
    immersiveCandidates.map((cand) =>
      fetchImmersiveProductSource(cand, visualAnalysis, state, brandHint)
    )
  );
  for (const item of immersiveResults) {
    if (item) extractedSources.push(item);
  }

  // Convert top non-immersive candidates cleanly from verified SerpAPI metadata (no ToS scraping)
  const seenUrls = new Set(extractedSources.map((s) => normalizeUrlKey(s.url)));
  for (const cand of rankedCandidates) {
    const key = normalizeUrlKey(cand.url);
    if (seenUrls.has(key)) continue;

    const methodMap: Record<
      TExternalSearchEngine,
      TExtractedProductSource["extractionMethod"]
    > = {
      serpapi_google_immersive: "serpapi_immersive",
      serpapi_google_shopping: "serpapi_shopping",
      serpapi_google_lens: "serpapi_lens",
      serpapi_google_reverse_image: "serpapi_lens",
      serpapi_google_search: "serpapi_google_organic",
      serpapi_amazon: "serpapi_marketplace",
      serpapi_ebay: "serpapi_marketplace",
      serpapi_walmart: "serpapi_marketplace",
    };

    const validated = validateExtractedSource(
      {
        url: cand.url,
        domain: cand.domain,
        sourceEngine: cand.sourceEngine,
        sourceType: cand.sourceType,
        title: cand.title,
        brand: brandHint,
        model: null,
        description: cand.snippet || null,
        features: cand.extensions || [],
        specifications: {},
        materials: [],
        dimensions: null,
        weight: null,
        colorOptions: [],
        compatibility: [],
        packageContents: [],
        priceHint: cand.priceHint || null,
        rating: cand.rating,
        reviewsCount: cand.reviewsCount,
        snippet: cand.snippet || cand.title,
        extractionMethod: methodMap[cand.sourceEngine] || "serpapi_google_organic",
        matchScore: cand.relevanceScore,
        matchType: cand.matchType,
      },
      visualAnalysis
    );

    if (validated) {
      seenUrls.add(key);
      extractedSources.push(validated);
      if (extractedSources.length >= IMAGE_SEARCH_CONFIG.MAX_RELIABLE_SOURCES) {
        break;
      }
    }
  }

  const orderedExtracted = extractedSources
    .sort(
      (a, b) =>
        SOURCE_TIER_PRIORITY[b.sourceType] - SOURCE_TIER_PRIORITY[a.sourceType] ||
        b.matchScore - a.matchScore
    )
    .slice(0, IMAGE_SEARCH_CONFIG.MAX_RELIABLE_SOURCES);

  const verifiedDetails = verifyExternalSources(
    orderedExtracted,
    visualAnalysis,
    userInput
  );

  let searchStatus: TSearchStatus;
  if (state.quotaExceeded && orderedExtracted.length === 0) {
    searchStatus = "quota_exceeded";
  } else if (
    orderedExtracted.length === 0 &&
    state.warnings.length > 0 &&
    state.callsMade === 0
  ) {
    searchStatus = "search_failed";
  } else if (verifiedDetails.matchStatus === "exact_match") {
    searchStatus = "exact_matched";
  } else if (verifiedDetails.matchStatus === "similar_product_only") {
    searchStatus = "similar_matched";
  } else {
    searchStatus = state.lensFailed && state.callsMade <= 1 ? "search_failed" : "no_external_matches";
  }

  const finalPayload = {
    reverseDetectedQuery: reverseResult.detectedQuery,
    searchStatus,
    searchQueriesUsed: queriesToRun,
    enginesUsed: Array.from(state.enginesUsed),
    sourcesConsulted: rawMergedCandidates.length,
    extractedSources: orderedExtracted,
    verifiedDetails,
    warnings: state.warnings,
  };

  if (searchStatus !== "quota_exceeded" && searchStatus !== "search_failed") {
    await setCachedValue(searchCacheKey, finalPayload);
  }

  return finalPayload;
};

export const AiProductSearchService = {
  isSafeExternalHttpUrl,
  resolveImageToDataUri,
  rankAndFilterSearchResults,
  verifyExternalSources,
  researchProductExternally,
  getCachedValue,
  setCachedValue,
};
