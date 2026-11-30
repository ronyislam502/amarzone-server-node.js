/**
 * Artificial Intelligence Module Interfaces
 *
 * Provides strongly typed contracts for all input payloads, structured outputs,
 * OpenRouter/OpenAI adapters, SerpAPI verification results, and future extensions.
 */

import {
  TAiIntent,
  TAiModel,
  TChatMessage,
  TDashboardFocusArea,
  TInsightPriority,
  TTimeframe,
  TWarningSeverity,
} from "./ai.types";

export {
  TAiIntent,
  TAiModel,
  TChatMessage,
  TDashboardFocusArea,
  TInsightPriority,
  TTimeframe,
  TWarningSeverity,
};

// ==========================================
// 1. PRODUCT CONTENT GENERATOR INTERFACES
// ==========================================

export type TProductSpecification = {
  key: string;
  value: string;
};

export type TProductContentInput = {
  title?: string;
  category?: string;
  brand?: string;
  features?: string[] | string;
  imageUrl?: string;
  image?: string;
  imageUrls?: string[];
  specifications?: Record<string, any> | TProductSpecification[];
  targetAudience?: string;
  tone?: "professional" | "exciting" | "luxury" | "casual" | "technical" | string;
  keywords?: string[];
  bypassCache?: boolean;
};

export type TVisualProductAnalysis = {
  productType: string;
  visibleBrand: string | null;
  visibleModel: string | null;
  productNameClues: string[];
  visibleText: string[];
  appearance: string[];
  shapeAndDesign: string[];
  colors: string[];
  distinguishingCharacteristics: string[];
  visuallyIdentifiedMaterials: string[];
  visuallyIdentifiedFeatures: string[];
  estimatedDepartment?: string;
  estimatedCategory?: string;
  searchQueries: string[];
  confidence: "high" | "medium" | "low";
  notes?: string;
};

export type TExternalSourceType =
  | "official_manufacturer"
  | "official_brand"
  | "ecommerce"
  | "specification"
  | "web";

export type TExternalSearchEngine =
  | "serpapi_google_lens"
  | "serpapi_google_reverse_image"
  | "serpapi_google_shopping"
  | "serpapi_google_immersive"
  | "serpapi_google_search"
  | "serpapi_amazon"
  | "serpapi_ebay"
  | "serpapi_walmart";

export type TExternalSearchResult = {
  title: string;
  url: string;
  domain: string;
  snippet: string;
  sourceEngine: TExternalSearchEngine;
  sourceType: TExternalSourceType;
  relevanceScore: number;
  matchType: "exact" | "similar" | "unknown";
  isExactLensMatch?: boolean;
  immersiveToken?: string;
  priceHint?: string;
  rating?: number;
  reviewsCount?: number;
  sourceLabel?: string;
  extensions?: string[];
  asin?: string;
};

export type TExtractedProductSource = {
  url: string;
  domain: string;
  sourceEngine: TExternalSearchEngine;
  sourceType: TExternalSourceType;
  title: string | null;
  brand: string | null;
  model: string | null;
  description: string | null;
  features: string[];
  specifications: Record<string, string>;
  materials: string[];
  dimensions: string | null;
  weight: string | null;
  colorOptions: string[];
  compatibility: string[];
  packageContents: string[];
  priceHint?: string | null;
  rating?: number;
  reviewsCount?: number;
  snippet: string;
  extractionMethod:
    | "serpapi_immersive"
    | "serpapi_shopping"
    | "serpapi_lens"
    | "serpapi_marketplace"
    | "serpapi_google_organic"
    | "serpapi_knowledge_graph";
  matchScore: number;
  matchType: "exact" | "similar" | "unknown";
  matchConfidence: "high" | "medium" | "low";
};

export type TSpecificationConflict = {
  attribute: string;
  resolvedValue: string | null;
  resolutionReason: string;
  candidates: Array<{
    value: string;
    sourceDomain: string;
    sourceType: TExternalSourceType;
    url?: string;
  }>;
};

export type TVerifiedMatchStatus =
  | "exact_match"
  | "similar_product_only"
  | "unverified"
  | "not_applicable";

