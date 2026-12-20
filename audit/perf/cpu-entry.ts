// Bundled for Node by esbuild (audit/perf/cpu.mjs) to time pure-CPU code paths from src/.
export { cosine, keywordSimilarity, documentText, findRelated } from "../../src/coach";
export { toDecision, encodeVector } from "../../src/db";
export { toMarkdown, buildExport, importData, exportPage } from "../../src/export";
export { historyContext } from "../../src/chat";
export { passphraseMatches } from "../../src/auth";
export { cleanPhase1, cleanPhase2 } from "../../src/decisions";
