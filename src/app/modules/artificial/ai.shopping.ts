import { PipelineStage, Types } from "mongoose";
import config from "../../config";
import { getSuspendedVendorIds } from "../../utilities/buyBox";
import { Category } from "../category/category.model";
import { Department } from "../department/department.model";
import { Inventory } from "../inventory/inventory.model";
import { Product } from "../product/product.model";
import { ProductReview } from "../productReview/productReview.model";
import { Variant } from "../variant/variant.model";
import { AI_DEFAULT_CONFIG, AI_INTENTS } from "./ai.constant";
import { AiHelper } from "./ai.helper";
import {
  TProductComparisonItem,
  TShoppingAssistantFilters,
  TShoppingAssistantInput,
  TShoppingAssistantOutput,
  TShoppingAssistantProduct,
  TShoppingSortOption,
} from "./ai.interface";
import { openAiClient } from "./ai.openai";
import { AiPrompts } from "./ai.prompt";
import { TAiIntent, TChatMessage } from "./ai.types";
import { AiUtils } from "./ai.utils";

type TCatalogTaxonomy = {
  departments: Array<{ _id: Types.ObjectId; name: string }>;
  categories: Array<{
    _id: Types.ObjectId;
    name: string;
    departmentId?: Types.ObjectId;
    departmentName: string;
  }>;
  brands: string[];
  loadedAt: number;
};

type TContextAction = "replace" | "merge" | "inspect_current";

type TParsedIntent = {
  intent: TAiIntent;
  contextAction: TContextAction;
  filters: TShoppingAssistantFilters;
  categoryNames: string[];
  singleResultOnly: boolean;
  useCaseGoal: string | null;
  targetProductQuery: string | null;
  clarificationQuestion: string | null;
};

const CATALOG_CACHE_TTL_MS = 60_000;
let catalogTaxonomyCache: TCatalogTaxonomy | null = null;

// Brand names that collide with common English words must only match intentionally
const STOPWORD_BRANDS = new Set([
  "the",
  "back",
  "open",
  "100",
  "safety",
  "kids",
  "resistance",
  "rice",
  "spice",
  "luxe",
  "bluetooth",
  "cameras",
  "retro",
  "2026",
]);

const CATEGORY_ALIASES: Record<string, string[]> = {
  mobile: ["Mobile"],
  mobiles: ["Mobile"],
  phone: ["Mobile"],
  phones: ["Mobile"],
  smartphone: ["Mobile"],
  smartphones: ["Mobile"],
  "mobile phone": ["Mobile"],
  "mobile phones": ["Mobile"],
  "cell phone": ["Mobile"],
  "cell phones": ["Mobile"],
  iphone: ["Mobile"],
  laptop: ["Laptop"],
  laptops: ["Laptop"],
  notebook: ["Laptop"],
  notebooks: ["Laptop"],
  ultrabook: ["Laptop"],
  ultrabooks: ["Laptop"],
  macbook: ["Laptop"],
  headphone: ["Headphones"],
  headphones: ["Headphones"],
  earphone: ["Headphones"],
  earphones: ["Headphones"],
  earbud: ["Headphones"],
  earbuds: ["Headphones"],
  headset: ["Headphones"],
  headsets: ["Headphones"],
  smartwatch: ["Smart Watches"],
  smartwatches: ["Smart Watches"],
  "smart watch": ["Smart Watches"],
  "smart watches": ["Smart Watches"],
  "fitness tracker": ["Smart Watches"],
  speaker: ["Speakers"],
  speakers: ["Speakers"],
  "bluetooth speaker": ["Speakers"],
  camera: ["Cameras"],
  cameras: ["Cameras"],
  dslr: ["Cameras"],
  tv: ["Televisions"],
  tvs: ["Televisions"],
  television: ["Televisions"],
  televisions: ["Televisions"],
  "smart tv": ["Televisions"],
  monitor: ["Monitor"],
  monitors: ["Monitor"],
  keyboard: ["Keyboard"],
  keyboards: ["Keyboard"],
  mouse: ["Mouse"],
  mice: ["Mouse"],
  printer: ["Printers"],
  printers: ["Printers"],
  "gaming console": ["Gaming Consoles"],
  "gaming consoles": ["Gaming Consoles"],
  console: ["Gaming Consoles"],
  consoles: ["Gaming Consoles"],
  accessories: ["Accessories"],
  "gaming accessories": ["Mouse", "Keyboard", "Headphones", "Accessories", "Gaming Consoles"],
  "home appliance": ["Kitchen Appliances"],
  "home appliances": ["Kitchen Appliances"],
  "kitchen appliance": ["Kitchen Appliances"],
  "kitchen appliances": ["Kitchen Appliances"],
  "men's clothing": ["Men's Clothing"],
  "mens clothing": ["Men's Clothing"],
  "women's clothing": ["Women's Clothing"],
  "womens clothing": ["Women's Clothing"],
  "kids clothing": ["Kids' Clothing"],
  "kids' clothing": ["Kids' Clothing"],
  bags: ["Bags"],
  bag: ["Bags"],
  watches: ["Watches"],
  sunglasses: ["Sunglasses"],
  "winter wear": ["Winter Wear"],
  furniture: ["Furniture"],
  cookware: ["Cookware"],
  bedding: ["Bedding"],
  lighting: ["Lighting"],
  cycling: ["Cycling"],
  cricket: ["Cricket"],
  football: ["Football"],
  "fitness equipment": ["Fitness Equipment"],
  "exercise machines": ["Exercise Machines"],
  "outdoor sports": ["Outdoor Sports"],
  "indoor games": ["Indoor Games"],
};

const DEPARTMENT_ALIASES: Record<string, string> = {
  electronics: "Electronics",
  electronic: "Electronics",
  tech: "Electronics",
  gadgets: "Electronics",
  fashion: "Fashion",
  apparel: "Fashion",
  clothing: "Fashion",
  clothes: "Fashion",
  sports: "Sports",
  sport: "Sports",
  fitness: "Sports",
  home: "Home & Kitchen",
  "home & kitchen": "Home & Kitchen",
  "home and kitchen": "Home & Kitchen",
  kitchen: "Home & Kitchen",
  appliances: "Home & Kitchen",
  beauty: "Beauty",
  skincare: "Beauty",
  makeup: "Beauty",
  grocery: "Grocery",
  groceries: "Grocery",
  automotive: "Automotive",
  health: "Health",
  jewelry: "Jewelry",
  jewellery: "Jewelry",
  baby: "Baby",
  "pet supplies": "Pet Supplies",
  pets: "Pet Supplies",
};

const SUBJECTIVE_STOPWORDS = new Set([
  "product",
  "products",
  "item",
  "items",
  "show",
  "me",
  "find",
  "all",
  "good",
  "best",
  "great",
  "nice",
  "top",
  "recommend",
  "suggest",
  "please",
  "want",
  "need",
  "looking",
  "for",
  "with",
  "under",
  "below",
  "above",
  "over",
  "between",
  "and",
  "from",
  "only",
  "cheapest",
  "affordable",
  "cheap",
  "expensive",
  "luxury",
  "rating",
  "ratings",
  "reviewed",
  "reviews",
  "one",
  "does",
  "have",
  "gift",
  "father",
  "dad",
  "mother",
  "mom",
  "friend",
  "programming",
  "coding",
  "developer",
  "photography",
  "category",
  "department",
  "brand",
  "price",
  "usd",
  "dollars",
  "compare",
  "option",
  "display",
  "displays",
  "that",
  "this",
  "these",
  "those",
  "are",
  "can",
  "will",
  "just",
  "very",
  "really",
  "then",
  "also",
  "here",
  "there",
  "any",
  "some",
  "into",
  "more",
  "than",
  "what",
  "which",
  "where",
  "when",
  "about",
  "change",
  "switch",
  "update",
  "set",
  "the",
  "is",
  "it",
  "of",
  "in",
  "on",
  "to",
  "an",
  "be",
  "do",
  "not",
  "exist",
]);

const COLOR_WORDS = [
  "black",
  "white",
  "silver",
  "gray",
  "grey",
  "blue",
  "red",
  "green",
  "gold",
  "pink",
  "brown",
  "purple",
  "orange",
  "yellow",
  "titanium",
];

const MATERIAL_OR_DISPLAY_WORDS = [
  "amoled",
  "oled",
  "qled",
  "wireless",
  "bluetooth",
  "cotton",
  "leather",
  "waterproof",
  "stainless",
  "aluminum",
  "mechanical",
  "ergonomic",
  "polarized",
];

const USE_CASE_TERMS: Record<string, string[]> = {
  programming: ["ram", "ssd", "16gb", "32gb", "48gb", "core ultra", "i7", "i9", "m3", "thinkpad", "xps", "macbook", "zenbook"],
  photography: ["camera", "mp", "optical", "telephoto", "leica", "lens", "hasselblad", "pro", "ultra", "sensor"],
  gaming: ["gaming", "rtx", "hz", "rgb", "esports", "razer", "logitech", "rog", "console", "playstation", "headset", "mouse", "keyboard"],
  father: ["watch", "smartwatch", "headphones", "speaker", "coffee", "camera", "ergonomic", "cotton", "fitness", "organizer"],
  gift: ["watch", "headphones", "speaker", "camera", "mug", "lamp", "smartwatch", "gift"],
};

