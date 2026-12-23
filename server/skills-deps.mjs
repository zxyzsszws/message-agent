export {
  extractCodes,
  extractKeywordsFromQuery,
  extractTopicTermsFromContext,
  extractTodos,
  extractDecisionsAndKeyPoints,
  participantStats,
  parseProcessDraft,
  signalScore,
  isProcessDraftContent,
  stageForMilestone,
  analyzeEventNarrative,
  formatDateTime,
  formatMDHM,
} from './analysis.mjs';

export function formatDateShortSafe(ms) {
  const d = new Date(Number(ms) + 8 * 3600 * 1000);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}
