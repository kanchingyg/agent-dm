// Optional secret: voice stays off without it, so it is not in wrangler.jsonc's required list.
interface Env {
  GROQ_API_KEY?: string;
}