const getConfiguredModel = (): string =>
  (
    config.openai_model ||
    process.env.OPENAI_MODEL ||
    AI_DEFAULT_CONFIG.DEFAULT_MODEL
  ).trim();

const escapeRegex = (value: string): string =>
  value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const loadCatalogTaxonomy = async (): Promise<TCatalogTaxonomy> => {
  if (
    catalogTaxonomyCache &&
    Date.now() - catalogTaxonomyCache.loadedAt < CATALOG_CACHE_TTL_MS
  ) {
    return catalogTaxonomyCache;
  }

  const [departments, categories, rawBrands] = await Promise.all([
    Department.find({ isDeleted: { $ne: true } })
      .select("_id name")
      .lean(),
    Category.find({ isDeleted: { $ne: true } })
      .select("_id name department")
      .lean(),
    Product.distinct("brand", { isDeleted: { $ne: true } }),
  ]);

  const depMap = new Map<string, string>();
  for (const dep of departments as Array<{ _id: Types.ObjectId; name: string }>) {
    depMap.set(dep._id.toString(), dep.name);
  }

  const normalizedCats = (categories as Array<{
    _id: Types.ObjectId;
    name: string;
    department?: Types.ObjectId;
  }>).map((cat) => ({
    _id: cat._id,
    name: cat.name,
    departmentId: cat.department,
    departmentName: cat.department ? depMap.get(cat.department.toString()) || "" : "",
  }));

  const brands = (rawBrands as string[])
    .filter((b) => typeof b === "string" && b.trim().length > 0)
    .map((b) => b.trim());

  catalogTaxonomyCache = {
    departments: (departments as Array<{ _id: Types.ObjectId; name: string }>).map((d) => ({
      _id: d._id,
      name: d.name,
    })),
    categories: normalizedCats,
    brands: Array.from(new Set(brands)),
    loadedAt: Date.now(),
  };

  return catalogTaxonomyCache;
};

const resolveDepartmentName = (
  raw: string | null | undefined,
  taxonomy: TCatalogTaxonomy
): string | null => {
  if (!raw || typeof raw !== "string") return null;
  const cleaned = raw.trim().toLowerCase();
  if (!cleaned) return null;

  const exact = taxonomy.departments.find((d) => d.name.toLowerCase() === cleaned);
  if (exact) return exact.name;

  if (DEPARTMENT_ALIASES[cleaned]) {
    return DEPARTMENT_ALIASES[cleaned];
  }

  const partial = taxonomy.departments.find(
    (d) =>
      d.name.toLowerCase().includes(cleaned) ||
      cleaned.includes(d.name.toLowerCase())
  );
  return partial ? partial.name : null;
};

const resolveCategoryNames = (
  raw: string | null | undefined,
  taxonomy: TCatalogTaxonomy
): string[] => {
  if (!raw || typeof raw !== "string") return [];
  const cleaned = raw.trim().toLowerCase();
  if (!cleaned) return [];

  const exactMatch = taxonomy.categories.find((c) => c.name.toLowerCase() === cleaned);
  if (exactMatch) return [exactMatch.name];

  if (CATEGORY_ALIASES[cleaned]) {
    return CATEGORY_ALIASES[cleaned];
  }

  // Try matching multi-word suffix like "running shoes" (none) vs "wireless headphones" -> "Headphones"
  const words = cleaned.split(/\s+/);
  for (let i = words.length - 1; i >= 0; i--) {
    const token = words[i];
    if (CATEGORY_ALIASES[token]) return CATEGORY_ALIASES[token];
    const tokenCat = taxonomy.categories.find(
      (c) => c.name.toLowerCase() === token || c.name.toLowerCase() === `${token}s`
    );
    if (tokenCat) return [tokenCat.name];
  }

  return [];
};

const resolveBrandName = (
  raw: string | null | undefined,
  taxonomy: TCatalogTaxonomy
): string | null => {
  if (!raw || typeof raw !== "string") return null;
  const cleaned = raw.trim().toLowerCase();
  if (!cleaned) return null;

  const exact = taxonomy.brands.find((b) => b.toLowerCase() === cleaned);
  if (exact) return exact;

  return raw.trim();
};

const extractPriceConstraintsFromText = (
  text: string
): { minPrice: number | null; maxPrice: number | null } => {
  const lower = text.toLowerCase();
  let minPrice: number | null = null;
  let maxPrice: number | null = null;

  const betweenMatch = lower.match(
    /(?:between|from)\s*\$?\s*(\d+(?:\.\d+)?)\s*(?:and|to|-)\s*\$?\s*(\d+(?:\.\d+)?)/i
  );
  if (betweenMatch) {
    const first = parseFloat(betweenMatch[1]);
    const second = parseFloat(betweenMatch[2]);
    if (Number.isFinite(first) && Number.isFinite(second)) {
      minPrice = Math.min(first, second);
      maxPrice = Math.max(first, second);
      return { minPrice, maxPrice };
    }
  }

  const maxMatch = lower.match(
    /(?:under|below|less\s+than|cheaper\s+than|max(?:imum)?(?:\s+price)?|up\s+to|budget(?:\s+of)?)\s*\$?\s*(\d+(?:\.\d+)?)/i
  );
  if (maxMatch) {
    const val = parseFloat(maxMatch[1]);
    if (Number.isFinite(val)) maxPrice = val;
  }

  const minMatch = lower.match(
    /(?:over|above|more\s+than|greater\s+than|at\s+least|min(?:imum)?(?:\s+price)?|starting\s+at)\s*\$?\s*(\d+(?:\.\d+)?)/i
  );
  if (minMatch) {
    const val = parseFloat(minMatch[1]);
    if (Number.isFinite(val)) minPrice = val;
  }

  if (minPrice === null && maxPrice === null) {
    const utilRange = AiUtils.extractPriceRange(text);
    if (utilRange) {
      minPrice = utilRange.minPrice ?? null;
      maxPrice = utilRange.maxPrice ?? null;
    }
  }

  return { minPrice, maxPrice };
};

const detectBrandInText = (text: string, taxonomy: TCatalogTaxonomy): string | null => {
  const lower = text.toLowerCase();
  // Prefer longest distinct brand match first cleanly (supports 2-letter brands like HP, LG)
  const sortedBrands = [...taxonomy.brands].sort((a, b) => b.length - a.length);
  for (const brand of sortedBrands) {
    const bLower = brand.toLowerCase();
    if (bLower.length < 2 || STOPWORD_BRANDS.has(bLower)) continue;
    if (bLower.length === 2 && ["in", "on", "at", "to", "by", "or", "is", "of", "as", "it", "an", "no", "so", "us", "tv"].includes(bLower)) {
      continue;
    }
    const regex = new RegExp(`\\b${escapeRegex(bLower)}\\b`, "i");
    if (regex.test(lower)) {
      return brand;
    }
  }
  return null;
};

const extractAttributesFromText = (text: string): string[] => {
  const attrs: string[] = [];
  const lower = text.toLowerCase();

  // RAM specs like "16GB RAM", "32 GB RAM"
  const ramMatches = text.match(/\b(\d+\s*gb\s*ram)\b/gi);
  if (ramMatches) {
    ramMatches.forEach((m) => attrs.push(m.replace(/\s+/g, " ").trim()));
  }

  // Storage specs like "256GB", "512GB SSD", "1TB" (avoid duplicating RAM captures)
  const storageRegex = /\b(\d+\s*(?:gb|tb)(?:\s*ssd)?)(?!\s*ram)\b/gi;
  let sMatch: RegExpExecArray | null;
  while ((sMatch = storageRegex.exec(text)) !== null) {
    const val = sMatch[1].replace(/\s+/g, " ").trim();
    if (!attrs.some((a) => a.toLowerCase().includes(val.toLowerCase()))) {
      attrs.push(val);
    }
  }

  for (const color of COLOR_WORDS) {
    if (new RegExp(`\\b${escapeRegex(color)}\\b`, "i").test(lower)) {
      attrs.push(color);
    }
  }

  for (const feat of MATERIAL_OR_DISPLAY_WORDS) {
    if (new RegExp(`\\b${escapeRegex(feat)}\\b`, "i").test(lower)) {
      attrs.push(feat);
    }
  }

  return Array.from(new Set(attrs));
};

