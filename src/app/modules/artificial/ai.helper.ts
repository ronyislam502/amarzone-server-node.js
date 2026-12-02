/**
 * Artificial Intelligence Helper Functions
 *
 * Provides data transformation, output parsing, JSON recovery,
 * and sanitization utilities across all AI endpoints.
 */

import httpStatus from "http-status";
import AppError from "../../errors/AppError";
import { AI_ERROR_MESSAGES } from "./ai.constant";
import {
  TProductContentOutput,
  TShoppingAssistantOutput,
  TDashboardInsightsOutput,
  TVisualProductAnalysis,
} from "./ai.interface";

/**
 * Recursively sanitizes input payloads, stripping null bytes and non-printable control characters.
 */
const sanitizeInput = <T = any>(input: T): T => {
  if (typeof input === "string") {
    return input.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "").trim() as any;
  }
  if (Array.isArray(input)) {
    return input.map((item) => sanitizeInput(item)) as any;
  }
  if (input !== null && typeof input === "object") {
    const sanitized: Record<string, any> = {};
    for (const [key, value] of Object.entries(input)) {
      sanitized[key] = sanitizeInput(value);
    }
    return sanitized as T;
  }
  return input;
};

/**
 * Safely parse JSON strings from LLM responses, stripping code fences, thought tags,
 * and repairing minor truncation when needed.
 */
