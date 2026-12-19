// Optional settings not declared in wrangler.jsonc.
interface Env {
  /** Local testing only: point the Gemini client at a fake server. Leave unset in production. */
  GEMINI_BASE_URL?: string;
}
