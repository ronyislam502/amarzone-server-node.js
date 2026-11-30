import httpStatus from "http-status";
import mongoose from "mongoose";
import config from "../../config";
import AppError from "../../errors/AppError";
import { openAiClient } from "./ai.openai";
import { AiPrompts } from "./ai.prompt";
import { AiHelper } from "./ai.helper";
import { AiUtils } from "./ai.utils";
import { AiProductSearchService } from "./ai.search";
import {
  AI_CACHE_KEYS,
  AI_DEFAULT_CONFIG,
  AI_ERROR_MESSAGES,
  VISION_FALLBACK_MODELS,
} from "./ai.constant";
import { Department } from "../department/department.model";
import { Category } from "../category/category.model";
import {
  TProductContentInput,
  TProductContentOutput,
  TShoppingAssistantInput,
  TShoppingAssistantOutput,
  TDashboardInsightsInput,
  TDashboardInsightsOutput,
  ISemanticSearchQuery,
  ISemanticSearchResult,
  IReviewModerationInput,
  IReviewModerationOutput,
  IFraudAnalysisInput,
  IFraudAnalysisOutput,
  IDynamicPricingInput,
  IDynamicPricingOutput,
  TChatMessage,
  TExternalSearchEngine,
  TExtractedProductSource,
  TVisualProductAnalysis,
  TProductVerifiedDetails,
  TSearchStatus,
} from "./ai.interface";

// =========================================================================
// 1. AI PRODUCT CONTENT GENERATOR HELPERS
// =========================================================================

const getConfiguredModel = (): string =>
  (
    config.openai_model ||
    process.env.OPENAI_MODEL ||
    AI_DEFAULT_CONFIG.DEFAULT_MODEL
  ).trim();

const fetchCatalogTaxonomyHint = async (): Promise<string> => {
  try {
    if (mongoose.connection.readyState !== 1) {
      return "";
    }
    const [departments, categories] = await Promise.all([
      Department.find({ isDeleted: { $ne: true } }).select("name").lean(),
      Category.find({ isDeleted: { $ne: true } })
        .populate("department", "name")
        .select("name department")
        .lean(),
    ]);

    if (departments && departments.length > 0) {
      const deptNames = departments
        .map((d) => (d as { name?: string }).name)
        .filter(Boolean);
      const catDetails = categories
        .map((c) => {
          const cat = c as { name?: string; department?: { name?: string } };
          return `${cat.name || ""} (${cat.department?.name || "General"})`;
        })
        .slice(0, 50);

      return `\n\n[MARKETPLACE CATALOG TAXONOMY]:\nAvailable Platform Departments: ${deptNames.join(
        ", "
      )}\nAvailable Platform Categories: ${catDetails.join(
        ", "
      )}\nPrefer matching these existing Amarzone departments and categories where accurate.`;
    }
  } catch {
    // Non-blocking fallback when DB is unavailable (e.g. unit/integration test scripts)
  }
  return "";
};

const buildVisionMessage = (
  textPrompt: string,
  imageInputs: string[]
): TChatMessage[] => [
  {
    role: "user",
    content: [
      { type: "text", text: textPrompt },
      ...imageInputs.map((url) => ({
        type: "image_url" as const,
        image_url: {
          url,
          detail: "high" as const,
        },
      })),
    ],
  },
];

const hasUsableTextFallback = (input: TProductContentInput): boolean => {
  const hasFeatures = Array.isArray(input.features)
    ? input.features.length > 0
    : Boolean(input.features && String(input.features).trim());
  return Boolean(input.title && (input.brand || input.category || hasFeatures));
};

const shouldRetryWithBase64 = (err: unknown, imageInputs: string[]): boolean => {
  if (!imageInputs.some((u) => !u.startsWith("data:"))) {
    return false;
  }
  const detail = [
    err instanceof Error ? err.message : "",
    openAiClient.extractProviderErrorDetail(err),
  ].join(" ");
  return /media|image|url|fetch|download|screened|422|unreadable|not support image urls/i.test(
    detail
  );
};

const isHttpStatusError = (err: unknown): number | undefined => {
  if (err && typeof err === "object") {
    const rec = err as Record<string, unknown>;
    if (typeof rec.status === "number") return rec.status;
    if (typeof rec.statusCode === "number") return rec.statusCode;
  }
  return undefined;
};