const safeJsonParse = <T = any>(rawText: string): T => {
  if (!rawText || rawText.trim() === "") {
    throw new AppError(
      httpStatus.UNPROCESSABLE_ENTITY,
      AI_ERROR_MESSAGES.PARSING_FAILED
    );
  }

  let cleaned = rawText.trim();

  // 1. Strip <think>...</think> or <thought>...</thought> blocks from reasoning models
  cleaned = cleaned.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
  cleaned = cleaned.replace(/<thought>[\s\S]*?<\/thought>/gi, "").trim();

  // 2. Extract markdown ```json ... ``` code blocks
  const codeBlockMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (codeBlockMatch && codeBlockMatch[1]) {
    cleaned = codeBlockMatch[1].trim();
  }

  // 3. Try standard parsing
  try {
    return JSON.parse(cleaned) as T;
  } catch {
    // 4. Try greedy curly braces extraction
    const firstBrace = cleaned.indexOf("{");
    const lastBrace = cleaned.lastIndexOf("}");
    if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
      const potentialJson = cleaned.substring(firstBrace, lastBrace + 1);
      try {
        return JSON.parse(potentialJson) as T;
      } catch {
        try {
          const sanitized = potentialJson
            .replace(/,\s*}/g, "}")
            .replace(/,\s*]/g, "]");
          return JSON.parse(sanitized) as T;
        } catch {
          // continue to repair
        }
      }
    }

    // 5. Attempt repair of truncated JSON
    if (firstBrace !== -1) {
      let partial = cleaned.substring(firstBrace);
      const quoteCount = (partial.match(/(?<!\\)"/g) || []).length;
      if (quoteCount % 2 !== 0) {
        partial += '"';
      }
      partial = partial.replace(/,\s*("[^"]*"\s*:\s*)?$/, "");

      let openBrackets = 0;
      let openBraces = 0;
      let inString = false;
      for (let i = 0; i < partial.length; i++) {
        const char = partial[i];
        if (char === '"' && (i === 0 || partial[i - 1] !== "\\")) {
          inString = !inString;
        }
        if (!inString) {
          if (char === "[") openBrackets++;
          else if (char === "]") openBrackets = Math.max(0, openBrackets - 1);
          else if (char === "{") openBraces++;
          else if (char === "}") openBraces = Math.max(0, openBraces - 1);
        }
      }
      while (openBrackets > 0) {
        partial += "]";
        openBrackets--;
      }
      while (openBraces > 0) {
        partial += "}";
        openBraces--;
      }

      try {
        return JSON.parse(partial) as T;
      } catch {
        // exhausted repair attempts
      }
    }

    throw new AppError(
      httpStatus.UNPROCESSABLE_ENTITY,
      `${AI_ERROR_MESSAGES.PARSING_FAILED}: Invalid JSON structure received from model.`
    );
  }
};

const cleanNullableText = (val: unknown): string | null => {
  if (typeof val !== "string") return null;
  const trimmed = val.trim();
  if (
    !trimmed ||
    /^(null|none|unknown|n\/a|unverified|generic|not\s+(?:specified|verified|available|applicable))$/i.test(
      trimmed
    )
  ) {
    return null;
  }
  return trimmed;
};

const cleanUniqueStringList = (arr: unknown, maxItems = 25): string[] => {
  if (!Array.isArray(arr)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of arr) {
    if (typeof item !== "string" && typeof item !== "number") continue;
    const text = String(item).trim();
    const key = text.toLowerCase();
    if (!text || seen.has(key) || /^(null|none|n\/a|unknown|unverified)$/i.test(text)) {
      continue;
    }
    seen.add(key);
    out.push(text);
    if (out.length >= maxItems) break;
  }
  return out;
};

/**
 * Validate and sanitize Stage 1 Visual Product Analysis output
 */
const sanitizeVisualProductAnalysis = (raw: any): TVisualProductAnalysis => {
  const confidence =
    raw?.confidence === "high" ||
    raw?.confidence === "medium" ||
    raw?.confidence === "low"
      ? raw.confidence
      : "medium";

  const productType =
    typeof raw?.productType === "string" && raw.productType.trim() !== ""
      ? raw.productType.trim()
      : "Marketplace Product";

  const visibleBrand = cleanNullableText(raw?.visibleBrand);
  const visibleModel = cleanNullableText(raw?.visibleModel);
  const productNameClues = cleanUniqueStringList(raw?.productNameClues, 8);
  const visibleText = cleanUniqueStringList(raw?.visibleText, 15);
  const colors = cleanUniqueStringList(raw?.colors, 8);
  const appearance = cleanUniqueStringList(raw?.appearance, 12);
  const shapeAndDesign = cleanUniqueStringList(raw?.shapeAndDesign, 10);
  const distinguishingCharacteristics = cleanUniqueStringList(
    raw?.distinguishingCharacteristics,
    10
  );
  const visuallyIdentifiedMaterials = cleanUniqueStringList(
    raw?.visuallyIdentifiedMaterials,
    10
  );
  const visuallyIdentifiedFeatures = cleanUniqueStringList(
    raw?.visuallyIdentifiedFeatures,
    12
  );

  let searchQueries = cleanUniqueStringList(raw?.searchQueries, 6);
  if (searchQueries.length === 0) {
    const fallbackQuery = [
      visibleBrand,
      visibleModel,
      productNameClues[0],
      productType,
      colors[0],
    ]
      .filter(Boolean)
      .join(" ")
      .trim();
    if (fallbackQuery) {
      searchQueries = [fallbackQuery];
    }
  }

  return {
    productType,
    visibleBrand,
    visibleModel,
    productNameClues,
    visibleText,
    appearance: appearance.length > 0 ? appearance : shapeAndDesign,
    shapeAndDesign: shapeAndDesign.length > 0 ? shapeAndDesign : appearance,
    colors,
    distinguishingCharacteristics,
    visuallyIdentifiedMaterials,
    visuallyIdentifiedFeatures,
    estimatedDepartment: cleanNullableText(raw?.estimatedDepartment) || undefined,
    estimatedCategory: cleanNullableText(raw?.estimatedCategory) || undefined,
    searchQueries,
    confidence,
    notes: cleanNullableText(raw?.notes) || undefined,
  };
};

/**
 * Validate and sanitize Product Content Generator Output
 * Preserves all legacy Amarzone fields for full backward compatibility.
 */
const sanitizeProductContentOutput = (raw: any): TProductContentOutput => {
  const cleanString = (val: unknown, fallback = ""): string =>
    typeof val === "string" && val.trim() !== "" ? val.trim() : fallback;

  const cleanSpecsRecord = (obj: unknown): Record<string, string> => {
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      const key = String(k).trim();
      const val =
        typeof v === "string" || typeof v === "number" ? String(v).trim() : "";
      if (
        key &&
        val &&
        !/^(null|none|n\/a|unknown|unverified|not specified)$/i.test(val)
      ) {
        out[key] = val;
      }
    }
    return out;
  };

  const title = cleanString(
    raw?.title,
    cleanString(raw?.seoTitle, "Marketplace Product")
  );
  const brand = cleanNullableText(raw?.brand) || "Generic";

  const rawFeatures =
    Array.isArray(raw?.features) && raw.features.length > 0
      ? raw.features
      : raw?.bulletFeatures;
  const features = cleanUniqueStringList(rawFeatures, 12);
  const highlights = cleanUniqueStringList(raw?.highlights, 6);
  const tags = cleanUniqueStringList(raw?.tags, 15).map((t) =>
    t.toLowerCase().replace(/^#/, "")
  );
  const keywords = cleanUniqueStringList(raw?.keywords, 20);

  const suggestedDepartment = cleanString(
    raw?.suggestedDepartment,
    cleanString(raw?.department, "General")
  );
  const suggestedCategory = cleanString(
    raw?.suggestedCategory,
    cleanString(raw?.category, "General")
  );

  const shortDescription = cleanString(
    raw?.shortDescription,
    cleanString(raw?.description, "")
  );
  const longDescription = cleanString(
    raw?.longDescription,
    cleanString(raw?.description, shortDescription)
  );
  const seoTitle = cleanString(raw?.seoTitle, title);
  const seoDescription = cleanString(raw?.seoDescription, shortDescription);
  const imageUrl = cleanNullableText(raw?.imageUrl) || undefined;

  const specifications = cleanSpecsRecord(raw?.specifications);
  const materials = cleanUniqueStringList(raw?.materials, 10);
  const dimensions = cleanNullableText(raw?.dimensions);
  const weight = cleanNullableText(raw?.weight);
  const colorOptions = cleanUniqueStringList(raw?.colorOptions, 10);
  const compatibility = cleanUniqueStringList(raw?.compatibility, 10);
  const packageContents = cleanUniqueStringList(raw?.packageContents, 12);
  const unverifiedOrMissingDetails = cleanUniqueStringList(
    raw?.unverifiedOrMissingDetails,
    20
  );

  const verifiedRaw = raw?.verifiedDetails;
  const verifiedDetails =
    verifiedRaw && typeof verifiedRaw === "object"
      ? {
          matchStatus: verifiedRaw.matchStatus || "unverified",
          title: cleanNullableText(verifiedRaw.title),
          brand: cleanNullableText(verifiedRaw.brand),
          model: cleanNullableText(verifiedRaw.model),
          description: cleanNullableText(verifiedRaw.description),
          features: cleanUniqueStringList(verifiedRaw.features, 12),
          specifications: cleanSpecsRecord(verifiedRaw.specifications),
          materials: cleanUniqueStringList(verifiedRaw.materials, 10),
          dimensions: cleanNullableText(verifiedRaw.dimensions),
          weight: cleanNullableText(verifiedRaw.weight),
          colorOptions: cleanUniqueStringList(verifiedRaw.colorOptions, 10),
          compatibility: cleanUniqueStringList(verifiedRaw.compatibility, 10),
          packageContents: cleanUniqueStringList(verifiedRaw.packageContents, 12),
          sources: Array.isArray(verifiedRaw.sources) ? verifiedRaw.sources : [],
        }
      : undefined;

  return {
    title,
    brand,
    features,
    bulletFeatures: features,
    ...(highlights.length > 0 ? { highlights } : {}),
    tags,
    suggestedDepartment,
    suggestedCategory,
    shortDescription,
    longDescription,
    seoTitle,
    seoDescription,
    keywords,
    imageUrl,
    department: suggestedDepartment,
    category: suggestedCategory,
    description: shortDescription,
    ...(Object.keys(specifications).length > 0 ? { specifications } : {}),
    ...(materials.length > 0 ? { materials } : {}),
    ...(dimensions !== null ? { dimensions } : {}),
    ...(weight !== null ? { weight } : {}),
    ...(colorOptions.length > 0 ? { colorOptions } : {}),
    ...(compatibility.length > 0 ? { compatibility } : {}),
    ...(packageContents.length > 0 ? { packageContents } : {}),
    ...(verifiedDetails ? { verifiedDetails } : {}),
    ...(unverifiedOrMissingDetails.length > 0
      ? { unverifiedOrMissingDetails }
      : {}),
  };
};

/**
 * Validate and sanitize Shopping Assistant Output
 */
const sanitizeShoppingAssistantOutput = (raw: any): TShoppingAssistantOutput => {
  const products = Array.isArray(raw?.products) ? raw.products : [];
  const appliedFilters =
    raw?.appliedFilters && typeof raw.appliedFilters === "object"
      ? raw.appliedFilters
      : {};
  const pagination =
    raw?.pagination && typeof raw.pagination === "object"
      ? {
          page: Number(raw.pagination.page) || 1,
          limit: Number(raw.pagination.limit) || 8,
          total: Number(raw.pagination.total) || 0,
          totalPages: Number(raw.pagination.totalPages) || 0,
        }
      : { page: 1, limit: 8, total: products.length, totalPages: products.length > 0 ? 1 : 0 };

  return {
    reply:
      typeof raw?.reply === "string" && raw.reply.trim()
        ? raw.reply.trim()
        : "I searched our catalog for your request.",
    intent: raw?.intent || "PRODUCT_SEARCH",
    products,
    appliedFilters,
    pagination,
    clarificationQuestion:
      typeof raw?.clarificationQuestion === "string" && raw.clarificationQuestion.trim()
        ? raw.clarificationQuestion.trim()
        : null,
    extractedCriteria: raw?.extractedCriteria
      ? {
          department: raw.extractedCriteria.department || undefined,
          category: raw.extractedCriteria.category || undefined,
          minPrice:
            typeof raw.extractedCriteria.minPrice === "number"
              ? raw.extractedCriteria.minPrice
              : undefined,
          maxPrice:
            typeof raw.extractedCriteria.maxPrice === "number"
              ? raw.extractedCriteria.maxPrice
              : undefined,
          currency: raw.extractedCriteria.currency || "USD",
          brand: raw.extractedCriteria.brand || undefined,
          keywords: Array.isArray(raw.extractedCriteria.keywords)
            ? raw.extractedCriteria.keywords
            : [],
          attributes: Array.isArray(raw.extractedCriteria.attributes)
            ? raw.extractedCriteria.attributes
            : [],
          minRating:
            typeof raw.extractedCriteria.minRating === "number"
              ? raw.extractedCriteria.minRating
              : undefined,
          sortBy: raw.extractedCriteria.sortBy || undefined,
          keyAttributes: raw.extractedCriteria.keyAttributes || {},
        }
      : undefined,
    suggestions: Array.isArray(raw?.suggestions)
      ? raw.suggestions.map((s: any) => String(s).trim()).filter(Boolean)
      : [],
    comparisons: Array.isArray(raw?.comparisons)
      ? raw.comparisons.map((c: any) => ({
          item: String(c.item || ""),
          pros: Array.isArray(c.pros) ? c.pros.map(String) : [],
          cons: Array.isArray(c.cons) ? c.cons.map(String) : [],
          verdict: String(c.verdict || ""),
        }))
      : undefined,
    recommendedCategories: Array.isArray(raw?.recommendedCategories)
      ? raw.recommendedCategories.map(String)
      : undefined,
  };
};

/**
 * Validate and sanitize Executive Dashboard Insights Output
 */
const sanitizeDashboardInsightsOutput = (raw: any): TDashboardInsightsOutput => {
  const executiveSummary =
    typeof raw?.executiveSummary === "string" && raw.executiveSummary.trim()
      ? raw.executiveSummary.trim()
      : "Marketplace performance metrics analyzed.";

  const businessInsights = Array.isArray(raw?.businessInsights)
    ? raw.businessInsights.map((item: any) => {
        if (typeof item === "string") return item;
        return {
          category: String(item.category || "General"),
          observation: String(item.observation || ""),
          impact: String(item.impact || ""),
        };
      })
    : [];

  const recommendations = Array.isArray(raw?.recommendations)
    ? raw.recommendations.map((r: any) => ({
        title: String(r.title || "Optimization Step"),
        action: String(r.action || ""),
        priority: ["HIGH", "MEDIUM", "LOW"].includes(r.priority)
          ? r.priority
          : "MEDIUM",
        expectedImpact: String(r.expectedImpact || ""),
      }))
    : [];

  const warnings = Array.isArray(raw?.warnings)
    ? raw.warnings.map((w: any) => ({
        alert: String(w.alert || ""),
        severity: ["CRITICAL", "WARNING", "INFO"].includes(w.severity)
          ? w.severity
          : "WARNING",
        metricTrigger: String(w.metricTrigger || ""),
        suggestedRemediation: String(w.suggestedRemediation || ""),
      }))
    : [];

  const growthOpportunities = Array.isArray(raw?.growthOpportunities)
    ? raw.growthOpportunities.map((g: any) => ({
        opportunity: String(g.opportunity || ""),
        estimatedPotential: String(g.estimatedPotential || ""),
        actionableNextStep: String(g.actionableNextStep || ""),
      }))
    : [];

  let naturalLanguageReport =
    typeof raw?.naturalLanguageReport === "string" &&
    raw.naturalLanguageReport.trim()
      ? raw.naturalLanguageReport.trim()
      : "";

  if (!naturalLanguageReport) {
    naturalLanguageReport = `# Amarzone Executive Intelligence Report\n\n## 1. Executive Summary\n${executiveSummary}\n\n## 2. Business Insights\n${businessInsights
      .map(
        (b: any) =>
          `- **[${typeof b === "object" ? b.category : "General"}]**: ${
            typeof b === "object" ? b.observation : b
          }`
      )
      .join("\n")}\n\n## 3. Strategic Recommendations\n${recommendations
      .map(
        (r: any) =>
          `- **[${r.priority}] ${r.title}**: ${r.action} *(Expected Impact: ${r.expectedImpact})*`
      )
      .join("\n")}\n\n## 4. Operational Warnings\n${warnings
      .map(
        (w: any) =>
          `- **[${w.severity}] ${w.alert}**: ${w.suggestedRemediation}`
      )
      .join("\n")}\n\n## 5. Growth Opportunities\n${growthOpportunities
      .map(
        (g: any) =>
          `- **${g.opportunity}**: ${g.actionableNextStep} *(Potential: ${g.estimatedPotential})*`
      )
      .join("\n")}`;
  }

  return {
    executiveSummary,
    businessInsights,
    recommendations,
    warnings,
    growthOpportunities,
    naturalLanguageReport,
  };
};

export const AiHelper = {
  sanitizeInput,
  safeJsonParse,
  sanitizeVisualProductAnalysis,
  sanitizeProductContentOutput,
  sanitizeShoppingAssistantOutput,
  sanitizeDashboardInsightsOutput,
};

export {
  sanitizeInput,
  safeJsonParse,
  sanitizeVisualProductAnalysis,
  sanitizeProductContentOutput,
  sanitizeShoppingAssistantOutput,
  sanitizeDashboardInsightsOutput,
};