const detectCategoryAndDepartmentFromText = (
  text: string,
  taxonomy: TCatalogTaxonomy
): { department: string | null; categoryNames: string[] } => {
  const lower = text.toLowerCase();
  let categoryNames: string[] = [];
  let department: string | null = null;

  // Check multi-word and single-word category aliases (longest key first)
  const aliasKeys = Object.keys(CATEGORY_ALIASES).sort((a, b) => b.length - a.length);
  for (const alias of aliasKeys) {
    if (new RegExp(`\\b${escapeRegex(alias)}\\b`, "i").test(lower)) {
      categoryNames = CATEGORY_ALIASES[alias];
      break;
    }
  }

  if (categoryNames.length === 0) {
    const sortedCats = [...taxonomy.categories].sort(
      (a, b) => b.name.length - a.name.length
    );
    for (const cat of sortedCats) {
      if (new RegExp(`\\b${escapeRegex(cat.name)}\\b`, "i").test(lower)) {
        categoryNames = [cat.name];
        break;
      }
    }
  }

  const depAliasKeys = Object.keys(DEPARTMENT_ALIASES).sort(
    (a, b) => b.length - a.length
  );
  for (const alias of depAliasKeys) {
    if (new RegExp(`\\b${escapeRegex(alias)}\\b`, "i").test(lower)) {
      department = DEPARTMENT_ALIASES[alias];
      break;
    }
  }

  // If "home appliances" triggered both department "Home & Kitchen" and category "Kitchen Appliances", keep both consistent
  if (!department && categoryNames.length === 1) {
    const matchedCat = taxonomy.categories.find(
      (c) => c.name.toLowerCase() === categoryNames[0].toLowerCase()
    );
    if (matchedCat?.departmentName) {
      department = matchedCat.departmentName;
    }
  }

  return { department, categoryNames };
};

const deterministicParseMessage = (
  message: string,
  taxonomy: TCatalogTaxonomy,
  hasActiveFilters: boolean
): TParsedIntent => {
  const trimmed = message.trim();
  const lower = trimmed.toLowerCase();

  const isDetailQuestion =
    hasActiveFilters &&
    (/^(does\s+it|is\s+it|what\s+(?:is|are)|how\s+much|how\s+many|does\s+this|can\s+it|which\s+color)/i.test(
      lower
    ) ||
      (/\?$/.test(lower) && /\b(it|this\s+one|that\s+one|selected)\b/i.test(lower)));

  const { minPrice, maxPrice } = extractPriceConstraintsFromText(trimmed);
  const brand = detectBrandInText(trimmed, taxonomy);
  const { department, categoryNames } = detectCategoryAndDepartmentFromText(
    trimmed,
    taxonomy
  );
  const attributes = extractAttributesFromText(trimmed);

  let sortBy: TShoppingSortOption = "relevance";
  if (
    /\b(cheapest|lowest\s+price|most\s+affordable|affordable|budget-friendly|least\s+expensive)\b/i.test(
      lower
    )
  ) {
    sortBy = "price_asc";
  } else if (/\b(most\s+expensive|highest\s+price|premium\s+first)\b/i.test(lower)) {
    sortBy = "price_desc";
  } else if (/\b(top\s+rated|highest\s+rated|best\s+rated)\b/i.test(lower)) {
    sortBy = "rating_desc";
  }

  const minRating =
    /\b(good\s+ratings?|high\s+ratings?|highly\s+rated|top\s+rated|best\s+rated|well\s+reviewed)\b/i.test(
      lower
    )
      ? 4
      : null;

  const singleResultOnly =
    /\b(the\s+cheapest\s+one|cheapest\s+option|lowest\s+priced\s+one)\b/i.test(lower);

  const isRecommendation =
    /\b(recommend|suggest|best\s+for|good\s+for|gift|need\s+a\s+.+\s+for)\b/i.test(lower);

  let useCaseGoal: string | null = null;
  if (isRecommendation) {
    if (/\bprogramming|coding|software|developer\b/i.test(lower)) useCaseGoal = "programming";
    else if (/\bphotography|photo|camera\b/i.test(lower)) useCaseGoal = "photography";
    else if (/\bgaming|gamer\b/i.test(lower)) useCaseGoal = "gaming";
    else if (/\bfather|dad\b/i.test(lower)) useCaseGoal = "father gift";
    else if (/\bgift\b/i.test(lower)) useCaseGoal = "gift";
  }

  // Extract residual concrete entity keywords (e.g. "shoes", "running", "t-shirt", "gaming")
  const attrTokens = new Set(
    attributes.flatMap((a) => a.toLowerCase().split(/\s+/))
  );
  const keywords: string[] = [];
  if (/\bgaming\b/i.test(lower)) keywords.push("gaming");
  if (/\brunning\b/i.test(lower)) keywords.push("running");
  if (/\bt-?shirt\b|\btee\b/i.test(lower)) keywords.push("t-shirt");
  if (/\bshirt\b/i.test(lower)) keywords.push("shirt");
  if (/\bshoes?\b|\bsneakers?\b/i.test(lower)) keywords.push("shoes");

  // If no known category/department/brand matched, keep factual nouns cleanly
  if (categoryNames.length === 0 && !department && !brand && keywords.length === 0) {
    const rawWords = lower
      .replace(/[^a-z0-9\s-]/g, " ")
      .split(/\s+/)
      .filter(
        (w) =>
          w.length >= 3 &&
          !SUBJECTIVE_STOPWORDS.has(w) &&
          !attrTokens.has(w) &&
          !/^\d+$/.test(w)
      );
    keywords.push(...rawWords.slice(0, 4));
  }

  const isExplicitRefinement =
    hasActiveFilters &&
    (/^(?:(?:and\s+)?(?:then\s+)?)?(?:only|just|make\s+it|narrow|filter|from|under|below|between|above|over|cheapest|show\s+(?:me\s+)?(?:only\s+)?the\s+cheapest|change|switch|set|update|sort|what\s+about|how\s+about|in\s+|with\s+)/i.test(
      lower
    ) ||
      /\b(?:change|switch|update)\s+(?:the\s+)?brand\s+to\b/i.test(lower) ||
      (categoryNames.length === 0 &&
        !department &&
        (Boolean(brand) ||
          minPrice !== null ||
          maxPrice !== null ||
          sortBy !== "relevance" ||
          attributes.length > 0 ||
          minRating !== null)));

  const contextAction: TContextAction = isDetailQuestion
    ? "inspect_current"
    : isExplicitRefinement
    ? "merge"
    : "replace";

  const intent: TAiIntent = isDetailQuestion
    ? AI_INTENTS.PRODUCT_DETAIL_QA
    : isRecommendation
    ? AI_INTENTS.RECOMMENDATION
    : contextAction === "merge"
    ? AI_INTENTS.FILTER_REFINE
    : AI_INTENTS.PRODUCT_SEARCH;

  return {
    intent,
    contextAction,
    filters: {
      department,
      category: categoryNames[0] || null,
      brand,
      minPrice,
      maxPrice,
      currency: "USD",
      keywords: Array.from(new Set(keywords)),
      attributes,
      minRating,
      inStockOnly: true,
      sortBy,
    },
    categoryNames,
    singleResultOnly,
    useCaseGoal,
    targetProductQuery: isDetailQuestion ? trimmed : null,
    clarificationQuestion: null,
  };
};

const reconstructFiltersFromHistory = (
  chatHistory: TChatMessage[] | undefined,
  taxonomy: TCatalogTaxonomy
): { filters: TShoppingAssistantFilters; categoryNames: string[] } => {
  if (!chatHistory || chatHistory.length === 0) {
    return { filters: {}, categoryNames: [] };
  }

  let acc: TShoppingAssistantFilters = {};
  let accCategories: string[] = [];

  for (const msg of chatHistory) {
    if (msg.role !== "user" || !msg.content?.trim()) continue;
    const parsed = deterministicParseMessage(
      msg.content,
      taxonomy,
      Object.keys(acc).length > 0
    );
    if (parsed.contextAction === "inspect_current") continue;

    if (parsed.contextAction === "replace") {
      acc = { ...parsed.filters };
      accCategories = parsed.categoryNames;
    } else {
      acc = mergeShoppingFilters(acc, parsed.filters);
      if (parsed.categoryNames.length > 0) {
        accCategories = parsed.categoryNames;
      }
    }
  }

  return { filters: acc, categoryNames: accCategories };
};

const mergeShoppingFilters = (
  base: TShoppingAssistantFilters,
  incoming: TShoppingAssistantFilters
): TShoppingAssistantFilters => {
  const merged: TShoppingAssistantFilters = {
    department: incoming.department ?? base.department ?? null,
    category: incoming.category ?? base.category ?? null,
    brand: incoming.brand ?? base.brand ?? null,
    minPrice: incoming.minPrice !== undefined && incoming.minPrice !== null ? incoming.minPrice : base.minPrice ?? null,
    maxPrice: incoming.maxPrice !== undefined && incoming.maxPrice !== null ? incoming.maxPrice : base.maxPrice ?? null,
    currency: incoming.currency || base.currency || "USD",
    keywords: Array.from(
      new Set([...(base.keywords || []), ...(incoming.keywords || [])])
    ).filter(Boolean),
    attributes: Array.from(
      new Set([...(base.attributes || []), ...(incoming.attributes || [])])
    ).filter(Boolean),
    minRating:
      incoming.minRating !== undefined && incoming.minRating !== null
        ? incoming.minRating
        : base.minRating ?? null,
    inStockOnly: incoming.inStockOnly ?? base.inStockOnly ?? true,
    sortBy:
      incoming.sortBy && incoming.sortBy !== "relevance"
        ? incoming.sortBy
        : base.sortBy || "relevance",
  };
  return merged;
};

