/**
 * Artificial Intelligence Module Constants
 *
 * Centralized constant definitions for models, fallback configurations,
 * prompt keys, intent classifiers, and SerpAPI/image search parameters.
 */

export const AI_MODELS = {
  GPT_4O: "gpt-4o",
  GPT_4O_MINI: "gpt-4o-mini",
  GPT_3_5_TURBO: "gpt-3.5-turbo",
  TEXT_EMBEDDING_3_SMALL: "text-embedding-3-small",
  TEXT_EMBEDDING_3_LARGE: "text-embedding-3-large",
} as const;

/**
 * Verified OpenRouter vision-capable free fallback models.
 * Only used per-request when the configured primary model fails image screening,
 * lacks image-URL support, hits transient exhaustion, or returns empty output.
 */
export const VISION_FALLBACK_MODELS: readonly string[] = [
  "particle-ai/particle-1:free",
  "nvidia/nemotron-3.5-super-vl:free",
  "google/gemma-4-26b-a4b-it:free",
  "google/gemma-4-31b-it:free",
];

export const AI_DEFAULT_CONFIG = {
  DEFAULT_MODEL: AI_MODELS.GPT_4O_MINI,
  ADVANCED_MODEL: AI_MODELS.GPT_4O,
  TEMPERATURE: {
    CREATIVE: 0.7,
    BALANCED: 0.4,
    FACTUAL: 0.2,
    PRECISE: 0.1,
  },
  MAX_TOKENS: {
    PRODUCT_CONTENT: 4000,
    VISUAL_ANALYSIS: 3000,
    SHOPPING_ASSISTANT: 4000,
    DASHBOARD_INSIGHTS: 4000,
    EMBEDDINGS: 8191,
  },
  RETRY: {
    MAX_ATTEMPTS: 3,
    INITIAL_DELAY_MS: 1000,
    BACKOFF_FACTOR: 2,
    TIMEOUT_MS: 45000,
  },
} as const;

export const IMAGE_SEARCH_CONFIG = {
  SERPAPI_BASE_URL: "https://serpapi.com",
  REQUEST_TIMEOUT_MS: 20000,
  REVERSE_IMAGE_TIMEOUT_MS: 22000,
  UPLOAD_TIMEOUT_MS: 12000,
  MAX_SEARCH_QUERIES: 3,
  MAX_IMMERSIVE_LOOKUPS: 2,
  MAX_SERPAPI_CALLS_PER_REQUEST: 6,
  MAX_CANDIDATES_TO_KEEP: 10,
  MAX_RELIABLE_SOURCES: 6,
  MAX_IMAGE_BYTES: 10 * 1024 * 1024,
  SERPAPI_UPLOAD_MAX_BYTES: 500 * 1024,
  MAX_SOURCE_TEXT_CHARS: 2200,
  MIN_RELEVANCE_SCORE: 15,
  CACHE_TTL_SECONDS: 3600,
  ECOMMERCE_PRIORITY_DOMAINS: [
    "amazon.com",
    "amazon.co.uk",
    "amazon.ca",
    "amazon.de",
    "amazon.in",
    "ebay.com",
    "ebay.co.uk",
    "walmart.com",
    "aliexpress.com",
    "alibaba.com",
    "bestbuy.com",
    "target.com",
    "bhphotovideo.com",
    "newegg.com",
    "adorama.com",
    "homedepot.com",
    "lowes.com",
    "wayfair.com",
    "etsy.com",
    "sephora.com",
    "ulta.com",
    "rei.com",
    "backcountry.com",
    "zappos.com",
    "nordstrom.com",
    "macys.com",
    "costco.com",
    "samsclub.com",
    "microcenter.com",
    "sweetwater.com",
    "crutchfield.com",
    "chewy.com",
    "flipkart.com",
    "daraz.com",
    "daraz.com.bd",
  ],
  KNOWN_MANUFACTURER_DOMAINS: [
    "apple.com",
    "sony.com",
    "electronics.sony.com",
    "pro.sony",
    "samsung.com",
    "lg.com",
    "dell.com",
    "hp.com",
    "lenovo.com",
    "logitech.com",
    "anker.com",
    "bose.com",
    "jbl.com",
    "sennheiser.com",
    "audio-technica.com",
    "audiotechnica.com",
    "nike.com",
    "adidas.com",
    "puma.com",
    "underarmour.com",
    "ikea.com",
    "dyson.com",
    "philips.com",
    "panasonic.com",
    "canon.com",
    "nikon.com",
    "asus.com",
    "acer.com",
    "msi.com",
    "razer.com",
    "corsair.com",
    "garmin.com",
    "fitbit.com",
    "gopro.com",
    "kitchenaid.com",
    "ninja.com",
    "ninjakitchen.com",
  ],
  SPEC_REFERENCE_DOMAINS: [
    "rtings.com",
    "soundguys.com",
    "gsmarena.com",
    "fullspecs.net",
    "pcmag.com",
    "cnet.com",
    "techradar.com",
    "tomsguide.com",
    "wirecutter.com",
    "wikipedia.org",
  ],
  EXCLUDED_NOISE_DOMAINS: [
    "pinterest.com",
    "facebook.com",
    "instagram.com",
    "tiktok.com",
    "twitter.com",
    "x.com",
    "linkedin.com",
    "youtube.com",
    "youtu.be",
    "reddit.com",
    "quora.com",
    "dreamstime.com",
    "shutterstock.com",
    "istockphoto.com",
    "gettyimages.com",
    "alamy.com",
    "123rf.com",
    "depositphotos.com",
    "vecteezy.com",
    "freepik.com",
    "unsplash.com",
    "pexels.com",
    "pixabay.com",
    "stock.adobe.com",
  ],
} as const;