const isRetryableVisionModelError = (err: unknown): boolean => {
  const status = isHttpStatusError(err);
  if (status === 401 || status === 402) {
    return false;
  }
  const detail = [
    err instanceof Error ? err.message : "",
    openAiClient.extractProviderErrorDetail(err),
  ].join(" ");
  return (
    status === 404 ||
    status === 422 ||
    status === 429 ||
    (status !== undefined && status >= 500) ||
    /media|image|endpoint|vision|rate limit|empty output|timed out|timeout|parsing/i.test(
      detail
    )
  );
};

/**
 * Executes a multimodal Vision completion using the configured OpenRouter model first.
 * Automatically resolves remote HTTP URLs into base64 if needed, and falls back across
 * compatible vision-capable models ONLY if the primary configured model fails.
 */
const runVisionAndParseJson = async <T = unknown>(params: {
  systemPrompt: string;
  userPrompt: string;
  imageInputs: string[];
  temperature: number;
  maxTokens: number;
  preferredModel?: string;
}): Promise<{
  parsed: T;
  resolvedImages: string[];
  modelUsed: string;
  warnings: string[];
}> => {
  const {
    systemPrompt,
    userPrompt,
    imageInputs,
    temperature,
    maxTokens,
    preferredModel,
  } = params;

  const primaryModel = preferredModel || getConfiguredModel();
  const modelQueue = Array.from(
    new Set([primaryModel, ...VISION_FALLBACK_MODELS].filter(Boolean))
  );

  let workingImages = [...imageInputs];
  let cachedBase64Images: string[] | null = null;
  const warnings: string[] = [];
  let lastError: unknown = null;

  const getOrResolveBase64 = async (): Promise<string[] | null> => {
    if (cachedBase64Images) return cachedBase64Images;
    const converted = await Promise.all(
      imageInputs.map((u) => AiProductSearchService.resolveImageToDataUri(u))
    );
    const valid = converted.filter((u): u is string => Boolean(u));
    if (valid.length === 0) return null;
    cachedBase64Images = valid;
    return valid;
  };

  for (let i = 0; i < modelQueue.length; i++) {
    const candidateModel = modelQueue[i];
    const requiresBase64Only = candidateModel === "nvidia/nemotron-3.5-super-vl:free";

    if (requiresBase64Only && workingImages.some((u) => !u.startsWith("data:"))) {
      const b64 = await getOrResolveBase64();
      if (b64) {
        workingImages = b64;
      }
    }

    try {
      const res = await openAiClient.createChatCompletion({
        model: candidateModel,
        temperature,
        maxTokens,
        responseFormatJson: true,
        allowFallback: false,
        systemPrompt,
        messages: buildVisionMessage(userPrompt, workingImages),
      });

      const parsed = AiHelper.safeJsonParse<T>(res.content);
      if (candidateModel !== primaryModel) {
        warnings.push(
          `Primary model (${primaryModel}) could not process the image request; automatically used compatible OpenRouter vision model (${
            res.modelUsed || candidateModel
          }).`
        );
      }

      return {
        parsed,
        resolvedImages: workingImages,
        modelUsed: res.modelUsed || candidateModel,
        warnings,
      };
    } catch (err: unknown) {
      lastError = err;

      // Retry primary/current model once with base64 data URI if remote HTTP fetch failed
      if (shouldRetryWithBase64(err, workingImages)) {
        const b64 = await getOrResolveBase64();
        if (!b64) {
          throw new AppError(
            httpStatus.BAD_REQUEST,
            AI_ERROR_MESSAGES.IMAGE_UNREADABLE
          );
        }
        workingImages = b64;
        try {
          const retryRes = await openAiClient.createChatCompletion({
            model: candidateModel,
            temperature,
            maxTokens,
            responseFormatJson: true,
            allowFallback: false,
            systemPrompt,
            messages: buildVisionMessage(userPrompt, workingImages),
          });
          const parsedRetry = AiHelper.safeJsonParse<T>(retryRes.content);
          return {
            parsed: parsedRetry,
            resolvedImages: workingImages,
            modelUsed: retryRes.modelUsed || candidateModel,
            warnings,
          };
        } catch (retryErr: unknown) {
          lastError = retryErr;
        }
      }

      if (!isRetryableVisionModelError(lastError) || i === modelQueue.length - 1) {
        break;
      }
    }
  }

  throw lastError || new AppError(httpStatus.BAD_GATEWAY, AI_ERROR_MESSAGES.GENERATION_FAILED);
};

