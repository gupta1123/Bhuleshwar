import type {
  CaseAnalysisMode,
  CaseDoc,
  CommercialLineItem,
  ComparisonOptions,
  Mismatch,
  QueuedUpload,
} from "@/types/pipeline";
import { apiFetch } from "@/lib/api-client";
import { accessCacheEpoch, registerAccessCache } from './access-cache';
import {loadProtectedCasePreview} from './protected-preview';
import type { PacketIntelligence } from "@/lib/packet-intelligence";
import { getQueuedUploadFiles, serializeQueuedUploadGroups } from "@/lib/upload-groups";

export type SavedCaseRecord = {
  id: string;
  slug: string;
  displayName: string;
  buyerName: string | null;
  receiverName: string | null;
  category: string;
  poNumber: string | null;
  invoiceNumber: string | null;
  status: string;
  riskScore: number;
  uploadCount: number;
  documentCount: number;
  mismatchCount: number;
  createdAt: string;
  deletedAt: string | null;
  tallyPosting?: {
    status: string;
    voucherNumber: string | null;
    verificationStatus: string | null;
  } | null;
};

export type DuplicateCaseReference = {
  uploadRequestId?: string;
  id: string;
  displayName: string;
  status: string;
  createdAt: string;
};

export type ShipmentBatchCase = {
  id: string;
  displayName: string;
  buyerName: string | null;
  invoiceNumber: string | null;
  status: string;
  documentCount: number;
  mismatchCount: number;
  shipmentIndex: number;
  isCurrent: boolean;
};

export type SavedCaseFile = {
  id: string;
  originalName: string;
  storageBucket: string;
  storagePath: string;
  mimeType: string | null;
  sizeBytes: number | null;
  createdAt: string;
  signedUrl: string | null;
};

export type SavedCaseDocument = {
  id: string;
  clientDocumentId: string | null;
  sourceFileName: string | null;
  sourceHint: string | null;
  documentType: string;
  title: string;
  pageCount: number;
  extractedFields: Record<string, unknown>;
  lineItems?: CommercialLineItem[];
  markdown: string;
  invoiceCopyRank?: number;
  markdownLength?: number;
  createdAt: string;
};

export type SavedCaseMismatch = {
  id: string;
  clientMismatchId: string | null;
  fieldName: string;
  values: Array<{ docId?: string; value?: string | number | null }>;
  analysis: string | null;
  fixPlan: string | null;
  resolutionStatus: "pending" | "accepted" | "rejected";
  resolvedAt: string | null;
  createdAt: string;
};

export type SavedCaseDetail = {
  caseVersion?: string;
  case: SavedCaseRecord & {
    processingMeta?: Record<string, unknown>;
  };
  files: SavedCaseFile[];
  documents: SavedCaseDocument[];
  mismatches: SavedCaseMismatch[];
  packetIntelligence?: PacketIntelligence | null;
  shipmentCases?: ShipmentBatchCase[];
};