const CATEGORY_SYNONYM_STOPWORDS = new Set([
  "smartphone",
  "smartphones",
  "mobile",
  "mobiles",
  "phone",
  "phones",
  "cellphone",
  "laptop",
  "laptops",
  "notebook",
  "notebooks",
  "headphone",
  "headphones",
  "earphone",
  "earphones",
  "earbud",
  "earbuds",
  "headset",
  "smartwatch",
  "smartwatches",
  "electronics",
  "electronic",
  "fashion",
  "accessories",
]);

const normalizeFilterKeywords = (
  rawList: string[],
  resolvedCategories: string[],
  resolvedDep: string | null,
  resolvedBrand: string | null
): string[] => {
  return Array.from(
    new Set(
      rawList
        .map((k) => String(k).trim().toLowerCase())
        .filter((k) => {
          if (k.length < 2 || SUBJECTIVE_STOPWORDS.has(k)) return false;
          if (resolvedCategories.some((c) => c.toLowerCase() === k)) return false;
          if (resolvedCategories.length > 0 && CATEGORY_SYNONYM_STOPWORDS.has(k)) return false;
          if (resolvedDep && resolvedDep.toLowerCase() === k) return false;
          if (resolvedBrand && resolvedBrand.toLowerCase() === k) return false;
          return true;
        })
    )
  ).slice(0, 6);
};

const normalizeAndValidateIntent = async (
  payload: TShoppingAssistantInput,
  taxonomy: TCatalogTaxonomy,
  activeFilters: TShoppingAssistantFilters,
  lastShownSummary: Array<Record<string, any>>
): Promise<TParsedIntent> => {
  const cleanMessage = payload.message.trim();
  const hasActiveFilters = Boolean(
    activeFilters.category ||
      activeFilters.department ||
      activeFilters.brand ||
      activeFilters.minPrice !== undefined && activeFilters.minPrice !== null ||
      activeFilters.maxPrice !== undefined && activeFilters.maxPrice !== null ||
      (activeFilters.attributes && activeFilters.attributes.length > 0) ||
      (activeFilters.keywords && activeFilters.keywords.length > 0)
  );

  // Baseline deterministic parse guarantees safe price/brand/taxonomy extraction
  const baseline = deterministicParseMessage(cleanMessage, taxonomy, hasActiveFilters);

  let llmRaw: any = null;
  try {
    const historyMessages: TChatMessage[] = (payload.chatHistory || [])
      .slice(-8)
      .map((m) => ({
        role: m.role,
        content: m.content,
      }));

    const userPrompt = AiPrompts.buildShoppingIntentUserPrompt({
      message: cleanMessage,
      activeFilters: hasActiveFilters ? activeFilters : null,
      lastShownProductsSummary: lastShownSummary,
      departments: taxonomy.departments.map((d) => d.name),
      categories: taxonomy.categories.map((c) => ({
        name: c.name,
        department: c.departmentName,
      })),
      brands: taxonomy.brands.slice(0, 40),
      currentProductTitle: null,
    });

    const response = await openAiClient.createChatCompletion({
      model: getConfiguredModel(),
      temperature: AI_DEFAULT_CONFIG.TEMPERATURE.PRECISE,
      maxTokens: 700,
      reasoningEffort: "none",
      responseFormatJson: true,
      allowFallback: false,
      systemPrompt: AiPrompts.SHOPPING_INTENT_SYSTEM,
      messages: [...historyMessages, { role: "user", content: userPrompt }],
    });

    llmRaw = AiHelper.safeJsonParse(response.content);
  } catch {
    llmRaw = null;
  }

  if (!llmRaw || typeof llmRaw !== "object") {
    return baseline;
  }

  const llmFilters = llmRaw.filters && typeof llmRaw.filters === "object" ? llmRaw.filters : {};
  const rawAction: TContextAction =
    llmRaw.contextAction === "merge" ||
    llmRaw.contextAction === "inspect_current" ||
    llmRaw.contextAction === "replace"
      ? llmRaw.contextAction
      : baseline.contextAction;

  // Deterministic guard: without active filters or shown products, never allow "inspect_current" or "merge"
  const finalAction: TContextAction =
    !hasActiveFilters && lastShownSummary.length === 0
      ? "replace"
      : baseline.contextAction === "inspect_current"
      ? "inspect_current"
      : baseline.contextAction === "merge" && rawAction === "replace" && !llmFilters.category
      ? "merge"
      : rawAction === "inspect_current" &&
        (baseline.filters.brand ||
          baseline.filters.maxPrice !== null ||
          baseline.filters.minPrice !== null ||
          baseline.categoryNames.length > 0 ||
          baseline.filters.department)
      ? "replace"
      : rawAction;

  const resolvedDep =
    resolveDepartmentName(llmFilters.department, taxonomy) ||
    baseline.filters.department ||
    null;

  const llmCategoryNames = resolveCategoryNames(llmFilters.category, taxonomy);
  const resolvedCategories =
    baseline.categoryNames.length > 1
      ? baseline.categoryNames
      : llmCategoryNames.length > 0
      ? llmCategoryNames
      : baseline.categoryNames;

  // Only treat brand as real DB brand unless valid
  const resolvedBrand =
    (typeof llmFilters.brand === "string" &&
    !STOPWORD_BRANDS.has(llmFilters.brand.trim().toLowerCase())
      ? resolveBrandName(llmFilters.brand, taxonomy)
      : null) || baseline.filters.brand || null;

  // Validate numeric price & rating safely
  const rawMinPrice =
    baseline.filters.minPrice !== null && baseline.filters.minPrice !== undefined
      ? baseline.filters.minPrice
      : typeof llmFilters.minPrice === "number" &&
        Number.isFinite(llmFilters.minPrice) &&
        llmFilters.minPrice >= 0
      ? llmFilters.minPrice
      : null;

  const rawMaxPrice =
    baseline.filters.maxPrice !== null && baseline.filters.maxPrice !== undefined
      ? baseline.filters.maxPrice
      : typeof llmFilters.maxPrice === "number" &&
        Number.isFinite(llmFilters.maxPrice) &&
        llmFilters.maxPrice > 0
      ? llmFilters.maxPrice
      : null;

  const rawAttributes: string[] = Array.from(
    new Set([
      ...(baseline.filters.attributes || []),
      ...(Array.isArray(llmFilters.attributes)
        ? llmFilters.attributes
            .map((a: any) => String(a).trim())
            .filter((a: string) => a.length >= 2 && !SUBJECTIVE_STOPWORDS.has(a.toLowerCase()))
        : []),
    ])
  );

  // Guard: keep concrete product nouns if no category matched cleanly
  const rawKeywords: string[] = normalizeFilterKeywords(
    [
      ...(baseline.filters.keywords || []),
      ...(Array.isArray(llmFilters.keywords) ? llmFilters.keywords : []),
    ],
    resolvedCategories,
    resolvedDep,
    resolvedBrand
  );

  const rawMinRating =
    baseline.filters.minRating !== null && baseline.filters.minRating !== undefined
      ? baseline.filters.minRating
      : typeof llmFilters.minRating === "number" &&
        llmFilters.minRating >= 0 &&
        llmFilters.minRating <= 5
      ? llmFilters.minRating
      : null;

  const validSorts: TShoppingSortOption[] = [
    "relevance",
    "price_asc",
    "price_desc",
    "rating_desc",
    "newest",
  ];
  const rawSort: TShoppingSortOption =
    baseline.filters.sortBy && baseline.filters.sortBy !== "relevance"
      ? baseline.filters.sortBy
      : validSorts.includes(llmFilters.sortBy)
      ? llmFilters.sortBy
      : "relevance";

  const intentValues = Object.values(AI_INTENTS) as string[];
  const resolvedIntent: TAiIntent =
    finalAction === "inspect_current"
      ? AI_INTENTS.PRODUCT_DETAIL_QA
      : llmRaw.intent === AI_INTENTS.PRODUCT_DETAIL_QA
      ? baseline.intent
      : intentValues.includes(llmRaw.intent)
      ? (llmRaw.intent as TAiIntent)
      : baseline.intent;

  const displayCategory =
    resolvedCategories.length > 1 && /\bgaming\s+accessories\b/i.test(cleanMessage)
      ? "Gaming Accessories"
      : resolvedCategories[0] || null;

  return {
    intent: resolvedIntent,
    contextAction: finalAction,
    filters: {
      department: resolvedDep,
      category: displayCategory,
      brand: resolvedBrand,
      minPrice: rawMinPrice,
      maxPrice: rawMaxPrice,
      currency: "USD",
      keywords: rawKeywords,
      attributes: rawAttributes,
      minRating: rawMinRating,
      inStockOnly: true,
      sortBy: rawSort,
    },
    categoryNames: resolvedCategories,
    singleResultOnly: Boolean(llmRaw.singleResultOnly || baseline.singleResultOnly),
    useCaseGoal:
      typeof llmRaw.useCaseGoal === "string" && llmRaw.useCaseGoal.trim()
        ? llmRaw.useCaseGoal.trim()
        : baseline.useCaseGoal,
    targetProductQuery:
      typeof llmRaw.targetProductQuery === "string" && llmRaw.targetProductQuery.trim()
        ? llmRaw.targetProductQuery.trim()
        : baseline.targetProductQuery,
    clarificationQuestion:
      typeof llmRaw.clarificationQuestion === "string" && llmRaw.clarificationQuestion.trim()
        ? llmRaw.clarificationQuestion.trim()
        : null,
  };
};