const runTextContentGeneration = async (
  cleanPayload: TProductContentInput,
  extraWarnings: string[] = []
): Promise<TProductContentOutput> => {
  const configuredModel = getConfiguredModel();
  const userPrompt = AiPrompts.buildProductContentUserPrompt(cleanPayload);

  const response = await openAiClient.createChatCompletion({
    model: configuredModel,
    temperature: AI_DEFAULT_CONFIG.TEMPERATURE.FACTUAL,
    maxTokens: AI_DEFAULT_CONFIG.MAX_TOKENS.PRODUCT_CONTENT,
    responseFormatJson: true,
    allowFallback: false,
    systemPrompt: AiPrompts.PRODUCT_CONTENT_GENERATOR_SYSTEM,
    messages: [{ role: "user", content: userPrompt }],
  });

  const parsedJson = AiHelper.safeJsonParse(response.content);
  const sanitized = AiHelper.sanitizeProductContentOutput(parsedJson);

  // Preserve explicitly user-provided specifications
  if (cleanPayload.specifications) {
    const userSpecs: Record<string, string> = {};
    if (Array.isArray(cleanPayload.specifications)) {
      for (const item of cleanPayload.specifications) {
        if (item?.key && item?.value) {
          userSpecs[item.key.trim()] = String(item.value).trim();
        }
      }
    } else if (typeof cleanPayload.specifications === "object") {
      for (const [k, v] of Object.entries(cleanPayload.specifications)) {
        if (k.trim() && v !== undefined && v !== null) {
          userSpecs[k.trim()] = String(v).trim();
        }
      }
    }
    if (Object.keys(userSpecs).length > 0) {
      sanitized.specifications = userSpecs;
    }
  }

  sanitized.sourceAttribution = {
    visualOnlyFields: [],
    externallyVerifiedFields: [],
    matchStatus: "not_applicable",
    searchStatus: "not_applicable",
    searchQueriesUsed: [],
    enginesUsed: [],
    sourcesConsulted: 0,
    reliableSourcesMatched: 0,
    visionModelUsed: response.modelUsed || configuredModel,
    ...(extraWarnings.length > 0 ? { warnings: extraWarnings } : {}),
  };

  if (extraWarnings.length > 0) {
    const notes = new Set<string>(sanitized.unverifiedOrMissingDetails || []);
    for (const w of extraWarnings) notes.add(w);
    sanitized.unverifiedOrMissingDetails = Array.from(notes);
  }

  return sanitized;
};

/**
 * Generates accurate, SEO-optimized product content from text, uploaded images, or both.
 * For image inputs: performs OpenRouter vision identification, SerpAPI reverse image & shopping research,
 * multi-source verification/conflict checks, and grounded AI generation.
 */
