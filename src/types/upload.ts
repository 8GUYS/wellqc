import {
  ParsedLAS,
  QualityAnalysisResult,
  AIAnalysisOutput,
} from "@/lib/api-types";
import { UploadStatus } from "@/types/enums";

export type { UploadStatus } from "@/types/enums";

export interface SavedWellSummary {
  id: string;
  name: string;
  qualityScore: number;
  operator?: string;
  qualityGrade?: string;
  curveCount?: number;
}

export interface QueuedLASFile {
  id: string;
  name: string;
  displayName?: string;
  content: string;
  parsed?: ParsedLAS;
  qa?: QualityAnalysisResult;
  ai?: AIAnalysisOutput;
  status: UploadStatus;
  error?: string;
  limitHit?: boolean;
  wellId?: string;
  overallScore?: number;
  qualityGrade?: string;
  savedWell?: SavedWellSummary;
}

export interface UploadWorkspaceState {
  fileName: string;
  rawText: string;
  parsedLAS: ParsedLAS | null;
  qaResult: QualityAnalysisResult | null;
  aiOutput: AIAnalysisOutput | null;
  savedSuccess: boolean;
  savedWell: SavedWellSummary | null;
  uploadQueue: QueuedLASFile[];
  restoredFromStorage: boolean;
}

export interface CleaningOptionsState {
  despike: boolean;
  outlierClipping: boolean;
  standardiseUnits: boolean;
  pruneDuplicateDepths: boolean;
  handleFlatlines: boolean;
  interpolateDepthGaps: boolean;
  imputationStrategy: "KNN" | "LINEAR" | "SPLINE" | "NONE";
}