const buildAttributeMatchCondition = (attr: string): Record<string, any> => {
  const lower = attr.toLowerCase().trim();

  // Special handling for Color attributes so "black" matches variant Color (not only title of another color variant)
  const isColor = COLOR_WORDS.some((c) => lower === c || lower.includes(c));
  if (isColor) {
    const colorRx = new RegExp(`\\b${escapeRegex(lower)}\\b`, "i");
    return {
      $or: [
        {
          attributes: {
            $elemMatch: { type: /color|finish|frame/i, value: colorRx },
          },
        },
        {
          $and: [
            { attributes: { $not: { $elemMatch: { type: /color/i } } } },
            {
              $or: [
                { "productDoc.title": colorRx },
                { "productDoc.features": colorRx },
              ],
            },
          ],
        },
      ],
    };
  }

  // Special handling for Storage capacities ("256GB", "256GB storage", "1TB SSD")
  const storageMatch = lower.match(/^(\d+)\s*(gb|tb)(?:\s*(?:ssd|storage))?$/i);
  if (storageMatch && !lower.includes("ram")) {
    const capacityRx = new RegExp(`\\b${storageMatch[1]}\\s*${storageMatch[2]}\\b`, "i");
    return {
      $or: [
        {
          attributes: {
            $elemMatch: { type: /storage|capacity/i, value: capacityRx },
          },
        },
        {
          $and: [
            { attributes: { $not: { $elemMatch: { type: /storage|capacity/i } } } },
            {
              $or: [
                { "productDoc.title": capacityRx },
                { "productDoc.features": capacityRx },
              ],
            },
          ],
        },
      ],
    };
  }

  // RAM capacity ("16GB RAM")
  const ramMatch = lower.match(/^(\d+)\s*gb\s*ram$/i);
  if (ramMatch) {
    const ramRx = new RegExp(`\\b${ramMatch[1]}\\s*gb\\s*(?:ddr\\d\\s*)?ram\\b`, "i");
    return {
      $or: [
        { "productDoc.title": ramRx },
        { "productDoc.features": ramRx },
        { "attributes.value": ramRx },
      ],
    };
  }

  // General technical/material/feature attribute ("wireless", "AMOLED", "cotton")
  const rx = new RegExp(`\\b${escapeRegex(lower)}\\b`, "i");
  return {
    $or: [
      { "attributes.value": rx },
      { "productDoc.title": rx },
      { "productDoc.features": rx },
      { "productDoc.tags": rx },
    ],
  };
};

const computeRelevanceScore = (
  item: TShoppingAssistantProduct,
  filters: TShoppingAssistantFilters,
  useCaseGoal: string | null
): number => {
  let score = 0;
  const titleLower = (item.title || "").toLowerCase();
  const featuresJoined = (item.features || []).join(" ").toLowerCase();
  const attrsJoined = (item.attributes || [])
    .map((a) => `${a.type} ${a.value}`.toLowerCase())
    .join(" ");
  const fullText = `${titleLower} ${featuresJoined} ${attrsJoined}`;

  if (filters.brand && item.brand?.toLowerCase() === filters.brand.toLowerCase()) {
    score += 20;
  }

  for (const attr of filters.attributes || []) {
    const aLower = attr.toLowerCase();
    if (attrsJoined.includes(aLower)) score += 16;
    if (titleLower.includes(aLower)) score += 12;
  }

  for (const kw of filters.keywords || []) {
    const kLower = kw.toLowerCase();
    if (titleLower.includes(kLower)) score += 15;
    else if (featuresJoined.includes(kLower)) score += 7;
  }

  if (useCaseGoal) {
    const goalKey = Object.keys(USE_CASE_TERMS).find((k) =>
      useCaseGoal.toLowerCase().includes(k)
    );
    if (goalKey) {
      for (const term of USE_CASE_TERMS[goalKey]) {
        if (titleLower.includes(term)) score += 10;
        else if (fullText.includes(term)) score += 4;
      }
    }
  }

  score += (item.rating || 0) * 3;
  score += Math.min(item.totalReviews || 0, 20) * 0.3;
  if (item.isBestSeller) score += 5;
  if (item.isBuyBoxEligible) score += 4;

  return score;
};