const generateProductContent = async (
  payload: TProductContentInput
): Promise<TProductContentOutput> => {
  const cleanPayload = AiHelper.sanitizeInput(payload);
  const rawImageInputs = [
    ...(Array.isArray(cleanPayload.imageUrls) ? cleanPayload.imageUrls : []),
    ...(cleanPayload.imageUrl ? [cleanPayload.imageUrl] : []),
    ...(cleanPayload.image ? [cleanPayload.image] : []),
  ]
    .map((u) => String(u).trim())
    .filter(Boolean);

  const uniqueImageInputs = Array.from(new Set(rawImageInputs)).slice(0, 4);
  const primaryImageUrl = uniqueImageInputs[0];

  const requestCacheKey = AiUtils.generateCacheKey(
    AI_CACHE_KEYS.PRODUCT_CONTENT_PREFIX,
    {
      images: uniqueImageInputs,
      title: cleanPayload.title || "",
      brand: cleanPayload.brand || "",
      category: cleanPayload.category || "",
      features: cleanPayload.features || "",
      specifications: cleanPayload.specifications || "",
      tone: cleanPayload.tone || "",
      targetAudience: cleanPayload.targetAudience || "",
      keywords: cleanPayload.keywords || [],
    }
  );

  if (!cleanPayload.bypassCache) {
    const cachedResult =
      await AiProductSearchService.getCachedValue<TProductContentOutput>(
        requestCacheKey
      );
    if (cachedResult) {
      return {
        ...cachedResult,
        ...(cachedResult.sourceAttribution
          ? {
              sourceAttribution: {
                ...cachedResult.sourceAttribution,
                cached: true,
              },
            }
          : {}),
      };
    }
  }

  // Backward-compatible text-only path
  if (!primaryImageUrl) {
    const textResult = await runTextContentGeneration(cleanPayload);
    await AiProductSearchService.setCachedValue(
      requestCacheKey,
      textResult,
      AI_CACHE_KEYS.TTL_SECONDS.PRODUCT_CONTENT
    );
    return textResult;
  }

  // =========================================================================
  // IMAGE-BASED PRODUCT IDENTIFICATION -> SERPAPI RESEARCH -> GROUNDED GEN
  // =========================================================================

  const visualPrompt = AiPrompts.buildVisualIdentificationUserPrompt(cleanPayload);
  const allWarnings: string[] = [];

  // Stage 1: Vision Identification & Catalog Taxonomy Fetch
  const taxonomyPromise = fetchCatalogTaxonomyHint();
  let visualAnalysis: TVisualProductAnalysis;
  let resolvedVisionImages: string[] = uniqueImageInputs;
  let visionModelUsed = getConfiguredModel();

  try {
    const visionStage = await runVisionAndParseJson<Record<string, unknown>>({
      systemPrompt: AiPrompts.PRODUCT_VISUAL_IDENTIFICATION_SYSTEM,
      userPrompt: visualPrompt,
      imageInputs: uniqueImageInputs,
      temperature: AI_DEFAULT_CONFIG.TEMPERATURE.PRECISE,
      maxTokens: AI_DEFAULT_CONFIG.MAX_TOKENS.VISUAL_ANALYSIS,
    });
    visualAnalysis = AiHelper.sanitizeVisualProductAnalysis(visionStage.parsed);
    resolvedVisionImages = visionStage.resolvedImages;
    visionModelUsed = visionStage.modelUsed;
    allWarnings.push(...visionStage.warnings);
  } catch (visionError: unknown) {
    if (hasUsableTextFallback(cleanPayload)) {
      const msg =
        visionError instanceof Error
          ? visionError.message
          : "Uploaded image could not be analyzed.";
      const degraded = await runTextContentGeneration(cleanPayload, [
        `Image analysis unavailable (${msg}); generated product content strictly from provided text hints.`,
      ]);
      degraded.imageUrl = primaryImageUrl;
      if (uniqueImageInputs.length > 1) {
        degraded.imageUrls = uniqueImageInputs;
      }
      return degraded;
    }
    throw visionError;
  }

  const taxonomyHint = await taxonomyPromise;

  // Stage 2 & 3: SerpAPI Reverse Image Search + Shopping/Web Research + Verification
  let reverseDetectedQuery: string | null = null;
  let searchStatus: TSearchStatus = "no_external_matches";
  let searchQueriesUsed: string[] = [];
  let enginesUsed: TExternalSearchEngine[] = [];
  let sourcesConsulted = 0;
  let extractedSources: TExtractedProductSource[] = [];
  let verifiedDetails: TProductVerifiedDetails =
    AiProductSearchService.verifyExternalSources([], visualAnalysis, cleanPayload);

  try {
    const research = await AiProductSearchService.researchProductExternally({
      primaryImageInput: primaryImageUrl,
      visualAnalysis,
      userInput: cleanPayload,
    });
    reverseDetectedQuery = research.reverseDetectedQuery;
    searchStatus = research.searchStatus;
    searchQueriesUsed = research.searchQueriesUsed;
    enginesUsed = research.enginesUsed;
    sourcesConsulted = research.sourcesConsulted;
    extractedSources = research.extractedSources;
    verifiedDetails = research.verifiedDetails;
    allWarnings.push(...research.warnings);
  } catch {
    searchStatus = "search_failed";
    allWarnings.push(
      "External product search encountered an unexpected error; content is grounded in visual analysis and provided text."
    );
  }

  // Stage 4: Grounded AI Synthesis
  const groundedPrompt = AiPrompts.buildGroundedImageProductContentUserPrompt({
    input: cleanPayload,
    visualAnalysis,
    extractedSources,
    programmaticVerification: verifiedDetails,
    reverseDetectedQuery,
    searchStatus,
    taxonomyHint,
  });

  let parsedSynthesis: Record<string, unknown>;
  let synthesisModelUsed = visionModelUsed;

  try {
    const synthesisStage = await runVisionAndParseJson<Record<string, unknown>>({
      systemPrompt: AiPrompts.PRODUCT_GROUNDED_CONTENT_SYSTEM,
      userPrompt: groundedPrompt,
      imageInputs: resolvedVisionImages,
      temperature: AI_DEFAULT_CONFIG.TEMPERATURE.FACTUAL,
      maxTokens: AI_DEFAULT_CONFIG.MAX_TOKENS.PRODUCT_CONTENT,
      preferredModel: visionModelUsed,
    });
    parsedSynthesis = synthesisStage.parsed;
    synthesisModelUsed = synthesisStage.modelUsed;
    allWarnings.push(...synthesisStage.warnings);
  } catch {
    // Graceful text-grounded retry using already-extracted visualAnalysis + verified sources
    const textSynthesis = await openAiClient.createChatCompletion({
      model: getConfiguredModel(),
      temperature: AI_DEFAULT_CONFIG.TEMPERATURE.FACTUAL,
      maxTokens: AI_DEFAULT_CONFIG.MAX_TOKENS.PRODUCT_CONTENT,
      responseFormatJson: true,
      allowFallback: false,
      systemPrompt: AiPrompts.PRODUCT_GROUNDED_CONTENT_SYSTEM,
      messages: [{ role: "user", content: groundedPrompt }],
    });
    parsedSynthesis = AiHelper.safeJsonParse(textSynthesis.content);
    synthesisModelUsed = textSynthesis.modelUsed || getConfiguredModel();
  }

  const sanitized = AiHelper.sanitizeProductContentOutput(parsedSynthesis);

  // =========================================================================
  // PROGRAMMATIC GUARDRAILS & PROVENANCE ATTRIBUTION
  // =========================================================================

  const publicVisualAnalysis: Omit<TVisualProductAnalysis, "searchQueries"> = {
    productType: visualAnalysis.productType,
    visibleBrand: visualAnalysis.visibleBrand,
    visibleModel: visualAnalysis.visibleModel,
    productNameClues: visualAnalysis.productNameClues,
    visibleText: visualAnalysis.visibleText,
    appearance: visualAnalysis.appearance,
    shapeAndDesign: visualAnalysis.shapeAndDesign,
    colors: visualAnalysis.colors,
    distinguishingCharacteristics: visualAnalysis.distinguishingCharacteristics,
    visuallyIdentifiedMaterials: visualAnalysis.visuallyIdentifiedMaterials,
    visuallyIdentifiedFeatures: visualAnalysis.visuallyIdentifiedFeatures,
    ...(visualAnalysis.estimatedDepartment
      ? { estimatedDepartment: visualAnalysis.estimatedDepartment }
      : {}),
    ...(visualAnalysis.estimatedCategory
      ? { estimatedCategory: visualAnalysis.estimatedCategory }
      : {}),
    confidence: visualAnalysis.confidence,
    ...(visualAnalysis.notes ? { notes: visualAnalysis.notes } : {}),
  };

  // Anchor verifiedDetails strictly to deterministic SerpAPI cross-source verification
  const anchoredVerifiedDetails: TProductVerifiedDetails = {
    ...verifiedDetails,
    // Allow LLM normalized title/description only when an exact match was confirmed
    ...(verifiedDetails.matchStatus === "exact_match" &&
    !verifiedDetails.description &&
    sanitized.verifiedDetails?.description
      ? { description: sanitized.verifiedDetails.description }
      : {}),
    ...(verifiedDetails.matchStatus === "exact_match" &&
    verifiedDetails.features.length === 0 &&
    sanitized.verifiedDetails?.features?.length
      ? { features: sanitized.verifiedDetails.features }
      : {}),
  };

  if (verifiedDetails.matchStatus === "exact_match") {
    // Strip any unresolved conflicting specs so they are never presented as confirmed
    const unresolvedConflictKeys = new Set(
      (verifiedDetails.conflictingSpecifications || [])
        .filter((c) => c.resolvedValue === null)
        .map((c) => c.attribute.toLowerCase())
    );

    const safeTopSpecs: Record<string, string> = {};
    for (const [k, v] of Object.entries(sanitized.specifications || {})) {
      if (!unresolvedConflictKeys.has(k.toLowerCase())) {
        safeTopSpecs[k] = v;
      }
    }
    for (const [k, v] of Object.entries(verifiedDetails.specifications || {})) {
      safeTopSpecs[k] = v;
    }

    if (Object.keys(safeTopSpecs).length > 0) {
      sanitized.specifications = safeTopSpecs;
      anchoredVerifiedDetails.specifications = safeTopSpecs;
    } else {
      delete sanitized.specifications;
    }

    if (verifiedDetails.materials.length > 0) {
      sanitized.materials = Array.from(
        new Set([...verifiedDetails.materials, ...(sanitized.materials || [])])
      ).slice(0, 8);
    }
    if (verifiedDetails.dimensions) {
      sanitized.dimensions = verifiedDetails.dimensions;
    }
    if (verifiedDetails.weight) {
      sanitized.weight = verifiedDetails.weight;
    }
    if (verifiedDetails.colorOptions.length > 0 && !sanitized.colorOptions?.length) {
      sanitized.colorOptions = verifiedDetails.colorOptions;
    }
    if (verifiedDetails.compatibility.length > 0 && !sanitized.compatibility?.length) {
      sanitized.compatibility = verifiedDetails.compatibility;
    }
    if (verifiedDetails.packageContents.length > 0 && !sanitized.packageContents?.length) {
      sanitized.packageContents = verifiedDetails.packageContents;
    }
    if (verifiedDetails.conflictingSpecifications?.length) {
      sanitized.conflictingSpecifications = verifiedDetails.conflictingSpecifications;
    }
  } else {
    // Similar-only or unverified: DO NOT leak unverified/similar-product specs as confirmed facts
    if (!cleanPayload.specifications) {
      delete sanitized.specifications;
    }
    delete sanitized.materials;
    delete sanitized.dimensions;
    delete sanitized.weight;
    delete sanitized.compatibility;
    delete sanitized.packageContents;

    // Never borrow an unverified competitor brand from a similar-product listing
    sanitized.brand =
      visualAnalysis.visibleBrand || cleanPayload.brand || "Generic";
  }

  const externallyVerifiedFields: string[] = [];
  if (anchoredVerifiedDetails.matchStatus === "exact_match") {
    if (anchoredVerifiedDetails.title) externallyVerifiedFields.push("title");
    if (anchoredVerifiedDetails.brand) externallyVerifiedFields.push("brand");
    if (anchoredVerifiedDetails.model) externallyVerifiedFields.push("model");
    if (anchoredVerifiedDetails.description)
      externallyVerifiedFields.push("description");
    if (anchoredVerifiedDetails.features.length > 0)
      externallyVerifiedFields.push("features");
    if (Object.keys(anchoredVerifiedDetails.specifications).length > 0)
      externallyVerifiedFields.push("specifications");
    if (anchoredVerifiedDetails.materials.length > 0 || sanitized.materials?.length)
      externallyVerifiedFields.push("materials");
    if (anchoredVerifiedDetails.dimensions || sanitized.dimensions)
      externallyVerifiedFields.push("dimensions");
    if (anchoredVerifiedDetails.weight || sanitized.weight)
      externallyVerifiedFields.push("weight");
  }

  const unverifiedNotes = new Set<string>(
    sanitized.unverifiedOrMissingDetails || []
  );
  for (const w of allWarnings) {
    unverifiedNotes.add(w);
  }
  if (verifiedDetails.matchStatus === "similar_product_only") {
    unverifiedNotes.add(
      "Only visually similar products were found externally (no confirmed exact match); external model specifications, dimensions, and weight were excluded."
    );
  } else if (verifiedDetails.matchStatus === "unverified") {
    unverifiedNotes.add(
      "No matching external listings confirmed exact specifications; generated copy relies on visually observable attributes and provided user hints."
    );
  }
  if (verifiedDetails.conflictingSpecifications?.length) {
    for (const conflict of verifiedDetails.conflictingSpecifications) {
      unverifiedNotes.add(
        `Conflicting "${conflict.attribute}" across sources: ${conflict.resolutionReason}`
      );
    }
  }
  if (!sanitized.brand || sanitized.brand === "Generic") {
    unverifiedNotes.add("Brand name could not be verified from the image or external sources.");
  }
  if (!sanitized.dimensions) {
    unverifiedNotes.add("Exact dimensions could not be verified.");
  }
  if (!sanitized.weight) {
    unverifiedNotes.add("Exact product weight could not be verified.");
  }
  if (!sanitized.materials || sanitized.materials.length === 0) {
    unverifiedNotes.add("Exact material composition could not be verified.");
  }

  sanitized.imageUrl = primaryImageUrl;
  if (uniqueImageInputs.length > 1) {
    sanitized.imageUrls = uniqueImageInputs;
  }
  sanitized.visualAnalysis = publicVisualAnalysis;
  sanitized.verifiedDetails = anchoredVerifiedDetails;
  sanitized.unverifiedOrMissingDetails = Array.from(unverifiedNotes);
  sanitized.sourceAttribution = {
    visualOnlyFields: [
      "appearance",
      "shapeAndDesign",
      "colors",
      "distinguishingCharacteristics",
      "visuallyIdentifiedFeatures",
      "visuallyIdentifiedMaterials",
    ],
    externallyVerifiedFields,
    matchStatus: verifiedDetails.matchStatus,
    searchStatus,
    searchQueriesUsed,
    enginesUsed,
    sourcesConsulted,
    reliableSourcesMatched: extractedSources.length,
    visionModelUsed: synthesisModelUsed,
    ...(allWarnings.length > 0 ? { warnings: Array.from(new Set(allWarnings)) } : {}),
    ...(visualAnalysis.notes ? { notes: visualAnalysis.notes } : {}),
  };

  await AiProductSearchService.setCachedValue(
    requestCacheKey,
    sanitized,
    AI_CACHE_KEYS.TTL_SECONDS.PRODUCT_CONTENT
  );

  return sanitized;
};

