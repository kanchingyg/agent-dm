// Optional secrets: voice or exchange rates stay off without them, so they are not in wrangler.jsonc's required list.
interface Env {
  GROQ_API_KEY?: string;
  FXAPI_KEY?: string;
}