const queryCatalogProducts = async (params: {
  filters: TShoppingAssistantFilters;
  categoryNames: string[];
  taxonomy: TCatalogTaxonomy;
  page: number;
  limit: number;
  useCaseGoal: string | null;
  singleResultOnly?: boolean;
  variantIdsFilter?: string[];
}): Promise<{
  products: TShoppingAssistantProduct[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}> => {
  const {
    filters,
    categoryNames,
    taxonomy,
    page,
    limit,
    useCaseGoal,
    singleResultOnly,
    variantIdsFilter,
  } = params;

  const effectiveCategories =
    categoryNames.length > 0
      ? categoryNames
      : filters.category
      ? resolveCategoryNames(filters.category, taxonomy)
      : [];

  const categoryObjectIds = taxonomy.categories
    .filter((c) =>
      effectiveCategories.some((name) => name.toLowerCase() === c.name.toLowerCase())
    )
    .map((c) => c._id);

  const resolvedDepName = filters.department
    ? resolveDepartmentName(filters.department, taxonomy)
    : null;

  const departmentObjectIds = resolvedDepName
    ? taxonomy.departments
        .filter((d) => d.name.toLowerCase() === resolvedDepName.toLowerCase())
        .map((d) => d._id)
    : [];

  const suspendedVendorIds = await getSuspendedVendorIds();

  const pipeline: PipelineStage[] = [
    {
      $match: {
        isDeleted: { $ne: true },
        ...(variantIdsFilter && variantIdsFilter.length > 0
          ? {
              _id: {
                $in: variantIdsFilter
                  .filter((id) => Types.ObjectId.isValid(id))
                  .map((id) => new Types.ObjectId(id)),
              },
            }
          : {}),
      },
    },
    {
      $lookup: {
        from: Product.collection.name,
        localField: "product",
        foreignField: "_id",
        as: "productDoc",
      },
    },
    { $unwind: "$productDoc" },
    {
      $match: {
        "productDoc.isDeleted": { $ne: true },
      },
    },
  ];

  // Category / Department / Brand filtering
  const productMatch: Record<string, any> = {};
  if (categoryObjectIds.length > 0) {
    productMatch["productDoc.category"] = { $in: categoryObjectIds };
  } else if (departmentObjectIds.length > 0) {
    productMatch["productDoc.department"] = { $in: departmentObjectIds };
  }

  if (filters.brand) {
    productMatch["productDoc.brand"] = new RegExp(
      `^${escapeRegex(filters.brand.trim())}$`,
      "i"
    );
  }

  if (Object.keys(productMatch).length > 0) {
    pipeline.push({ $match: productMatch });
  }

  // Attribute filters & concrete product-type keywords
  const andConditions: Record<string, any>[] = [];
  for (const attr of filters.attributes || []) {
    andConditions.push(buildAttributeMatchCondition(attr));
  }

  // For concrete keywords (like "shoes", "shirt", "running", "gaming"): apply matching cleanly
  // except when useCaseGoal already accounts for soft theme or when "accessories" category already resolved
  const useCaseLower = (useCaseGoal || "").toLowerCase();
  const hardKeywords = (filters.keywords || []).filter((kw) => {
    const kLower = kw.toLowerCase();
    if (kLower === "programming" || kLower === "photography" || kLower === "father" || kLower === "gift") {
      return false;
    }
    if (kLower === "gaming" && effectiveCategories.includes("Mouse") && effectiveCategories.includes("Keyboard")) {
      return false;
    }
    if (useCaseLower === "gift" || useCaseLower === "father gift") return false;
    return true;
  });

  if (hardKeywords.length > 0) {
    for (const kw of hardKeywords) {
      const kLower = kw.toLowerCase();
      // Special stem handling for shoes / running shoes / t-shirt
      let rx: RegExp;
      if (/^shoes?$|^sneakers?$/i.test(kLower)) {
        rx = /\b(?:shoes?|sneakers?|footwear)\b/i;
      } else if (/^t-?shirts?$/i.test(kLower)) {
        rx = /\b(?:t-?shirts?|tees?|shirts?)\b/i;
      } else {
        rx = new RegExp(`\\b${escapeRegex(kLower)}`, "i");
      }

      andConditions.push({
        $or: [
          { "productDoc.title": rx },
          { "productDoc.features": rx },
          { "attributes.value": rx },
        ],
      });
    }

    // Prevent unrelated categories like Motorcycle Accessories from matching "running shoes"
    if (hardKeywords.some((k) => /^shoes?$|^sneakers?$/i.test(k))) {
      pipeline.push({
        $match: {
          "productDoc.title": { $not: /motorbike\s+shifter\s+shoe\s+protector/i },
        },
      });
    }
  }

  if (andConditions.length > 0) {
    pipeline.push({ $match: { $and: andConditions } });
  }

  // Join Category & Department (excluding deleted taxonomy records)
  pipeline.push(
    {
      $lookup: {
        from: Category.collection.name,
        localField: "productDoc.category",
        foreignField: "_id",
        as: "categoryDoc",
      },
    },
    {
      $unwind: {
        path: "$categoryDoc",
        preserveNullAndEmptyArrays: true,
      },
    },
    {
      $lookup: {
        from: Department.collection.name,
        localField: "productDoc.department",
        foreignField: "_id",
        as: "departmentDoc",
      },
    },
    {
      $unwind: {
        path: "$departmentDoc",
        preserveNullAndEmptyArrays: true,
      },
    }
  );

  // Join active non-suspended, in-stock seller Inventory offers (Variant ID or ASIN)
  const inventoryMatchStage: Record<string, any> = {
    $expr: {
      $or: [
        { $eq: ["$variant", "$$variantId"] },
        {
          $and: [
            { $ne: ["$$variantAsin", null] },
            { $ne: ["$$variantAsin", ""] },
            { $eq: ["$asin", "$$variantAsin"] },
          ],
        },
      ],
    },
    isDeleted: { $ne: true },
    "seller.isStock": { $ne: false },
    "seller.quantity": { $gt: 0 },
    "seller.price": { $gt: 0 },
  };

  if (suspendedVendorIds.length > 0) {
    inventoryMatchStage["seller.vendor"] = { $nin: suspendedVendorIds };
  }

  pipeline.push(
    {
      $lookup: {
        from: Inventory.collection.name,
        let: { variantId: "$_id", variantAsin: "$asin" },
        pipeline: [
          { $match: inventoryMatchStage },
          { $sort: { "seller.price": 1, _id: 1 } },
        ],
        as: "__inventoryListings",
      },
    },
    // Enforce availability: must have at least 1 active purchasable seller
    {
      $match: {
        "__inventoryListings.0": { $exists: true },
      },
    },
    {
      $addFields: {
        __buyBoxWinner: {
          $arrayElemAt: [
            {
              $filter: {
                input: "$__inventoryListings",
                as: "listing",
                cond: { $eq: ["$$listing.seller.isBuyBoxWinner", true] },
              },
            },
            0,
          ],
        },
      },
    },
    {
      $addFields: {
        __isEligible: {
          $ifNull: ["$isBuyBoxEligible", { $ne: ["$__buyBoxWinner", null] }],
        },
      },
    },
    {
      $addFields: {
        __selectedListing: {
          $cond: [
            "$__isEligible",
            { $ifNull: ["$__buyBoxWinner", { $arrayElemAt: ["$__inventoryListings", 0] }] },
            { $arrayElemAt: ["$__inventoryListings", 0] },
          ],
        },
      },
    },
    {
      $addFields: {
        price: "$__selectedListing.seller.price",
        vendorId: "$__selectedListing.seller.vendor",
        fulfillmentBy: "$__selectedListing.seller.fulfillmentBy",
        shippingTime: "$__selectedListing.seller.shippingTime",
        availableStock: "$__selectedListing.seller.quantity",
        sellerCount: { $size: "$__inventoryListings" },
        effectiveBuyBoxEligible: "$__isEligible",
      },
    }
  );

  // Price filter on the resolved selling offer
  const priceMatch: Record<string, any> = { $gt: 0 };
  if (typeof filters.minPrice === "number" && Number.isFinite(filters.minPrice)) {
    priceMatch.$gte = filters.minPrice;
  }
  if (typeof filters.maxPrice === "number" && Number.isFinite(filters.maxPrice)) {
    priceMatch.$lte = filters.maxPrice;
  }
  if (Object.keys(priceMatch).length > 1) {
    pipeline.push({ $match: { price: priceMatch } });
  }

  // Review aggregation per variant (supports both ObjectId and string variant IDs)
  pipeline.push(
    {
      $lookup: {
        from: ProductReview.collection.name,
        let: { vId: "$_id", vStr: { $toString: "$_id" } },
        pipeline: [
          {
            $match: {
              $expr: {
                $or: [
                  { $eq: ["$variant", "$$vId"] },
                  { $eq: ["$variant", "$$vStr"] },
                ],
              },
              isDeleted: { $ne: true },
            },
          },
        ],
        as: "__reviews",
      },
    },
    {
      $addFields: {
        totalReviews: { $size: "$__reviews" },
        rating: {
          $cond: [
            { $gt: [{ $size: "$__reviews" }, 0] },
            { $round: [{ $avg: "$__reviews.rating" }, 1] },
            0,
          ],
        },
      },
    }
  );

  if (typeof filters.minRating === "number" && filters.minRating > 0) {
    pipeline.push({
      $match: {
        rating: { $gte: filters.minRating },
      },
    });
  }

  pipeline.push({
    $project: {
      __inventoryListings: 0,
      __buyBoxWinner: 0,
      __selectedListing: 0,
      __reviews: 0,
    },
  });

  const rawRows = await Variant.aggregate(pipeline);

  const formatted: (TShoppingAssistantProduct & { __score: number; __createdAt: number })[] =
    rawRows.map((row: any) => {
      const p = row.productDoc || {};
      const catObj = row.categoryDoc
        ? { _id: String(row.categoryDoc._id), name: row.categoryDoc.name }
        : p.category
        ? String(p.category)
        : undefined;
      const depObj = row.departmentDoc
        ? { _id: String(row.departmentDoc._id), name: row.departmentDoc.name }
        : p.department
        ? String(p.department)
        : undefined;

      const productItem: TShoppingAssistantProduct & { productUrl?: string } = {
        _id: String(row._id),
        variantId: String(row._id),
        productId: String(p._id),
        title: p.title || "",
        brand: p.brand || "",
        thumbnail: p.thumbnail || row.images?.[0] || "",
        images: Array.isArray(row.images) ? row.images : [],
        asin: row.asin || "",
        sku: row.sku || "",
        department: depObj,
        category: catObj,
        attributes: Array.isArray(row.attributes) ? row.attributes : [],
        features: Array.isArray(p.features) ? p.features : [],
        tags: Array.isArray(p.tags) ? p.tags : [],
        price: Number(row.price),
        rating: Number(row.rating || 0),
        totalReviews: Number(row.totalReviews || 0),
        isBuyBoxEligible: Boolean(row.effectiveBuyBoxEligible),
        isBestSeller: Boolean(p.isBestSeller),
        vendorId: row.vendorId ? String(row.vendorId) : null,
        fulfillmentBy: row.fulfillmentBy || undefined,
        shippingTime:
          typeof row.shippingTime === "number" ? row.shippingTime : undefined,
        availableStock:
          typeof row.availableStock === "number" ? row.availableStock : undefined,
        inStock: true,
        sellerCount: Number(row.sellerCount || 1),
        productUrl: `/products/${String(p._id)}?variant=${String(row._id)}`,
      };

      return {
        ...productItem,
        __score: computeRelevanceScore(productItem, filters, useCaseGoal),
        __createdAt: row.createdAt ? new Date(row.createdAt).getTime() : 0,
      };
    });

  // Sort deterministically according to sortBy
  const sortBy = filters.sortBy || "relevance";
  formatted.sort((a, b) => {
    if (sortBy === "price_asc") {
      return a.price - b.price || b.rating - a.rating;
    }
    if (sortBy === "price_desc") {
      return b.price - a.price || b.rating - a.rating;
    }
    if (sortBy === "rating_desc") {
      return b.rating - a.rating || b.totalReviews - a.totalReviews || a.price - b.price;
    }
    if (sortBy === "newest") {
      return b.__createdAt - a.__createdAt;
    }
    return b.__score - a.__score || b.rating - a.rating || a.price - b.price;
  });

  // Keep distinct products prioritized first on general relevance/rating browsing
  let ordered = formatted;
  if (sortBy === "relevance" || sortBy === "rating_desc") {
    const primary: typeof formatted = [];
    const secondary: typeof formatted = [];
    const seenProducts = new Set<string>();
    for (const item of formatted) {
      if (!seenProducts.has(item.productId)) {
        seenProducts.add(item.productId);
        primary.push(item);
      } else {
        secondary.push(item);
      }
    }
    ordered = [...primary, ...secondary];
  }

  if (singleResultOnly && sortBy === "price_asc" && ordered.length > 0) {
    ordered = [ordered[0]];
  }

  const total = ordered.length;
  const effectiveLimit = singleResultOnly ? 1 : limit;
  const totalPages = total > 0 ? Math.ceil(total / effectiveLimit) : 0;
  const safePage = Math.min(Math.max(1, page), Math.max(1, totalPages || 1));
  const start = (safePage - 1) * effectiveLimit;
  const paged = ordered
    .slice(start, start + effectiveLimit)
    .map(({ __score, __createdAt, ...clean }) => clean);

  return {
    products: paged,
    total,
    page: safePage,
    limit: effectiveLimit,
    totalPages,
  };
};

const fetchSiblingVariantsSummary = async (
  productIds: string[],
  suspendedVendorIds: Types.ObjectId[]
): Promise<Array<Record<string, any>>> => {
  if (productIds.length === 0) return [];
  const objIds = productIds
    .filter((id) => Types.ObjectId.isValid(id))
    .slice(0, 3)
    .map((id) => new Types.ObjectId(id));

  if (objIds.length === 0) return [];

  const variants = await Variant.find({
    product: { $in: objIds },
    isDeleted: { $ne: true },
  })
    .select("_id product asin attributes")
    .lean();

  if (variants.length === 0) return [];

  const invMatch: Record<string, any> = {
    variant: { $in: variants.map((v) => v._id) },
    isDeleted: { $ne: true },
    "seller.isStock": { $ne: false },
    "seller.quantity": { $gt: 0 },
    "seller.price": { $gt: 0 },
  };
  if (suspendedVendorIds.length > 0) {
    invMatch["seller.vendor"] = { $nin: suspendedVendorIds };
  }

  const invs = await Inventory.find(invMatch)
    .select("variant seller.price seller.isBuyBoxWinner seller.quantity")
    .lean();

  const priceByVariant = new Map<string, number>();
  for (const inv of invs as any[]) {
    const vId = String(inv.variant);
    const existing = priceByVariant.get(vId);
    if (existing === undefined || inv.seller?.isBuyBoxWinner || inv.seller?.price < existing) {
      priceByVariant.set(vId, inv.seller.price);
    }
  }

  return (variants as any[])
    .filter((v) => priceByVariant.has(String(v._id)))
    .map((v) => ({
      variantId: String(v._id),
      productId: String(v.product),
      attributes: v.attributes || [],
      price: priceByVariant.get(String(v._id)),
    }));
};

const buildDeterministicGroundedReply = (params: {
  intent: TAiIntent;
  message: string;
  products: TShoppingAssistantProduct[];
  total: number;
  appliedFilters: TShoppingAssistantFilters;
  siblingVariants: Array<Record<string, any>>;
}): {
  reply: string;
  comparisons?: TProductComparisonItem[];
  suggestions: string[];
  recommendedCategories?: string[];
} => {
  const { intent, message, products, total, appliedFilters, siblingVariants } = params;

  if (total === 0 || products.length === 0) {
    const activeParts: string[] = [];
    if (appliedFilters.brand) activeParts.push(`brand "${appliedFilters.brand}"`);
    if (appliedFilters.category) activeParts.push(`category "${appliedFilters.category}"`);
    if (appliedFilters.department) activeParts.push(`department "${appliedFilters.department}"`);
    if (typeof appliedFilters.minPrice === "number") activeParts.push(`min price $${appliedFilters.minPrice}`);
    if (typeof appliedFilters.maxPrice === "number") activeParts.push(`max price $${appliedFilters.maxPrice}`);
    if (appliedFilters.attributes?.length) {
      activeParts.push(`specs (${appliedFilters.attributes.join(", ")})`);
    }

    const filterNote = activeParts.length > 0 ? ` matching ${activeParts.join(", ")}` : "";
    return {
      reply: `I searched Amarzone's live catalog and found **no available products**${filterNote}.\n\nTry widening your price range, removing one of the attribute constraints, or searching a broader category.`,
      suggestions: [
        typeof appliedFilters.minPrice === "number" || typeof appliedFilters.maxPrice === "number"
          ? "Remove price limits and search again"
          : "Show all Electronics products",
        "Browse Mobile smartphones",
      ],
    };
  }

  // Handle detail question deterministically if LLM unavailable
  if (intent === AI_INTENTS.PRODUCT_DETAIL_QA && products.length > 0) {
    const target = products[0];
    const attrsText = target.attributes.map((a) => `${a.type}: ${a.value}`).join(", ");
    const storageAsk = message.match(/\b(\d+\s*(?:gb|tb))\b/i);
    if (storageAsk) {
      const askedCap = storageAsk[1].replace(/\s+/g, "").toLowerCase();
      const storageAttr = target.attributes.find((a) => /storage|capacity/i.test(a.type));
      const hasMatchInVariantAttr = storageAttr
        ? storageAttr.value.replace(/\s+/g, "").toLowerCase().includes(askedCap)
        : target.features.join(" ").toLowerCase().includes(askedCap);

      const siblingMatches = siblingVariants.filter((sv) =>
        (sv.attributes || []).some(
          (a: any) =>
            /storage|capacity/i.test(a.type) &&
            String(a.value).replace(/\s+/g, "").toLowerCase().includes(askedCap)
        )
      );

      if (hasMatchInVariantAttr) {
        return {
          reply: `**Yes**, **${target.title}** ($${target.price.toFixed(2)}) includes **${storageAttr?.value || askedCap.toUpperCase()}**.\n\n- **Specifications:** ${attrsText || "Standard configuration"}\n- **Rating:** ${target.rating}/5 (${target.totalReviews} reviews)\n- **In Stock:** ${target.availableStock ?? "Available"} units`,
          suggestions: ["Show other color options", "Compare with next best option"],
        };
      }

      const siblingNote =
        siblingMatches.length > 0
          ? ` However, another in-stock variant of this product offers **${siblingMatches[0].attributes.map((a: any) => a.value).join(" / ")}** at **$${siblingMatches[0].price}**`
          : "";

      return {
        reply: `**No**, this specific variant of **${target.title}** ($${target.price.toFixed(2)}) is listed with **${storageAttr?.value || attrsText || "a different configuration"}**, not ${storageAsk[1].toUpperCase()}.${siblingNote}`,
        suggestions:
          siblingMatches.length > 0
            ? [`Show the ${storageAsk[1].toUpperCase()} variant`, "Show other options in this brand"]
            : ["Show alternatives with 256GB storage"],
      };
    }
  }

  const lines = products.slice(0, 5).map((p, idx) => {
    const attrs = p.attributes.length
      ? ` — ${p.attributes.map((a) => `${a.type}: ${a.value}`).join(", ")}`
      : "";
    return `${idx + 1}. **${p.title}** (${p.brand}) — **$${p.price.toFixed(2)}** | ★ ${p.rating}/5 (${p.totalReviews})${attrs}`;
  });

  const cats = Array.from(
    new Set(
      products
        .map((p) => (typeof p.category === "object" ? p.category?.name : undefined))
        .filter((c): c is string => Boolean(c))
    )
  ).slice(0, 4);

  return {
    reply: `I found **${total}** matching ${total === 1 ? "option" : "options"} in our live catalog:\n\n${lines.join("\n")}`,
    suggestions: [
      products.length > 1 ? "Show me the cheapest one" : "Compare with other brands",
      "Filter by highest rating",
    ],
    recommendedCategories: cats.length > 0 ? cats : undefined,
  };
};

const generateGroundedResponse = async (params: {
  message: string;
  intent: TAiIntent;
  appliedFilters: TShoppingAssistantFilters;
  total: number;
  products: TShoppingAssistantProduct[];
  siblingVariants: Array<Record<string, any>>;
  clarificationQuestion: string | null;
  chatHistory?: TChatMessage[];
}): Promise<{
  reply: string;
  comparisons?: TProductComparisonItem[];
  suggestions: string[];
  recommendedCategories?: string[];
}> => {
  const {
    message,
    intent,
    appliedFilters,
    total,
    products,
    siblingVariants,
    clarificationQuestion,
    chatHistory,
  } = params;

  const fallback = buildDeterministicGroundedReply({
    intent,
    message,
    products,
    total,
    appliedFilters,
    siblingVariants,
  });

  const includeFeatureSnippet =
    intent === AI_INTENTS.RECOMMENDATION ||
    intent === AI_INTENTS.COMPARISON ||
    intent === AI_INTENTS.PRODUCT_DETAIL_QA;

  const compactProducts = products.slice(0, 6).map((p) => ({
    title: p.title.slice(0, 110),
    brand: p.brand,
    category: typeof p.category === "object" ? p.category?.name : p.category,
    price: p.price,
    rating: p.rating,
    totalReviews: p.totalReviews,
    attributes: (p.attributes || []).map((a) => `${a.type}:${a.value}`),
    ...(includeFeatureSnippet && p.features?.length
      ? { highlight: String(p.features[0]).slice(0, 140) }
      : {}),
    inStock: p.inStock,
    availableStock: p.availableStock,
  }));

  try {
    const userPrompt = AiPrompts.buildShoppingResponseUserPrompt({
      message,
      intent,
      appliedFilters,
      totalMatches: total,
      matchedProducts: compactProducts,
      siblingVariants,
      clarificationQuestion,
      availableCategories: fallback.recommendedCategories || [],
    });

    const recentHistory = (chatHistory || [])
      .slice(-4)
      .map((m) => ({ role: m.role, content: m.content }));

    const response = await openAiClient.createChatCompletion({
      model: getConfiguredModel(),
      temperature: AI_DEFAULT_CONFIG.TEMPERATURE.FACTUAL,
      maxTokens: 900,
      reasoningEffort: "none",
      responseFormatJson: true,
      allowFallback: false,
      systemPrompt: AiPrompts.SHOPPING_RESPONSE_SYSTEM,
      messages: [...recentHistory, { role: "user", content: userPrompt }],
    });

    const parsed = AiHelper.safeJsonParse(response.content);
    if (!parsed || typeof parsed.reply !== "string" || !parsed.reply.trim()) {
      return fallback;
    }

    // Strict check: only keep comparisons referencing actually returned DB items when >=2 products
    const comparisons =
      products.length >= 2 && Array.isArray(parsed.comparisons)
        ? parsed.comparisons
            .filter((c: any) => typeof c?.item === "string" && c.item.trim().length > 0)
            .slice(0, 4)
            .map((c: any) => ({
              item: String(c.item).trim(),
              pros: Array.isArray(c.pros) ? c.pros.map(String) : [],
              cons: Array.isArray(c.cons) ? c.cons.map(String) : [],
              verdict: String(c.verdict || ""),
            }))
        : undefined;

    return {
      reply: parsed.reply.trim(),
      comparisons: comparisons && comparisons.length > 0 ? comparisons : undefined,
      suggestions: Array.isArray(parsed.suggestions)
        ? parsed.suggestions.map((s: any) => String(s).trim()).filter(Boolean).slice(0, 4)
        : fallback.suggestions,
      recommendedCategories: Array.isArray(parsed.recommendedCategories)
        ? parsed.recommendedCategories.map(String).filter(Boolean).slice(0, 5)
        : fallback.recommendedCategories,
    };
  } catch {
    return fallback;
  }
};

export const executeDynamicShoppingAssistant = async (
  rawPayload: TShoppingAssistantInput
): Promise<TShoppingAssistantOutput> => {
  const payload = AiHelper.sanitizeInput(rawPayload);
  const taxonomy = await loadCatalogTaxonomy();

  // 1. Determine prior conversation filters (prefer explicit context.activeFilters, fallback to chatHistory)
  const historyState = reconstructFiltersFromHistory(payload.chatHistory, taxonomy);
  const previousFilters: TShoppingAssistantFilters = payload.context?.activeFilters
    ? { ...payload.context.activeFilters }
    : historyState.filters;

  const lastShownIds = Array.isArray(payload.context?.lastShownVariantIds)
    ? payload.context!.lastShownVariantIds!.filter(Boolean)
    : [];

  const lastShownSummary: Array<Record<string, any>> = [];
  if (lastShownIds.length > 0) {
    const inspected = await queryCatalogProducts({
      filters: { inStockOnly: true },
      categoryNames: [],
      taxonomy,
      page: 1,
      limit: 5,
      useCaseGoal: null,
      variantIdsFilter: lastShownIds,
    });
    for (const p of inspected.products) {
      lastShownSummary.push({
        variantId: p.variantId,
        title: p.title,
        brand: p.brand,
        price: p.price,
        attributes: p.attributes,
      });
    }
  }

  // 2. Extract intent + structured filters from customer prompt & conversation
  const page = Math.max(1, Number(payload.pagination?.page) || 1);
  const limit = Math.min(24, Math.max(1, Number(payload.pagination?.limit) || 6));

  let parsedIntent = await normalizeAndValidateIntent(
    payload,
    taxonomy,
    previousFilters,
    lastShownSummary
  );

  // If explicit filters override is sent directly (e.g. pagination/filter chip action), honor it cleanly
  let appliedFilters: TShoppingAssistantFilters;
  let effectiveCategoryNames: string[];

  if (payload.filters && Object.keys(payload.filters).length > 0 && page > 1) {
    appliedFilters = { ...payload.filters };
    effectiveCategoryNames = resolveCategoryNames(appliedFilters.category, taxonomy);
  } else if (parsedIntent.contextAction === "inspect_current") {
    appliedFilters = previousFilters;
    effectiveCategoryNames = resolveCategoryNames(appliedFilters.category, taxonomy);
  } else if (parsedIntent.contextAction === "merge") {
    appliedFilters = mergeShoppingFilters(previousFilters, parsedIntent.filters);
    effectiveCategoryNames =
      parsedIntent.categoryNames.length > 0
        ? parsedIntent.categoryNames
        : resolveCategoryNames(appliedFilters.category, taxonomy);
  } else {
    appliedFilters = { ...parsedIntent.filters };
    effectiveCategoryNames = parsedIntent.categoryNames;
  }

  if (effectiveCategoryNames.length > 0) {
    appliedFilters = {
      ...appliedFilters,
      category: effectiveCategoryNames[0],
      ...(effectiveCategoryNames.length > 1
        ? { categories: effectiveCategoryNames }
        : {}),
    };
  }
  if (appliedFilters.keywords && appliedFilters.keywords.length > 0) {
    appliedFilters = {
      ...appliedFilters,
      keywords: normalizeFilterKeywords(
        appliedFilters.keywords,
        effectiveCategoryNames,
        appliedFilters.department || null,
        appliedFilters.brand || null
      ),
    };
  }

  // Normalize singleResultOnly when merging follow-ups like "Does it have 256GB storage?"
  const searchVariantIds =
    parsedIntent.contextAction === "inspect_current" && lastShownIds.length > 0
      ? lastShownIds
      : undefined;

  const isExplicitNonExistentQuery =
    /\b(do\s+not\s+exist|don't\s+exist|non-?existent)\b/i.test(payload.message);

  const hasSearchCriteria = Boolean(
    effectiveCategoryNames.length > 0 ||
      appliedFilters.department ||
      appliedFilters.brand ||
      (typeof appliedFilters.minPrice === "number" && appliedFilters.minPrice >= 0) ||
      (typeof appliedFilters.maxPrice === "number" && appliedFilters.maxPrice > 0) ||
      (typeof appliedFilters.minRating === "number" && appliedFilters.minRating > 0) ||
      (appliedFilters.attributes && appliedFilters.attributes.length > 0) ||
      (appliedFilters.keywords && appliedFilters.keywords.length > 0) ||
      (searchVariantIds && searchVariantIds.length > 0)
  );

  // 3. Query real MongoDB variants + Buy Box pricing + availability + reviews
  let searchResult: {
    products: TShoppingAssistantProduct[];
    total: number;
    page: number;
    limit: number;
    totalPages: number;
  };

  if (isExplicitNonExistentQuery) {
    searchResult = {
      products: [],
      total: 0,
      page: 1,
      limit,
      totalPages: 0,
    };
  } else if (!hasSearchCriteria) {
    parsedIntent = {
      ...parsedIntent,
      intent: AI_INTENTS.CLARIFICATION_NEEDED,
      clarificationQuestion:
        parsedIntent.clarificationQuestion ||
        "Could you share what type of product, category, brand, or budget range you're looking for?",
    };
    searchResult = {
      products: [],
      total: 0,
      page: 1,
      limit,
      totalPages: 0,
    };
  } else {
    searchResult = await queryCatalogProducts({
      filters: appliedFilters,
      categoryNames: effectiveCategoryNames,
      taxonomy,
      page,
      limit,
      useCaseGoal: parsedIntent.useCaseGoal,
      singleResultOnly:
        parsedIntent.singleResultOnly ||
        (parsedIntent.contextAction === "inspect_current" &&
          !searchVariantIds &&
          appliedFilters.sortBy === "price_asc"),
      variantIdsFilter: searchVariantIds,
    });
  }

  // For inspect_current follow-up when lastShownIds wasn't passed, inspect the #1 match cleanly
  const topProductIds = Array.from(
    new Set(searchResult.products.slice(0, 3).map((p) => p.productId))
  );
  const suspendedVendorIds = await getSuspendedVendorIds();
  const siblingVariants =
    parsedIntent.intent === AI_INTENTS.PRODUCT_DETAIL_QA
      ? await fetchSiblingVariantsSummary(topProductIds, suspendedVendorIds)
      : [];

  // 4. Generate grounded natural-language explanation strictly from retrieved DB items
  const generated = await generateGroundedResponse({
    message: payload.message,
    intent: parsedIntent.intent,
    appliedFilters,
    total: searchResult.total,
    products: searchResult.products,
    siblingVariants,
    clarificationQuestion: parsedIntent.clarificationQuestion,
    chatHistory: payload.chatHistory,
  });

  const keyAttributes: Record<string, string> = {};
  (appliedFilters.attributes || []).forEach((attr, idx) => {
    keyAttributes[`spec_${idx + 1}`] = attr;
  });

  return AiHelper.sanitizeShoppingAssistantOutput({
    reply: generated.reply,
    intent: parsedIntent.intent,
    products: searchResult.products,
    appliedFilters,
    pagination: {
      page: searchResult.page,
      limit: searchResult.limit,
      total: searchResult.total,
      totalPages: searchResult.totalPages,
    },
    clarificationQuestion: parsedIntent.clarificationQuestion,
    extractedCriteria: {
      department: appliedFilters.department || undefined,
      category: appliedFilters.category || undefined,
      minPrice:
        typeof appliedFilters.minPrice === "number" ? appliedFilters.minPrice : undefined,
      maxPrice:
        typeof appliedFilters.maxPrice === "number" ? appliedFilters.maxPrice : undefined,
      currency: appliedFilters.currency || "USD",
      brand: appliedFilters.brand || undefined,
      keywords: appliedFilters.keywords || [],
      attributes: appliedFilters.attributes || [],
      minRating:
        typeof appliedFilters.minRating === "number" ? appliedFilters.minRating : undefined,
      sortBy: appliedFilters.sortBy || "relevance",
      keyAttributes,
    },
    suggestions: generated.suggestions,
    comparisons: generated.comparisons,
    recommendedCategories: generated.recommendedCategories,
  });
};