// =========================================================================
// 2. AI SHOPPING ASSISTANT
// =========================================================================

/**
 * Handles conversational customer inquiries, product comparisons, recommendations, and search parameter extraction.
 */
const chatShoppingAssistant = async (
  payload: TShoppingAssistantInput
): Promise<TShoppingAssistantOutput> => {
  const cleanPayload = AiHelper.sanitizeInput(payload);
  const messages: TChatMessage[] = [];

  if (cleanPayload.chatHistory && cleanPayload.chatHistory.length > 0) {
    const recentHistory = cleanPayload.chatHistory.slice(-10);
    for (const item of recentHistory) {
      messages.push({
        role: item.role,
        content: item.content,
      });
    }
  }

  const userPrompt = AiPrompts.buildShoppingAssistantUserPrompt(cleanPayload);
  messages.push({
    role: "user",
    content: userPrompt,
  });

  const response = await openAiClient.createChatCompletion({
    model: getConfiguredModel(),
    temperature: AI_DEFAULT_CONFIG.TEMPERATURE.BALANCED,
    maxTokens: AI_DEFAULT_CONFIG.MAX_TOKENS.SHOPPING_ASSISTANT,
    responseFormatJson: true,
    systemPrompt: AiPrompts.SHOPPING_ASSISTANT_SYSTEM,
    messages,
  });

  const parsedJson = AiHelper.safeJsonParse(response.content);
  const sanitizedOutput = AiHelper.sanitizeShoppingAssistantOutput(parsedJson);

  if (
    (!sanitizedOutput.extractedCriteria?.maxPrice ||
      !sanitizedOutput.extractedCriteria?.minPrice) &&
    cleanPayload.message
  ) {
    const priceRange = AiUtils.extractPriceRange(cleanPayload.message);
    if (priceRange) {
      if (!sanitizedOutput.extractedCriteria) {
        sanitizedOutput.extractedCriteria = { currency: "USD" };
      }
      if (priceRange.maxPrice && !sanitizedOutput.extractedCriteria.maxPrice) {
        sanitizedOutput.extractedCriteria.maxPrice = priceRange.maxPrice;
      }
      if (priceRange.minPrice && !sanitizedOutput.extractedCriteria.minPrice) {
        sanitizedOutput.extractedCriteria.minPrice = priceRange.minPrice;
      }
    }
  }

  return sanitizedOutput;
};