export const AI_INTENTS = {
  SEARCH: "search",
  COMPARISON: "comparison",
  RECOMMENDATION: "recommendation",
  GENERAL_INQUIRY: "general_inquiry",
  SUPPORT: "support",
  PRODUCT_SEARCH: "PRODUCT_SEARCH",
  FILTER_REFINE: "FILTER_REFINE",
  PRODUCT_DETAIL_QA: "PRODUCT_DETAIL_QA",
  CLARIFICATION_NEEDED: "CLARIFICATION_NEEDED",
} as const;

export const DASHBOARD_FOCUS_AREAS = {
  ALL: "all",
  REVENUE: "revenue",
  OPERATIONS: "operations",
  VENDOR_PERFORMANCE: "vendor_performance",
  CUSTOMER_SATISFACTION: "customer_satisfaction",
} as const;

export const INSIGHT_PRIORITIES = {
  HIGH: "HIGH",
  MEDIUM: "MEDIUM",
  LOW: "LOW",
} as const;

export const WARNING_SEVERITIES = {
  CRITICAL: "CRITICAL",
  WARNING: "WARNING",
  INFO: "INFO",
} as const;

export const AI_ERROR_MESSAGES = {
  API_KEY_MISSING: "AI service API key is missing or not configured.",
  RATE_LIMIT_EXCEEDED: "AI service rate limit exceeded. Please try again later.",
  SERVICE_UNAVAILABLE: "AI service is currently unavailable. Please try again in a few moments.",
  INVALID_PAYLOAD: "Invalid payload provided for AI processing.",
  IMAGE_UNREADABLE:
    "Unable to read or analyze the provided product image. Please provide a clear, valid JPEG, PNG, or WEBP image or accessible image URL.",
  IMAGE_UNSUPPORTED_BY_MODEL:
    "The configured AI model or vision endpoint could not process the uploaded image.",
  IMAGE_TOO_LARGE: "Uploaded image exceeds the maximum allowed size of 10MB.",
  SERPAPI_QUOTA_EXCEEDED:
    "SerpAPI quota or rate limit exceeded; external verification skipped cleanly.",
  GENERATION_FAILED: "Failed to generate AI content.",
  PARSING_FAILED: "Failed to parse structured AI output.",
  CONTEXT_WINDOW_EXCEEDED: "Input context exceeds the maximum allowed token length.",
} as const;

export const AI_CACHE_KEYS = {
  PRODUCT_CONTENT_PREFIX: "ai:product_content:",
  PRODUCT_SEARCH_PREFIX: "ai:product_search:",
  SHOPPING_ASSISTANT_PREFIX: "ai:shopping_assistant:",
  DASHBOARD_INSIGHTS_PREFIX: "ai:dashboard_insights:",
  TTL_SECONDS: {
    PRODUCT_CONTENT: 3600, // 1 hour
    PRODUCT_SEARCH: 3600, // 1 hour
    DASHBOARD_INSIGHTS: 3600, // 1 hour
  },
} as const;