export type SavedAnalysisJob = {
  id: string;
  caseId: string;
  jobType: string;
  status: string;
  attemptCount: number;
  maxAttempts: number;
  progress: number;
  stage: string | null;
  error: string | null;
  result: Record<string, unknown>;
  lockedAt: string | null;
  lockedBy: string | null;
  nextRunAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

type CreateCaseResponse = {
  case: SavedCaseRecord;
};

type CreateCaseApiResponse = {
  case?: SavedCaseRecord;
  duplicateCase?: DuplicateCaseReference;
};

type EnqueueCaseAnalysisResponse = CreateCaseResponse & {
  job?: SavedAnalysisJob | null;
};

type CaseAnalysisStatusResponse = {
  caseStatus: string;
  job: SavedAnalysisJob | null;
};

type RecentCasesResponse = {
  cases: SavedCaseRecord[];
  nextCursor?: string | null;
  hasMore?: boolean;
  page?: number;
  pageSize?: number;
  totalCount?: number;
  totalPages?: number;
};

type CaseDetailResponse = SavedCaseDetail;
type CaseFileSignedUrlResponse = {
  fileId: string;
  signedUrl: string;
};
export type CaseListScope = "active" | "deleted";
export type CaseDecision = "accepted" | "rejected";
export type MismatchDecision = "accepted" | "rejected";

export type FetchCasesOptions = {
  scope: CaseListScope;
  limit?: number;
  cursor?: string | null;
  page?: number | null;
  query?: string;
  sortMode?: "recent" | "oldest" | "name";
  statusFilter?: "all" | "pending" | "in_review" | "completed" | "failed";
  approvalFilter?: "all" | "approved" | "pending" | "rejected";
  reconciliationFilter?: "all" | "clean" | "issues";
  createdFrom?: string;
  createdThrough?: string;
  deletedDaysAgo?: string;
  tallyFilter?: "all" | "posted" | "not_posted" | "pending" | "check";
  signal?: AbortSignal;
};

type UpdateCaseMismatchDecisionResponse = {
  caseStatus: string;
  mismatch: {
    id: string;
    resolutionStatus: "pending" | "accepted" | "rejected";
    resolvedAt: string | null;
  };
};

type UpdateCaseMismatchDecisionsResponse = {
  caseStatus: string;
  mismatches: Array<{
    id: string;
    resolutionStatus: "pending" | "accepted" | "rejected";
    resolvedAt: string | null;
  }>;
};

const AUTH_SESSION_ERROR =
  "Your session is not active on this device. Sign in again to continue.";

class ApiRequestError extends Error {
  status?: number;
  isAuthError: boolean;
  duplicateCase?: DuplicateCaseReference;

  constructor(
    message: string,
    options?: {
      status?: number;
      isAuthError?: boolean;
      duplicateCase?: DuplicateCaseReference;
    }
  ) {
    super(message);
    this.name = "ApiRequestError";
    this.status = options?.status;
    this.isAuthError = Boolean(options?.isAuthError);
    this.duplicateCase = options?.duplicateCase;
  }
}

export function getDuplicateCaseFromError(error: unknown) {
  return error instanceof ApiRequestError ? (error.duplicateCase ?? null) : null;
}

function appendUploadsToFormData(formData: FormData, uploads: QueuedUpload[]) {
  const uploadGroups = serializeQueuedUploadGroups(uploads);

  if (uploadGroups.length) {
    formData.set("uploadGroups", JSON.stringify(uploadGroups));
  }

  for (const upload of uploads) {
    for (const file of getQueuedUploadFiles(upload)) {
      formData.append("files", file, file.name || upload.name);
    }
  }
}

async function readApiResponse<T>(response: Response) {
  const contentType = response.headers.get("content-type") || "";

  if (contentType.includes("application/json")) {
    const payload = (await response.json().catch(() => ({}))) as Partial<T> & {
      error?: unknown;
    };

    return {
      payload,
      rawText: "",
    };
  }

  return {
    payload: {} as Partial<T> & { error?: unknown },
    rawText: await response.text().catch(() => ""),
  };
}

async function performApiFetch(input: RequestInfo | URL, init?: RequestInit) {
  try {
    const path = String(input);
    const response = await apiFetch(path, init);
    if (response.ok && init?.method && !["GET", "HEAD"].includes(init.method)) {
      const id = path.match(/^\/api\/cases\/([^/?]+)/)?.[1];
      if (id) { caseReads.delete(id); caseDetails.delete(id); }
    }
    return response;
  } catch {
    throw new ApiRequestError(
      "Unable to reach the server. Check your connection and try again."
    );
  }
}

function isAuthErrorPayload(payload: unknown, status?: number) {
  if (status === 401 || status === 403) {
    return true;
  }

  if (!payload || typeof payload !== "object") {
    return false;
  }

  const errorValue = (payload as { error?: unknown }).error;

  if (typeof errorValue === "string") {
    return /unauthorized|forbidden|session|auth/i.test(errorValue);
  }

  if (errorValue && typeof errorValue === "object") {
    const record = errorValue as Record<string, unknown>;
    const combined = [record.message, record.details, record.hint]
      .filter((value): value is string => typeof value === "string" && value.trim().length > 0)
      .join(" ");

    return /unauthorized|forbidden|session|auth/i.test(combined);
  }

  return false;
}

function redirectToLogin(message: string) {
  if (typeof window === "undefined") {
    return;
  }

  const loginUrl = new URL("/login", window.location.origin);
  const next = `${window.location.pathname}${window.location.search}`;

  if (next && next !== "/login") {
    loginUrl.searchParams.set("next", next);
  }

  loginUrl.searchParams.set("message", message);
  window.location.assign(loginUrl.toString());
}

function extractApiError(
  payload: unknown,
  fallback: string,
  options?: { status?: number; rawText?: string }
) {
  if (isAuthErrorPayload(payload, options?.status)) {
    return AUTH_SESSION_ERROR;
  }

  if (!payload || typeof payload !== "object") {
    const rawText = options?.rawText?.trim() || "";

    if (
      options?.status === 413 ||
      /payload|request entity too large|body exceeded|content length/i.test(rawText)
    ) {
      return "Selected image is too large to upload. Try again after using a smaller image or fewer pages.";
    }

    return fallback;
  }

  const errorValue = (payload as { error?: unknown }).error;
  if (typeof errorValue === "string" && errorValue.trim().length > 0) {
    return errorValue;
  }

  if (errorValue && typeof errorValue === "object") {
    const record = errorValue as Record<string, unknown>;
    const parts = [record.message, record.details, record.hint]
      .filter((value): value is string => typeof value === "string" && value.trim().length > 0);

    if (parts.length > 0) {
      return parts.join(" ");
    }
  }

  if (
    options?.status === 413 ||
    /payload|request entity too large|body exceeded|content length/i.test(options?.rawText || "")
  ) {
    return "Selected image is too large to upload. Try again after using a smaller image or fewer pages.";
  }

  return fallback;
}

function readDuplicateCase(payload: unknown): DuplicateCaseReference | undefined {
  if (!payload || typeof payload !== "object") {
    return undefined;
  }

  const duplicateCase = (payload as { duplicateCase?: unknown }).duplicateCase;
  if (!duplicateCase || typeof duplicateCase !== "object") {
    return undefined;
  }

  const record = duplicateCase as Partial<DuplicateCaseReference>;
  return typeof record.id === "string" &&
    typeof record.displayName === "string" &&
    typeof record.status === "string" &&
    typeof record.createdAt === "string"
    ? {
        id: record.id,
        uploadRequestId: record.uploadRequestId,
        displayName: record.displayName,
        status: record.status,
        createdAt: record.createdAt,
      }
    : undefined;
}

function toApiRequestError(
  payload: unknown,
  fallback: string,
  options?: { status?: number; rawText?: string }
) {
  const isAuthError = isAuthErrorPayload(payload, options?.status);
  const message = extractApiError(payload, fallback, options);
  const duplicateCase = readDuplicateCase(payload);

  if (isAuthError) {
    redirectToLogin(message);
  }

  return new ApiRequestError(message, {
    status: options?.status,
    isAuthError,
    duplicateCase,
  });
}

export async function persistProcessedCase(params: {
  accessCompanyId?: string;
  uploads: QueuedUpload[];
  documents: CaseDoc[];
  mismatches: Mismatch[];
  comparisonOptions?: ComparisonOptions;
  packetAiUsage?: unknown;
  allowDuplicate?: boolean;
}): Promise<CreateCaseResponse> {
  const formData = new FormData();
  if(params.accessCompanyId) formData.set('accessCompanyId',params.accessCompanyId);
  formData.set("documents", JSON.stringify(params.documents));
  formData.set("mismatches", JSON.stringify(params.mismatches));
  if (params.allowDuplicate) {
    formData.set("allowDuplicate", "true");
  }
  if (params.comparisonOptions) {
    formData.set("comparisonOptions", JSON.stringify(params.comparisonOptions));
  }
  if (params.packetAiUsage) {
    formData.set("packetAiUsage", JSON.stringify(params.packetAiUsage));
  }

  appendUploadsToFormData(formData, params.uploads);

  const response = await performApiFetch("/api/cases", {
    method: "POST",
    body: formData,
  });

  const { payload, rawText } = await readApiResponse<CreateCaseApiResponse>(response);

  if (!response.ok || !payload.case) {
    throw toApiRequestError(payload, "Failed to save processed case to Supabase.", {
      status: response.status,
      rawText,
    });
  }

  return { case: payload.case };
}

export async function createDraftCase(params: {
  uploadRequestId?: string;
  accessCompanyId?: string;
  uploads: QueuedUpload[];
  allowDuplicate?: boolean;
}): Promise<CreateCaseResponse> {
  const formData = new FormData();
  if(params.accessCompanyId) formData.set('accessCompanyId',params.accessCompanyId);
  formData.set("mode", "draft");
  if (params.uploadRequestId) formData.set("uploadRequestId", params.uploadRequestId);
  if (params.allowDuplicate) {
    formData.set("allowDuplicate", "true");
  }

  appendUploadsToFormData(formData, params.uploads);

  const response = await performApiFetch("/api/cases", {
    method: "POST",
    body: formData,
  });

  const { payload, rawText } = await readApiResponse<CreateCaseApiResponse>(response);

  if (!response.ok || !payload.case) {
    throw toApiRequestError(payload, "Failed to create draft case.", {
      status: response.status,
      rawText,
    });
  }

  return { case: payload.case };
}

export async function appendCaseFiles(
  caseId: string,
  uploads: QueuedUpload[],
  mode: "append" | "overwrite" = "append"
): Promise<CreateCaseResponse> {
  const formData = new FormData();
  formData.set("mode", mode);

  appendUploadsToFormData(formData, uploads);

  const response = await performApiFetch(`/api/cases/${caseId}/files`, {
    method: "POST",
    body: formData,
  });

  const { payload, rawText } = await readApiResponse<CreateCaseResponse>(response);

  if (!response.ok || !payload.case) {
    throw toApiRequestError(payload, "Failed to add files to case.", {
      status: response.status,
      rawText,
    });
  }

  return { case: payload.case };
}

export async function enqueueCaseAnalysis(
  caseId: string,
  params: {
    analysisMode?: CaseAnalysisMode;
    comparisonOptions?: ComparisonOptions;
  }
): Promise<EnqueueCaseAnalysisResponse> {
  const formData = new FormData();
  if (params.analysisMode) {
    formData.set("analysisMode", params.analysisMode);
  }
  if (params.comparisonOptions) {
    formData.set("comparisonOptions", JSON.stringify(params.comparisonOptions));
  }

  const response = await performApiFetch(`/api/cases/${caseId}/analysis`, {
    method: "POST",
    body: formData,
  });

  const { payload, rawText } = await readApiResponse<EnqueueCaseAnalysisResponse>(response);

  if (!response.ok || !payload.case) {
    throw toApiRequestError(payload, "Failed to start case analysis.", {
      status: response.status,
      rawText,
    });
  }

  return {
    case: payload.case,
    job: payload.job ?? null,
  };
}

export async function saveCaseAnalysis(
  caseId: string,
  params: {
    documents: CaseDoc[];
    mismatches: Mismatch[];
    comparisonOptions?: ComparisonOptions;
    packetAiUsage?: unknown;
  }
): Promise<CreateCaseResponse> {
  const formData = new FormData();
  formData.set("documents", JSON.stringify(params.documents));
  formData.set("mismatches", JSON.stringify(params.mismatches));
  if (params.comparisonOptions) {
    formData.set("comparisonOptions", JSON.stringify(params.comparisonOptions));
  }
  if (params.packetAiUsage) {
    formData.set("packetAiUsage", JSON.stringify(params.packetAiUsage));
  }

  const response = await performApiFetch(`/api/cases/${caseId}/analysis`, {
    method: "POST",
    body: formData,
  });

  const { payload, rawText } = await readApiResponse<CreateCaseResponse>(response);

  if (!response.ok || !payload.case) {
    throw toApiRequestError(payload, "Failed to save case analysis.", {
      status: response.status,
      rawText,
    });
  }

  return { case: payload.case };
}

export async function fetchCaseAnalysisStatus(
  caseId: string
): Promise<CaseAnalysisStatusResponse> {
  const response = await performApiFetch(`/api/cases/${caseId}/analysis/status`, {
    cache: "no-store",
  });

  const { payload, rawText } = await readApiResponse<CaseAnalysisStatusResponse>(response);
  if (!response.ok || typeof payload.caseStatus !== "string") {
    throw toApiRequestError(payload, "Failed to load case analysis status.", {
      status: response.status,
      rawText,
    });
  }

  return {
    caseStatus: payload.caseStatus,
    job: payload.job ?? null,
  };
}

export async function fetchRecentCases(limit = 12): Promise<RecentCasesResponse> {
  return fetchCasePage({ scope: "active", limit });
}

export async function fetchCasesByScope(
  scope: CaseListScope,
  limit = 100
): Promise<RecentCasesResponse> {
  return fetchCasePage({ scope, limit });
}

export async function fetchCasePage({
  scope,
  limit = 25,
  cursor,
  page,
  query: searchQuery,
  sortMode,
  statusFilter,
  approvalFilter,
  reconciliationFilter,
  tallyFilter, createdFrom, createdThrough, deletedDaysAgo,
  signal,
}: FetchCasesOptions): Promise<RecentCasesResponse> {
  const query = new URLSearchParams();
  query.set("limit", String(limit));
  query.set("scope", scope);
  if (createdFrom) query.set("createdFrom", createdFrom);
  if (createdThrough) query.set("createdThrough", createdThrough);
  if (deletedDaysAgo) query.set("deletedDaysAgo", deletedDaysAgo);
  if (cursor) {
    query.set("cursor", cursor);
  } else if (page && page > 0) {
    query.set("page", String(Math.floor(page)));
  }
  if (searchQuery?.trim()) {
    query.set("q", searchQuery.trim());
  }
  if (statusFilter && statusFilter !== "all") {
    query.set("status", statusFilter);
  }
  if (approvalFilter && approvalFilter !== "all") {
    query.set("approval", approvalFilter);
  }
  if (reconciliationFilter && reconciliationFilter !== "all") {
    query.set("reconciliation", reconciliationFilter);
  }
  if (tallyFilter && tallyFilter !== "all") {
    query.set("tally", tallyFilter);
  }
  if (sortMode && sortMode !== "recent") {
    query.set("sort", sortMode);
  }

  const response = await performApiFetch(`/api/cases?${query.toString()}`, {
    cache: "no-store",
    signal,
  });
  const { payload, rawText } = await readApiResponse<RecentCasesResponse>(response);

  if (!response.ok || !Array.isArray(payload.cases)) {
    throw toApiRequestError(payload, "Failed to load saved cases.", {
      status: response.status,
      rawText,
    });
  }

  return {
    cases: payload.cases,
    nextCursor: payload.nextCursor ?? null,
    hasMore: Boolean(payload.hasMore),
    page: payload.page,
    pageSize: payload.pageSize,
    totalCount: payload.totalCount,
    totalPages: payload.totalPages,
  };
}

async function mutateCase(
  caseId: string,
  init: RequestInit,
  fallback: string,
  path = `/api/cases/${caseId}`
): Promise<{ case: SavedCaseRecord; storageCleanupPending?: boolean }> {
  const response = await performApiFetch(path, init);
  const { payload, rawText } = await readApiResponse<CreateCaseResponse & {storageCleanupPending?:boolean}>(response);

  if (!response.ok || !payload.case) {
    throw toApiRequestError(payload, fallback, {
      status: response.status,
      rawText,
    });
  }

  return { case: payload.case, storageCleanupPending: payload.storageCleanupPending };
}

export async function recycleCase(caseId: string) {
  return mutateCase(
    caseId,
    { method: "DELETE" },
    "Failed to move case to the recycle bin."
  );
}

export async function restoreCase(caseId: string) {
  return mutateCase(
    caseId,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "restore" }),
    },
    "Failed to restore case from the recycle bin."
  );
}