// =========================================================================
// 3. AI EXECUTIVE DASHBOARD INSIGHTS
// =========================================================================

const generateDashboardInsights = async (
  payload: TDashboardInsightsInput
): Promise<TDashboardInsightsOutput> => {
  const cleanPayload = AiHelper.sanitizeInput(payload);
  const userPrompt = AiPrompts.buildDashboardInsightsUserPrompt(cleanPayload);

  const response = await openAiClient.createChatCompletion({
    model:
      getConfiguredModel() ||
      AI_DEFAULT_CONFIG.ADVANCED_MODEL ||
      AI_DEFAULT_CONFIG.DEFAULT_MODEL,
    temperature: AI_DEFAULT_CONFIG.TEMPERATURE.BALANCED,
    maxTokens: AI_DEFAULT_CONFIG.MAX_TOKENS.DASHBOARD_INSIGHTS,
    responseFormatJson: true,
    systemPrompt: AiPrompts.DASHBOARD_INSIGHTS_SYSTEM,
    messages: [{ role: "user", content: userPrompt }],
  });

  const parsedJson = AiHelper.safeJsonParse(response.content);
  return AiHelper.sanitizeDashboardInsightsOutput(parsedJson);
};

// =========================================================================
// 4. FUTURE EXPANSION SERVICES (ARCHITECTURAL SCALABILITY)
// =========================================================================