export type TProductVerifiedDetails = {
  matchStatus: TVerifiedMatchStatus;
  title: string | null;
  brand: string | null;
  model: string | null;
  description: string | null;
  features: string[];
  specifications: Record<string, string>;
  materials: string[];
  dimensions: string | null;
  weight: string | null;
  colorOptions: string[];
  compatibility: string[];
  packageContents: string[];
  conflictingSpecifications?: TSpecificationConflict[];
  similarProducts?: Array<{
    title: string;
    url: string;
    domain: string;
    sourceType: TExternalSourceType;
    priceHint?: string | null;
    note: string;
  }>;
  sources: Array<{
    title: string;
    url: string;
    domain: string;
    sourceEngine: TExternalSearchEngine;
    sourceType: TExternalSourceType;
    matchType: "exact" | "similar" | "unknown";
    matchConfidence: "high" | "medium" | "low";
    snippet?: string;
  }>;
};

export type TSearchStatus =
  | "exact_matched"
  | "similar_matched"
  | "no_external_matches"
  | "quota_exceeded"
  | "search_failed"
  | "not_configured"
  | "not_applicable";

export type TProductSourceAttribution = {
  visualOnlyFields: string[];
  externallyVerifiedFields: string[];
  matchStatus: TVerifiedMatchStatus;
  searchStatus: TSearchStatus;
  searchQueriesUsed: string[];
  enginesUsed: TExternalSearchEngine[];
  sourcesConsulted: number;
  reliableSourcesMatched: number;
  visionModelUsed?: string;
  cached?: boolean;
  warnings?: string[];
  notes?: string;
};

export type TProductContentOutput = {
  title: string;
  brand: string;
  features: string[];
  bulletFeatures?: string[];
  highlights?: string[];
  tags: string[];
  suggestedDepartment: string;
  suggestedCategory: string;
  shortDescription: string;
  longDescription: string;
  seoTitle: string;
  seoDescription: string;
  keywords: string[];
  imageUrl?: string;
  imageUrls?: string[];
  department?: string;
  category?: string;
  description?: string;
  specifications?: Record<string, string>;
  materials?: string[];
  dimensions?: string | null;
  weight?: string | null;
  colorOptions?: string[];
  compatibility?: string[];
  packageContents?: string[];
  conflictingSpecifications?: TSpecificationConflict[];
  visualAnalysis?: Omit<TVisualProductAnalysis, "searchQueries">;
  verifiedDetails?: TProductVerifiedDetails;
  unverifiedOrMissingDetails?: string[];
  sourceAttribution?: TProductSourceAttribution;
};

// ==========================================
// 2. SHOPPING ASSISTANT INTERFACES
// ==========================================

export type TShoppingAssistantContext = {
  category?: string;
  budget?: number;
  currency?: string;
  preferredBrands?: string[];
  userPreferences?: Record<string, any>;
  currentProductId?: string;
};

export type TShoppingAssistantInput = {
  message: string;
  chatHistory?: TChatMessage[];
  context?: TShoppingAssistantContext;
  filters?: {
    minPrice?: number;
    maxPrice?: number;
    brand?: string;
    category?: string;
    rating?: number;
  };
};

export type TShoppingCriteria = {
  category?: string;
  minPrice?: number;
  maxPrice?: number;
  currency?: string;
  brand?: string;
  keywords?: string[];
  keyAttributes?: Record<string, string>;
};

export type TProductComparisonItem = {
  item: string;
  pros: string[];
  cons: string[];
  verdict: string;
};

export type TShoppingAssistantOutput = {
  reply: string;
  intent: TAiIntent;
  extractedCriteria?: TShoppingCriteria;
  suggestions: string[];
  comparisons?: TProductComparisonItem[];
  recommendedCategories?: string[];
};

// ==========================================
// 3. EXECUTIVE DASHBOARD INSIGHTS INTERFACES
// ==========================================