export async function updateCaseDecision(caseId: string, decision: CaseDecision) {
  return mutateCase(
    caseId,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: decision === "accepted" ? "accept" : "reject" }),
    },
    `Failed to ${decision === "accepted" ? "accept" : "reject"} case.`
  );
}

export async function updateCaseMismatchDecision(
  caseId: string,
  mismatchId: string,
  decision: MismatchDecision
) {
  const response = await performApiFetch(`/api/cases/${caseId}/mismatches/${mismatchId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: decision === "accepted" ? "accept" : "reject" }),
  });

  const { payload, rawText } = await readApiResponse<UpdateCaseMismatchDecisionResponse>(response);

  if (
    !response.ok ||
    typeof payload.caseStatus !== "string" ||
    !payload.mismatch ||
    typeof payload.mismatch.id !== "string"
  ) {
    throw toApiRequestError(payload, `Failed to ${decision === "accepted" ? "accept" : "reject"} issue.`, {
      status: response.status,
      rawText,
    });
  }

  return {
    caseStatus: payload.caseStatus,
    mismatch: payload.mismatch,
  };
}

export async function updateCaseMismatchDecisions(
  caseId: string,
  mismatchIds: string[],
  decision: MismatchDecision
) {
  const response = await performApiFetch(`/api/cases/${caseId}/mismatches`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      action: decision === "accepted" ? "accept" : "reject",
      mismatchIds,
    }),
  });

  const { payload, rawText } = await readApiResponse<UpdateCaseMismatchDecisionsResponse>(response);

  if (!response.ok || typeof payload.caseStatus !== "string" || !Array.isArray(payload.mismatches)) {
    throw toApiRequestError(payload, `Failed to ${decision === "accepted" ? "accept" : "reject"} selected issues.`, {
      status: response.status,
      rawText,
    });
  }

  return {
    caseStatus: payload.caseStatus,
    mismatches: payload.mismatches,
  };
}

export async function deleteCaseForever(caseId: string) {
  return mutateCase(
    caseId,
    { method: "DELETE" },
    "Failed to permanently delete case.",
    `/api/cases/${caseId}?mode=hard`
  );
}

async function readCaseDetail(caseId: string, compact = false): Promise<CaseDetailResponse> {
  const response = await performApiFetch(`/api/cases/${caseId}${compact ? "?view=review" : ""}`, { cache: "no-store" });
  const { payload, rawText } = await readApiResponse<CaseDetailResponse>(response);

  if (
    !response.ok ||
    !payload.case ||
    !Array.isArray(payload.files) ||
    !Array.isArray(payload.documents) ||
    !Array.isArray(payload.mismatches)
  ) {
    throw toApiRequestError(payload, "Failed to load case details.", {
      status: response.status,
      rawText,
    });
  }

  return {
    caseVersion: payload.caseVersion,
    case: payload.case,
    files: payload.files,
    documents: payload.documents,
    mismatches: payload.mismatches,
    packetIntelligence: payload.packetIntelligence ?? null,
  };
}

export async function fetchCaseFileSignedUrl(
  caseId: string,
  fileId: string,
  signal?: AbortSignal
): Promise<CaseFileSignedUrlResponse> {
  const path = `/api/cases/${caseId}/files?${new URLSearchParams({fileId, content: '1'})}`;
  return {fileId, signedUrl: await loadProtectedCasePreview(caseId, fileId, path, signal)};
}

type CaseOverview = { version?: string; id: string; displayName: string; status: string; fileId: string | null; fileName: string | null; size: number };
const caseDetails = new Map<string, { time: number; detail: CaseDetailResponse }>();
const caseReads = new Map<string, Promise<CaseDetailResponse>>();
registerAccessCache("purchase-case-details", () => { caseDetails.clear(); caseReads.clear(); });

export function fetchCaseDetail(caseId: string, compact = false) {
  if (!compact) return readCaseDetail(caseId);
  const pending = caseReads.get(caseId);
  if (pending) return pending;
  const epoch = accessCacheEpoch();
  const read = readCaseDetail(caseId, true).then(detail => {
    if (epoch !== accessCacheEpoch()) throw new Error("Case access changed.");
    if (caseReads.get(caseId) === read) {
      caseDetails.delete(caseId);
      if (caseDetails.size >= 4) caseDetails.delete(caseDetails.keys().next().value!);
      caseDetails.set(caseId, { time: Date.now(), detail });
    }
    return detail;
  }).finally(() => { if (caseReads.get(caseId) === read) caseReads.delete(caseId); });
  caseReads.set(caseId, read);
  return read;
}

export async function fetchCaseDetailPreferCache(caseId: string, onOverview?: (data: CaseOverview) => void) {
  const cached = caseDetails.get(caseId);
  const reuse = cached?.detail.caseVersion && Date.now() - cached.time < 30_000 && !["processing", "draft"].includes(cached.detail.case.status);
  if (!reuse && !onOverview) return fetchCaseDetail(caseId, true);
  const overview = async () => {
    const response = await apiFetch(`/api/cases/${caseId}?view=${reuse ? "revision" : "overview"}`, { cache: "no-store" });
    if (!response.ok) throw new Error("Case is unavailable.");
    return (await response.json()).overview as CaseOverview | undefined;
  };
  if (reuse) {
    const current = await overview();
    if (current?.id === caseId && current.version === cached.detail.caseVersion && current.status === cached.detail.case.status && caseDetails.get(caseId) === cached) return cached.detail;
  } else if (onOverview) {
    void overview().then(data => { if (data) onOverview(data); }).catch(() => {});
  }
  return fetchCaseDetail(caseId, true);
}
export const fetchCaseFileSignedUrlPreferCache = fetchCaseFileSignedUrl;

export type CaseProgress = Pick<SavedAnalysisJob, "status" | "progress" | "stage" | "error"> & { queuePosition?: number | null };

export async function fetchCaseAnalysisProgress(ids: string[]): Promise<Record<string, CaseProgress>> {
  const response = await performApiFetch(`/api/cases/analysis-progress?ids=${ids.join(",")}`, { cache: "no-store" });
  if (!response.ok) throw new Error("Could not load case progress.");
  return (await response.json()).progress;
}