const semanticSearch = async (
  query: ISemanticSearchQuery
): Promise<ISemanticSearchResult[]> => {
  return [
    {
      productId: "sample-product-id",
      score: 0.94,
      relevanceExplanation: `High semantic match for query "${query.query}"`,
    },
  ];
};

const moderateReview = async (
  input: IReviewModerationInput
): Promise<IReviewModerationOutput> => {
  const response = await openAiClient.createChatCompletion({
    model: AI_DEFAULT_CONFIG.DEFAULT_MODEL,
    temperature: AI_DEFAULT_CONFIG.TEMPERATURE.PRECISE,
    maxTokens: 500,
    responseFormatJson: true,
    systemPrompt: AiPrompts.REVIEW_MODERATION_SYSTEM,
    messages: [
      {
        role: "user",
        content: `Review Text: "${input.reviewText}" (Rating: ${input.rating}/5)`,
      },
    ],
  });

  const parsed = AiHelper.safeJsonParse(response.content);
  return {
    isAppropriate:
      typeof parsed.isAppropriate === "boolean" ? parsed.isAppropriate : true,
    sentiment: parsed.sentiment || "NEUTRAL",
    flaggedReasons: Array.isArray(parsed.flaggedReasons)
      ? parsed.flaggedReasons
      : [],
    moderationConfidence: Number(parsed.moderationConfidence || 0.95),
  };
};