export type TDashboardStatsInput = {
  revenue?: {
    total?: number;
    growthPercentage?: number;
    averageOrderValue?: number;
    grossMargin?: number;
    [key: string]: any;
  };
  orders?: {
    total?: number;
    completed?: number;
    pending?: number;
    cancelled?: number;
    [key: string]: any;
  };
  refunds?: {
    totalCount?: number;
    totalAmount?: number;
    ratePercentage?: number;
    [key: string]: any;
  };
  customers?: {
    total?: number;
    newToday?: number;
    activeMonthly?: number;
    retentionRate?: number;
    [key: string]: any;
  };
  vendors?: {
    total?: number;
    active?: number;
    suspended?: number;
    atRisk?: number;
    [key: string]: any;
  };
  reviews?: {
    averageRating?: number;
    totalReviews?: number;
    positivePercentage?: number;
    negativeCount?: number;
    [key: string]: any;
  };
  topProducts?: Array<{
    name: string;
    salesCount?: number;
    revenue?: number;
    category?: string;
  }>;
  growth?: {
    monthOverMonth?: number;
    yearOverYear?: number;
    [key: string]: any;
  };
  slaViolations?: {
    total?: number;
    lateShipmentRate?: number;
    orderDefectRate?: number;
    cancellationRate?: number;
    [key: string]: any;
  };
  [key: string]: any;
};

export type TDashboardInsightsInput = {
  stats: TDashboardStatsInput;
  timeframe?: TTimeframe;
  focusArea?: TDashboardFocusArea;
  comparisonTimeframe?: string;
};

export type TBusinessInsightItem = {
  category: string;
  observation: string;
  impact: string;
};

export type TActionableRecommendation = {
  title: string;
  action: string;
  priority: TInsightPriority;
  expectedImpact: string;
};

export type TDashboardWarning = {
  alert: string;
  severity: TWarningSeverity;
  metricTrigger: string;
  suggestedRemediation: string;
};

export type TGrowthOpportunity = {
  opportunity: string;
  estimatedPotential: string;
  actionableNextStep: string;
};

export type TDashboardInsightsOutput = {
  executiveSummary: string;
  businessInsights: string[] | TBusinessInsightItem[];
  recommendations: TActionableRecommendation[];
  warnings: TDashboardWarning[];
  growthOpportunities: TGrowthOpportunity[];
  naturalLanguageReport: string;
};

// ==========================================
// 4. OPENAI / OPENROUTER ADAPTER INTERFACES
// ==========================================

export type TOpenAiRequestOptions = {
  model?: TAiModel | string;
  temperature?: number;
  maxTokens?: number;
  responseFormatJson?: boolean;
  systemPrompt?: string;
  messages: TChatMessage[];
  tools?: any[];
  toolChoice?: any;
  allowFallback?: boolean;
  reasoningEffort?: "low" | "medium" | "high";
};

export type TAiTokenUsage = {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
};

export type TAiExecutionMeta = {
  model: string;
  durationMs: number;
  usage?: TAiTokenUsage;
  cached?: boolean;
};

// ==========================================
// 5. FUTURE EXTENSION INTERFACES (SCALABILITY)
// ==========================================

export interface ISemanticSearchQuery {
  query: string;
  category?: string;
  topK?: number;
  minScore?: number;
}

export interface ISemanticSearchResult {
  productId: string;
  score: number;
  relevanceExplanation?: string;
}

export interface IReviewModerationInput {
  reviewText: string;
  rating: number;
  productTitle?: string;
}

export interface IReviewModerationOutput {
  isAppropriate: boolean;
  sentiment: "POSITIVE" | "NEUTRAL" | "NEGATIVE";
  flaggedReasons?: string[];
  moderationConfidence: number;
}

export interface IFraudAnalysisInput {
  userId: string;
  orderAmount: number;
  paymentMethod: string;
  shippingAddress: Record<string, any>;
  billingAddress: Record<string, any>;
  recentAttemptsCount?: number;
}

export interface IFraudAnalysisOutput {
  riskScore: number; // 0 to 100
  riskLevel: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
  riskFactors: string[];
  recommendedAction: "ALLOW" | "REVIEW" | "DECLINE" | "REQUIRE_2FA";
}

export interface IDynamicPricingInput {
  productId: string;
  currentPrice: number;
  competitorPrices: number[];
  stockLevel: number;
  historicalDemandIndex: number;
  seasonalityMultiplier?: number;
}

export interface IDynamicPricingOutput {
  recommendedPrice: number;
  priceDelta: number;
  rationale: string;
  minAllowablePrice: number;
  maxAllowablePrice: number;
}

export interface IRagRetriever {
  retrieveRelevantContext: (query: string, limit?: number) => Promise<string[]>;
}