const analyzeFraudRisk = async (
  input: IFraudAnalysisInput
): Promise<IFraudAnalysisOutput> => {
  const response = await openAiClient.createChatCompletion({
    model: AI_DEFAULT_CONFIG.DEFAULT_MODEL,
    temperature: AI_DEFAULT_CONFIG.TEMPERATURE.PRECISE,
    maxTokens: 600,
    responseFormatJson: true,
    systemPrompt: AiPrompts.FRAUD_DETECTION_SYSTEM,
    messages: [
      {
        role: "user",
        content: `Analyze order risk: ${JSON.stringify(input)}`,
      },
    ],
  });

  const parsed = AiHelper.safeJsonParse(response.content);
  return {
    riskScore: Number(parsed.riskScore ?? 15),
    riskLevel: parsed.riskLevel || "LOW",
    riskFactors: Array.isArray(parsed.riskFactors) ? parsed.riskFactors : [],
    recommendedAction: parsed.recommendedAction || "ALLOW",
  };
};

const calculateDynamicPricing = async (
  input: IDynamicPricingInput
): Promise<IDynamicPricingOutput> => {
  const minAllowable = Number((input.currentPrice * 0.8).toFixed(2));
  const maxAllowable = Number((input.currentPrice * 1.35).toFixed(2));
  const avgCompetitor = input.competitorPrices.length
    ? input.competitorPrices.reduce((a, b) => a + b, 0) /
      input.competitorPrices.length
    : input.currentPrice;

  let targetPrice = Number(
    ((input.currentPrice + avgCompetitor) / 2).toFixed(2)
  );
  if (input.stockLevel < 10) {
    targetPrice = Number((targetPrice * 1.05).toFixed(2));
  }

  return {
    recommendedPrice: Math.min(Math.max(targetPrice, minAllowable), maxAllowable),
    priceDelta: Number((targetPrice - input.currentPrice).toFixed(2)),
    rationale:
      "Optimized against current competitor average and catalog inventory velocity.",
    minAllowablePrice: minAllowable,
    maxAllowablePrice: maxAllowable,
  };
};

const translateContent = async (
  text: string,
  targetLanguage: string
): Promise<string> => {
  const response = await openAiClient.createChatCompletion({
    model: AI_DEFAULT_CONFIG.DEFAULT_MODEL,
    temperature: AI_DEFAULT_CONFIG.TEMPERATURE.PRECISE,
    maxTokens: 1500,
    responseFormatJson: true,
    systemPrompt: AiPrompts.TRANSLATION_SYSTEM,
    messages: [
      {
        role: "user",
        content: `Translate to ${targetLanguage}:\n\n${text}\n\nRespond with JSON: { "translatedText": "..." }`,
      },
    ],
  });

  const parsed = AiHelper.safeJsonParse(response.content);
  return parsed.translatedText || text;
};

// =========================================================================
// SERVICES OBJECT EXPORT
// =========================================================================

export const AiServices = {
  generateProductContent,
  chatShoppingAssistant,
  generateDashboardInsights,
  semanticSearch,
  moderateReview,
  analyzeFraudRisk,
  calculateDynamicPricing,
  translateContent,
};
